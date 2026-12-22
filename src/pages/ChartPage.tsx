import { useMemo, useState } from 'react'
import { AlertOctagon, AlertTriangle, CandlestickChart, ShieldCheck, TrendingDown, Waves } from 'lucide-react'
import { useStore } from '../store'
import { Card, SectionHeader, Badge } from '../components/ui'
import { Chart } from '../components/Chart'
import { klineOf } from '../lib/demoData'
import { money, pct } from '../lib/fee'

interface RiskItem {
  level: 'warn' | 'danger'
  title: string
  detail: string
}

/** 绘图区几何（与 ECharts grid 配置保持一致），用于右侧价格标签的像素级避让 */
const CHART_H = 420
const GRID_TOP = 30
const GRID_BOTTOM = 52
const LABEL_GAP = 16
const LABEL_H = 14

export default function ChartPage() {
  const { livePortfolio: portfolio, ui, pal, trades, matched, pool, autoSync, quoteAt } = useStore()
  const [showSmall, setShowSmall] = useState(true)
  const [showLarge, setShowLarge] = useState(true)

  const active = portfolio.etfs.find((e) => e.code === ui.activeCode) || portfolio.etfs[0]
  const meta = active?.meta
  const bars = useMemo(() => (meta ? klineOf(meta.code) : []), [meta])

  // 破网预警用实时快照现价（通道 A），未拉到快照时回落到 K 线末根收盘
  const last = meta?.refPrice && meta.refPrice > 0 ? meta.refPrice : bars.length ? bars[bars.length - 1].close : 0
  const liveQuote = active ? autoSync.codes[active.code]?.quote : undefined

  /* ------------------------------ 预警 ------------------------------ */
  const risks = useMemo<RiskItem[]>(() => {
    const out: RiskItem[] = []
    if (!active) return out
    const base = active.basePrice
    const evalNet = (net: 'small' | 'large') => {
      const grids = (net === 'small' ? active.smallGrids : active.largeGrids).filter((g) => g.shares > 0)
      if (!grids.length) return
      const lowest = Math.min(...grids.map((g) => g.buyPrice))
      const step = net === 'small' ? active.smallStep : active.largeStep
      const label = net === 'small' ? '小网' : '大网'
      if (last < lowest) {
        out.push({
          level: 'danger',
          title: `${active.code} 已跌破${label}下限 ${lowest.toFixed(3)}`,
          detail: `现价 ${last.toFixed(3)} 已低于${label}最深档位，网格破网；需人工决定是否下移基准价、补弹药或暂停该网。`,
        })
      } else if ((last - lowest) / (base * step) < 1) {
        out.push({
          level: 'danger',
          title: `${active.code} 逼近${label}下限，不足 1 格`,
          detail: `现价 ${last.toFixed(3)}，距${label}最后一格 ${lowest.toFixed(3)} 仅 ${(((last - lowest) / last) * 100).toFixed(2)}%，再跌一格即破网。`,
        })
      } else if ((last - lowest) / (base * step) < 2) {
        out.push({
          level: 'warn',
          title: `${active.code} 距${label}下限不足 2 格`,
          detail: `现价 ${last.toFixed(3)}，最后一格 ${lowest.toFixed(3)}，剩余缓冲 ${(((last - lowest) / base) * 100).toFixed(2)}%。`,
        })
      }
    }
    evalNet('small')
    evalNet('large')

    // 抽水上限
    const s = pool.byCode[active.code]
    if (s && s.cap > 0 && s.usage >= 0.9) {
      out.push({
        level: s.usage >= 1 ? 'danger' : 'warn',
        title: `${active.code} 占用共用池 ${(s.usage * 100).toFixed(0)}%（上限 ${(s.cap / 10000).toFixed(2)}万）`,
        detail: '接近或触及单标的抽水上限，继续下跌将无法加仓，建议停止加档或调整上限。',
      })
    }
    return out
  }, [active, last, pool])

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

  const yRange = useMemo(() => {
    const lows = bars.map((b) => b.low)
    const highs = bars.map((b) => b.high)
    const prices = [...gridLinesSmall, ...gridLinesLarge, meta?.refPrice ?? 0]
    const yMin = Math.min(...lows, ...prices)
    const yMax = Math.max(...highs, ...prices)
    return {
      lo: Number((yMin * 0.992).toFixed(3)),
      hi: Number((yMax * 1.008).toFixed(3)),
    }
  }, [bars, gridLinesSmall, gridLinesLarge, meta])

  const chartData = useMemo(() => {
    const dates = bars.map((b) => b.date)
    const lastIdx = Math.max(0, bars.length - 1)
    const idxOf = (t: string) => {
      const d = new Date(t)
      const ds = isNaN(d.getTime())
        ? t.slice(0, 10)
        : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      const exact = dates.indexOf(ds)
      if (exact >= 0) return exact
      // 找最近的早于该日的交易日（超出范围则夹到首/末根）
      let lo = 0
      let found = false
      for (let i = 0; i < dates.length; i++) {
        if (dates[i] <= ds) {
          lo = i
          found = true
        }
      }
      if (found) return lo
      return ds > dates[lastIdx] ? lastIdx : 0
    }
    const { lo, hi } = yRange

    /* ---------- 右侧价格标签：按像素坐标纵向避让，最小间距 16px ---------- */
    const rawLabels = [
      ...gridLinesSmall.map((p) => ({ p, tag: '小', color: pal.small })),
      ...gridLinesLarge.map((p) => ({ p, tag: '大', color: pal.large })),
    ]
      .map((l) => ({
        ...l,
        rawY: GRID_TOP + ((hi - l.p) / Math.max(1e-9, hi - lo)) * (CHART_H - GRID_TOP - GRID_BOTTOM),
      }))
      .sort((a, b) => a.rawY - b.rawY)
    const ys = rawLabels.map((l) => l.rawY)
    // 默认把标签限制在绘图区内（不压住底部缩放条与 X 轴日期）；档位极多时才放宽到整张图
    const plotMin = GRID_TOP + 2
    const plotMax = CHART_H - GRID_BOTTOM - 2
    const needSpan = Math.max(0, rawLabels.length - 1) * LABEL_GAP
    const minY = needSpan <= plotMax - plotMin ? plotMin : LABEL_H / 2
    const maxY = needSpan <= plotMax - plotMin ? plotMax : CHART_H - LABEL_H / 2
    // 先自上而下推开，再从下往上回推（两者都做，避免底部扎堆后回推失效），保证相邻标签间距恒 ≥ 16px
    for (let i = 0; i < ys.length; i++) {
      ys[i] = Math.min(maxY, Math.max(ys[i], i === 0 ? minY : ys[i - 1] + LABEL_GAP))
    }
    if (ys.length) {
      ys[ys.length - 1] = Math.min(maxY, ys[ys.length - 1])
      for (let i = ys.length - 2; i >= 0; i--) ys[i] = Math.max(minY, Math.min(ys[i], ys[i + 1] - LABEL_GAP))
      // 若回推后顶部被压到 minY，再正向推一次兜底
      for (let i = 1; i < ys.length; i++) ys[i] = Math.min(maxY, Math.max(ys[i], ys[i - 1] + LABEL_GAP))
    }
    const labels = rawLabels.map((l, i) => ({
      p: l.p,
      tag: l.tag,
      color: l.color,
      y: ys[i],
      shifted: Math.abs(ys[i] - l.rawY) > 0.5,
    }))

    /* ---------- B/S 标记：锚定在对应 K 线的真实下沿 / 上沿 ---------- */
    const myTrades = trades.filter((t) => t.code === (meta?.code || ''))
    const anchorOf = (t: (typeof myTrades)[number]) => {
      const x = idxOf(t.time)
      const bar = bars[Math.min(lastIdx, Math.max(0, x))] || t
      // 买入三角贴在 K 线下沿（low），卖出三角贴在上沿（high）
      return { x, p: t.side === 'buy' ? bar.low : bar.high }
    }
    /** 相邻两根以内的买卖点纵向错开，避免三角与 B/S 字母叠在一起 */
    const mkPts = (list: { x: number; p: number }[]) => {
      const sorted = [...list].sort((a, b) => a.x - b.x)
      let prevX = -99
      let flip = 0
      return sorted.map((pt) => {
        flip = pt.x - prevX <= 2 ? 1 - flip : 0
        prevX = pt.x
        return { value: [pt.x, pt.p], symbolOffset: [0, flip ? 9 : 0] }
      })
    }
    const buys = mkPts(myTrades.filter((t) => t.side === 'buy').map(anchorOf))
    const sells = mkPts(myTrades.filter((t) => t.side === 'sell').map(anchorOf))

    // 每条网格线带自己的 lineStyle，否则 markLine 会统一取 series 颜色（红/绿）；文字标签改由上方 HTML 叠层绘制
    const mkLine = (data: number[], color: string) =>
      data.map((p) => ({
        yAxis: p,
        lineStyle: { color, type: 'dashed' as const, width: 1, opacity: 0.8 },
        label: { show: false },
      }))

    // 默认只显示最近 ~90 根，B/S 成交点才不至于挤成一条线
    const zoomStart = bars.length > 90 ? Number((100 - (90 / bars.length) * 100).toFixed(2)) : 0

    const option = {
      animation: false,
      grid: { left: 6, right: 92, top: GRID_TOP, bottom: GRID_BOTTOM, containLabel: true },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross', label: { backgroundColor: pal.muted } },
        backgroundColor: pal.card,
        borderColor: pal.border,
        textStyle: { color: pal.text, fontSize: 11 },
        formatter: (params: any) => {
          const p = params.find((x: any) => x.seriesType === 'candlestick')
          if (!p) return ''
          const d = p.data
          const [o, c, l, h] = [d[1], d[2], d[3], d[4]]
          const chg = ((c - o) / o) * 100
          return `${p.axisValue}<br/>开 ${o} 收 ${c}<br/>低 ${l} 高 ${h}<br/>实体 ${chg.toFixed(2)}%`
        },
      },
      xAxis: {
        type: 'category',
        data: dates,
        boundaryGap: true,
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
        min: lo,
        max: hi,
        splitLine: { lineStyle: { color: pal.gridLine } },
        // 右侧价格刻度由带避让的网格价格标签代替，隐藏默认刻度文字避免重叠
        axisLabel: { show: false },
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
        {
          name: meta?.shortName,
          type: 'candlestick',
          data: bars.map((b) => [b.open, b.close, b.low, b.high]),
          itemStyle: {
            color: pal.up,
            color0: pal.down,
            borderColor: pal.up,
            borderColor0: pal.down,
          },
          markLine: {
            silent: true,
            symbol: 'none',
            data: [...mkLine(gridLinesSmall, pal.small), ...mkLine(gridLinesLarge, pal.large)],
            emphasis: { disabled: true },
          },
        },
        {
          name: '买入',
          type: 'scatter',
          data: buys,
          symbol: 'triangle',
          symbolSize: 8,
          itemStyle: { color: pal.up, borderColor: pal.card, borderWidth: 1 },
          label: {
            show: true,
            formatter: 'B',
            position: 'bottom',
            color: pal.up,
            fontSize: 9,
            fontWeight: 700,
            distance: 2,
          },
          z: 10,
        },
        {
          name: '卖出',
          type: 'scatter',
          data: sells.map((d) => ({ ...d, symbolOffset: [0, -(d.symbolOffset?.[1] ?? 0)] })),
          symbol: 'triangle',
          symbolRotate: 180,
          symbolSize: 8,
          itemStyle: { color: pal.down, borderColor: pal.card, borderWidth: 1 },
          label: {
            show: true,
            formatter: 'S',
            position: 'top',
            color: pal.down,
            fontSize: 9,
            fontWeight: 700,
            distance: 2,
          },
          z: 10,
        },
      ],
    }
    return { option, labels }
  }, [bars, pal, gridLinesSmall, gridLinesLarge, trades, meta, yRange])

  if (!active || !meta) {
    return (
      <Card>
        <div className="text-[12px] muted">请先在策略生成器添加标的。</div>
      </Card>
    )
  }

  const danger = risks.filter((r) => r.level === 'danger')
  const warn = risks.filter((r) => r.level === 'warn')

  return (
    <div className="space-y-4">
      {/* ===== 双重预警条 ===== */}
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
                {danger.length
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
              {!risks.length && (
                <div className="text-[10.5px] muted">
                  现价 {last.toFixed(3)} · 小网下限 {(active.smallGrids.filter((g) => g.shares > 0).at(-1)?.buyPrice ?? 0).toFixed(3)} · 大网下限{' '}
                  {(active.largeGrids.filter((g) => g.shares > 0).at(-1)?.buyPrice ?? 0).toFixed(3)}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ===== 图例（标的切换统一由顶部吸顶筛选栏完成，不再重复渲染） ===== */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[10.5px] muted">
          吸顶「筛选标的」切换 ETF；红 B = 买入、绿 S = 卖出（贴在对应 K 线的下沿 / 上沿），虚线为小网（蓝）/ 大网（橙）触发价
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

      {/* ===== K线 ===== */}
      <Card pad={false}>
        <div className="px-3.5 pt-3.5 pb-1 flex items-start justify-between">
          <div>
            <div className="section-title flex items-center gap-2">
              <CandlestickChart size={14} className="muted" />
              {meta.code} {meta.name}
              <Badge color="var(--text)" bg="var(--hover)">
                {meta.settlement}
              </Badge>
              {meta.dataSource === 'remote' ? (
                <Badge color="var(--cash)" bg="var(--cash-bg)">
                  真实日K · 近 {bars.length > 300 ? '3 年' : '1 年'}
                </Badge>
              ) : (
                <Badge color="var(--warn)" bg="var(--large-bg)">模拟日K</Badge>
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
              {meta.pct1y !== undefined && <span className="num">近1年分位 {meta.pct1y.toFixed(1)}%</span>}
              <span className="num">成交点 {trades.filter((t) => t.code === meta.code).length}</span>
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
        <div className="relative">
          <Chart option={chartData.option as any} height={CHART_H} themeKey={`${ui.theme}-${ui.scheme}`} />
          {/* 右侧网格价格标签：HTML 叠层绘制，相邻标签纵向避让 ≥16px */}
          <div className="absolute inset-0 pointer-events-none overflow-hidden">
            {chartData.labels.map((l, i) => (
              <div
                key={`${l.tag}-${l.p}-${i}`}
                className="absolute right-[3px] num flex items-center justify-center"
                style={{
                  top: l.y - LABEL_H / 2,
                  height: LABEL_H,
                  padding: '0 4px',
                  fontSize: 9,
                  lineHeight: `${LABEL_H}px`,
                  fontWeight: 600,
                  color: l.color,
                  background: pal.card,
                  borderRadius: 3,
                  border: `1px solid ${l.color}55`,
                  whiteSpace: 'nowrap',
                }}
                title={l.shifted ? `${l.tag}网触发价 ${l.p.toFixed(3)}（与相邻档位接近，标签已上下避让）` : `${l.tag}网触发价 ${l.p.toFixed(3)}`}
              >
                {l.tag} {l.p.toFixed(3)}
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
