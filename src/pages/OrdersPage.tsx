import { useMemo, useState } from 'react'
import { Copy, Download, Layers, Rows3, Terminal, AlertCircle, CheckCircle2 } from 'lucide-react'
import { useStore } from '../store'
import type { GridLevel } from '../types'
import { Card, SectionHeader, Segmented, useToast, Badge } from '../components/ui'
import { ETF_MAP } from '../lib/demoData'
import { money, pct } from '../lib/fee'
import { openPositionShares } from '../lib/trade'

function downloadCsv(filename: string, rows: string[][]) {
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export default function OrdersPage() {
  const { strategy, portfolio, matched, ui, setUi, updatePlan, pool } = useStore()
  const toast = useToast()
  const [net, setNet] = useState<'small' | 'large'>('small')

  const active = portfolio.etfs.find((e) => e.code === ui.activeCode) || portfolio.etfs[0]
  const plan = strategy.plans.find((p) => p.code === active?.code)

  /* 已买入档位：按 (code,net) 未平仓批次数，自上而下标记前 N 格为「已买入待卖出」 */
  const openShares = useMemo(() => openPositionShares(matched), [matched])
  const openLotCount = useMemo(() => {
    const m: Record<string, number> = {}
    for (const l of matched.openLots) m[`${l.code}::${l.net}`] = (m[`${l.code}::${l.net}`] || 0) + 1
    return m
  }, [matched])

  if (!active || !plan) {
    return (
      <Card>
        <div className="text-[12px] muted">请先在策略生成器添加标的。</div>
      </Card>
    )
  }

  const capBase = strategy.capitalMode === 'shared' ? pool.poolTotal : active.cashAmount
  const grids = net === 'small' ? active.smallGrids : active.largeGrids
  const boughtN = openLotCount[`${active.code}::${net}`] || 0

  const levelStatus = (lv: GridLevel, idx: number) =>
    idx < boughtN ? 'bought' : lv.shares === 0 ? 'nofund' : 'pending'

  const totalShares = grids.reduce((s, l) => s + l.shares, 0)
  const totalAmount = grids.reduce((s, l) => s + l.buyAmount + l.buyFee, 0)
  const totalProfit = grids.reduce((s, l) => s + l.netProfit, 0)

  const upper = active.meta.refPrice
  const lower = Math.min(...grids.filter((g) => g.shares > 0).map((g) => g.buyPrice), upper)

  const brokerText = useMemo(() => {
    const meta = active.meta
    const fmt = (g: GridLevel) => `${g.buyPrice.toFixed(3)} 买 ${g.shares} 份 → ${g.sellPrice.toFixed(3)} 卖 ${g.shares} 份`
    return [
      `# ${meta.code} ${meta.shortName} · ${net === 'small' ? '小网（等比）' : '大网（等差）'}`,
      `基准价：${meta.refPrice.toFixed(3)}`,
      `区间：${lower.toFixed(3)} ~ ${upper.toFixed(3)}（${(((lower - upper) / upper) * 100).toFixed(1)}%）`,
      `网格步长：${pct(net === 'small' ? active.smallStep : active.largeStep, 2)} · ${grids.length} 格`,
      `首格份数：${grids[0]?.shares ?? 0} 份（100 的整数倍，价格越低份数自动上调）`,
      `触发方式：价格跌破买入价时限价买入；价格上穿卖出价时限价卖出`,
      `拐点建议：开启「回落拐点」确认（自高点回落 0.3% 触发），避免单边行情机械连续加仓`,
      '',
      ...grids.map((g, i) => `#${i + 1} ${fmt(g)}`),
    ].join('\n')
  }, [active, net, grids, lower, upper])

  const exportCsv = () => {
    const rows: string[][] = [
      ['网格序号', '类型', '买入触发价', '卖出触发价', '委托份数', '预计买入金额', '买入手续费', '单格预估净利', '净收益率', '状态'],
      ...grids.map((g, i) => [
        String(g.index),
        net === 'small' ? '小网(等比)' : '大网(等差)',
        g.buyPrice.toFixed(3),
        g.sellPrice.toFixed(3),
        String(g.shares),
        g.buyAmount.toFixed(2),
        g.buyFee.toFixed(2),
        g.netProfit.toFixed(2),
        (g.netReturn * 100).toFixed(2) + '%',
        levelStatus(g, i) === 'bought' ? '已买入待卖出' : levelStatus(g, i) === 'nofund' ? '资金不足' : '待触发',
      ]),
    ]
    downloadCsv(`${active.code}-${net === 'small' ? 'small' : 'large'}-grid.csv`, rows)
    toast.show('已导出 CSV')
  }

  return (
    <div className="space-y-4">
      {toast.node}

      {/* 标的切换 */}
      <div className="flex flex-wrap items-center gap-2">
        {portfolio.etfs.map((e) => {
          const on = e.code === active.code
          return (
            <button
              key={e.code}
              onClick={() => setUi({ activeCode: e.code })}
              className="flex items-center gap-2 px-2.5 h-[34px] rounded-[8px] transition-colors"
              style={{
                background: on ? 'var(--card)' : 'transparent',
                border: `1px solid ${on ? 'var(--border)' : 'transparent'}`,
                boxShadow: on ? '0 1px 2px rgba(15,23,42,0.06)' : 'none',
              }}
            >
              <span className="mono text-[11.5px] font-semibold">{e.code}</span>
              <span className="text-[11.5px]" style={{ color: on ? 'var(--text)' : 'var(--muted)' }}>
                {e.meta.shortName}
              </span>
              <span
                className="chip"
                style={{
                  background: 'var(--hover)',
                  color:
                    e.meta.percentile < 20 ? 'var(--base)' : e.meta.percentile > 70 ? 'var(--warn)' : 'var(--muted)',
                }}
              >
                {e.meta.percentile.toFixed(0)}%
              </span>
            </button>
          )
        })}
      </div>

      {/* 汇总条 */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
        {[
          { l: '基准价', v: active.meta.refPrice.toFixed(3), c: 'var(--text)' },
          { l: '网格区间', v: `${lower.toFixed(3)} ~ ${upper.toFixed(3)}`, c: 'var(--text)' },
          { l: '委托总份数', v: `${totalShares.toLocaleString()} 份`, c: 'var(--base)' },
          { l: '满铺占用', v: `¥${money(totalAmount, 0)}`, c: 'var(--text)' },
          { l: '满铺预估净利', v: `¥${money(totalProfit, 0)}`, c: 'var(--up)' },
        ].map((x) => (
          <div key={x.l} className="card px-3 py-2">
            <div className="text-[10px] muted">{x.l}</div>
            <div className="text-[14px] font-semibold num" style={{ color: x.c }}>
              {x.v}
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_340px] gap-4 items-start">
        {/* 表格区 */}
        <Card pad={false}>
          <div className="px-3.5 pt-3.5 pb-2.5 flex items-center justify-between gap-3 flex-wrap">
            <div>
              <div className="section-title flex items-center gap-2">
                <Rows3 size={14} className="muted" />
                {net === 'small' ? '小网触发清单（等比）' : '大网触发清单（等差）'}
              </div>
              <div className="text-[10.5px] muted mt-0.5">
                {net === 'small'
                  ? `P[i] = 基准价 × (1 − ${pct(active.smallStep, 2)})^i，卖出价 = P[i] ÷ (1 − 步长)`
                  : `diff = 基准价 × ${pct(active.largeStep, 2)}，P[i] = 基准价 − i × diff，卖出 = P[i] + diff`}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <Segmented
                value={net}
                options={[
                  { value: 'small', label: `小网 ${active.smallCount}格`, color: 'var(--small)' },
                  { value: 'large', label: `大网 ${active.largeCount}格`, color: 'var(--large)' },
                ]}
                onChange={setNet}
              />
              <button className="btn h-7" onClick={exportCsv}>
                <Download size={12} /> CSV
              </button>
            </div>
          </div>

          <div style={{ maxHeight: 520, overflow: 'auto' }}>
            <table className="grid-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>买入触发价</th>
                  <th>卖出触发价</th>
                  <th>委托份数</th>
                  <th>预计金额</th>
                  <th>手续费(买+卖)</th>
                  <th>单格净利</th>
                  <th>净收益率</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {grids.map((g, i) => {
                  const st = levelStatus(g, i)
                  return (
                    <tr key={g.id}>
                      <td>
                        <span
                          className="chip"
                          style={{
                            background: net === 'small' ? 'var(--small-bg)' : 'var(--large-bg)',
                            color: net === 'small' ? 'var(--small)' : 'var(--large)',
                          }}
                        >
                          {g.index}
                        </span>
                      </td>
                      <td className="num font-semibold">{g.buyPrice.toFixed(3)}</td>
                      <td className="num">{g.sellPrice.toFixed(3)}</td>
                      <td className="num">{g.shares.toLocaleString()}</td>
                      <td className="num">¥{money(g.buyAmount, 0)}</td>
                      <td className="num muted">
                        {(g.buyFee + g.sellFee).toFixed(2)}
                      </td>
                      <td className="num" style={{ color: g.netProfit >= 0 ? 'var(--up)' : 'var(--down)' }}>
                        {g.netProfit >= 0 ? '+' : ''}
                        {g.netProfit.toFixed(2)}
                      </td>
                      <td className="num">{pct(g.netReturn, 2)}</td>
                      <td>
                        {st === 'bought' ? (
                          <Badge color="var(--base)" bg="var(--base-bg)">
                            已买入待卖出
                          </Badge>
                        ) : st === 'nofund' ? (
                          <Badge color="var(--warn)" bg="var(--large-bg)">
                            资金不足
                          </Badge>
                        ) : (
                          <Badge color="var(--muted)">待触发</Badge>
                        )}
                      </td>
                    </tr>
                  )
                })}
                {!grids.length && (
                  <tr>
                    <td colSpan={9} className="text-center muted py-6">
                      无网格档位
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div
            className="px-3.5 py-2.5 text-[10.5px] muted flex flex-wrap gap-x-4 gap-y-1"
            style={{ borderTop: '1px solid var(--border)' }}
          >
            <span>全部委托份数为 100 的整数倍（A股 1 手 = 100 份）</span>
            <span>单格净利已扣买卖双边手续费 · {strategy.fee.minFiveExempt ? '免5' : '不免5'}</span>
            <span className="num">
              已买入批次 {boughtN} · 剩余持仓 {openShares[active.code] ?? 0} 份
            </span>
          </div>
        </Card>

        {/* 条件单助手 */}
        <div className="space-y-3">
          <Card>
            <SectionHeader
              title="券商条件单参数助手"
              sub="直接抄进券商 App 的「价格条件单」，两套网格对应两个独立条件单"
              icon={<Terminal size={14} />}
              right={
                <button
                  className="btn h-6 px-2"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(brokerText)
                      toast.show('参数已复制到剪贴板')
                    } catch {
                      toast.show('复制失败，请手动选择文本')
                    }
                  }}
                >
                  <Copy size={11} /> 复制
                </button>
              }
            />
            <pre
              className="text-[10.5px] leading-[1.7] mono whitespace-pre-wrap rounded-[7px] p-2.5"
              style={{ background: 'var(--bg)', border: '1px solid var(--border)', maxHeight: 330, overflow: 'auto' }}
            >
              {brokerText}
            </pre>
          </Card>

          <Card>
            <SectionHeader title="两套网格的边界" sub="同一标的、两个独立条件单，互不干扰" icon={<Layers size={14} />} />
            <div className="space-y-2">
              <BoundaryRow
                color="var(--small)"
                name="小网 · 等比"
                range={`${(active.smallGrids.filter((g) => g.shares > 0).at(-1)?.buyPrice ?? 0).toFixed(3)} ~ ${upper.toFixed(3)}`}
                used={`¥${money(active.smallCapitalUsed, 0)} / 预算 ¥${money(active.smallBudget, 0)}`}
                depth={`-${((1 - (active.smallGrids.filter((g) => g.shares > 0).at(-1)?.buyPrice ?? upper) / upper) * 100).toFixed(1)}%`}
              />
              <BoundaryRow
                color="var(--large)"
                name="大网 · 等差"
                range={`${(active.largeGrids.filter((g) => g.shares > 0).at(-1)?.buyPrice ?? 0).toFixed(3)} ~ ${upper.toFixed(3)}`}
                used={`¥${money(active.largeCapitalUsed, 0)} / 预算 ¥${money(active.largeBudget, 0)}`}
                depth={`-${((1 - (active.largeGrids.filter((g) => g.shares > 0).at(-1)?.buyPrice ?? upper) / upper) * 100).toFixed(1)}%`}
              />
            </div>
            <div className="mt-2.5 pt-2.5 space-y-1.5" style={{ borderTop: '1px solid var(--border)' }}>
              {[
                '先挂大网（等差）底部档位，再挂小网，避免小网吃掉大网该用的深跌弹药',
                '卖出条件单单独挂：成交价 = 买入价 × (1 + 步长) 附近，触发后本金+利润回流共用池',
                '抽水上限已写入策略，超过上限后不再新增买入档位',
              ].map((t, i) => (
                <div key={i} className="text-[10.5px] muted flex gap-1.5">
                  {i === 2 ? (
                    <AlertCircle size={11} className="shrink-0 mt-[1px]" />
                  ) : (
                    <CheckCircle2 size={11} className="shrink-0 mt-[1px]" style={{ color: 'var(--cash)' }} />
                  )}
                  <span>{t}</span>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <SectionHeader title="抽水上限" sub="防止单一标的连续暴跌抽干共用池" icon={<Layers size={14} />} />
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0.1}
                max={1}
                step={0.05}
                value={plan.maxPoolShare}
                onChange={(e) => updatePlan(plan.code, { maxPoolShare: Number(e.target.value) })}
              />
              <span className="text-[12px] font-semibold num w-10 text-right">{pct(plan.maxPoolShare, 0)}</span>
            </div>
            <div className="text-[10.5px] muted mt-1">
              当前 {active.code} 最多可占用{strategy.capitalMode === 'shared' ? '共用池' : '自有池'}的{' '}
            {pct(plan.maxPoolShare, 0)}：¥{money(plan.maxPoolShare * capBase, 0)}（池基数 ¥{money(capBase, 0)}）
            </div>
          </Card>
        </div>
      </div>
    </div>
  )
}

function BoundaryRow({
  color,
  name,
  range,
  used,
  depth,
}: {
  color: string
  name: string
  range: string
  used: string
  depth: string
}) {
  return (
    <div className="px-2 py-1.5 rounded-[6px]" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
      <div className="flex items-center justify-between">
        <span className="text-[11.5px] font-semibold flex items-center gap-1.5" style={{ color }}>
          <i className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: color }} />
          {name}
        </span>
        <span className="text-[11px] num">{range}</span>
      </div>
      <div className="flex items-center justify-between mt-0.5">
        <span className="text-[10px] muted num">{used}</span>
        <span className="text-[10px] num" style={{ color: 'var(--danger)' }}>
          抗跌 {depth}
        </span>
      </div>
    </div>
  )
}
