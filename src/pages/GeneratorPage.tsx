import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Coins,
  Grid2x2,
  Info,
  Layers,
  Percent,
  Plus,
  RefreshCw,
  Settings2,
  Shield,
  Sparkles,
  Trash2,
  TrendingDown,
  Undo2,
  Wallet,
  X,
  Zap,
} from 'lucide-react'
import { useStore } from '../store'
import type { AllocMode, EtfComputation, EtfPlan, GridSpec, RiskMode } from '../types'
import { Badge, Card, Modal, NumberField, SectionHeader, Segmented, SliderRow, Toggle, useToast } from '../components/ui'
import { Chart } from '../components/Chart'
import { OrderTicketCard, buildTicket } from '../components/OrderTicket'
import { AddEtfModal } from '../components/AddEtfModal'
import { ETF_MAP } from '../lib/demoData'
import { computeBasePct, money, pct, commissionLabel, round2, round4, clamp } from '../lib/fee'
import { computeSmartGrid, featuresOf, basisOf } from '../lib/smartGrid'
import { buildDrawdownCurve, computeEtfPlan, correlationWarnings, highCorrPairs, CORR_ALERT } from '../lib/engine'
import { CLASSIC_TEMPLATE, corrOf, customCorrPairs, getCorrOverride, isCorrApprox } from '../lib/demoData'
import { openPositionShares } from '../lib/trade'
import type { Palette } from '../lib/theme'

const num = (v: number) => v.toLocaleString('zh-CN')

