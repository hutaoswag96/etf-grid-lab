import { useMemo, useRef, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  Database,
  FileUp,
  Plus,
  Trash2,
  Wallet,
  X,
} from 'lucide-react'
import { useStore } from '../store'
import type { NetKind, Side, Trade } from '../types'
import { Card, SectionHeader, Segmented, Select, NumberField, Modal, useToast, Badge } from '../components/ui'
import { PoolStrip } from '../components/TopBar'
import { ETF_MAP } from '../lib/demoData'
import { calcFee, money, pct, round2 } from '../lib/fee'
import { computePool } from '../lib/trade'

const NET_LABEL: Record<NetKind, string> = { base: '底仓', small: '小网', large: '大网' }
const NET_COLOR: Record<NetKind, string> = { base: 'var(--base)', small: 'var(--small)', large: 'var(--large)' }

/* ------------------------- 券商交割单 CSV 解析 ------------------------- */
type ParsedRow = Omit<Trade, 'id' | 'strategyId'> & { raw: string; error?: string }

function parseBrokerCsv(text: string): ParsedRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  if (!lines.length) return []
  const split = (l: string) => {
    // 支持逗号/制表符，忽略引号
    const sep = l.includes('\t') ? '\t' : ','
    return l.split(sep).map((c) => c.replace(/^"|"$/g, '').trim())
  }
  const head = split(lines[0])
  const isHeader = head.some((h) => /时间|日期|代码|证券|买卖|价格|数量|金额|手续费/.test(h))
  const rows = isHeader ? lines.slice(1) : lines
  const idx = (names: string[], def: number) => {
    if (!isHeader) return def
    for (let i = 0; i < head.length; i++) if (names.some((n) => head[i].includes(n))) return i
    return def
  }
  const iTime = idx(['时间', '日期'], 0)
  const iCode = idx(['代码', '证券代码'], 1)
  const iSide = idx(['买卖', '方向', '操作'], 2)
  const iPrice = idx(['成交价', '价格'], 3)
  const iShares = idx(['数量', '成交数量', '份数'], 4)
  const iFee = idx(['手续费', '佣金', '费用'], 5)

  return rows.map((line) => {
    const c = split(line)
    const sideRaw = (c[iSide] || '').trim()
    const side: Side = /卖|sell|S/i.test(sideRaw) && !/买/.test(sideRaw) ? 'sell' : 'buy'
    const meta = ETF_MAP[(c[iCode] || '').trim()]
    const price = Number((c[iPrice] || '').replace(/[^\d.]/g, ''))
    const shares = Number((c[iShares] || '').replace(/[^\d.]/g, ''))
    const fee = Number((c[iFee] || '0').replace(/[^\d.]/g, '')) || 0
    const timeRaw = (c[iTime] || '').replace(/[^\d\-: ]/g, '').trim()
    const parsedTime = timeRaw ? new Date(timeRaw.replace(/^(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')) : new Date()
    const base: ParsedRow = {
      code: meta ? meta.code : (c[iCode] || '').trim(),
      net: 'small',
      side,
      price,
      shares,
      fee,
      time: (isNaN(parsedTime.getTime()) ? new Date() : parsedTime).toISOString(),
      note: 'CSV 导入',
      raw: line,
    }
    if (!meta) base.error = `未知代码 ${c[iCode]}`
    else if (!price || !shares) base.error = '价格/份数缺失'
    return base
  })
}

export default function LedgerPage() {
  const { strategy, trades, matched, portfolio, pool, kpi, addTrade, deleteTrade, seedDemoTrades, clearTrades } =
    useStore()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [parsed, setParsed] = useState<ParsedRow[]>([])
  const fileRef = useRef<HTMLInputElement>(null)

  const codes = strategy.plans.map((p) => p.code)
  const [form, setForm] = useState<{
    code: string
    net: NetKind
    side: Side
    price: number
    shares: number
    fee: number
    time: string
  }>({
    code: codes[0] || '513180',
    net: 'small',
    side: 'buy',
    price: ETF_MAP[codes[0] || '513180']?.refPrice ?? 1,
    shares: 1000,
    fee: 0,
    time: new Date().toISOString().slice(0, 16),
  })

  const theoryFee = calcFee(round2(form.price * form.shares), strategy.fee)

  /* 共用池流水（由成交量反推池变动） */
  const poolFlows = useMemo(() => {
    const sorted = [...trades].sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime())
    return sorted.map((t) => {
      const amount = round2(t.price * t.shares)
      // 底仓不占用备用金池，池变动记 0（表中显示为「—」）
      const delta =
        t.net === 'base' ? 0 : t.side === 'buy' ? -(amount + t.fee) : amount - t.fee
      return { ...t, amount, delta }
    })
  }, [trades])

  const realized = matched.realizedByCode

  /* 持仓拆分：底仓 vs 网格（底仓不参与网格循环，口径必须分开看） */
  const positions = useMemo(() => {
    const agg = (code: string, net: NetKind) => {
      const lots = matched.openLots.filter((l) => l.code === code && l.net === net)
      return {
        shares: lots.reduce((s, l) => s + l.shares, 0),
        cost: round2(lots.reduce((s, l) => s + l.cost, 0)),
      }
    }
    return strategy.plans
      .filter((p) => p.enabled)
      .map((p) => {
        const meta = ETF_MAP[p.code]
        const base = agg(p.code, 'base')
        const sm = agg(p.code, 'small')
        const lg = agg(p.code, 'large')
        const grid = { shares: sm.shares + lg.shares, cost: round2(sm.cost + lg.cost) }
        const px = meta?.refPrice ?? 0
        const mv = round2((base.shares + grid.shares) * px)
        const target = portfolio.etfs.find((e) => e.code === p.code)?.baseShares ?? 0
        return {
          code: p.code,
          name: meta?.shortName ?? p.code,
          px,
          base,
          grid,
          mv,
          pnl: round2(mv - base.cost - grid.cost),
          target,
          ready: target > 0 ? Math.min(1, base.shares / target) : 0,
        }
      })
  }, [strategy.plans, matched.openLots, portfolio])

  return (
    <div className="space-y-4">
      {toast.node}

      <PoolStrip />

      {/* 持仓拆分：底仓 vs 网格 */}
      <Card pad={false}>
        <div className="px-3.5 pt-3 pb-2">
          <SectionHeader
            title="持仓拆分：底仓 / 网格"
            sub="底仓是向上卖出档的货源、不参与网格循环；网格持仓才是共用池占用"
            icon={<Wallet size={14} />}
            right={
              <span className="text-[10.5px] muted num">
                合计市值 ¥
                {money(
                  positions.reduce((s, p) => s + p.mv, 0),
                  0,
                )}{' '}
                · 浮盈{' '}
                <span style={{ color: positions.reduce((s, p) => s + p.pnl, 0) >= 0 ? 'var(--up)' : 'var(--down)' }}>
                  {positions.reduce((s, p) => s + p.pnl, 0) >= 0 ? '+' : '-'}¥
                  {money(Math.abs(positions.reduce((s, p) => s + p.pnl, 0)), 0)}
                </span>
              </span>
            }
          />
        </div>
        <div className="overflow-auto">
          <table className="grid-table">
            <thead>
              <tr>
                <th>标的</th>
                <th>现价</th>
                <th>底仓份数</th>
                <th>底仓成本</th>
                <th>网格份数</th>
                <th>网格成本</th>
                <th>合计市值</th>
                <th>浮盈</th>
                <th>底仓建仓进度</th>
              </tr>
            </thead>
            <tbody>
              {positions.map((p) => (
                <tr key={p.code}>
                  <td>
                    <span className="mono">{p.code}</span>{' '}
                    <span className="muted text-[11px]">{p.name}</span>
                  </td>
                  <td className="num">{p.px.toFixed(3)}</td>
                  <td className="num" style={{ color: 'var(--base)', fontWeight: 600 }}>
                    {p.base.shares.toLocaleString()}
                  </td>
                  <td className="num">¥{money(p.base.cost, 2)}</td>
                  <td className="num">
                    {p.grid.shares.toLocaleString()}
                    <span className="muted text-[10px]"> （含小/大网）</span>
                  </td>
                  <td className="num">¥{money(p.grid.cost, 2)}</td>
                  <td className="num">¥{money(p.mv, 2)}</td>
                  <td className="num" style={{ color: p.pnl >= 0 ? 'var(--up)' : 'var(--down)' }}>
                    {p.pnl >= 0 ? '+' : '-'}¥{money(Math.abs(p.pnl), 2)}
                  </td>
                  <td>
                    <div className="flex items-center gap-1.5">
                      <div className="h-1.5 w-16 rounded-full overflow-hidden" style={{ background: 'var(--hover)' }}>
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${(p.ready * 100).toFixed(0)}%`,
                            background: p.ready >= 1 ? 'var(--cash)' : 'var(--base)',
                          }}
                        />
                      </div>
                      <span className="num text-[10.5px] muted">
                        {p.base.shares.toLocaleString()} / {p.target.toLocaleString()}
                        {p.ready >= 1 ? ' ✓' : ''}
                      </span>
                    </div>
                  </td>
                </tr>
              ))}
              {!positions.length && (
                <tr>
                  <td colSpan={9} className="text-center muted py-6">
                    还没有启用的标的
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="px-3.5 py-2 text-[10.5px] muted" style={{ borderTop: '1px solid var(--border)' }}>
          底仓份数只统计归属为「底仓」的流水；在「网格清单 → 第 0 步」里可以一键记一笔底仓买入。未记入前，这里显示 0 份。
        </div>
      </Card>

      {/* 看板 + 操作 */}
      <Card>
        <SectionHeader
          title="交易流水"
          sub={`共 ${trades.length} 笔 · 已完成配对 ${matched.matches.length} 对 · 未平 ${matched.openLots.length} 批`}
          icon={<BookOpen size={14} />}
          right={
            <>
              <button className="btn h-7" onClick={() => setImportOpen(true)}>
                <FileUp size={12} /> 导入交割单
              </button>
              <button
                className="btn h-7"
                title="仅用于预览配对效果：会写入 15 笔示例流水，可随时清空"
                onClick={() => {
                  if (
                    !window.confirm(
                      '载入演示流水会写入约 15 笔「示例成交」，用于预览配对与池子流转效果。\n\n真实策略不需要它：实盘流水只由「记一笔」或「导入交割单」产生。\n\n继续载入？',
                    )
                  )
                    return
                  seedDemoTrades()
                  toast.show('已载入演示流水（示例数据，可随时清空）')
                }}
              >
                <Database size={12} /> 载入演示流水
              </button>
              <button className="btn h-7 btn-danger" onClick={() => clearTrades()}>
                <Trash2 size={12} /> 清空
              </button>
              <button className="btn btn-primary h-7" onClick={() => setOpen(true)}>
                <Plus size={12} /> 记一笔
              </button>
            </>
          }
        />

        <div className="overflow-auto" style={{ maxHeight: 420 }}>
          <table className="grid-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>标的</th>
                <th>归属</th>
                <th>方向</th>
                <th>成交价</th>
                <th>份数</th>
                <th>成交金额</th>
                <th>手续费</th>
                <th>池变动</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {poolFlows.map((t) => (
                <tr key={t.id}>
                  <td className="muted num" style={{ fontSize: 11 }}>
                    {new Date(t.time).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td>
                    <span className="mono">{t.code}</span>{' '}
                    <span className="muted text-[11px]">{ETF_MAP[t.code]?.shortName}</span>
                  </td>
                  <td>
                    <Badge color={NET_COLOR[t.net]} bg={`${NET_COLOR[t.net]}18`}>
                      {NET_LABEL[t.net]}
                    </Badge>
                  </td>
                  <td>
                    <span className="flex items-center justify-end gap-1" style={{ color: t.side === 'buy' ? 'var(--up)' : 'var(--down)' }}>
                      {t.side === 'buy' ? <ArrowDownLeft size={11} /> : <ArrowUpRight size={11} />}
                      {t.side === 'buy' ? '买入' : '卖出'}
                    </span>
                  </td>
                  <td className="num">{t.price.toFixed(3)}</td>
                  <td className="num">{t.shares.toLocaleString()}</td>
                  <td className="num">¥{money(t.amount, 2)}</td>
                  <td className="num muted">{t.fee.toFixed(2)}</td>
                  <td className="num" style={{ color: t.delta > 0 ? 'var(--cash)' : t.delta < 0 ? 'var(--muted)' : 'var(--muted)' }}>
                    {t.net === 'base' ? '—' : `${t.delta >= 0 ? '+' : '−'}¥${money(Math.abs(t.delta), 2)}`}
                  </td>
                  <td>
                    <button className="btn btn-ghost h-5 px-1" onClick={() => deleteTrade(t.id)}>
                      <X size={11} className="muted" />
                    </button>
                  </td>
                </tr>
              ))}
              {!trades.length && (
                <tr>
                  <td colSpan={10} className="text-center muted py-8">
                    还没有流水。点「记一笔」手动录入，或用「载入演示流水」看配对效果。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* 配对结果 */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_330px] gap-4 items-start">
        <Card pad={false}>
          <div className="px-3.5 pt-3.5 pb-2">
            <SectionHeader
              title="自动配对结果（一买一卖 = 一个波段）"
              sub="同一标的、同一归属内按时间 FIFO 匹配，净盈亏已扣双边手续费"
              icon={<Wallet size={14} />}
            />
          </div>
          <div className="overflow-auto" style={{ maxHeight: 380 }}>
            <table className="grid-table">
              <thead>
                <tr>
                  <th>平仓时间</th>
                  <th>标的</th>
                  <th>归属</th>
                  <th>买价</th>
                  <th>卖价</th>
                  <th>份数</th>
                  <th>持有天数</th>
                  <th>毛差价</th>
                  <th>净盈亏</th>
                  <th>收益率</th>
                </tr>
              </thead>
              <tbody>
                {[...matched.matches]
                  .sort((a, b) => new Date(b.closedAt).getTime() - new Date(a.closedAt).getTime())
                  .map((m) => (
                    <tr key={m.id}>
                      <td className="muted num" style={{ fontSize: 11 }}>
                        {new Date(m.closedAt).toLocaleDateString('zh-CN')}
                      </td>
                      <td className="mono">{m.code}</td>
                      <td>
                        <Badge color={NET_COLOR[m.net]} bg={`${NET_COLOR[m.net]}18`}>
                          {NET_LABEL[m.net]}
                        </Badge>
                      </td>
                      <td className="num">{m.buyPrice.toFixed(3)}</td>
                      <td className="num">{m.sellPrice.toFixed(3)}</td>
                      <td className="num">{m.shares.toLocaleString()}</td>
                      <td className="num muted">{m.holdDays}</td>
                      <td className="num" style={{ color: m.grossProfit >= 0 ? 'var(--up)' : 'var(--down)' }}>
                        {m.grossProfit >= 0 ? '+' : ''}
                        {m.grossProfit.toFixed(2)}
                      </td>
                      <td className="num font-semibold" style={{ color: m.netProfit >= 0 ? 'var(--up)' : 'var(--down)' }}>
                        {m.netProfit >= 0 ? '+' : ''}
                        {m.netProfit.toFixed(2)}
                      </td>
                      <td className="num">{pct(m.netReturn, 2)}</td>
                    </tr>
                  ))}
                {!matched.matches.length && (
                  <tr>
                    <td colSpan={10} className="text-center muted py-8">
                      暂无已完成波段
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="space-y-3">
          <Card>
            <SectionHeader title="已实现利润（按标的）" sub="卖出回流后计入共用池可用额度" icon={<Wallet size={14} />} />
            <div className="space-y-2">
              {portfolio.etfs.map((e) => {
                const v = realized[e.code] || 0
                const max = Math.max(1, ...Object.values(realized).map(Math.abs))
                return (
                  <div key={e.code}>
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span>
                        <span className="mono">{e.code}</span> <span className="muted">{e.meta.shortName}</span>
                      </span>
                      <span className="num" style={{ color: v >= 0 ? 'var(--up)' : 'var(--down)' }}>
                        {v >= 0 ? '+' : ''}
                        {money(v, 2)}
                      </span>
                    </div>
                    <div className="h-[4px] rounded-full overflow-hidden" style={{ background: 'var(--border)' }}>
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.min(100, (Math.abs(v) / max) * 100)}%`,
                          background: v >= 0 ? 'var(--up)' : 'var(--down)',
                        }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          </Card>

          <Card>
            <SectionHeader title="池的进出" sub="买入扣池 / 卖出本金+利润回流" icon={<Wallet size={14} />} />
            <div className="grid grid-cols-2 gap-2">
              {[
                { l: '累计流入', v: poolFlows.filter((f) => f.delta > 0).reduce((s, f) => s + f.delta, 0), c: 'var(--cash)' },
                { l: '累计流出', v: poolFlows.filter((f) => f.delta < 0).reduce((s, f) => s + f.delta, 0), c: 'var(--muted)' },
                { l: '池内净变动', v: poolFlows.reduce((s, f) => s + f.delta, 0), c: 'var(--text)' },
                { l: '已实现总利润', v: matched.realizedProfit, c: 'var(--up)' },
              ].map((x) => (
                <div key={x.l} className="px-2 py-1.5 rounded-[6px]" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
                  <div className="text-[10px] muted">{x.l}</div>
                  <div className="text-[13px] font-semibold num" style={{ color: x.c }}>
                    {x.v >= 0 ? '+' : '−'}¥{money(Math.abs(x.v), 2)}
                  </div>
                </div>
              ))}
            </div>
            <div className="text-[10px] muted mt-2 leading-relaxed">
              提示：池余额 = 池总量 + 已实现利润 − 各标的未平买入占用。未平批次越多，可用现金越少。
            </div>
          </Card>
        </div>
      </div>

      {/* ===== 记一笔 ===== */}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="记一笔成交"
        footer={
          <>
            <button className="btn" onClick={() => setOpen(false)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                if (!form.code || !form.price || !form.shares) return
                addTrade({
                  code: form.code,
                  net: form.net,
                  side: form.side,
                  price: form.price,
                  shares: Math.round(form.shares),
                  fee: form.fee,
                  time: new Date(form.time).toISOString(),
                })
                setOpen(false)
                toast.show('已记账')
              }}
            >
              <Plus size={12} /> 保存
            </button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          <Select
            label="标的"
            value={form.code}
            onChange={(v) => setForm({ ...form, code: v, price: ETF_MAP[v]?.refPrice ?? form.price })}
            options={codes.map((c) => ({ value: c, label: `${c} ${ETF_MAP[c].shortName}` }))}
          />
          <div>
            <label className="label">归属</label>
            <Segmented
              size="md"
              value={form.net}
              options={[
                { value: 'base', label: '底仓', color: 'var(--base)' },
                { value: 'small', label: '小网', color: 'var(--small)' },
                { value: 'large', label: '大网', color: 'var(--large)' },
              ]}
              onChange={(v) => setForm({ ...form, net: v as NetKind })}
            />
          </div>
          <div>
            <label className="label">方向</label>
            <Segmented
              size="md"
              value={form.side}
              options={[
                { value: 'buy', label: '买入', color: 'var(--up)' },
                { value: 'sell', label: '卖出', color: 'var(--down)' },
              ]}
              onChange={(v) => setForm({ ...form, side: v as Side })}
            />
          </div>
          <div className="col-span-2">
            <label className="label">成交时间</label>
            <input
              type="datetime-local"
              className="input"
              value={form.time}
              onChange={(e) => setForm({ ...form, time: e.target.value })}
            />
          </div>
          <NumberField label="成交价" value={form.price} step={0.001} onChange={(v) => setForm({ ...form, price: v })} />
          <NumberField
            label="份数（100 整数倍）"
            value={form.shares}
            step={100}
            onChange={(v) => setForm({ ...form, shares: Math.round(v / 100) * 100 })}
            suffix="份"
          />
          <div className="col-span-2">
            <div className="flex items-end gap-2">
              <NumberField label="实收手续费" value={form.fee} step={0.01} prefix="¥" onChange={(v) => setForm({ ...form, fee: v })} />
              <button className="btn h-[30px]" onClick={() => setForm({ ...form, fee: theoryFee })}>
                用理论值 ¥{theoryFee.toFixed(2)}
              </button>
            </div>
            <div className="text-[10px] muted mt-1">
              理论值 = 成交金额 ¥{money(round2(form.price * form.shares), 0)} × ({(strategy.fee.commission * 10000).toFixed(2)}‱ +{' '}
              {(strategy.fee.transferFee * 10000).toFixed(2)}‱) {strategy.fee.minFiveExempt ? '· 免5' : '· 最低5元'}
            </div>
          </div>
        </div>
      </Modal>

      {/* ===== 导入交割单 ===== */}
      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="导入券商交割单 CSV"
        width={720}
        footer={
          <>
            <button className="btn" onClick={() => setImportOpen(false)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={!parsed.filter((p) => !p.error).length}
              onClick={() => {
                parsed
                  .filter((p) => !p.error)
                  .forEach((p) => {
                    const { raw, error, ...rest } = p
                    addTrade(rest)
                  })
                toast.show(`已导入 ${parsed.filter((p) => !p.error).length} 笔`)
                setImportOpen(false)
                setParsed([])
              }}
            >
              导入 {parsed.filter((p) => !p.error).length} 笔
            </button>
          </>
        }
      >
        <div
          className="rounded-[7px] p-2.5 mb-3 text-[11px] muted leading-relaxed"
          style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
        >
          支持表头：时间/日期、代码、买卖/方向、成交价、数量、手续费（顺序不限，逗号或制表符分隔）。
          <br />
          成交价缺失或代码不识别将被跳过。导入后归属默认记为「小网」，可在流水表中据此核对后自行调整策略。
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.txt"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            if (!f) return
            const text = await f.text()
            setParsed(parseBrokerCsv(text))
          }}
        />
        <button className="btn" onClick={() => fileRef.current?.click()}>
          <FileUp size={12} /> 选择 CSV 文件
        </button>

        {parsed.length > 0 && (
          <div className="mt-3 overflow-auto" style={{ maxHeight: 280 }}>
            <table className="grid-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>代码</th>
                  <th>方向</th>
                  <th>价格</th>
                  <th>份数</th>
                  <th>手续费</th>
                  <th>校验</th>
                </tr>
              </thead>
              <tbody>
                {parsed.map((p, i) => (
                  <tr key={i}>
                    <td className="num" style={{ fontSize: 11 }}>
                      {new Date(p.time).toLocaleDateString('zh-CN')}
                    </td>
                    <td className="mono">{p.code}</td>
                    <td style={{ color: p.side === 'buy' ? 'var(--up)' : 'var(--down)' }}>
                      {p.side === 'buy' ? '买入' : '卖出'}
                    </td>
                    <td className="num">{p.price.toFixed(3)}</td>
                    <td className="num">{p.shares}</td>
                    <td className="num">{p.fee.toFixed(2)}</td>
                    <td>
                      {p.error ? (
                        <span style={{ color: 'var(--danger)', fontSize: 11 }}>{p.error}</span>
                      ) : (
                        <span style={{ color: 'var(--cash)', fontSize: 11 }}>OK</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>
    </div>
  )
}
