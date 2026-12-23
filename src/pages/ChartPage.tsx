import { useEffect, useMemo, useRef, useState } from 'react'
import type * as echarts from 'echarts'
import { AlertOctagon, AlertTriangle, CandlestickChart, ShieldCheck, TrendingDown, Waves } from 'lucide-react'
import { useStore } from '../store'
import { Card, SectionHeader, Badge } from '../components/ui'
import { Chart } from '../components/Chart'
import { klineOf } from '../lib/demoData'
import { fetchChartBars, type FiveMinBar } from '../lib/marketData'
import { money, pct } from '../lib/fee'
import type { EtfComputation, LedgerTrade } from '../types'

interface RiskItem {
  level: 'warn' | 'danger'
  title: string
  detail: string
}

type Period = 'intraday' | '1m' | '5m' | 'day'
const PERIODS: { value: Period; label: string }[] = [
  { value: 'intraday', label: '分时（今日）' },
  { value: '1m', label: '1m' },
  { value: '5m', label: '5m' },
  { value: 'day', label: '日K（近3年）' },
]

/** 绘图区几何（与 ECharts grid 配置保持一致），用于右侧价格标签的像素级避让 */
const CHART_H = 420
const GRID_TOP = 30
const GRID_BOTTOM = 52
const GRID_RIGHT = 152
const LABEL_GAP = 16
const LABEL_H = 14
const LABEL_W = 62
const NET_LABEL = { base: '底仓', small: '小网', large: '大网' } as const

interface PlotBar {
  time: string
  ts: number
  open: number
  high: number
  low: number
  close: number
  volume: number
  /** 分时实时快照补上的最新点 */
  snapshot?: boolean
}

interface ChartFeed {
  code: string
  period: Period
  bars: PlotBar[]
  source: string
  prevClose?: number
  loading: boolean
  error?: string
}

interface TradePoint {
  value: [number, number]
  symbol: 'triangle'
  symbolRotate: number
  symbolOffset: [number, number]
  itemStyle: { color: string; borderColor: string; borderWidth: number }
  label: { show: true; formatter: string; position: 'top' | 'bottom'; color: string; fontSize: number; fontWeight: number; distance: number }
  __trade: LedgerTrade
  __profit?: number
}

function evalRisks(comp: EtfComputation, price: number, pool: ReturnType<typeof useStore>['pool']): RiskItem[] {
  const out: RiskItem[] = []
  if (!comp || !(price > 0)) return out
  const evalNet = (net: 'small' | 'large') => {
    const grids = (net === 'small' ? comp.smallGrids : comp.largeGrids).filter((g) => g.shares > 0)
    if (!grids.length) return
    const lowest = Math.min(...grids.map((g) => g.buyPrice))
    const step = net === 'small' ? comp.smallStep : comp.largeStep
    const label = net === 'small' ? '小网' : '大网'
    const base = net === 'small' ? comp.smallLatestBasePrice : comp.largeLatestBasePrice
    if (price < lowest) {
      out.push({
        level: 'danger',
        title: `${comp.code} 已跌破${label}下限 ${lowest.toFixed(3)}`,
        detail: `现价 ${price.toFixed(3)} 已低于${label}最深档位，网格破网；需人工决定是否下移基准价、补弹药或暂停该网。`,
      })
    } else if ((price - lowest) / (base * step) < 1) {
      out.push({
        level: 'danger',
        title: `${comp.code} 逼近${label}下限，不足 1 格`,
        detail: `现价 ${price.toFixed(3)}，距${label}最后一格 ${lowest.toFixed(3)} 仅 ${(((price - lowest) / price) * 100).toFixed(2)}%，再跌一格即破网。`,
      })
    } else if ((price - lowest) / (base * step) < 2) {
      out.push({
        level: 'warn',
        title: `${comp.code} 距${label}下限不足 2 格`,
        detail: `现价 ${price.toFixed(3)}，最后一格 ${lowest.toFixed(3)}，剩余缓冲 ${(((price - lowest) / base) * 100).toFixed(2)}%。`,
      })
    }
  }
  evalNet('small')
  evalNet('large')

  const s = pool.byCode[comp.code]
  if (s && s.cap > 0 && s.usage >= 0.9) {
    out.push({
      level: s.usage >= 1 ? 'danger' : 'warn',
      title: `${comp.code} 占用共用池 ${(s.usage * 100).toFixed(0)}%（上限 ${(s.cap / 10000).toFixed(2)}万）`,
      detail: '接近或触及单标的抽水上限，继续下跌将无法加仓，建议停止加档或调整上限。',
    })
  }
  return out
}