/* ---------------------------- 相关性热力条 ---------------------------- */
function CorrHeat() {
  const { strategy, pal } = useStore()
  const codes = strategy.plans.filter((p) => p.enabled).map((p) => p.code)
  if (codes.length < 2) return null

  const color = (c: number) => {
    if (c > 0.85) return 'rgba(239,68,68,0.92)' // 高度同向（红牌）
    if (c > CORR_ALERT) return 'rgba(239,68,68,0.66)' // >0.70 高相关
    if (c > 0.45) return 'rgba(245,158,11,0.55)'
    if (c >= 0.2) return 'rgba(37,99,235,0.32)'
    if (c >= 0) return 'rgba(16,185,129,0.45)' // <0.20 低相关
    return 'rgba(16,185,129,0.8)' // 负相关
  }

  const cell = 34
  return (
    <div className="overflow-auto">
      <div className="inline-block">
        <div className="flex">
          <div style={{ width: 92 }} />
          {codes.map((c) => (
            <div
              key={c}
              className="text-[10px] muted text-center num"
              style={{ width: cell }}
              title={ETF_MAP[c]?.shortName}
            >
              {(ETF_MAP[c]?.shortName || c).replace('ETF', '').slice(0, 2)}
            </div>
          ))}
        </div>
        {codes.map((r) => (
          <div key={r} className="flex items-center">
            <div className="text-[10.5px] truncate pr-2" style={{ width: 92 }}>
              <span className="mono">{r}</span>{' '}
              <span className="muted">{ETF_MAP[r]?.shortName.replace('ETF', '')}</span>
            </div>
            {codes.map((c) => {
              const v = corrOf(r, c)
              const self = r === c
              return (
                <div key={c} style={{ width: cell, padding: 1 }}>
                  <div
                    className="flex items-center justify-center rounded-[3px] num"
                    style={{
                      height: 26,
                      background: self ? 'var(--hover)' : color(v),
                      color: self ? 'var(--muted)' : v > 0.45 ? '#fff' : 'var(--text)',
                      fontSize: 10,
                      fontWeight: 600,
                      boxShadow: !self && v > CORR_ALERT ? 'inset 0 0 0 1.5px #ef4444' : undefined,
                    }}
                    title={
                      isCorrApprox(r, c)
                        ? `${r} × ${c} = ${v.toFixed(2)}（无真实序列，按资产类别兜底）`
                        : `${r} × ${c} = ${v.toFixed(2)}（近 250 共同交易日皮尔逊）`
                    }
                  >
                    {isCorrApprox(r, c) ? `≈${v.toFixed(2)}` : v.toFixed(2)}
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      </div>
      <div className="flex items-center gap-3 mt-2 text-[10px] muted flex-wrap">
        <span className="flex items-center gap-1">
          <i className="w-2.5 h-2.5 rounded-[2px] inline-block" style={{ background: 'rgba(239,68,68,0.92)' }} />{' '}
          &gt;0.70 高相关（红牌，共用池易同时吃紧）
        </span>
        <span className="flex items-center gap-1">
          <i className="w-2.5 h-2.5 rounded-[2px] inline-block" style={{ background: 'rgba(37,99,235,0.32)' }} /> 0.20~0.70
          中性
        </span>
        <span className="flex items-center gap-1">
          <i className="w-2.5 h-2.5 rounded-[2px] inline-block" style={{ background: 'rgba(16,185,129,0.6)' }} />{' '}
          &lt;0.20 低相关 / 负相关（互补）
        </span>
        <span className="flex items-center gap-1">≈ 无真实序列，按资产类别兜底</span>
      </div>
      <div className="text-[10px] muted mt-1">
        口径：各标的近 250 个共同交易日的日收益率实时计算皮尔逊相关系数（随行情刷新自动更新）。
      </div>
    </div>
  )
}

/* --------------------------- 保守/激进对比卡 --------------------------- */
function ModeCard({
  title,
  mode,
  comp,
  active,
  onApply,
  pal,
}: {
  title: string
  mode: RiskMode
  comp: EtfComputation | null
  active: boolean
  onApply: () => void
  pal: Palette
}) {
  const accent = mode === 'aggressive' ? '#f59e0b' : '#2563eb'
  if (!comp) {
    return (
      <Card className="flex-1">
        <div className="text-[11px] muted">请先添加标的</div>
      </Card>
    )
  }
  const smallDepth = 1 - Math.pow(1 - comp.smallStep, comp.smallCount)
  const largeDepth = comp.largeStep * comp.largeCount

  return (
    <div
      className="flex-1 rounded-[10px] p-3.5"
      style={{
        background: 'var(--card)',
        border: `1px solid ${active ? accent : 'var(--border)'}`,
        boxShadow: active ? `0 0 0 1px ${accent}22` : 'none',
        position: 'relative',
      }}
    >
      <div className="flex items-center justify-between mb-2.5">
        <div className="flex items-center gap-1.5">
          {mode === 'aggressive' ? (
            <Zap size={14} style={{ color: accent }} />
          ) : (
            <Shield size={14} style={{ color: accent }} />
          )}
          <span className="text-[12.5px] font-semibold" style={{ color: accent }}>
            {title}
          </span>
        </div>
        {active && (
          <Badge color={accent} bg={`${accent}18`}>
            <Check size={10} /> 当前
          </Badge>
        )}
      </div>

      {/* 定制依据：让算法可追溯 */}
      <div
        className="px-2 py-1.5 rounded-[6px] mb-2.5 flex items-start gap-1.5"
        style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
        title={`${basisOf(comp.smart)}（目标抗跌深度 -${(comp.smart.targetDepth * 100).toFixed(1)}%，实际铺到 -${(comp.maxDrawdownDepth * 100).toFixed(1)}%）`}
      >
        <Sparkles size={10} className="mt-[2px] shrink-0" style={{ color: accent }} />
        <div className="text-[10px] leading-[1.5] num min-w-0" style={{ color: 'var(--muted)' }}>
          <span>依据：60日均振幅 </span>
          <b style={{ color: 'var(--text)' }}>{pct(comp.smart.atrPct, 1)}</b>
          <span> · 历史最大回撤 </span>
          <b style={{ color: 'var(--danger)' }}>-{pct(comp.smart.histMaxDD, 1)}</b>
          <span> · 当前分位 </span>
          <b style={{ color: 'var(--text)' }}>{comp.smart.percentile.toFixed(1)}%</b>
          <span> → 定制小网 </span>
          <b style={{ color: 'var(--small)' }}>{pct(comp.smart.small.step, 1)}</b>
          <span> / 大网 </span>
          <b style={{ color: 'var(--large)' }}>{pct(comp.smart.large.step, 1)}</b>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-2 mb-3">
        <Metric label="动态底仓" value={pct(comp.basePct, 1)} accent={accent} sub={`¥${money(comp.baseAmount, 0)}`} />
        <Metric
          label="剩余现金/配额"
          value={pct(1 - comp.basePct, 1)}
          sub={`¥${money(comp.cashAmount, 0)}`}
          accent="var(--muted)"
        />
        <Metric
          label="最大抗跌深度"
          value={`-${(comp.maxDrawdownDepth * 100).toFixed(1)}%`}
          accent="var(--danger)"
          sub={`最低 ${Math.min(
            ...comp.smallGrids.map((l) => l.buyPrice),
            ...comp.largeGrids.map((l) => l.buyPrice),
          ).toFixed(3)}`}
        />
        <Metric
          label="满铺预估净利"
          value={`¥${money(comp.totalExpectedProfit, 0)}`}
          accent={pal.up}
          sub={`小网 ${comp.smallGrids.length} + 大网 ${comp.largeGrids.length} 格`}
        />
      </div>

      <div className="space-y-1.5 mb-3">
        <GridLine
          color="var(--small)"
          label="小网"
          kind="等比"
          detail={`步长 ${pct(comp.smallStep, 2)} × ${comp.smallCount} 格`}
          extra={`覆盖 -${pct(smallDepth, 1)} 跌幅 · 预算 ¥${money(comp.smallBudget, 0)} · 每笔 ${num(comp.smallShares)} 份`}
        />
        <GridLine
          color="var(--large)"
          label="大网"
          kind="等差"
          detail={`步长 ${pct(comp.largeStep, 2)} × ${comp.largeCount} 格`}
          extra={`覆盖 -${pct(largeDepth, 1)} 跌幅 · 预算 ¥${money(comp.largeBudget, 0)} · 每笔 ${num(comp.largeShares)} 份`}
        />
      </div>

      <button
        className={`btn w-full justify-center ${active ? '' : 'btn-primary'}`}
        style={active ? { borderColor: accent, color: accent } : { background: accent, borderColor: accent }}
        onClick={onApply}
      >
        {active ? (
          <>
            <BadgeCheck size={13} /> 已应用此模式
          </>
        ) : (
          <>
            应用 {title} <ArrowRight size={13} />
          </>
        )}
      </button>
    </div>
  )
}

function Metric({
  label,
  value,
  sub,
  accent,
  hint,
}: {
  label: string
  value: string
  sub?: string
  accent: string
  hint?: string
}) {
  return (
    <div>
      <div className="text-[10px] muted flex items-center gap-1" title={hint}>
        {label}
        {hint && <Info size={9} className="opacity-50 shrink-0" />}
      </div>
      <div className="text-[15px] font-semibold num leading-tight" style={{ color: accent }}>
        {value}
      </div>
      {sub && (
        <div className="text-[10px] muted num truncate" title={sub}>
          {sub}
        </div>
      )}
    </div>
  )
}

function GridLine({
  color,
  label,
  kind,
  detail,
  extra,
}: {
  color: string
  label: string
  kind: string
  detail: string
  extra: string
}) {
  return (
    <div
      className="flex items-start gap-2 px-2 py-1.5 rounded-[6px]"
      style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
    >
      <span className="mt-[3px] w-1.5 h-1.5 rounded-full shrink-0" style={{ background: color }} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="text-[11.5px] font-semibold" style={{ color }}>
            {label}
          </span>
          <span className="text-[10px] muted">{kind}</span>
          <span className="text-[11px] num ml-auto">{detail}</span>
        </div>
        <div className="text-[10px] muted num mt-0.5 truncate">{extra}</div>
      </div>
    </div>
  )
}

/** 把单档资金换算成占该档总配额的比例（堆叠恒为 100%） */
function share(amount: number, b: { base: number; small: number; large: number; idle: number }) {
  const total = b.base + b.small + b.large + b.idle
  return total > 0 ? Number(((amount / total) * 100).toFixed(2)) : 0
}

function StepDot({ n, color = 'var(--base)' }: { n: number; color?: string }) {
  return (
    <span
      className="w-[22px] h-[22px] rounded-full inline-flex items-center justify-center text-[12px] font-bold num shrink-0"
      style={{ background: color, color: '#fff' }}
    >
      {n}
    </span>
  )
}

/* ============================== 主页面 ============================== */
export default function GeneratorPage() {
  const {
    strategy,
    portfolio,
    matched,
    updateStrategy,
    updatePlan,
    applyRiskMode,
    allocate,
    setWeight,
    removeEtf,
    loadTemplate,
    restorePlans,
    ui,
    setUi,
    pal,
    editEtf,
    setCorr,
    refreshQuotes,
    addTrade,
    confirmEnable,
  } = useStore()
  const toast = useToast()

  /* ---------- 模板确认 + 5 秒撤销 ---------- */
  const [tplAskOpen, setTplAskOpen] = useState(false)
  const [undoSnap, setUndoSnap] = useState<{ plans: EtfPlan[]; name: string; msg: string } | null>(null)
  const undoTimer = useRef<number | null>(null)
  const [showPro, setShowPro] = useState(false)

  useEffect(
    () => () => {
      if (undoTimer.current) window.clearTimeout(undoTimer.current)
    },
    [],
  )

  const startUndo = (plans: EtfPlan[], name: string, msg: string) => {
    if (undoTimer.current) window.clearTimeout(undoTimer.current)
    setUndoSnap({ plans, name, msg })
    undoTimer.current = window.setTimeout(() => setUndoSnap(null), 5000)
  }

  const runTemplate = (mode: 'switch' | 'append') => {
    const prev = loadTemplate(mode)
    const customKept = prev.plans.filter((p) => !CLASSIC_TEMPLATE.includes(p.code)).length
    startUndo(
      prev.plans,
      prev.name,
      mode === 'switch'
        ? `已勾选经典 3 标的${customKept ? `，保留 ${customKept} 只自选（未勾选）` : ''}`
        : `已追加经典模板${customKept ? `，现有 ${customKept} 只不变` : ''}`,
    )
    setTplAskOpen(false)
  }

  const onTemplateClick = () => {
    const hasOthers = strategy.plans.some((p) => !CLASSIC_TEMPLATE.includes(p.code))
    if (!hasOthers) {
      runTemplate('switch')
      return
    }
    setTplAskOpen(true)
  }

  const [addOpen, setAddOpen] = useState(false)
  const [editCode, setEditCode] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [priceEdit, setPriceEdit] = useState<string | null>(null)
  const [priceDraft, setPriceDraft] = useState('')

  const refreshAll = async () => {
    setRefreshing(true)
    const { ok, fail } = await refreshQuotes()
    setRefreshing(false)
    toast.show(fail ? `已更新 ${ok} 只，${fail} 只抓取失败（可用代理重试）` : `已刷新 ${ok} 只标的真实行情`)
  }

  const activeCode = ui.activeCode
  const activeComp = portfolio.etfs.find((e) => e.code === activeCode) || portfolio.etfs[0]
  const activePlan = strategy.plans.find((p) => p.code === (activeComp?.code || activeCode))
  const meta = activeComp?.meta
  const allocMode: AllocMode = strategy.allocMode ?? 'balanced'

  const warnings = useMemo(
    () => correlationWarnings(strategy.plans.filter((p) => p.enabled).map((p) => p.code)),
    [strategy.plans, portfolio],
  )

  /** 相关性体检（默认可见）：启用标的、高相关对、自定义相关性微调对 */
  const [corrOpen, setCorrOpen] = useState(false)
  const activeCodes = strategy.plans.filter((p) => p.enabled).map((p) => p.code)
  const highPairs = highCorrPairs(activeCodes)
  const customPairsInUse = customCorrPairs().filter((pr) =>
    strategy.plans.some((p) => p.enabled && p.code === pr.a),
  )

  const budget = activeComp?.budget ?? 0
  /* 保守 / 激进 两套测算（同一预算，参数按该标的特征各自智能定制）
     注意：meta 是就地变更的对象，引用不变，所以这里不用 useMemo */
  const conservativeComp =
    activePlan && meta
      ? computeEtfPlan(
          {
            ...activePlan,
            basePct: computeBasePct(meta.percentile, 'conservative'),
            basePctAuto: true,
            smallAuto: true,
            largeAuto: true,
          },
          meta,
          budget,
          strategy.fee,
          'conservative',
          false,
        )
      : null

  const aggressiveComp =
    activePlan && meta
      ? computeEtfPlan(
          {
            ...activePlan,
            basePct: computeBasePct(meta.percentile, 'aggressive'),
            basePctAuto: true,
            smallAuto: true,
            largeAuto: true,
          },
          meta,
          budget,
          strategy.fee,
          'aggressive',
          false,
        )
      : null

  const smartNow = meta ? computeSmartGrid(featuresOf(meta), meta.percentile, strategy.riskMode) : null

  const curve = useMemo(() => (activeComp ? buildDrawdownCurve(activeComp, 20, 0.5) : []), [activeComp])

  const chartOption = useMemo(
    () => ({
      animationDuration: 220,
      grid: { left: 8, right: 8, top: 30, bottom: 4, containLabel: true },
      legend: {
        top: 0,
        left: 0,
        itemWidth: 8,
        itemHeight: 8,
        textStyle: { color: pal.muted, fontSize: 10 },
        data: ['底仓', '小网', '大网', '闲置现金'],
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: pal.card,
        borderColor: pal.border,
        textStyle: { color: pal.text, fontSize: 11 },
        formatter: (params: any[]) => {
          const bucket = curve[params[0]?.dataIndex ?? 0]
          if (!bucket) return ''
          const total = bucket.base + bucket.small + bucket.large + bucket.idle
          const row = (name: string, amount: number) =>
            `${name}：¥${money(amount, 0)}（${((amount / (total || 1)) * 100).toFixed(1)}%）`
          return [
            `跌幅 <b>${bucket.label}</b> · 配额 ¥${money(total, 0)}`,
            row('底仓', bucket.base),
            row('小网', bucket.small),
            row('大网', bucket.large),
            row('闲置现金', bucket.idle),
          ].join('<br/>')
        },
      },
      xAxis: {
        type: 'category',
        data: curve.map((c) => c.label),
        axisLine: { lineStyle: { color: pal.border } },
        axisTick: { show: false },
        axisLabel: { color: pal.axisLabel, fontSize: 10, interval: 1 },
      },
      yAxis: {
        type: 'value',
        max: 100,
        splitLine: { lineStyle: { color: pal.gridLine } },
        axisLabel: { color: pal.axisLabel, fontSize: 10, formatter: (v: number) => `${v}%` },
      },
      series: [
        {
          name: '底仓',
          type: 'bar',
          stack: 'cap',
          data: curve.map((c) => share(c.base, c)),
          itemStyle: { color: pal.base },
          barMaxWidth: 26,
          emphasis: { focus: 'series' },
        },
        {
          name: '小网',
          type: 'bar',
          stack: 'cap',
          data: curve.map((c) => share(c.small, c)),
          itemStyle: { color: pal.small },
        },
        {
          name: '大网',
          type: 'bar',
          stack: 'cap',
          data: curve.map((c) => share(c.large, c)),
          itemStyle: { color: pal.large },
        },
        {
          name: '闲置现金',
          type: 'bar',
          stack: 'cap',
          data: curve.map((c) => share(c.idle, c)),
          itemStyle: { color: pal.cash, opacity: 0.4 },
        },
      ],
    }),
    [curve, pal],
  )

  if (!activePlan || !meta) {
    return (
      <div className="space-y-4">
        {toast.node}
        <AddEtfModal
          open={addOpen}
          editCode={editCode}
          onClose={() => setAddOpen(false)}
          onEdit={(code) => {
            setEditCode(code)
            setAddOpen(true)
          }}
        />
        <Card>
          <SectionHeader
            title="组合里还没有 ETF"
            sub="可以先套用「低相关经典模板」（恒生科技 + 上证红利 + 黄金），也可以自己输入 6 位代码添加"
            icon={<Grid2x2 size={14} />}
          />
          <div className="flex gap-2 flex-wrap">
            <button
              className="btn btn-primary h-8"
              onClick={() => {
                setEditCode(null)
                setAddOpen(true)
              }}
            >
              <Plus size={13} /> 添加标的
            </button>
            <button className="btn h-8" onClick={() => runTemplate('switch')}>
              <Sparkles size={13} /> 用经典模板开始
            </button>
          </div>
        </Card>
      </div>
    )
  }

  if (!activeComp) {
    return (
      <Card>
        <div className="text-[12px] muted">请先在下方勾选至少一只启用中的标的。</div>
      </Card>
    )
  }
  const active: EtfComputation = activeComp

  const applyMode = (mode: RiskMode) => {
    const smart = computeSmartGrid(featuresOf(meta), meta.percentile, mode)
    updatePlan(meta.code, {
      basePct: computeBasePct(meta.percentile, mode),
      basePctAuto: true,
      riskMode: mode,
      small: { ...smart.small },
      large: { ...smart.large },
      smallAuto: true,
      largeAuto: true,
    })
    toast.show(
      `已应用${mode === 'aggressive' ? '激进' : '保守'}参数：小网 ${pct(smart.small.step, 1)} × ${smart.small.count} 格 · 大网 ${pct(smart.large.step, 1)} × ${smart.large.count} 格`,
    )
  }

  /** 傻瓜模式里的风格按钮：一键把全局模式 + 所有标的都切过去 */
  const applyStyle = (mode: RiskMode) => {
    if (strategy.riskMode === mode) return
    applyRiskMode(mode)
    toast.show(mode === 'conservative' ? '已切换到 🛡️ 稳健省心版' : '已切换到 🚀 积极多赚版')
  }

  const addable = Object.keys(ETF_MAP).filter((c) => !strategy.plans.some((p) => p.code === c))
  // 预留 addable 供调试/扩展（避免未使用告警）
  void addable

  const effSmall: GridSpec = activeComp
    ? { step: activeComp.smallStep, count: activeComp.smallCount }
    : activePlan.small
  const effLarge: GridSpec = activeComp
    ? { step: activeComp.largeStep, count: activeComp.largeCount }
    : activePlan.large

  /* ---------- 今日操作清单用到的数字 ---------- */
  const heldShares = openPositionShares(matched)[active.code] ?? 0
  const needShares = Math.max(0, activeComp?.baseShares ?? 0) - heldShares
  const smallT = activeComp ? buildTicket(activeComp, 'small') : null
  const largeT = activeComp ? buildTicket(activeComp, 'large') : null
  const roleShare = activeComp ? (activeComp.budget / (strategy.totalCapital || 1)) * 100 : 0

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.show(`${label}已复制到剪贴板`)
    } catch {
      toast.show('复制失败，请手动选择文本')
    }
  }

  const recordBase = () => {
    if (needShares <= 0) {
      toast.show('当前已记入的底仓已满足要求，无需再记')
      return
    }
    addTrade({
      code: active.code,
      net: 'base',
      side: 'buy',
      price: meta.refPrice,
      shares: needShares,
      fee: 0,
      time: new Date().toISOString(),
      note: '建底仓（傻瓜模式一键记录）',
    })
    toast.show(`已记一笔底仓买入：${num(needShares)} 份 @ ${meta.refPrice.toFixed(3)}`)
  }

  const enableStrategy = () => {
    // 只固化策略规则、待触发网格与启用时间（5分钟自动记账的起点），不写入任何成交记录
    confirmEnable()
    toast.show('策略已启用：只保存规则与启用时间，没有生成任何成交单')
  }

  const styleActive = strategy.riskMode === 'conservative'
  const styleName = styleActive ? '🛡️ 稳健省心版' : '🚀 积极多赚版'
  const curComp = styleActive ? conservativeComp : aggressiveComp

  return (
    <div className="space-y-4">
      {toast.node}

      <AddEtfModal
        open={addOpen}
        editCode={editCode}
        onClose={() => setAddOpen(false)}
        onEdit={(code) => {
          setEditCode(code)
          setAddOpen(true)
        }}
      />

      {/* ===== 经典模板确认（不直接清空用户标的） ===== */}
      <Modal
        open={tplAskOpen}
        onClose={() => setTplAskOpen(false)}
        width={520}
        title="套用「低相关互补经典模板」"
        footer={
          <button className="btn" onClick={() => setTplAskOpen(false)}>
            取消
          </button>
        }
      >
        <div className="text-[12px] leading-relaxed" style={{ color: 'var(--text)' }}>
          当前组合里有{' '}
          <b className="num">{strategy.plans.filter((p) => !CLASSIC_TEMPLATE.includes(p.code)).length}</b>{' '}
          只自选标的（含你手动添加的 ETF）。模板只会调整勾选与权重，<b>不会删除</b>任何标的。请选择方式：
        </div>
        <div className="mt-3 space-y-2">
          <button
            className="w-full text-left p-2.5 rounded-[7px] transition-colors"
            style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
            onClick={() => runTemplate('switch')}
          >
            <div className="text-[12px] font-semibold flex items-center gap-1.5">
              <Check size={12} style={{ color: 'var(--base)' }} />
              仅切换勾选经典 3 标的
            </div>
            <div className="text-[10.5px] muted mt-0.5 leading-relaxed">
              恒生科技 / 上证红利 / 黄金 设为勾选，占比按「智能优先（安全边际×震荡收益）」自动分配；你的自选标的留在列表里但
              <b>暂时取消勾选</b>，随时勾回即可，参数不会被改动。
            </div>
          </button>
          <button
            className="w-full text-left p-2.5 rounded-[7px] transition-colors"
            style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
            onClick={() => runTemplate('append')}
          >
            <div className="text-[12px] font-semibold flex items-center gap-1.5">
              <Plus size={12} style={{ color: 'var(--cash)' }} />
              追加模板标的到当前组合
            </div>
            <div className="text-[10.5px] muted mt-0.5 leading-relaxed">
              现有标的全部保留，只把组合里缺少的模板标的补进来，占比按「智能优先」重新算。
            </div>
          </button>
        </div>
      </Modal>

      {/* ===== 撤销提示条（顶部通栏，5 秒） ===== */}
      {undoSnap &&
        createPortal(
          <div
            className="fixed z-[70] inset-x-0 top-0 animate-in"
            style={{
              background: 'var(--card)',
              borderBottom: '1px solid var(--border)',
              boxShadow: '0 2px 10px rgba(15,23,42,0.10)',
            }}
          >
            <div className="flex items-center gap-2 px-4 h-9 max-w-[1440px] mx-auto">
              <CheckCircle2 size={14} style={{ color: 'var(--cash)', flexShrink: 0 }} />
              <span className="text-[11.5px] font-semibold truncate" style={{ color: 'var(--text)' }}>
                {undoSnap.msg}
              </span>
              <span className="text-[10.5px] muted shrink-0 hidden sm:inline">· 5 秒内可一键还原组合与权重</span>
              <div className="ml-auto flex items-center gap-1.5 shrink-0">
                <button
                  className="btn h-6 px-2 text-[11px]"
                  style={{ color: 'var(--base)' }}
                  onClick={() => {
                    if (undoTimer.current) window.clearTimeout(undoTimer.current)
                    restorePlans(undoSnap.plans, undoSnap.name)
                    setUndoSnap(null)
                    toast.show('已恢复原组合与权重')
                  }}
                >
                  <Undo2 size={11} /> 撤销
                </button>
                <button
                  className="btn btn-ghost h-6 w-6 px-0 shrink-0"
                  onClick={() => {
                    if (undoTimer.current) window.clearTimeout(undoTimer.current)
                    setUndoSnap(null)
                  }}
                  title="关闭"
                >
                  <X size={11} className="muted" />
                </button>
              </div>
            </div>
            <div style={{ height: 2, background: 'var(--border)' }}>
              <div className="undo-countdown" style={{ height: 2, background: 'var(--cash)' }} />
            </div>
          </div>,
          document.body,
        )}

      {/* ======================= ① 资金 ======================= */}
      <Card>
        <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <StepDot n={1} />
              <span className="text-[13.5px] font-semibold">你打算拿多少钱来做？</span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="w-[180px]">
                <NumberField
                  value={strategy.totalCapital}
                  onChange={(v) => updateStrategy({ totalCapital: Math.max(10000, v) })}
                  step={10000}
                  prefix="¥"
                />
              </div>
              {[100000, 200000, 500000, 1000000].map((v) => (
                <button
                  key={v}
                  className="text-[11px] px-2 h-7 rounded-[6px] num"
                  style={{
                    background: strategy.totalCapital === v ? 'var(--base-bg)' : 'var(--bg)',
                    color: strategy.totalCapital === v ? 'var(--base)' : 'var(--muted)',
                    border: '1px solid var(--border)',
                    fontWeight: strategy.totalCapital === v ? 600 : 500,
                  }}
                  onClick={() => updateStrategy({ totalCapital: v })}
                >
                  {v / 10000}万
                </button>
              ))}
            </div>
          </div>
          <div className="text-[11px] muted leading-relaxed max-w-[460px] pb-1">
            这笔钱 = 买底仓 + 留作跌下去抄底的备用金，全组合共用。分配比例、底仓、网格参数都会自动算，
            <b style={{ color: 'var(--text)' }}>你不需要懂任何参数</b>。
          </div>
        </div>
      </Card>

      {/* ======================= ② 组合 ======================= */}
      <Card>
        <SectionHeader
          title="② 选你要做的 ETF"
          sub="3 只左右最稳 · 点「经典模板」一键配好低相关组合，或者输入 6 位代码自己加"
          icon={<Grid2x2 size={14} />}
          right={
            <>
              <button
                className="btn h-7"
                onClick={onTemplateClick}
                title="套用低相关互补经典模板（不会直接删除你的自选标的）"
              >
                <Sparkles size={12} /> 经典模板
              </button>
              <button className="btn h-7" onClick={refreshAll} title="重新抓取组合内全部标的的真实行情">
                <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} /> {refreshing ? '刷新中' : '刷新行情'}
              </button>
              <button
                className="btn btn-primary h-7"
                onClick={() => {
                  setEditCode(null)
                  setAddOpen(true)
                }}
              >
                <Plus size={12} /> 添加标的
              </button>
            </>
          }
        />

        {/* 智能分配比例工具条 */}
        <div
          className="flex items-center gap-2 flex-wrap rounded-[8px] px-2.5 py-2 mb-2.5"
          style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
        >
          <span className="text-[11.5px] font-semibold flex items-center gap-1.5">
            <Percent size={12} style={{ color: 'var(--base)' }} /> 各 ETF 资金比例
          </span>
          <Segmented
            value={(allocMode === 'custom' ? '' : allocMode) as any}
            options={[
              { value: 'balanced', label: '✨ 智能优先（推荐）', color: 'var(--base)' },
              { value: 'equal', label: '⚖️ 平均分配', color: 'var(--base)' },
            ]}
            onChange={(v) => allocate(v as AllocMode)}
          />
          {allocMode === 'custom' && (
            <>
              <Badge color="var(--warn)" bg="var(--large-bg)">
                自定义比例
              </Badge>
              <button className="btn btn-ghost h-6 px-1.5 text-[10.5px]" onClick={() => allocate('balanced')}>
                恢复智能分配
              </button>
            </>
          )}
          <span className="text-[10.5px] muted ml-auto">
            {allocMode === 'equal'
              ? '每只 ETF 平分，各占 1/N'
              : allocMode === 'custom'
                ? '拖动任意一只的滑块改比例，其余标的自动分摊剩下的，总和恒为 100%'
                : '安全边际 × 震荡收益：低估高弹多分，分位>70% 强制降权；红利/黄金等低相关稳压合计≥20%，单只≤40%，合计 100%'}
          </span>
        </div>

        <div className="space-y-1.5">
          {strategy.plans.map((p) => {
            const m = ETF_MAP[p.code]
            const comp = portfolio.etfs.find((e) => e.code === p.code)
            const active = (activeComp?.code || '') === p.code
            return (
              <div
                key={p.code}
                className="flex items-center gap-2 px-2.5 py-2 rounded-[7px] cursor-pointer transition-colors"
                style={{
                  background: active ? 'var(--hover)' : 'transparent',
                  border: `1px solid ${active ? 'var(--border)' : 'transparent'}`,
                  opacity: p.enabled ? 1 : 0.52,
                }}
                onClick={() => setUi({ activeCode: p.code })}
              >
                <input
                  type="checkbox"
                  checked={p.enabled}
                  onChange={(e) => {
                    const next = e.target.checked
                    if (!next && strategy.plans.filter((x) => x.enabled).length <= 1) {
                      toast.show('至少保留 1 只启用中的标的（否则没有可执行的策略）')
                      return
                    }
                    updatePlan(p.code, { enabled: next })
                  }}
                  onClick={(e) => e.stopPropagation()}
                  style={{ accentColor: 'var(--base)' }}
                />
                <div className="w-[122px] sm:w-[158px] shrink-0 min-w-0">
                  <div className="text-[12px] font-semibold leading-tight flex items-center gap-1.5">
                    <span className="mono">{p.code}</span>
                    <span className="truncate">{m?.shortName}</span>
                  </div>
                  <div className="text-[10px] muted">
                    {m?.category} · {m?.settlement}
                  </div>
                </div>
                <div className="w-[58px] sm:w-[74px] shrink-0 text-right">
                  {priceEdit === p.code ? (
                    <input
                      className="input h-[20px] px-1 text-[11px] num text-right"
                      autoFocus
                      value={priceDraft}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setPriceDraft(e.target.value)}
                      onBlur={() => {
                        const v = Number(priceDraft)
                        if (Number.isFinite(v) && v > 0) editEtf(p.code, { refPrice: v })
                        setPriceEdit(null)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                        if (e.key === 'Escape') setPriceEdit(null)
                      }}
                    />
                  ) : (
                    <div
                      className="text-[11px] num font-semibold underline decoration-dotted decoration-[var(--border)] underline-offset-2 cursor-text"
                      title="点击修改现价（自动重建 K 线）"
                      onClick={(e) => {
                        e.stopPropagation()
                        setPriceEdit(p.code)
                        setPriceDraft(String(m?.refPrice ?? 0))
                      }}
                    >
                      {m?.refPrice.toFixed(3)}
                    </div>
                  )}
                  <div
                    className="text-[10px] num"
                    title={
                      m?.dataSource === 'remote'
                        ? m?.listedShort
                          ? '上市不满3年，按全部历史计算（前复权收盘价 ≤ 现价的占比）'
                          : `近 3 年前复权价格分位（${m?.sampleDays ?? 0} 个交易日）`
                        : '内置演示参数；点「刷新行情」后按真实长周期分位计算'
                    }
                    style={{
                      color:
                        (m?.percentile ?? 0) < 20
                          ? 'var(--base)'
                          : (m?.percentile ?? 0) > 70
                            ? 'var(--warn)'
                            : 'var(--muted)',
                    }}
                  >
                    分位 {(m?.percentile ?? 0).toFixed(1)}%
                    {m?.listedShort ? '*' : ''}
                  </div>
                </div>
                <div className="flex-1 flex items-center gap-2 min-w-0">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={0.5}
                    value={p.weightPct}
                    disabled={!p.enabled}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setWeight(p.code, Number(e.target.value))}
                    style={{ minWidth: 70, flex: 1, maxWidth: 160 }}
                    title="拖动即进入自定义比例，其余标的自动分摊剩余部分"
                  />
                  <span className="text-[11px] num w-[46px] text-right" style={{ color: 'var(--base)', fontWeight: 600 }}>
                    {p.enabled ? `${p.weightPct.toFixed(1)}%` : '—'}
                  </span>
                </div>
                <div className="w-[72px] sm:w-[92px] shrink-0 text-right">
                  <div className="text-[11px] num">¥{money(comp?.budget ?? 0, 0)}</div>
                  <div className="text-[10px] muted num">底仓 {pct(p.basePct, 0)}</div>
                </div>
                <button
                  className="btn btn-ghost h-6 px-1 shrink-0"
                  onClick={(e) => {
                    e.stopPropagation()
                    removeEtf(p.code)
                  }}
                  title="移除"
                >
                  <Trash2 size={12} className="muted" />
                </button>
              </div>
            )
          })}
          {!strategy.plans.length && <div className="text-[11px] muted py-4">尚未添加标的</div>}
          {strategy.plans.some((p) => !p.enabled) && (
            <div className="text-[10px] muted mt-2 flex items-center gap-1">
              <Info size={10} />
              {strategy.plans.filter((p) => !p.enabled).length} 只未勾选：保留在你的列表里，但不参与预算测算与网格；勾选即恢复。
            </div>
          )}
        </div>
        {/* ===== 组合相关性体检（默认可见，一行白话结论 + 可展开完整矩阵） ===== */}
        <div className="mt-2.5">
          <div
            className="rounded-[8px] px-2.5 py-2 flex items-center gap-2 flex-wrap"
            style={{
              background: highPairs.length ? 'var(--large-bg)' : 'var(--cash-bg)',
              border: `1px solid ${highPairs.length ? 'rgba(245,158,11,0.5)' : 'rgba(16,185,129,0.38)'}`,
            }}
          >
            {activeCodes.length < 2 ? (
              <span className="text-[11.5px] muted flex items-center gap-1.5">
                <Info size={12} /> 至少勾选 2 只 ETF 才能做组合相关性体检
              </span>
            ) : highPairs.length ? (
              <>
                <AlertTriangle size={13} style={{ color: 'var(--warn)', flexShrink: 0 }} />
                <span className="text-[12px] font-semibold leading-snug" style={{ color: 'var(--warn)' }}>
                  ⚠️ 检测到 <span className="mono">{highPairs[0].a}</span> 与{' '}
                  <span className="mono">{highPairs[0].b}</span> 同向波动较高（相关系数{' '}
                  <span className="num">{highPairs[0].corr.toFixed(2)}</span>）
                  {highPairs.length > 1 ? ` 等 ${highPairs.length} 组` : ''}，共用池容易同时吃紧
                </span>
              </>
            ) : (
              <>
                <BadgeCheck size={13} style={{ color: 'var(--cash)', flexShrink: 0 }} />
                <span className="text-[12px] font-semibold" style={{ color: 'var(--cash)' }}>
                  ✅ 组合互补度
                  {portfolio.avgCorrelation < 0.2 ? '优秀' : portfolio.avgCorrelation < 0.45 ? '良好' : '中等'}（平均相关性{' '}
                  <span className="num">{portfolio.avgCorrelation.toFixed(2)}</span>），适合共用备用金池
                </span>
              </>
            )}
            {activeCodes.length >= 2 && (
              <button
                className="btn h-6 px-2 text-[11px] ml-auto shrink-0"
                onClick={() => setCorrOpen((v) => !v)}
              >
                {corrOpen ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                {corrOpen ? '收起相关系数矩阵' : '查看相关系数矩阵'}
              </button>
            )}
          </div>

          {corrOpen && activeCodes.length >= 2 && (
            <div
              className="rounded-[8px] p-3 mt-2"
              style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
            >
              <div className="flex items-center gap-2 flex-wrap mb-2">
                <span className="text-[11.5px] font-semibold flex items-center gap-1.5">
                  <Grid2x2 size={12} style={{ color: 'var(--base)' }} /> 相关系数矩阵（N×N）
                </span>
                <span className="text-[10.5px] muted">
                  越接近 1 越同涨同跌；越接近 0 或为负数越互补。「智能优先」分配已把低相关分散加权与稳压保底计入权重。
                </span>
              </div>
              <CorrHeat />
              {warnings.length > 0 && (
                <div className="mt-2.5 pt-2.5 space-y-1" style={{ borderTop: '1px solid var(--border)' }}>
                  {warnings.map((w, i) => (
                    <div key={i} className="text-[10.5px] leading-relaxed" style={{ color: 'var(--text)' }}>
                      · <b style={{ color: 'var(--danger)' }}>{w.title}</b> —— {w.detail}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="mt-2 text-[10px] muted num">
          已启用标的占比合计{' '}
          <b style={{ color: 'var(--text)' }}>
            {strategy.plans.filter((p) => p.enabled).reduce((s, p) => s + Math.max(0, p.weightPct), 0).toFixed(1)}%
          </b>
          · 总资金 ¥{money(strategy.totalCapital, 0)} · 权重之和严格等于 100%
        </div>
      </Card>

      {/* ======================= ③ 风格 ======================= */}
      <Card>
        <div className="flex items-center gap-2 mb-2.5">
          <StepDot n={3} />
          <span className="text-[13.5px] font-semibold">选一个你睡得着的风格</span>
          <span className="text-[10.5px] muted">随时能换，换完数字立即重算</span>
        </div>
        <div className="grid md:grid-cols-2 gap-3">
          {(
            [
              {
                mode: 'conservative' as RiskMode,
                emoji: '🛡️',
                title: '稳健省心版',
                tag: '怕跌选这个',
                desc: '底仓轻一点、跌了分批慢慢买，步长更宽少折腾；回撤更小，适合第一次做网格或不想天天看盘。',
                comp: conservativeComp,
                accent: 'var(--base)',
              },
              {
                mode: 'aggressive' as RiskMode,
                emoji: '🚀',
                title: '积极多赚版',
                tag: '不怕波动选这个',
                desc: '底仓重一点、网格更密，反弹时高抛更勤快；收益弹性大，但要能接受账面波动。',
                comp: aggressiveComp,
                accent: '#f59e0b',
              },
            ] as const
          ).map((s) => {
            const on = strategy.riskMode === s.mode
            return (
              <button
                key={s.mode}
                onClick={() => applyStyle(s.mode)}
                className="text-left rounded-[12px] p-3.5 transition-all"
                style={{
                  background: on ? 'var(--card)' : 'var(--bg)',
                  border: `2px solid ${on ? s.accent : 'var(--border)'}`,
                  boxShadow: on ? `0 0 0 3px ${s.accent}18` : 'none',
                }}
              >
                <div className="flex items-center gap-2">
                  <span className="text-[22px] leading-none">{s.emoji}</span>
                  <div className="min-w-0">
                    <div className="text-[15px] font-bold flex items-center gap-2" style={{ color: on ? s.accent : 'var(--text)' }}>
                      {s.title}
                      <span className="chip" style={{ background: on ? `${s.accent}1a` : 'var(--hover)', color: on ? s.accent : 'var(--muted)' }}>
                        {s.tag}
                      </span>
                    </div>
                  </div>
                  {on && (
                    <span className="ml-auto shrink-0 flex items-center gap-1 text-[11px] font-semibold" style={{ color: s.accent }}>
                      <Check size={13} /> 已选
                    </span>
                  )}
                </div>
                <div className="text-[11px] muted mt-1.5 leading-relaxed">{s.desc}</div>
                {s.comp && (
                  <div className="mt-2 pt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] num" style={{ borderTop: '1px solid var(--border)' }}>
                    <span>
                      底仓 <b style={{ color: s.accent }}>{pct(s.comp.basePct, 0)}</b>
                    </span>
                    <span>
                      小网 <b style={{ color: 'var(--small)' }}>{pct(s.comp.smallStep, 1)}×{s.comp.smallCount}</b> 格
                    </span>
                    <span>
                      大网 <b style={{ color: 'var(--large)' }}>{pct(s.comp.largeStep, 1)}×{s.comp.largeCount}</b> 格
                    </span>
                    <span className="muted">（按 {meta.code} 实时算）</span>
                  </div>
                )}
              </button>
            )
          })}
        </div>
      </Card>

      {/* ======================= 今日操作清单 ======================= */}
      <Card>
        <div className="flex items-start justify-between gap-2 flex-wrap mb-3">
          <div>
            <div className="section-title flex items-center gap-2 text-[15px]">
              <ClipboardList size={16} style={{ color: 'var(--cash)' }} />
              今日操作清单
              <Badge color="var(--base)" bg="var(--base-bg)">
                {meta.code} {meta.shortName}
              </Badge>
            </div>
            <div className="text-[11px] muted mt-0.5">
              风格 {styleName} · 该标的分配 {roleShare.toFixed(1)}%（约 ¥{money(budget, 0)}）· 下面两步照做就行
            </div>
          </div>
          <div className="flex gap-1.5">
            <button className="btn h-7" onClick={() => setUi({ page: 'chart' })}>
              看 K 线
            </button>
            <button className="btn btn-primary h-7" onClick={enableStrategy}>
              <Check size={12} /> 确认启用
            </button>
          </div>
        </div>

        {activePlan?.live && (
          <div
            className="rounded-[8px] px-2.5 py-2 mb-3 text-[10.5px] flex items-center gap-2 flex-wrap"
            style={{ background: 'var(--large-bg)', border: '1px solid rgba(245,158,11,0.38)' }}
          >
            <Info size={12} style={{ color: 'var(--warn)', flexShrink: 0 }} />
            <span>
              该标的已在「实盘记录本」微调实际运行策略（基准价/大小网/拐点补偿）：本页下方仍是
              <b>智能推荐参数</b>，实际执行触发价与条件单请以「网格清单」为准。
            </span>
            <button className="btn h-6 ml-auto" onClick={() => setUi({ page: 'orders' })}>
              去网格清单看实盘参数
            </button>
          </div>
        )}

        {/* 第 1 步：建底仓 */}
        <div
          className="rounded-[12px] p-4 mb-3"
          style={{ background: 'var(--base-bg)', border: '1.5px solid rgba(37,99,235,0.40)' }}
        >
          <div className="flex items-center gap-2 flex-wrap mb-1.5">
            <StepDot n={1} />
            <span className="text-[15px] font-bold" style={{ color: 'var(--base)' }}>
              开盘先买底仓
            </span>
            <span className="text-[10.5px] muted">只做一次 · 底仓不参与网格循环</span>
          </div>
          <div className="text-[21px] md:text-[25px] font-extrabold leading-tight" style={{ letterSpacing: '-0.01em' }}>
            买入 {active.code} {meta.shortName}{' '}
            <span style={{ color: 'var(--base)' }}>{num(activeComp?.baseShares ?? 0)} 份</span>
            <span className="text-[15px] muted font-semibold">，约 ¥{money(activeComp?.baseAmount ?? 0, 0)}</span>
          </div>
          <div className="text-[11.5px] muted mt-1.5 leading-relaxed">
            现价 {meta.refPrice.toFixed(3)} × {num(activeComp?.baseShares ?? 0)} 份（100 的整数倍）· 占该标的配额{' '}
            {pct(activeComp?.basePct ?? 0, 1)} · 占总资金{' '}
            {pct((activeComp?.baseAmount ?? 0) / (strategy.totalCapital || 1), 1)}
            <br />
            若已持有该 ETF，只需补足或确认当前持仓 ≥ {num(activeComp?.baseShares ?? 0)} 份即可；多出来的份数正好给卖出档当货源。
          </div>
          <div className="mt-2.5 flex items-center gap-2 flex-wrap">
            <button className="btn h-7" onClick={recordBase} title="按现价把底仓买入记进实盘流水（只在你点击时写入）">
              <Plus size={12} /> 记一笔底仓买入
            </button>
            <span className="text-[10.5px] muted num">
              {heldShares > 0
                ? needShares > 0
                  ? `已记入 ${num(heldShares)} 份 · 还需补 ${num(needShares)} 份`
                  : `已记入 ${num(heldShares)} 份 · 已满足`
                : '还没有持仓记录，买完记得记一笔'}
            </span>
          </div>
        </div>

        {/* 第 2 步：两张条件单 */}
        <div
          className="rounded-[12px] p-4"
          style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
        >
          <div className="flex items-center gap-2 flex-wrap mb-2.5">
            <StepDot n={2} color="var(--small)" />
            <span className="text-[15px] font-bold">打开券商 App，照抄这 2 个条件单</span>
            <span className="text-[10.5px] muted">
              每张单 6 个数字，逐项抄进去；点「复制两张」可一次拷走
            </span>
            <button
              className="btn h-7 ml-auto"
              onClick={() =>
                smallT &&
                largeT &&
                copy(`# 小网\n${smallT.text}\n\n# 大网\n${largeT.text}`, '两张条件单参数')
              }
            >
              复制两张
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {activeComp && (
              <>
                <OrderTicketCard comp={activeComp} net="small" onCopy={copy} highlight />
                <OrderTicketCard comp={activeComp} net="large" onCopy={copy} highlight />
              </>
            )}
          </div>
          <div className="mt-2.5 flex items-start gap-2 text-[10.5px] muted leading-relaxed">
            <CheckCircle2 size={12} className="shrink-0 mt-[2px]" style={{ color: 'var(--cash)' }} />
            <span>
              顺序建议：先挂大网单 → 再挂小网单 → 成交后到「实盘记录本」记一笔（默认自动识别归属，全账本实时联动）。
              券商条件单只在券商端执行，本工具不会替你下单，也不会自动生成任何成交记录。
            </span>
          </div>
        </div>

        <div className="mt-3 flex gap-2 flex-wrap">
          <button className="btn btn-primary h-8" onClick={enableStrategy}>
            <Check size={13} /> 确认启用（只保存规则，不生成成交单）
          </button>
          <button className="btn h-8" onClick={() => setUi({ page: 'orders' })}>
            <Layers size={13} /> 去网格清单看逐格点位与底仓指引
          </button>
          <button className="btn h-8" onClick={() => setUi({ page: 'chart' })}>
            <TrendingDown size={13} /> 去 K 线复盘检查是否破网
          </button>
        </div>
      </Card>

      {/* ======================= 专家微调（默认折叠） ======================= */}
      <div>
        <button
          className="btn w-full justify-center h-9"
          onClick={() => setShowPro((v) => !v)}
          style={{ background: 'var(--bg)', color: 'var(--muted)' }}
        >
          <Settings2 size={13} /> ⚙️ 专家微调参数（一般无需修改）
          {showPro ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>

        {showPro && (
          <div className="space-y-4 mt-3">
            {/* 费率 / 资金模式 */}
            <Card>
              <SectionHeader title="费率与资金模式" sub="默认值已适配多数券商（万0.8 免5、共用备用金池），不懂就别动" icon={<Coins size={14} />} />
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                <div>
                  <label className="label">资金模式</label>
                  <Segmented
                    value={strategy.capitalMode}
                    options={[
                      { value: 'shared', label: '共用备用金池', icon: <Wallet size={11} /> },
                      { value: 'standalone', label: '单标的独立池', icon: <Layers size={11} /> },
                    ]}
                    onChange={(v) => updateStrategy({ capitalMode: v })}
                  />
                  <div className="text-[10px] muted mt-1.5">
                    {strategy.capitalMode === 'shared'
                      ? '全组合共用一个资金池，卖出回流供其他标的加仓'
                      : '各标的现金互不串用，单标的额度封顶'}
                  </div>
                </div>
                <div>
                  <label className="label">佣金率（万分比）</label>
                  <div className="flex items-center gap-1.5">
                    <NumberField
                      value={round4(strategy.fee.commission * 10000)}
                      onChange={(v) => updateStrategy({ fee: { ...strategy.fee, commission: clamp(v / 10000, 0, 0.003) } })}
                      step={0.1}
                      suffix="‱"
                      width="flex-1 min-w-0"
                    />
                    <span className="chip" style={{ background: 'var(--hover)', color: 'var(--muted)' }}>
                      {commissionLabel(strategy.fee.commission)}
                    </span>
                  </div>
                  <div className="flex gap-1 mt-1.5">
                    {[0.8, 1, 2.5].map((v) => (
                      <button
                        key={v}
                        className="text-[10px] px-1.5 py-[1px] rounded-[4px] muted"
                        style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
                        onClick={() => updateStrategy({ fee: { ...strategy.fee, commission: v / 10000 } })}
                      >
                        万{v}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="label">过户费 / 规费</label>
                  <NumberField
                    value={round4(strategy.fee.transferFee * 10000)}
                    onChange={(v) => updateStrategy({ fee: { ...strategy.fee, transferFee: clamp(v / 10000, 0, 0.001) } })}
                    step={0.1}
                    suffix="‱"
                  />
                  <div className="mt-1.5">
                    <Toggle
                      checked={strategy.fee.minFiveExempt}
                      onChange={(v) => updateStrategy({ fee: { ...strategy.fee, minFiveExempt: v } })}
                      label={strategy.fee.minFiveExempt ? '免 5（无 5 元下限）' : '不免 5（最低 5 元）'}
                    />
                  </div>
                </div>
                <div>
                  <label className="label">共用池总额（0 = 自动汇总）</label>
                  <NumberField
                    value={strategy.sharedPoolTotal}
                    onChange={(v) => updateStrategy({ sharedPoolTotal: Math.max(0, v) })}
                    step={10000}
                    prefix="¥"
                  />
                  <div className="text-[10px] muted mt-1.5 flex items-center gap-1">
                    <Coins size={10} />
                    当前自动汇总 ¥{money(portfolio.totalCash, 0)}
                  </div>
                </div>
              </div>
            </Card>

            {/* 微调 + 压力测试 */}
            <div className="grid grid-cols-1 xl:grid-cols-[360px_minmax(0,1fr)] gap-4 items-start">
              <Card>
                <SectionHeader
                  title="实时微调"
                  sub={`${meta.code} · 预算 ¥${money(budget, 0)} · 拖动任一滑块即转手动`}
                  icon={<Settings2 size={14} />}
                  right={<Badge color="var(--muted)">实时联动</Badge>}
                />
                <div className="space-y-3.5">
                  <SliderRow
                    label="动态底仓比例"
                    value={activePlan.basePct}
                    min={0.05}
                    max={0.85}
                    step={0.01}
                    onChange={(v) => updatePlan(meta.code, { basePct: v, basePctAuto: false })}
                    format={(v) => pct(v, 1)}
                    hint="默认按长周期分位自动推导；拖动滑块即切换为手动覆盖"
                    accent="var(--base)"
                  />
                  <div className="flex items-center justify-between text-[10px] -mt-2">
                    <span className="muted">
                      {activePlan.basePctAuto === false
                        ? '手动覆盖中（不再随分位变化）'
                        : `自动：${meta.percentile.toFixed(1)}% 分位 → ${pct(
                            computeBasePct(meta.percentile, strategy.riskMode),
                            1,
                          )}`}
                    </span>
                    {activePlan.basePctAuto === false && (
                      <button
                        className="btn btn-ghost h-5 px-1.5 text-[10px]"
                        onClick={() => updatePlan(meta.code, { basePctAuto: true })}
                      >
                        恢复自动
                      </button>
                    )}
                  </div>
                  <div
                    className="rounded-[7px] px-2 py-1.5 flex items-start gap-1.5"
                    style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
                  >
                    <Sparkles
                      size={10}
                      className="mt-[3px] shrink-0"
                      style={{ color: smartNow?.mode === 'aggressive' ? 'var(--large)' : 'var(--base)' }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-[10px] leading-[1.5] num" style={{ color: 'var(--muted)' }}>
                        依据：60日均振幅 <b style={{ color: 'var(--text)' }}>{smartNow ? pct(smartNow.atrPct, 1) : '—'}</b>
                        {' · '}历史最大回撤 <b style={{ color: 'var(--danger)' }}>-{smartNow ? pct(smartNow.histMaxDD, 1) : '—'}</b>
                        {' · '}当前分位 <b style={{ color: 'var(--text)' }}>{meta.percentile.toFixed(1)}%</b>
                        {' → '}定制小网 <b style={{ color: 'var(--small)' }}>{smartNow ? pct(smartNow.small.step, 1) : '—'}</b>
                        {' / '}大网 <b style={{ color: 'var(--large)' }}>{smartNow ? pct(smartNow.large.step, 1) : '—'}</b>
                      </div>
                      <div className="text-[10px] mt-0.5 flex items-center gap-1.5 flex-wrap" style={{ color: 'var(--muted)' }}>
                        <span>
                          {activePlan.smallAuto === false || activePlan.largeAuto === false ? (
                            <span style={{ color: 'var(--warn)' }}>手动微调中（不再随行情自动重算）</span>
                          ) : (
                            '智能定制中：刷新行情 / 换风格后自动重算'
                          )}
                        </span>
                        {smartNow && (
                          <span className="num">
                            · 目标抗跌 -{pct(smartNow.targetDepth, 1)}（大网 {smartNow.large.count} 格
                            {smartNow.extended ? '，高波动已扩容' : ''}）
                          </span>
                        )}
                        {(activePlan.smallAuto === false || activePlan.largeAuto === false) && (
                          <button
                            className="btn btn-ghost h-5 px-1.5 text-[10px]"
                            style={{ color: 'var(--base)' }}
                            onClick={() =>
                              updatePlan(meta.code, {
                                small: { ...smartNow!.small },
                                large: { ...smartNow!.large },
                                smallAuto: true,
                                largeAuto: true,
                              })
                            }
                            title="清掉手动微调，回到按当前 K 线算出的智能推荐参数"
                          >
                            <Sparkles size={9} /> 恢复智能推荐
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  <div>
                    <SliderRow
                      label="小网步长（等比）"
                      value={effSmall.step}
                      min={0.005}
                      max={0.05}
                      step={0.001}
                      onChange={(v) => updatePlan(meta.code, { small: { ...effSmall, step: v }, smallAuto: false })}
                      format={(v) => pct(v, 1)}
                      hint="默认按 60 日均振幅智能定制；拖动即切换为手动"
                      accent="var(--small)"
                    />
                    <div className="mt-2.5">
                      <SliderRow
                        label="小网格数"
                        value={effSmall.count}
                        min={3}
                        max={20}
                        step={1}
                        onChange={(v) => updatePlan(meta.code, { small: { ...effSmall, count: v }, smallAuto: false })}
                        format={(v) => `${v} 格`}
                        accent="var(--small)"
                      />
                    </div>
                  </div>
                  <div>
                    <SliderRow
                      label="大网步长（等差）"
                      value={effLarge.step}
                      min={0.01}
                      max={0.15}
                      step={0.005}
                      onChange={(v) => updatePlan(meta.code, { large: { ...effLarge, step: v }, largeAuto: false })}
                      format={(v) => pct(v, 1)}
                      hint="默认按历史最大回撤 + 当前分位智能定制；拖动即切换为手动"
                      accent="var(--large)"
                    />
                    <div className="mt-2.5">
                      <SliderRow
                        label="大网格数"
                        value={effLarge.count}
                        min={1}
                        max={10}
                        step={1}
                        onChange={(v) => updatePlan(meta.code, { large: { ...effLarge, count: v }, largeAuto: false })}
                        format={(v) => `${v} 格`}
                        accent="var(--large)"
                      />
                    </div>
                  </div>
                  <SliderRow
                    label="小网占现金比例"
                    value={activePlan.smallShare}
                    min={0.1}
                    max={0.7}
                    step={0.005}
                    onChange={(v) => updatePlan(meta.code, { smallShare: v })}
                    format={(v) => pct(v, 1)}
                    hint="默认 37.5%（35%~40%），大网拿剩余"
                    accent="var(--small)"
                  />
                  <SliderRow
                    label="单标的抽水上限"
                    value={activePlan.maxPoolShare}
                    min={0.1}
                    max={1}
                    step={0.05}
                    onChange={(v) => updatePlan(meta.code, { maxPoolShare: v })}
                    format={(v) => pct(v, 0)}
                    hint="该标的可占用共用池的最高比例（默认 50%）"
                    accent="var(--cash)"
                  />
                </div>

                <div className="mt-3 pt-3 grid grid-cols-2 gap-2" style={{ borderTop: '1px solid var(--border)' }}>
                  <Metric
                    label="小网占用"
                    value={`¥${money(activeComp?.smallCapitalUsed ?? 0, 0)}`}
                    accent="var(--small)"
                    sub={`${activeComp?.smallGrids.filter((l) => l.shares > 0).length ?? 0} 格 · 每笔 ${num(activeComp?.smallShares ?? 0)} 份`}
                  />
                  <Metric
                    label="大网占用"
                    value={`¥${money(activeComp?.largeCapitalUsed ?? 0, 0)}`}
                    accent="var(--large)"
                    sub={`${activeComp?.largeGrids.filter((l) => l.shares > 0).length ?? 0} 格 · 每笔 ${num(activeComp?.largeShares ?? 0)} 份`}
                  />
                  <Metric label="闲置现金" value={`¥${money(activeComp?.idleCash ?? 0, 0)}`} accent="var(--cash)" sub="取整残差" />
                  <Metric
                    label="最深抗跌"
                    value={`-${((activeComp?.maxDrawdownDepth ?? 0) * 100).toFixed(1)}%`}
                    accent="var(--danger)"
                    sub={`底仓 ${num(activeComp?.baseShares ?? 0)} 份`}
                  />
                </div>

                <div className="mt-2 text-[10px] muted leading-relaxed">
                  口径说明：小网/大网按「非底仓现金」分配（小网 {pct(activePlan.smallShare, 1)} / 大网{' '}
                  {pct(1 - activePlan.smallShare, 1)}）；底仓 {pct(activePlan.basePct, 1)} + 网格现金 {pct(1 - activePlan.basePct, 1)} = 100%。
                </div>
              </Card>

              <Card>
                <SectionHeader
                  title="各跌幅档位下的资金分布"
                  sub="堆叠柱状图：越深跌幅，小网/大网逐格触发，现金逐级转换为持仓"
                  icon={<TrendingDown size={14} />}
                />
                <Chart option={chartOption as any} height={340} themeKey={`${ui.theme}-${ui.scheme}`} />
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <div className="px-2 py-1.5 rounded-[6px]" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
                    <div className="text-[10px] muted">-5% 时已投入</div>
                    <div className="text-[12.5px] font-semibold num">
                      {((curve.find((c) => Math.abs(c.depth - 0.05) < 0.013)?.deployedPct ?? 0) * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div className="px-2 py-1.5 rounded-[6px]" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
                    <div className="text-[10px] muted">-20% 时已投入</div>
                    <div className="text-[12.5px] font-semibold num">
                      {((curve.find((c) => Math.abs(c.depth - 0.2) < 0.013)?.deployedPct ?? 0) * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div className="px-2 py-1.5 rounded-[6px]" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
                    <div className="text-[10px] muted">满铺（-50%）</div>
                    <div className="text-[12.5px] font-semibold num">
                      {((curve[curve.length - 1]?.deployedPct ?? 0) * 100).toFixed(1)}%
                    </div>
                  </div>
                </div>
                <div className="mt-2 text-[10px] muted leading-relaxed">
                  横轴按 2.5% 跌幅步进；投入比例 =（底仓 + 该跌幅下已触发的网格买入金额）/ 该标的配额。柱子各段为「占配额比例」，四段合计恒为 100%。
                </div>
              </Card>
            </div>

            {/* 保守 / 激进 双模式对比 */}
            <Card>
              <SectionHeader
                title="保守 / 激进 双模式对比"
                sub={`每只标的用真实 K 线算出的振幅 / 波动 / 回撤单独定制大小网；${meta.code} 当前 ${meta.percentile.toFixed(1)}% 分位`}
                icon={<Layers size={14} />}
                right={
                  <Segmented
                    value={strategy.riskMode}
                    options={[
                      { value: 'conservative', label: '稳健全局', color: 'var(--base)' },
                      { value: 'aggressive', label: '积极全局', color: 'var(--large)' },
                    ]}
                    onChange={(v) => applyRiskMode(v as RiskMode)}
                  />
                }
              />
              <div className="flex flex-col lg:flex-row gap-3">
                <ModeCard
                  title="稳健省心版"
                  mode="conservative"
                  comp={conservativeComp}
                  active={activePlan.riskMode === 'conservative'}
                  onApply={() => applyMode('conservative')}
                  pal={pal}
                />
                <ModeCard
                  title="积极多赚版"
                  mode="aggressive"
                  comp={aggressiveComp}
                  active={activePlan.riskMode === 'aggressive'}
                  onApply={() => applyMode('aggressive')}
                  pal={pal}
                />
              </div>
              <div className="mt-2.5 pt-2.5 text-[10.5px] muted leading-relaxed" style={{ borderTop: '1px solid var(--border)' }}>
                <div>
                  小网（等比）：激进 step = clamp(round0.5%(ATR × 0.85), 1.0%, 3.5%) ／ 保守 step = clamp(round0.5%(ATR × 1.25), 1.5%, 4.5%)，
                  格数 = clamp(round(20% / step), 8, 14)。
                </div>
                <div className="mt-0.5">
                  大网（等差）：激进深度 = clamp(回撤 × (0.65 + 0.25 × 分位), 15%, 35%) ／ 保守深度 = clamp(回撤 × (0.85 + 0.35 × 分位), 22%, 50%)，
                  格数 5（年化波动 ≥28% 或回撤 ≥32% 自动扩到 6），step = round0.5%(深度 / 格数)。
                </div>
                <div className="mt-0.5">
                  底仓：激进 basePct = clamp(70 − 0.6 × 分位, 15, 70) ／ 保守 clamp(55 − 0.5 × 分位, 10, 55)。
                </div>
              </div>
            </Card>

            {/* 自定义标的相关性微调（完整矩阵已上移到组合区默认可见）+ 当前标的状态 */}
            <div
              className={`grid grid-cols-1 ${customPairsInUse.length ? 'xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]' : ''} gap-4`}
            >
              {customPairsInUse.length > 0 && (
                <Card>
                  <SectionHeader
                    title="相关性微调（自定义标的）"
                    sub="默认按近 250 日真实收益率算皮尔逊；无真实序列时按资产类别兜底，可手动覆盖"
                    icon={<Grid2x2 size={14} />}
                    right={<span className="text-[10px] muted">-1 ~ +1</span>}
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {customPairsInUse.slice(0, 8).map((pr) => {
                      const ov = getCorrOverride(pr.a, pr.b)
                      const approx = isCorrApprox(pr.a, pr.b)
                      return (
                        <div
                          key={`${pr.a}-${pr.b}`}
                          className="flex items-center gap-1.5 px-2 py-1 rounded-[6px]"
                          style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
                        >
                          <span className="text-[10.5px] truncate flex-1 min-w-0">
                            <span className="mono">{pr.a}</span>
                            <span className="muted"> × </span>
                            <span className="mono">{pr.b}</span>
                            {approx && <span className="muted"> (类别兜底)</span>}
                          </span>
                          <input
                            type="number"
                            className="input h-[22px] px-1 w-[54px] text-[11px] num text-right"
                            step={0.05}
                            min={-1}
                            max={1}
                            value={Number(pr.corr.toFixed(2))}
                            onChange={(e) => setCorr(pr.a, pr.b, Number(e.target.value))}
                          />
                          {ov !== undefined && (
                            <button
                              className="btn btn-ghost h-5 px-1 text-[10px]"
                              onClick={() => setCorr(pr.a, pr.b, null)}
                              title="恢复按类别兜底"
                            >
                              重置
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </Card>
              )}

              <Card>
                <SectionHeader
                  title="当前标的状态"
                  sub={`${meta.code} ${meta.name}`}
                  icon={<TrendingDown size={14} />}
                  right={
                    meta.dataSource === 'remote' ? (
                      <Badge color="var(--cash)" bg="var(--cash-bg)">
                        真实行情
                      </Badge>
                    ) : (
                      <Badge color="var(--muted)">演示数据</Badge>
                    )
                  }
                />
                <div className="grid grid-cols-2 gap-2">
                  <Metric
                    label="参考价"
                    value={meta.refPrice.toFixed(3)}
                    accent="var(--text)"
                    sub={`${meta.settlement} · ${meta.market === 'HK' ? '港股通' : 'A股'}`}
                  />
                  <Metric
                    label={meta.dataSource === 'remote' ? '长周期价格分位' : '估值分位（演示）'}
                    value={pct(meta.percentile / 100, 1)}
                    accent="var(--muted)"
                    sub={
                      meta.dataSource === 'remote'
                        ? `${meta.listedShort ? '上市不满3年，按全部历史' : `近 3 年 · ${meta.sampleDays ?? 0} 个交易日`}`
                        : meta.indexName
                    }
                    hint="前复权收盘价在近 3 年（750 交易日）区间中的分位：历史收盘价 ≤ 现价的占比。商品/债券/跨境等无 PE 的标的只能用价格分位。"
                  />
                  <Metric
                    label="年化波动率"
                    value={pct(meta.annualVol, 1)}
                    accent="var(--text)"
                    sub={meta.dataSource === 'remote' ? '近 250 日日收益' : '演示参数'}
                  />
                  <Metric
                    label="60 日均振幅（ATR）"
                    value={pct(activeComp?.feat.atrPct ?? 0, 1)}
                    accent="var(--small)"
                    sub="TR / 前收 均值 · 决定小网步长"
                    hint="真实波幅 TR = max(最高, 前收) − min(最低, 前收)；无高低价时用 |日涨跌幅| × 1.4 估算。近 60 个交易日均值。"
                  />
                  <Metric
                    label="历史最大回撤"
                    value={`-${pct(activeComp?.feat.histMaxDD ?? 0, 1)}`}
                    accent="var(--danger)"
                    sub={`全样本 ${activeComp?.feat.sampleDays ?? 0} 个交易日 · 决定抗跌深度`}
                    hint="从拉取到的全量前复权 K 线用峰谷法算出的真实最大回撤，已剔除复权断层造成的异常跳空。"
                  />
                  <Metric
                    label="近 1 年分位"
                    value={meta.pct1y !== undefined ? pct(meta.pct1y / 100, 1) : '—'}
                    accent="var(--muted)"
                    sub={meta.updatedAt ? `更新 ${new Date(meta.updatedAt).toLocaleDateString('zh-CN')}` : '未拉取行情'}
                  />
                </div>
              </Card>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
