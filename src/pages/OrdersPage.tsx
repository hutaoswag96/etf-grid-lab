import { useMemo, useState } from 'react'
import {
  AlertCircle,
  ArrowDownToLine,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Layers,
  Rows3,
  Target,
  Terminal,
} from 'lucide-react'
import { useStore } from '../store'
import type { GridLevel } from '../types'
import { ActionChip, Card, SectionHeader, Segmented, useToast, Badge } from '../components/ui'
import { money, pct, round2, roundTick, calcFee } from '../lib/fee'
import { OrderTicketCard, buildTicket } from '../components/OrderTicket'
import { openPositionShares } from '../lib/trade'

function downloadCsv(filename: string, rows: string[][]) {
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

const num = (v: number) => v.toLocaleString('zh-CN')
const distText = (p: number, last: number) => {
  if (!(last > 0) || !(p > 0)) return undefined
  const d = (p / last - 1) * 100
  return `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)}%`
}

export default function OrdersPage() {
  const { strategy, livePortfolio: portfolio, matched, ui, updatePlan, pool, addTrade } = useStore()
  const toast = useToast()
  const [net, setNet] = useState<'small' | 'large'>('small')
  const [showTable, setShowTable] = useState(true)

  const active = portfolio.etfs.find((e) => e.code === ui.activeCode) || portfolio.etfs[0]
  const plan = strategy.plans.find((p) => p.code === active?.code)
  const openShares = useMemo(() => openPositionShares(matched), [matched])

  /* 已买入档位：按 (code,net) 未平仓批次数，自上而下标记前 N 格为「已买入待卖出」 */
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

  const meta = active.meta
  // 小网 / 大网各自独立的最新基准价（现价只用于市值与底仓折算；初始基准永不变）
  const smallBase = active.smallLatestBasePrice
  const largeBase = active.largeLatestBasePrice
  const curPrice = meta.refPrice
  const capBase = strategy.capitalMode === 'shared' ? pool.poolTotal : active.cashAmount
  const grids = net === 'small' ? active.smallGrids : active.largeGrids
  const upGrids = net === 'small' ? active.smallUpGrids : active.largeUpGrids
  const boughtN = openLotCount[`${active.code}::${net}`] || 0

  const levelStatus = (lv: GridLevel, idx: number) =>
    lv.dir === 'up' ? 'pending' : idx < boughtN ? 'bought' : lv.shares === 0 ? 'nofund' : 'pending'

  const totalShares = grids.reduce((s, l) => s + l.shares, 0)
  const totalAmount = grids.reduce((s, l) => s + l.buyAmount + l.buyFee, 0)
  const totalProfit = grids.reduce((s, l) => s + l.netProfit, 0)
  const bothUsed = active.smallCapitalUsed + active.largeCapitalUsed

  /** 区间：下限 = 最深买入档；上限 = 最高卖出档，且至少预留上延 +25%（底仓不多时也不至于只铺到现价） */
  const lowerOf = (list: GridLevel[], base: number) => {
    const filled = list.filter((g) => g.shares > 0)
    return filled.length ? Math.min(...filled.map((g) => g.buyPrice)) : base
  }
  const UP_TARGET = 0.25
  const upperOf = (up: GridLevel[], base: number) => {
    const ups = up.filter((g) => g.shares > 0)
    const fromGrids = ups.length ? Math.max(...ups.map((g) => g.sellPrice)) : 0
    return Math.max(roundTick(base * (1 + UP_TARGET)), fromGrids)
  }

  const smallLower = lowerOf(active.smallGrids, smallBase)
  const smallUpper = upperOf(active.smallUpGrids, smallBase)
  const largeLower = lowerOf(active.largeGrids, largeBase)
  const largeUpper = upperOf(active.largeUpGrids, largeBase)

  /* ------------------------------ 底仓 ------------------------------ */
  const held = openShares[active.code] ?? 0
  const needShares = Math.max(0, active.baseShares - held)

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.show(`${label}已复制到剪贴板`)
    } catch {
      toast.show('复制失败，请手动选择文本')
    }
  }

  const exportCsv = () => {
    const rows: string[][] = [
      ['方向', '网格序号', '买入触发价', '卖出触发价', '委托份数', '预计买入金额', '手续费(买+卖)', '单格预估净利', '净收益率', '状态'],
      ...grids.map((g, i) => [
        '低吸',
        String(g.index),
        g.buyPrice.toFixed(3),
        g.sellPrice.toFixed(3),
        String(g.shares),
        g.buyAmount.toFixed(2),
        (g.buyFee + g.sellFee).toFixed(2),
        g.netProfit.toFixed(2),
        (g.netReturn * 100).toFixed(2) + '%',
        levelStatus(g, i) === 'bought' ? '已买入待卖出' : levelStatus(g, i) === 'nofund' ? '资金不足' : '待触发',
      ]),
      ...upGrids.map((g) => [
        '高抛',
        String(g.index),
        g.buyPrice.toFixed(3),
        g.sellPrice.toFixed(3),
        String(g.shares),
        g.buyAmount.toFixed(2),
        (g.buyFee + g.sellFee).toFixed(2),
        g.netProfit.toFixed(2),
        (g.netReturn * 100).toFixed(2) + '%',
        '待触发（先卖后买回）',
      ]),
    ]
    downloadCsv(`${active.code}-${net === 'small' ? 'small' : 'large'}-grid.csv`, rows)
    toast.show('已导出 CSV')
  }

  const smallT = buildTicket(active, 'small')
  const largeT = buildTicket(active, 'large')

  return (
    <div className="space-y-4">
      {toast.node}

      {/* ---------------- 第 0 步：建底仓 ---------------- */}
      <div
        className="rounded-[10px] p-3.5 relative overflow-hidden"
        style={{ background: 'var(--base-bg)', border: '1px solid rgba(37,99,235,0.35)' }}
      >
        <div className="flex items-start gap-3">
          <div
            className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 text-[13px] font-bold num"
            style={{ background: 'var(--base)', color: '#fff' }}
          >
            0
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="section-title" style={{ color: 'var(--base)' }}>
                第 0 步：先建底仓
              </span>
              <Badge color="var(--base)" bg="rgba(37,99,235,0.12)">
                只在开盘做一次
              </Badge>
              <span className="text-[10.5px] muted">
                底仓不参与网格循环，是向上卖出档的货源；网格条件单只管下面的低吸高抛
              </span>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mt-2.5">
              {[
                { l: '建议底仓比例', v: pct(active.basePct, 1), s: `分位 ${meta.percentile.toFixed(1)}% 自动推导` },
                { l: '底仓金额', v: `¥${money(active.baseAmount, 0)}`, s: `该标的配额 ¥${money(active.budget, 0)}` },
                {
                  l: '底仓份数',
                  v: `${num(active.baseShares)} 份`,
                  s: `现价 ${curPrice.toFixed(3)} · 100 股整数倍`,
                },
                {
                  l: held > 0 ? '当前已持有 / 需补足' : '当前已持有',
                  v: `${num(held)} 份`,
                  s: held > 0 ? (needShares > 0 ? `还需补 ${num(needShares)} 份` : '已满足底仓要求') : '尚未记入持仓',
                },
              ].map((x) => (
                <div
                  key={x.l}
                  className="px-2.5 py-2 rounded-[7px]"
                  style={{ background: 'var(--card)', border: '1px solid var(--border)' }}
                >
                  <div className="text-[10px] muted">{x.l}</div>
                  <div className="text-[14px] font-semibold num mt-0.5" style={{ color: 'var(--base)' }}>
                    {x.v}
                  </div>
                  <div className="text-[9.5px] muted mt-0.5">{x.s}</div>
                </div>
              ))}
            </div>

            <div className="mt-2.5 flex items-start gap-2 flex-wrap">
              <div className="text-[11px] leading-[1.7] min-w-0 flex-1" style={{ color: 'var(--text)' }}>
                开盘先按<b>限价/市价买入 {num(active.baseShares)} 份</b>（约 ¥{money(active.baseAmount, 0)}）。
                若已持有该 ETF，只需补足或确认当前持仓 ≥ {num(active.baseShares)} 份即可；
                多出来的份数正好给上面的卖出档当货源。
              </div>
              <button
                className="btn h-7 shrink-0"
                title="按现价把底仓买入记进实盘流水（只在你点击时写入）"
                onClick={() => {
                  const sh = needShares > 0 ? needShares : 0
                  if (sh <= 0) {
                    toast.show('当前已记入的持仓已满足底仓要求，无需再记')
                    return
                  }
                  addTrade({
                    code: active.code,
                    net: 'base',
                    side: 'buy',
                    price: curPrice,
                    shares: sh,
                    fee: calcFee(round2(curPrice * sh), strategy.fee),
                    time: new Date().toISOString(),
                    note: '建底仓（手工录入，按现价）',
                  })
                  toast.show(`已记一笔底仓买入：${num(sh)} 份 @ ${curPrice.toFixed(3)}`)
                }}
              >
                <ArrowDownToLine size={12} /> 记底仓买入
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ===== 一眼看懂：现在在哪买、在哪卖 ===== */}
      <Card>
        <div className="px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
            <div className="section-title flex items-center gap-2">
              <Target size={14} style={{ color: 'var(--base)' }} />
              一眼看清买卖点：{active.code} {meta.shortName}
              <span className="text-[10.5px] muted font-normal num">现价 {curPrice.toFixed(3)}</span>
            </div>
            <span className="text-[10.5px] muted">
              <b style={{ color: 'var(--buy)' }}>买</b> = 挂买单等跌到 · <b style={{ color: 'var(--sell)' }}>卖</b> = 挂卖单等涨到
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {(
              [
                { key: 'small' as const, label: '小网（等比）', color: 'var(--small)', bg: 'var(--small-bg)', buy: active.smallNextBuy, sell: active.smallNextSell, shares: active.smallShares, range: `${smallLower.toFixed(3)} ~ ${smallUpper.toFixed(3)}` },
                { key: 'large' as const, label: '大网（等差）', color: 'var(--large)', bg: 'var(--large-bg)', buy: active.largeNextBuy, sell: active.largeNextSell, shares: active.largeShares, range: `${largeLower.toFixed(3)} ~ ${largeUpper.toFixed(3)}` },
              ]
            ).map((n) => {
              const buyHit = curPrice > 0 && curPrice <= n.buy + 0.0005
              const sellHit = curPrice > 0 && Math.abs(curPrice - n.sell) <= 0.0005
              return (
                <div
                  key={n.key}
                  className="rounded-[8px] px-2.5 py-2"
                  style={{ background: n.bg, border: `1px solid ${n.color}55` }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-semibold" style={{ color: n.color }}>
                      {n.label}
                    </span>
                    <span className="text-[10px] muted num">
                      每笔 {num(n.shares)} 份 · 区间 {n.range}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                    <ActionChip
                      side="buy"
                      price={n.buy}
                      sub={buyHit ? '买点已到' : `等跌 ${distText(n.buy, curPrice) ?? ''}`}
                    />
                    <span className="muted text-[11px]">→</span>
                    <ActionChip
                      side="sell"
                      price={n.sell}
                      sub={
                        sellHit
                          ? '卖点已到'
                          : curPrice > n.sell
                            ? '现价已在其上方'
                            : `等涨 ${distText(n.sell, curPrice) ?? ''}`
                      }
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </Card>

      {/* 汇总条 */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
        {[
          { l: '小网最新基准 / 大网最新基准', v: `${smallBase.toFixed(3)} / ${largeBase.toFixed(3)}（初始 ${active.initialBasePrice.toFixed(3)}）`, c: 'var(--text)' },
          { l: '小网区间', v: `${smallLower.toFixed(3)} ~ ${smallUpper.toFixed(3)}`, c: 'var(--small)' },
          { l: '大网区间', v: `${largeLower.toFixed(3)} ~ ${largeUpper.toFixed(3)}`, c: 'var(--large)' },
          { l: '满铺占用（两网）', v: `¥${money(bothUsed, 0)}`, c: 'var(--text)' },
          { l: '每笔固定份数', v: `小 ${num(active.smallShares)} / 大 ${num(active.largeShares)}`, c: 'var(--base)' },
        ].map((x) => (
          <div key={x.l} className="card px-3 py-2">
            <div className="text-[10px] muted">{x.l}</div>
            <div className="text-[13.5px] font-semibold num" style={{ color: x.c }}>
              {x.v}
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_330px] gap-4 items-start">
        {/* ---------------- 两张条件单 ---------------- */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <div className="section-title flex items-center gap-2">
                <Terminal size={14} className="muted" />
                券商条件单：只设 2 张单
              </div>
              <div className="text-[10.5px] muted mt-0.5">
                券商网格单只能设「固定每笔份数」，所以下面每张网的所有档位共用同一个份数；照着 6 个空逐项填即可
              </div>
            </div>
            <button
              className="btn h-7"
              onClick={() => copy(`# 小网\n${smallT.text}\n\n# 大网\n${largeT.text}`, '两张条件单参数')}
            >
              <Copy size={11} /> 复制两张
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <OrderTicketCard comp={active} net="small" onCopy={copy} />
            <OrderTicketCard comp={active} net="large" onCopy={copy} />
          </div>

          <Card>
            <div className="flex items-start gap-2">
              <CheckCircle2 size={13} className="shrink-0 mt-[2px]" style={{ color: 'var(--cash)' }} />
              <div className="text-[10.5px] leading-[1.75]" style={{ color: 'var(--muted)' }}>
                <b style={{ color: 'var(--text)' }}>正确的下单顺序：</b>
                ① 开盘买入底仓 {num(active.baseShares)} 份 → ② 在券商 App 建「大网」条件单（等差，每笔{' '}
                {num(active.largeShares)} 份）→ ③ 再建「小网」条件单（等比，每笔 {num(active.smallShares)} 份）→
                ④ 成交后到「实盘记录本」记一笔（默认自动识别），持仓与池子占用会自动联动重算。
                <span style={{ color: 'var(--muted)' }}>（条件单只在券商端执行，本工具不会替你下单，也不会自动生成成交记录。）</span>
              </div>
            </div>
          </Card>
        </div>

        {/* ---------------- 右栏 ---------------- */}
        <div className="space-y-3">
          <Card>
            <SectionHeader title="两套网格的边界" sub="同一标的、两个独立条件单，互不干扰" icon={<Layers size={14} />} />
            <div className="space-y-2">
              <BoundaryRow
                color="var(--small)"
                name="小网 · 等比"
                range={`${smallLower.toFixed(3)} ~ ${smallUpper.toFixed(3)}`}
                used={`¥${money(active.smallCapitalUsed, 0)} / 预算 ¥${money(active.smallBudget, 0)}`}
                depth={`-${((1 - smallLower / smallBase) * 100).toFixed(1)}%`}
                up={`+${(((smallUpper - smallBase) / smallBase) * 100).toFixed(1)}%`}
              />
              <BoundaryRow
                color="var(--large)"
                name="大网 · 等差"
                range={`${largeLower.toFixed(3)} ~ ${largeUpper.toFixed(3)}`}
                used={`¥${money(active.largeCapitalUsed, 0)} / 预算 ¥${money(active.largeBudget, 0)}`}
                depth={`-${((1 - largeLower / largeBase) * 100).toFixed(1)}%`}
                up={`+${(((largeUpper - largeBase) / largeBase) * 100).toFixed(1)}%`}
              />
            </div>
            <div className="mt-2.5 pt-2.5 space-y-1.5" style={{ borderTop: '1px solid var(--border)' }}>
              {[
                '向上卖出档的货源就是底仓，卖掉后回落到下一档再买回，现金回流共用池',
                '小网吃日常波段，大网接深跌；两网份数不同是正常的，各管各的',
                '最小底仓保留份数就是牛市里的「防卖光线」',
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

          <Card>
            <SectionHeader title="为什么份数固定" sub="券商的限制，不是策略退步" icon={<Target size={14} />} />
            <div className="text-[10.5px] muted leading-[1.75]">
              券商网格条件单只接受<b>固定每笔份数</b>，没法让每格份数随价格变化（老版本的 600 → 700 → 800 在券商 App
              里根本填不进去）。所以这里按「预算 ÷ 所有买入价之和」算出一个统一份数，
              满铺占用仍然落在预算内，只是每格金额略有差异。
            </div>
          </Card>
        </div>
      </div>

      {/* ---------------- 模拟点位参考（折叠） ---------------- */}
      <Card pad={false}>
        <button
          className="w-full px-3.5 py-3 flex items-center justify-between gap-3 text-left"
          onClick={() => setShowTable((v) => !v)}
        >
          <div className="flex items-center gap-2">
            {showTable ? <ChevronDown size={14} className="muted" /> : <ChevronRight size={14} className="muted" />}
            <Rows3 size={14} className="muted" />
            <span className="section-title">模拟点位参考（用来估极限占用，不用于逐笔下单）</span>
            <Badge color="var(--muted)">
              小网 {active.smallCount} 格 · 大网 {active.largeCount} 格
            </Badge>
          </div>
          <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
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
        </button>

        {showTable && (
          <>
            <div className="px-3.5 pb-2 text-[10.5px] muted">
              {net === 'small'
                ? `等比：P[i] = ${smallBase.toFixed(3)} × (1 − ${pct(active.smallStep, 2)})^i，卖出价 = P[i] ÷ (1 − 步长)`
                : `等差：每格 ${roundTick(largeBase * active.largeStep).toFixed(3)} 元，P[i] = ${largeBase.toFixed(3)} − i × 价差，卖出 = P[i] + 价差`}
              {' · '}全档统一 {num(net === 'small' ? active.smallShares : active.largeShares)} 份
            </div>
            <div style={{ maxHeight: 520, overflow: 'auto' }}>
              <table className="grid-table">
                <thead>
                  <tr>
                    <th>方向</th>
                    <th>#</th>
                    <th style={{ color: 'var(--buy)' }}>① 买入价（挂买单）</th>
                    <th style={{ color: 'var(--sell)' }}>② 卖出价（挂卖单）</th>
                    <th>委托份数</th>
                    <th>预计金额</th>
                    <th>手续费(买+卖)</th>
                    <th>单格净利</th>
                    <th>净收益率</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {[...upGrids].reverse().map((g) => (
                    <tr key={g.id}>
                      <td>
                        <Badge color="var(--down)" bg="var(--down-bg)">
                          高抛
                        </Badge>
                      </td>
                      <td>
                        <span className="chip" style={{ background: 'var(--down-bg)', color: 'var(--down)' }}>
                          {g.index}
                        </span>
                      </td>
                      <td className="num" style={{ color: 'var(--buy)' }}>
                        {g.buyPrice.toFixed(3)}
                      </td>
                      <td className="num" style={{ color: 'var(--sell)', fontWeight: 700 }}>
                        {g.sellPrice.toFixed(3)}
                      </td>
                      <td className="num">{num(g.shares)}</td>
                      <td className="num">¥{money(g.buyAmount, 0)}</td>
                      <td className="num muted">{(g.buyFee + g.sellFee).toFixed(2)}</td>
                      <td className="num" style={{ color: 'var(--up)' }}>
                        +{g.netProfit.toFixed(2)}
                      </td>
                      <td className="num">{pct(g.netReturn, 2)}</td>
                      <td className="text-[10px] num leading-tight">
                        <span style={{ color: 'var(--sell)' }}>涨到 {g.sellPrice.toFixed(3)} 卖</span>
                        <br />
                        <span className="muted">回落到 </span>
                        <span style={{ color: 'var(--buy)' }}>{g.buyPrice.toFixed(3)} 买回</span>
                      </td>
                    </tr>
                  ))}
                  {grids.map((g, i) => {
                    const st = levelStatus(g, i)
                    return (
                      <tr key={g.id}>
                        <td>
                          <Badge color="var(--up)" bg="var(--up-bg)">
                            低吸
                          </Badge>
                        </td>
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
                        <td className="num font-bold" style={{ color: 'var(--buy)' }}>
                          {g.buyPrice.toFixed(3)}
                        </td>
                        <td className="num font-semibold" style={{ color: 'var(--sell)' }}>
                          {g.sellPrice.toFixed(3)}
                        </td>
                        <td className="num">{num(g.shares)}</td>
                        <td className="num">¥{money(g.buyAmount, 0)}</td>
                        <td className="num muted">{(g.buyFee + g.sellFee).toFixed(2)}</td>
                        <td className="num" style={{ color: g.netProfit >= 0 ? 'var(--up)' : 'var(--down)' }}>
                          {g.netProfit >= 0 ? '+' : ''}
                          {g.netProfit.toFixed(2)}
                        </td>
                        <td className="num">{pct(g.netReturn, 2)}</td>
                        <td className="text-[10px] num leading-tight">
                          {st === 'bought' ? (
                            <>
                              <span style={{ color: 'var(--sell)', fontWeight: 600 }}>已买入 → 涨到 {g.sellPrice.toFixed(3)} 卖</span>
                            </>
                          ) : st === 'nofund' ? (
                            <Badge color="var(--warn)" bg="var(--large-bg)">
                              资金不足
                            </Badge>
                          ) : (
                            <span className="muted">
                              等跌到 <b style={{ color: 'var(--buy)' }}>{g.buyPrice.toFixed(3)}</b> 买
                            </span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                  {!grids.length && (
                    <tr>
                      <td colSpan={10} className="text-center muted py-6">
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
              <span className="num">
                {net === 'small' ? '小网' : '大网'}满铺占用 ¥{money(totalAmount, 0)} · 满铺净利 ¥{money(totalProfit, 0)}
              </span>
            </div>
          </>
        )}
      </Card>
    </div>
  )
}

function BoundaryRow({
  color,
  name,
  range,
  used,
  depth,
  up,
}: {
  color: string
  name: string
  range: string
  used: string
  depth: string
  up: string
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
        <span className="text-[10px] num">
          <span style={{ color: 'var(--danger)' }}>抗跌 {depth}</span>
          <span className="muted"> · </span>
          <span style={{ color: 'var(--up)' }}>上延 {up}</span>
        </span>
      </div>
    </div>
  )
}