function dailyToPlot(code: string): PlotBar[] {
  return klineOf(code).map((b) => ({
    time: b.date,
    ts: Date.parse(`${b.date}T00:00:00+08:00`),
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: 0,
  }))
}

export default function ChartPage() {
  const { livePortfolio: portfolio, ui, setUi, pal, matched, pool, autoSync, quoteAt } = useStore()
  const [showSmall, setShowSmall] = useState(true)
  const [showLarge, setShowLarge] = useState(true)
  const [feed, setFeed] = useState<ChartFeed>({ code: '', period: 'intraday', bars: [], source: '', loading: false })
  const [hoveredLevel, setHoveredLevel] = useState<number | null>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)
  const hoveredRef = useRef<number | null>(null)

  const active = portfolio.etfs.find((e) => e.code === ui.activeCode) || portfolio.etfs[0]
  const meta = active?.meta
  const period: Period = ui.chartPeriod || 'intraday'
  const isAll = !ui.activeCode
  const liveQuote = active ? autoSync.codes[active.code]?.quote : undefined
  const last = meta?.refPrice && meta.refPrice > 0 ? meta.refPrice : 0

  /* ---------------- 多周期数据：只拉当前选中这一只 ETF ---------------- */
  useEffect(() => {
    if (!meta) return
    let cancelled = false
    const code = meta.code
    if (period === 'day') {
      setFeed({ code, period, bars: dailyToPlot(code), source: '真实日K · 近 3 年', loading: false })
      return
    }
    setFeed((f) => ({ ...f, code, period, loading: true, error: undefined }))
    fetchChartBars(code, period)
      .then((r) => {
        if (cancelled) return
        setFeed({
          code,
          period,
          bars: r.bars.map((b: FiveMinBar) => ({ ...b, snapshot: false })),
          source: r.source,
          prevClose: r.prevClose,
          loading: false,
        })
      })
      .catch((e) => {
        if (cancelled) return
        setFeed((f) => ({ ...f, loading: false, error: e?.message ?? '行情获取失败' }))
      })
    return () => {
      cancelled = true
    }
  }, [meta?.code, period])

  // 分时线叠加实时快照最新价（通道 A 每 30 秒刷新），让分时线在盘中继续生长
  const plotBars = useMemo(() => {
    if (feed.period !== 'intraday' || !feed.bars.length || !liveQuote || !quoteAt) return feed.bars
    const lastBar = feed.bars[feed.bars.length - 1]
    if (liveQuote.at <= lastBar.ts) return feed.bars
    const minuteTs = Math.floor(liveQuote.at / 60000) * 60000
    const cst = new Date(minuteTs + 8 * 3600 * 1000)
    const hhmm = `${String(cst.getUTCHours()).padStart(2, '0')}:${String(cst.getUTCMinutes()).padStart(2, '0')}`
    const d = new Date(liveQuote.at + 8 * 3600 * 1000)
    const date = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
    return [
      ...feed.bars,
      {
        time: `${date} ${hhmm}`,
        ts: liveQuote.at,
        open: liveQuote.price,
        high: liveQuote.price,
        low: liveQuote.price,
        close: liveQuote.price,
        volume: 0,
        snapshot: true,
      },
    ]
  }, [feed, liveQuote, quoteAt])

  /* ---------------- 破网预警（全部视图汇总所有标的） ---------------- */
  const riskSummary = useMemo(() => {
    if (!isAll) {
      return { risks: evalRisks(active, last, pool), total: 1, allText: '' }
    }
    const all = portfolio.etfs
    const risks = all.flatMap((c) => {
      const q = autoSync.codes[c.code]?.quote
      const px = q?.price && q.price > 0 ? q.price : c.meta.refPrice
      return evalRisks(c, px, pool)
    })
    return {
      risks,
      total: all.length,
      allText: risks.length ? `共 ${all.length} 只标的 · ${risks.length} 项需关注` : `共 ${all.length} 只正常 · 无临近破网`,
    }
  }, [isAll, active, last, portfolio.etfs, autoSync.codes, pool])

  const danger = riskSummary.risks.filter((r) => r.level === 'danger')
  const warn = riskSummary.risks.filter((r) => r.level === 'warn')

  const gridLinesSmall = useMemo(
    () =>
      showSmall && active
        ? active.smallGrids.filter((g) => g.shares > 0).map((g) => g.buyPrice)
        : [],
    [active, showSmall],
  )
  const gridLinesLarge = useMemo(
    () =>
      showLarge && active
        ? active.largeGrids.filter((g) => g.shares > 0).map((g) => g.buyPrice)
        : [],
    [active, showLarge],
  )

  /* ---------------- 真实买卖点 → 对应时间点 + 真实成交价 ---------------- */
  const myTrades = useMemo(() => (meta ? matched.ledgerTrades.filter((t) => t.code === meta.code) : []), [meta, matched.ledgerTrades])

  const profitByTradeId = useMemo(() => {
    const map = new Map<string, number>()
    for (const m of [...matched.matches, ...matched.baseSwingMatches]) {
      map.set(m.buyTradeId, (map.get(m.buyTradeId) ?? 0) + m.netProfit)
      map.set(m.sellTradeId, (map.get(m.sellTradeId) ?? 0) + m.netProfit)
    }
    return map
  }, [matched])

  const visiblePoints = useMemo(() => {
    if (!plotBars.length || !myTrades.length) return []
    const byTs = plotBars.map((b) => b.ts)
    const tol = period === '5m' ? 15 * 60000 : period === 'intraday' || period === '1m' ? 5 * 60000 : 0
    const nearestTs = (ts: number) => {
      let lo = 0
      let hi = byTs.length - 1
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (byTs[mid] < ts) lo = mid + 1
        else hi = mid
      }
      if (lo > 0 && Math.abs(byTs[lo - 1] - ts) < Math.abs(byTs[lo] - ts)) lo--
      return lo
    }
    const dates = plotBars.map((b) => b.time.slice(0, 10))
    const idxOfDay = (ds: string) => {
      const exact = dates.indexOf(ds)
      if (exact >= 0) return exact
      let lo = -1
      for (let i = 0; i < dates.length; i++) if (dates[i] <= ds) lo = i
      return ds > dates[dates.length - 1] ? -1 : lo
    }

    const pts: { x: number; trade: LedgerTrade; profit?: number }[] = []
    for (const t of myTrades) {
      const ts = Date.parse(t.time)
      let x = -1
      if (period === 'day') {
        x = idxOfDay(t.time.slice(0, 10))
      } else if (Number.isFinite(ts)) {
        const candidate = nearestTs(ts)
        if (Math.abs(byTs[candidate] - ts) <= tol) x = candidate
      }
      if (x < 0) continue
      pts.push({ x, trade: t, profit: profitByTradeId.get(t.id) })
    }
    // 相邻两根以内的点纵向错开，避免 B/S 字母叠在一起
    pts.sort((a, b) => a.x - b.x || Date.parse(a.trade.time) - Date.parse(b.trade.time))
    let prevX = -99
    let flip = 0
    const buyColor = '#3b82f6'
    const sellColor = '#f97316'
    return pts.map((pt) => {
      flip = pt.x - prevX <= 1 ? 1 - flip : 0
      prevX = pt.x
      const isBuy = pt.trade.side === 'buy'
      const color = isBuy ? buyColor : sellColor
      const offset = flip ? (isBuy ? 11 : -11) : 0
      return {
        value: [pt.x, pt.trade.price] as [number, number],
        symbol: 'triangle' as const,
        symbolRotate: isBuy ? 0 : 180,
        symbolOffset: [0, offset] as [number, number],
        itemStyle: { color, borderColor: pal.card, borderWidth: 1 },
        label: {
          show: true,
          formatter: isBuy ? 'B' : 'S',
          position: (isBuy ? 'bottom' : 'top') as 'top' | 'bottom',
          color,
          fontSize: 9,
          fontWeight: 700,
          distance: 2,
        },
        __trade: pt.trade,
        __profit: pt.profit,
      } satisfies TradePoint
    })
  }, [plotBars, myTrades, period, profitByTradeId, pal.card])

  const yRange = useMemo(() => {
    const lows = plotBars.map((b) => b.low)
    const highs = plotBars.map((b) => b.high)
    const prices = [
      ...gridLinesSmall,
      ...gridLinesLarge,
      last,
      ...(feed.prevClose ? [feed.prevClose] : []),
      ...visiblePoints.map((p) => p.value[1]),
    ]
    const yMin = Math.min(...lows, ...prices)
    const yMax = Math.max(...highs, ...prices)
    const pad = Math.max((yMax - yMin) * 0.008, 0.0005)
    return {
      lo: Number((yMin - pad).toFixed(3)),
      hi: Number((yMax + pad).toFixed(3)),
    }
  }, [plotBars, gridLinesSmall, gridLinesLarge, last, feed.prevClose, visiblePoints])

  /* ---------------- 右侧网格标签：默认常显现价上下各 3 档，其余悬浮高亮 ---------------- */
  const { labels, hiddenPrices, visiblePrices } = useMemo(() => {
    const raw = [
      ...gridLinesSmall.map((p) => ({ p, tag: '小', color: pal.small })),
      ...gridLinesLarge.map((p) => ({ p, tag: '大', color: pal.large })),
    ]
    const above = raw.filter((l) => l.p >= last).sort((a, b) => a.p - b.p).slice(0, 3)
    const below = raw.filter((l) => l.p < last).sort((a, b) => b.p - a.p).slice(0, 3)
    const defaults = [...above, ...below].sort((a, b) => b.p - a.p)
    const defaultSet = new Set(defaults.map((d) => `${d.tag}-${d.p}`))
    const others = raw.filter((l) => !defaultSet.has(`${l.tag}-${l.p}`))
    const extra =
      hoveredLevel !== null && others.length
        ? [others.reduce((a, b) => (Math.abs(b.p - hoveredLevel) < Math.abs(a.p - hoveredLevel) ? b : a))]
        : []
    const shown = [...defaults, ...extra]
      .map((l) => ({
        ...l,
        rawY: GRID_TOP + ((yRange.hi - l.p) / Math.max(1e-9, yRange.hi - yRange.lo)) * (CHART_H - GRID_TOP - GRID_BOTTOM),
        highlighted: extra.includes(l),
      }))
      .sort((a, b) => a.rawY - b.rawY)

    const ys = shown.map((l) => l.rawY)
    const plotMin = GRID_TOP + 2
    const plotMax = CHART_H - GRID_BOTTOM - 2
    const needSpan = Math.max(0, shown.length - 1) * LABEL_GAP
    const minY = needSpan <= plotMax - plotMin ? plotMin : LABEL_H / 2
    const maxY = needSpan <= plotMax - plotMin ? plotMax : CHART_H - LABEL_H / 2
    for (let i = 0; i < ys.length; i++) ys[i] = Math.min(maxY, Math.max(ys[i], i === 0 ? minY : ys[i - 1] + LABEL_GAP))
    if (ys.length) {
      ys[ys.length - 1] = Math.min(maxY, ys[ys.length - 1])
      for (let i = ys.length - 2; i >= 0; i--) ys[i] = Math.max(minY, Math.min(ys[i], ys[i + 1] - LABEL_GAP))
      for (let i = 1; i < ys.length; i++) ys[i] = Math.min(maxY, Math.max(ys[i], ys[i - 1] + LABEL_GAP))
    }
    return {
      labels: shown.map((l, i) => ({
        ...l,
        y: ys[i],
        shifted: Math.abs(ys[i] - l.rawY) > 0.5,
      })),
      hiddenPrices: others.map((l) => l.p),
      visiblePrices: shown.map((l) => l.p),
    }
  }, [gridLinesSmall, gridLinesLarge, last, hoveredLevel, yRange, pal])

  const axisLabels = useMemo(
    () =>
      plotBars.map((b) =>
        period === 'intraday'
          ? b.time.slice(11, 16)
          : period === 'day'
            ? b.time.slice(0, 10)
            : b.time.slice(5, 16),
      ),
    [plotBars, period],
  )

  const chartData = useMemo(() => {
    const mkLine = (data: number[], opacity: number) =>
      data.map((p) => {
        const color = gridLinesSmall.includes(p) ? pal.small : pal.large
        return {
          yAxis: p,
          lineStyle: { color, type: 'dashed' as const, width: 1, opacity },
          label: { show: false },
        }
      })

    const zoomStart = 0
    const isMinute = period !== 'day'
    // 分时/分钟线显示价格线 + 昨收基准；日K显示蜡烛图
    const mainSeries: any = isMinute
      ? {
          name: meta?.shortName,
          type: 'line',
          data: plotBars.map((b) => b.close),
          showSymbol: false,
          smooth: false,
          lineStyle: { color: pal.base, width: 1.6 },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(37,99,235,0.22)' },
                { offset: 1, color: 'rgba(37,99,235,0.01)' },
              ],
            },
          },
          markLine: {
            silent: true,
            symbol: 'none',
            data: [
              ...(feed.prevClose
                ? [
                    {
                      yAxis: feed.prevClose,
                      lineStyle: { color: pal.muted, type: 'dotted' as const, width: 1, opacity: 0.7 },
                      label: { show: true, formatter: `昨收 ${feed.prevClose.toFixed(3)}`, position: 'insideEndTop', color: pal.muted, fontSize: 9 },
                    },
                  ]
                : []),
              ...mkLine(visiblePrices, 0.85),
              ...mkLine(hiddenPrices, 0.28),
            ],
            emphasis: { disabled: true },
          },
        }
      : {
          name: meta?.shortName,
          type: 'candlestick',
          data: plotBars.map((b) => [b.open, b.close, b.low, b.high]),
          itemStyle: {
            color: pal.up,
            color0: pal.down,
            borderColor: pal.up,
            borderColor0: pal.down,
          },
          markLine: {
            silent: true,
            symbol: 'none',
            data: [...mkLine(visiblePrices, 0.85), ...mkLine(hiddenPrices, 0.28)],
            emphasis: { disabled: true },
          },
        }

    const option = {
      animation: false,
      grid: { left: 6, right: GRID_RIGHT, top: GRID_TOP, bottom: GRID_BOTTOM, containLabel: true },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross', label: { backgroundColor: pal.muted } },
        backgroundColor: pal.card,
        borderColor: pal.border,
        textStyle: { color: pal.text, fontSize: 11 },
        formatter: (params: any) => {
          const arr = Array.isArray(params) ? params : [params]
          const tp = arr.find((x: any) => x?.data?.__trade) as { data: TradePoint } | undefined
          if (tp) {
            const t = tp.data.__trade
            const p = tp.data.__profit
            const net = NET_LABEL[t.resolvedNet]
            const autoTag = t.inputNet === 'auto' ? ' · 自动识别' : ''
            const time = new Date(t.time).toLocaleString('zh-CN', {
              month: '2-digit',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })
            const profitText =
              p === undefined
                ? '<span style="color:var(--muted)">未平仓 / 暂无配对</span>'
                : `<span style="color:${p >= 0 ? 'var(--up)' : 'var(--down)'};font-weight:700">${p >= 0 ? '+' : '−'}¥${money(Math.abs(p), 2)}</span>`
            return `<div style="line-height:1.75;min-width:210px">
              <div style="font-weight:700;margin-bottom:2px">${time} · ${t.side === 'buy' ? '买入 B' : '卖出 S'} · ${net}${autoTag}</div>
              <div>真实成交价 <b>${t.price.toFixed(3)}</b> · ${t.shares.toLocaleString()} 份 · 手续费 ¥${t.fee.toFixed(2)}</div>
              <div>对应配对净盈亏 ${profitText}（已扣双边手续费）</div>
              ${t.reason ? `<div style="color:var(--muted);font-size:10px">${t.reason}</div>` : ''}
            </div>`
          }
          const p = arr.find((x: any) => x?.seriesType === 'candlestick' || x?.seriesType === 'line')
          if (!p) return ''
          const idx = p.dataIndex
          const bar = plotBars[idx]
          if (!bar) return ''
          const head = `${axisLabels[idx] ?? bar.time}`
          if (isMinute) {
            const chg = feed.prevClose ? ((bar.close - feed.prevClose) / feed.prevClose) * 100 : 0
            return `${head}<br/>价 ${bar.close.toFixed(3)} · 高 ${bar.high.toFixed(3)} · 低 ${bar.low.toFixed(3)}${feed.prevClose ? `<br/>较昨收 ${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%` : ''}`
          }
          const [o, c, l, h] = [bar.open, bar.close, bar.low, bar.high]
          const chg = ((c - o) / o) * 100
          return `${head}<br/>开 ${o.toFixed(3)} 收 ${c.toFixed(3)}<br/>低 ${l.toFixed(3)} 高 ${h.toFixed(3)}<br/>实体 ${chg.toFixed(2)}%`
        },
      },
      xAxis: {
        type: 'category',
        data: axisLabels,
        boundaryGap: !isMinute,
        axisLine: { lineStyle: { color: pal.border } },
        axisTick: { show: false },
        axisLabel: {
          color: pal.axisLabel,
          fontSize: 10,
          hideOverlap: true,
          showMinLabel: false,
          showMaxLabel: false,
          margin: 8,
        },
      },
      yAxis: {
        position: 'right',
        min: yRange.lo,
        max: yRange.hi,
        scale: true,
        splitLine: { lineStyle: { color: pal.gridLine } },
        axisLabel: {
          show: true,
          color: pal.axisLabel,
          fontSize: 10,
          margin: 10,
          formatter: (v: number) => Number(v).toFixed(3),
        },
      },
      dataZoom: [
        { type: 'inside', start: zoomStart, end: 100 },
        {
          type: 'slider',
          height: 14,
          bottom: 6,
          borderColor: pal.border,
          fillerColor: 'rgba(37,99,235,0.12)',
          handleStyle: { color: pal.border },
          textStyle: { color: pal.muted, fontSize: 9 },
          start: zoomStart,
          end: 100,
        },
      ],
      series: [
        mainSeries,
        {
          name: '买卖点',
          type: 'scatter',
          data: visiblePoints,
          symbolSize: 9,
          z: 10,
          tooltip: { trigger: 'item' },
        },
      ],
    }
    return option
  }, [plotBars, axisLabels, pal, gridLinesSmall, gridLinesLarge, visiblePoints, visiblePrices, hiddenPrices, meta, period, feed.prevClose, yRange])

  const onChartMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const chart = chartRef.current
    if (!chart) return
    const rect = e.currentTarget.getBoundingClientRect()
    let price: number
    try {
      price = Number(chart.convertFromPixel({ yAxisIndex: 0 }, e.clientY - rect.top))
    } catch {
      return
    }
    if (!Number.isFinite(price)) return
    const others = [...gridLinesSmall, ...gridLinesLarge].filter(
      (p) =>
        !labels.some((l) => l.p === p && !l.highlighted),
    )
    const nearest = others.length
      ? others.reduce((a, b) => (Math.abs(b - price) < Math.abs(a - price) ? b : a))
      : null
    const next = nearest !== null && Math.abs(nearest - price) < (yRange.hi - yRange.lo) * 0.025 ? nearest : null
    if (next !== hoveredRef.current) {
      hoveredRef.current = next
      setHoveredLevel(next)
    }
  }

  if (!active || !meta) {
    return (
      <Card>
        <div className="text-[12px] muted">请先在策略生成器添加标的。</div>
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      {/* ===== 双重预警条（全部视图汇总所有标的） ===== */}
      <div
        className="rounded-[10px] px-3.5 py-2.5"
        style={{
          background: danger.length ? 'var(--up-bg)' : warn.length ? 'var(--large-bg)' : 'var(--cash-bg)',
          border: `1px solid ${
            danger.length ? 'rgba(239,68,68,0.4)' : warn.length ? 'rgba(245,158,11,0.4)' : 'rgba(16,185,129,0.4)'
          }`,
        }}
      >
        <div className="flex items-start gap-2.5">
          <div className="mt-[1px]">
            {danger.length ? (
              <AlertOctagon size={15} style={{ color: 'var(--danger)' }} />
            ) : warn.length ? (
              <AlertTriangle size={15} style={{ color: 'var(--warn)' }} />
            ) : (
              <ShieldCheck size={15} style={{ color: 'var(--cash)' }} />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="text-[12px] font-semibold">
                {isAll
                  ? riskSummary.allText
                  : danger.length
                    ? `风控预警（${danger.length} 项高危${warn.length ? ` / ${warn.length} 项提示` : ''}）`
                    : warn.length
                      ? `风控提示（${warn.length} 项）`
                      : '格网健康：当前价距大小网下限均有 ≥2 格缓冲，共用池占用正常'}
              </div>
              <span className="text-[10px] muted num shrink-0" title={quoteAt ? '现价来自盘中实时快照（每 30 秒）' : '现价来自 K 线末根收盘'}>
                {liveQuote && quoteAt
                  ? `实时快照 ${new Date(liveQuote.at).toLocaleTimeString('zh-CN')} · ${liveQuote.price.toFixed(3)} · ${liveQuote.changePct >= 0 ? '+' : ''}${liveQuote.changePct.toFixed(2)}%`
                  : '现价：K 线末根收盘'}
              </span>
            </div>
            <div className="mt-1 space-y-[3px]">
              {[...danger, ...warn].slice(0, 4).map((r, i) => (
                <div key={i} className="text-[10.5px] leading-relaxed">
                  <span className="font-semibold">{r.title}</span>
                  <span className="muted"> —— {r.detail}</span>
                </div>
              ))}
              {!riskSummary.risks.length && !isAll && (
                <div className="text-[10.5px] muted">
                  现价 {last.toFixed(3)} · 小网下限 {(active.smallGrids.filter((g) => g.shares > 0).at(-1)?.buyPrice ?? 0).toFixed(3)} · 大网下限{' '}
                  {(active.largeGrids.filter((g) => g.shares > 0).at(-1)?.buyPrice ?? 0).toFixed(3)}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ===== 周期切换胶囊 + 图例 ===== */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-0.5 rounded-[7px] p-0.5" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
          {PERIODS.map((p) => (
            <button
              key={p.value}
              className="px-2.5 h-7 rounded-[5px] text-[11px] font-medium transition-colors"
              style={
                period === p.value
                  ? { background: 'var(--base)', color: '#fff' }
                  : { color: 'var(--muted)' }
              }
              onClick={() => setUi({ chartPeriod: p.value })}
              title={`切换到 ${p.label} 视图`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="text-[10.5px] muted">
          B 蓝 / S 橙 = 真实成交价买卖点（悬浮看明细）· 虚线为小网（蓝）/ 大网（橙）触发价，默认常显现价上下各 3 档
        </div>
        <div className="flex items-center gap-2">
          <button
            className="btn h-7"
            onClick={() => setShowSmall(!showSmall)}
            style={showSmall ? { borderColor: 'var(--small)', color: 'var(--small)' } : undefined}
          >
            <i className="w-2 h-[2px] rounded-full inline-block" style={{ background: 'var(--small)' }} /> 小网线
          </button>
          <button
            className="btn h-7"
            onClick={() => setShowLarge(!showLarge)}
            style={showLarge ? { borderColor: 'var(--large)', color: 'var(--large)' } : undefined}
          >
            <i className="w-2 h-[2px] rounded-full inline-block" style={{ background: 'var(--large)' }} /> 大网线
          </button>
        </div>
      </div>

      {/* ===== 主图 ===== */}
      <Card pad={false}>
        <div className="px-3.5 pt-3.5 pb-1 flex items-start justify-between gap-3 flex-wrap">
          <div>
            <div className="section-title flex items-center gap-2">
              <CandlestickChart size={14} className="muted" />
              {meta.code} {meta.name}
              <Badge color="var(--text)" bg="var(--hover)">
                {meta.settlement}
              </Badge>
              <Badge color="var(--base)" bg="var(--base-bg)">
                {PERIODS.find((p) => p.value === period)?.label}
              </Badge>
              {feed.loading ? (
                <span className="text-[10.5px] muted">加载行情中…</span>
              ) : feed.error ? (
                <Badge color="var(--warn)" bg="var(--large-bg)">{feed.error}</Badge>
              ) : (
                <span className="text-[10.5px] muted">{feed.source} · {plotBars.length} 根</span>
              )}
            </div>
            <div className="text-[10.5px] muted mt-0.5 flex items-center gap-3 flex-wrap">
              <span>
                最新 <span className="num font-semibold" style={{ color: 'var(--text)' }}>{last.toFixed(3)}</span>
              </span>
              <span className="num" title={meta.dataSource === 'remote' ? '前复权收盘价在长周期区间中的分位（历史收盘价 ≤ 现价的占比）' : '演示参数'}>
                {meta.dataSource === 'remote' ? '价格分位' : '估值分位'} {meta.percentile.toFixed(1)}%
                {meta.listedShort ? '（上市不满3年，按全部历史）' : ''}
              </span>
              <span className="num">年化波动 {pct(meta.annualVol, 1)}</span>
              <span className="num" title="初始基准永不变；小网/大网最新基准仅在对应网成交或微调保存时改写，不随实时行情变动">
                <span className="muted">初始基准 {active?.initialBasePrice.toFixed(3) ?? '—'}</span> · 小网最新基准{' '}
                <b style={{ color: 'var(--small)' }}>{active?.smallLatestBasePrice.toFixed(3) ?? '—'}</b> · 大网最新基准{' '}
                <b style={{ color: 'var(--large)' }}>{active?.largeLatestBasePrice.toFixed(3) ?? '—'}</b>
              </span>
              {meta.pct1y !== undefined && <span className="num">近1年分位 {meta.pct1y.toFixed(1)}%</span>}
              <span className="num">当前视图成交点 {visiblePoints.length} / {myTrades.length}</span>
            </div>
          </div>
          <div className="text-right hidden sm:block">
            <div className="text-[10px] muted">未平持仓 / 已实现</div>
            <div className="text-[12px] num font-semibold">
              ¥{money(matched.openLots.filter((l) => l.code === meta.code).reduce((s, l) => s + l.cost, 0), 0)}{' '}
              <span style={{ color: 'var(--up)' }}>
                +¥{money(matched.realizedByCode[meta.code] || 0, 0)}
              </span>
            </div>
          </div>
        </div>
        <div className="relative" onMouseMove={onChartMove} onMouseLeave={() => { hoveredRef.current = null; setHoveredLevel(null) }}>
          <Chart
            option={chartData as any}
            height={CHART_H}
            themeKey={`${ui.theme}-${ui.scheme}`}
            onInit={(c) => {
              chartRef.current = c
            }}
          />
          {/* 右侧网格价格标签：默认仅常显现价上下各 3 档，避让时加细短引导线指回原虚线 */}
          <div className="absolute inset-0 pointer-events-none overflow-hidden">
            {labels.map((l, i) => (
              <div key={`${l.tag}-${l.p}-${i}`}>
                {l.shifted && (
                  <>
                    <div
                      className="absolute w-[1px]"
                      style={{
                        right: LABEL_W + 6,
                        top: Math.min(l.rawY, l.y),
                        height: Math.max(1, Math.abs(l.y - l.rawY)),
                        background: l.color,
                        opacity: 0.65,
                      }}
                    />
                    <div
                      className="absolute h-[1px]"
                      style={{
                        right: LABEL_W + 1,
                        top: l.rawY,
                        width: 6,
                        background: l.color,
                        opacity: 0.65,
                      }}
                    />
                  </>
                )}
                <div
                  className="absolute num flex items-center justify-center"
                  style={{
                    right: 3,
                    top: l.y - LABEL_H / 2,
                    width: LABEL_W,
                    height: LABEL_H,
                    fontSize: 9,
                    lineHeight: `${LABEL_H}px`,
                    fontWeight: 600,
                    color: l.color,
                    background: pal.card,
                    borderRadius: 3,
                    border: `1px solid ${l.highlighted ? l.color : `${l.color}55`}`,
                    boxShadow: l.highlighted ? `0 0 0 2px ${l.color}22` : undefined,
                    whiteSpace: 'nowrap',
                  }}
                  title={`${l.tag}网触发价 ${l.p.toFixed(3)}${l.shifted ? '（与相邻档位接近，标签已上下避让）' : ''}`}
                >
                  {l.tag} {l.p.toFixed(3)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </Card>

      {/* ===== 档位临近视角 ===== */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
        <Card>
          <SectionHeader title="小网档位（等比）" sub={`现价 ${last.toFixed(3)} · 蓝色虚线为买入触发价`} icon={<Waves size={14} />} />
          <Ladder
            levels={active.smallGrids.filter((g) => g.shares > 0)}
            last={last}
            color="var(--small)"
          />
        </Card>
        <Card>
          <SectionHeader title="大网档位（等差）" sub={`现价 ${last.toFixed(3)} · 橙色虚线为买入触发价`} icon={<TrendingDown size={14} />} />
          <Ladder
            levels={active.largeGrids.filter((g) => g.shares > 0)}
            last={last}
            color="var(--large)"
          />
        </Card>
      </div>
    </div>
  )
}

function Ladder({
  levels,
  last,
  color,
}: {
  levels: { index: number; buyPrice: number; sellPrice: number; shares: number; buyAmount: number; netProfit: number }[]
  last: number
  color: string
}) {
  if (!levels.length) return <div className="text-[11px] muted">无档位</div>
  return (
    <div className="space-y-1">
      {levels.map((l) => {
        const hit = last <= l.buyPrice
        const near = !hit && last <= l.sellPrice
        return (
          <div
            key={l.index}
            className="flex items-center gap-2 px-2 py-1 rounded-[5px]"
            style={{
              background: hit ? `${color}14` : 'transparent',
              border: `1px solid ${hit ? `${color}55` : 'transparent'}`,
            }}
          >
            <span className="text-[10px] num w-5" style={{ color }}>
              {l.index}
            </span>
            <span className="text-[11.5px] num font-semibold w-[54px]">{l.buyPrice.toFixed(3)}</span>
            <span className="text-[10px] muted">→</span>
            <span className="text-[11px] num muted w-[54px]">{l.sellPrice.toFixed(3)}</span>
            <span className="text-[10.5px] num muted ml-auto">{Math.round(l.shares / 100)} 手</span>
            <span className="text-[10.5px] num muted w-[70px] text-right">¥{l.buyAmount.toFixed(0)}</span>
            <span className="text-[10.5px] num w-[58px] text-right" style={{ color: 'var(--up)' }}>
              +{l.netProfit.toFixed(0)}
            </span>
            {hit ? (
              <Badge color={color} bg={`${color}22`}>
                已触发
              </Badge>
            ) : near ? (
              <Badge color="var(--warn)" bg="var(--large-bg)">
                临界
              </Badge>
            ) : (
              <span className="w-[42px] text-right text-[10px] muted">待触发</span>
            )}
          </div>
        )
      })}
    </div>
  )
}
