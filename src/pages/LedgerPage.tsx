import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  History,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Upload,
  Wallet,
  X,
} from 'lucide-react'
import { useStore } from '../store'
import type { EtfPlan, LedgerTrade, LiveStrategy, NetKind, Side, Trade, TradeNet } from '../types'
import { ActionChip, Card, SectionHeader, Segmented, Select, NumberField, Modal, Toggle, useToast, Badge } from '../components/ui'
import { ETF_MAP } from '../lib/demoData'
import { calcFee, money, pct, round2, roundTick } from '../lib/fee'
import { isTradingNow } from '../lib/marketData'
import { openPositionShares } from '../lib/trade'
import { applyBackup, downloadBackup, parseBackup } from '../lib/backup'
import { fillNetsOf } from '../lib/basePrice'

const NET_LABEL: Record<NetKind, string> = { base: '底仓', small: '小网', large: '大网' }
const NET_COLOR: Record<NetKind, string> = { base: 'var(--base)', small: 'var(--small)', large: 'var(--large)' }
/** 买卖方向用中性蓝/橙，避免与 A 股红涨绿跌的盈亏数字混色 */
const DIR_BUY = '#3b82f6'
const DIR_SELL = '#f97316'
const SOURCE_LABEL: Record<string, string> = {
  auto: '自动同步 (1m K线)',
  calibrate: '持仓校准',
  demo: '演示数据',
  import: '历史存档',
}

interface LiveDraft {
  initialBasePrice: number
  smallLatestBasePrice: number
  largeLatestBasePrice: number
  autoResetBase: boolean
  smallStepPct: number
  smallCount: number
  smallShares: number
  largeUnit: 'pct' | 'abs'
  largeStepPct: number
  largeDiff: number
  largeCount: number
  largeShares: number
  turnCompOn: boolean
  turnCompPct: number
}

const num = (v: number) => v.toLocaleString('zh-CN')
const round2h = (v: number) => Math.round(v * 100) / 100
const round3h = (v: number) => roundTick(v)

/** 微调弹窗草稿预览：由草稿最新基准推导下一次买入 / 该格止盈卖出触发价（与引擎同公式） */
/** 下次买卖价：红「买」→ 绿「卖」一对，一眼看清在哪里买、在哪里卖 */
function NextPair({ buy, sell, last }: { buy: number; sell: number; last?: number }) {
  const hasLast = last !== undefined && last > 0
  return (
    <span className="inline-flex items-center gap-1 align-middle flex-wrap">
      <ActionChip
        side="buy"
        price={buy}
        size="sm"
        sub={hasLast && last <= buy + 0.0005 ? '买点已到' : undefined}
      />
      <span className="muted text-[10px]">→</span>
      <ActionChip
        side="sell"
        price={sell}
        size="sm"
        sub={hasLast && Math.abs(last - sell) <= 0.0005 ? '卖点已到' : undefined}
      />
    </span>
  )
}

function previewNext(
  base: number,
  net: 'small' | 'large',
  step: number,
  comp: number,
): { buy: number; sell: number } {
  const b = Math.max(0.001, base || 0)
  const s = Math.max(0.0005, step || 0)
  const c = Math.max(0, Math.min(0.05, comp || 0))
  const buy0 = roundTick(net === 'small' ? b * (1 - s) : b - b * s)
  const sell0 = roundTick(net === 'small' ? buy0 / (1 - s) : buy0 + b * s)
  return {
    buy: c > 0 ? roundTick(buy0 * (1 - c)) : buy0,
    sell: c > 0 ? roundTick(sell0 * (1 + c)) : sell0,
  }
}
const toLocalInput = (iso: string) => {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export default function LedgerPage() {
  const {
    strategy,
    trades,
    matched,
    livePortfolio,
    pool,
    kpi,
    addTrade,
    updateTrade,
    deleteTrade,
    seedDemoTrades,
    clearTrades,
    autoSync,
    autoSyncing,
    syncReport,
    quoteAt,
    refreshLiveQuotes,
    syncFiveMin,
    syncFullToday,
    setAutoOnOpen,
    setAutoRefresh,
    calibrateHoldings,
    ui,
    setUi,
    setLiveStrategy,
    syncLiveBasePrice,
    restoreLiveStrategy,
  } = useStore()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const backupRef = useRef<HTMLInputElement>(null)
  const [calOpen, setCalOpen] = useState(false)
  const [calTargets, setCalTargets] = useState<Record<string, { shares: string; price: string }>>({})
  const [editing, setEditing] = useState<LedgerTrade | null>(null)
  const [editForm, setEditForm] = useState<{ price: number; shares: number; fee: number; time: string; note: string }>({
    price: 0,
    shares: 0,
    fee: 0,
    time: '',
    note: '',
  })
  const [liveOpen, setLiveOpen] = useState(false)
  const [liveDraft, setLiveDraft] = useState<LiveDraft>({
    initialBasePrice: 1,
    smallLatestBasePrice: 1,
    largeLatestBasePrice: 1,
    autoResetBase: true,
    smallStepPct: 2,
    smallCount: 8,
    smallShares: 1000,
    largeUnit: 'pct',
    largeStepPct: 5,
    largeDiff: 0.02,
    largeCount: 5,
    largeShares: 2000,
    turnCompOn: false,
    turnCompPct: 0.3,
  })
  const [logCode, setLogCode] = useState<string | null>(null)
  const [syncBasePrice, setSyncBasePrice] = useState(true)
  const [liveEditCode, setLiveEditCode] = useState<string | null>(null)
  const [liveExpanded, setLiveExpanded] = useState<string | null>(null)
  const [syncExpanded, setSyncExpanded] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)

  const codes = strategy.plans.map((p) => p.code)
  const [form, setForm] = useState<{
    code: string
    net: TradeNet
    side: Side
    price: number
    shares: number
    fee: number
    time: string
  }>({
    code: codes[0] || '513180',
    net: 'auto',
    side: 'buy',
    price: ETF_MAP[codes[0] || '513180']?.refPrice ?? 1,
    shares: 1000,
    fee: 0,
    time: new Date().toISOString().slice(0, 16),
  })

  const theoryFee = calcFee(round2(form.price * form.shares), strategy.fee)

  /* 共用池 / 底仓回笼流水（由联动账本按实际归属拆分） */
  const poolFlows = useMemo(() => {
    return [...matched.ledgerTrades]
      .reverse()
      // 零份数的「成本校准」单只改持仓成本金额，不在交易流水表里占一行
      .filter((t) => !(t.source === 'calibrate' && t.shares === 0))
      .map((t) => {
        const amount = round2(t.price * t.shares)
        const feeOf = (sh: number) => (t.shares > 0 ? round2((t.fee / t.shares) * sh) : 0)
        const gridShares = t.allocations.filter((a) => a.kind === 'grid').reduce((s, a) => s + a.shares, 0)
        const baseSellShares = t.allocations
          .filter((a) => a.kind === 'base-sell' || a.kind === 'orphan-sell')
          .reduce((s, a) => s + a.shares, 0)
        const swingBuyShares = t.allocations
          .filter((a) => a.kind === 'base-swing')
          .reduce((s, a) => s + a.shares, 0)
        const delta = gridShares
          ? (t.side === 'buy' ? -1 : 1) * (round2(t.price * gridShares) + feeOf(gridShares))
          : 0
        const baseDelta = baseSellShares
          ? round2(t.price * baseSellShares) - feeOf(baseSellShares)
          : swingBuyShares
            ? -(round2(t.price * swingBuyShares) + feeOf(swingBuyShares))
            : 0
        return { ...t, amount, delta, baseDelta }
      })
  }, [matched.ledgerTrades])

  const realized = matched.realizedByCode

  /* 持仓拆分：底仓 / 小网 / 大网（由唯一真相账本按总持仓守恒推导） */
  const positions = useMemo(() => {
    return strategy.plans
      .filter((p) => p.enabled)
      .map((p) => {
        const meta = ETF_MAP[p.code]
        const ps = matched.positionsByCode[p.code] ?? {
          code: p.code,
          totalShares: 0,
          baseShares: 0,
          smallShares: 0,
          largeShares: 0,
          gridShares: 0,
          baseCost: 0,
          smallCost: 0,
          largeCost: 0,
          gridCost: 0,
          initialBaseCost: 0,
          conserved: true,
        }
        const base = { shares: ps.baseShares, cost: ps.baseCost }
        const grid = { shares: ps.gridShares, cost: ps.gridCost }
        const cost = round2(ps.baseCost + ps.gridCost)
        const px = meta?.refPrice ?? 0
        const mv = round2(ps.totalShares * px)
        const target = livePortfolio.etfs.find((e) => e.code === p.code)?.baseShares ?? 0
        const anomaly = matched.anomalies.find((a) => a.code === p.code)
        return {
          code: p.code,
          name: meta?.shortName ?? p.code,
          px,
          base,
          grid,
          smallShares: ps.smallShares,
          largeShares: ps.largeShares,
          totalShares: ps.totalShares,
          initialBaseCost: ps.initialBaseCost,
          conserved: ps.conserved,
          anomaly,
          mv,
          cost,
          pnl: round2(mv - cost),
          recycled: matched.baseRecycledCash[p.code] ?? 0,
          target,
          ready: target > 0 ? Math.min(1, Math.max(0, base.shares) / target) : 0,
        }
      })
  }, [strategy.plans, matched, livePortfolio])

  /* ---------- 全局筛选（吸顶「全部 / 某只 ETF」）：持仓拆分 / 交易流水 / 自动配对同步只看这一只 ---------- */
  const filterCode = livePortfolio.etfs.some((e) => e.code === ui.activeCode) ? ui.activeCode : ''
  const shownPositions = filterCode ? positions.filter((p) => p.code === filterCode) : positions
  const shownFlows = filterCode ? poolFlows.filter((t) => t.code === filterCode) : poolFlows
  const shownMatches = filterCode ? matched.matches.filter((m) => m.code === filterCode) : matched.matches
  // 已完成配对 = 网格低吸高抛配对 + 底仓高抛→回落回补波段（先卖后买同样算一个完整波段）
  const shownBaseSwings = filterCode
    ? matched.baseSwingMatches.filter((m) => m.code === filterCode)
    : matched.baseSwingMatches
  const shownPairs = [...shownMatches, ...shownBaseSwings].sort(
    (a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt),
  )
  const shownPairsProfit = round2(shownPairs.reduce((s, m) => s + m.netProfit, 0))

  /* ---------- 双通道展示：实时快照 / 1m 覆盖 ---------- */
  const tradingNow = isTradingNow()
  const warnedCodes = livePortfolio.etfs.filter((e) => autoSync.codes[e.code]?.coverage?.warning)
  const coverageText = (code: string) => {
    const c = autoSync.codes[code]?.coverage
    const st = autoSync.codes[code]
    const ts = c?.toTs ?? (st?.lastSyncedAt ? Date.parse(st.lastSyncedAt) : NaN)
    const when = Number.isFinite(ts)
      ? new Date(ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      : '未同步'
    if (!c && !st?.lastSyncedAt) return `${code} · 未同步`
    const mode =
      c?.mode === '1m+5m'
        ? '1m 精细 + 5m 补缺'
        : c?.mode === '5m'
          ? '5m 兜底'
          : '1m 精细模式'
    return `${code} · 已同步至 ${when} · ${mode}`
  }

  /* ---------- 1 分钟自动记账：打开页面自动同步一次 ---------- */
  const openSharesMap = useMemo(() => openPositionShares(matched), [matched])

  /* ---------- 当前运行中实盘策略（按吸顶切换栏的 activeCode 联动） ---------- */
  const active = livePortfolio.etfs.find((e) => e.code === ui.activeCode) || livePortfolio.etfs[0]
  const logPlan = logCode ? strategy.plans.find((p) => p.code === logCode) : undefined

  /** 某组成交价区间：下限=最深买入档；上限=max(该网基准价×1.25, 最高高抛卖出档) */
  const compRange = (comp: NonNullable<typeof active>, net: 'small' | 'large') => {
    const down = (net === 'small' ? comp.smallGrids : comp.largeGrids).filter((g) => g.shares > 0)
    const ups = (net === 'small' ? comp.smallUpGrids : comp.largeUpGrids).filter((g) => g.shares > 0)
    const base = net === 'small' ? comp.smallLatestBasePrice : comp.largeLatestBasePrice
    const low = down.length ? Math.min(...down.map((g) => g.buyPrice)) : base
    const upHigh = ups.length ? Math.max(...ups.map((g) => g.sellPrice)) : 0
    const high = Math.max(roundTick(base * 1.25), upHigh)
    return { low, high, upCount: ups.length }
  }

  const setDraftSmallBase = (v: number) => {
    setLiveDraft((d) => ({
      ...d,
      smallLatestBasePrice: Math.max(0.001, Number.isFinite(v) ? v : d.smallLatestBasePrice),
    }))
  }
  const setDraftLargeBase = (v: number) => {
    setLiveDraft((d) => {
      const base = Math.max(0.001, Number.isFinite(v) ? v : d.largeLatestBasePrice)
      if (d.largeUnit === 'pct') {
        return { ...d, largeLatestBasePrice: base, largeDiff: round3h((base * d.largeStepPct) / 100) }
      }
      return { ...d, largeLatestBasePrice: base, largeStepPct: round2h((d.largeDiff / base) * 100) }
    })
  }
  /** 改初始基准：没有对应网成交时，该网最新基准自动跟随初始基准（有成交则保持最新一笔成交价） */
  const setDraftInitialBase = (v: number) => {
    setLiveDraft((d) => {
      const base = Math.max(0.001, Number.isFinite(v) ? v : d.initialBasePrice)
      const nextSmall = editHasFill.small ? d.smallLatestBasePrice : base
      const nextLarge = editHasFill.large ? d.largeLatestBasePrice : base
      const largeDiff =
        d.largeUnit === 'pct' ? round3h((nextLarge * d.largeStepPct) / 100) : d.largeDiff
      return {
        ...d,
        initialBasePrice: base,
        smallLatestBasePrice: nextSmall,
        largeLatestBasePrice: nextLarge,
        largeDiff,
      }
    })
  }
  /** 一键对齐底仓成交均价：同时写入小网 / 大网两个「最新基准」草稿（初始基准不动） */
  const setDraftBothBases = (v: number) => {
    if (!(v > 0)) return
    setLiveDraft((d) => {
      const base = Math.max(0.001, v)
      const largeDiff = d.largeUnit === 'pct' ? round3h((base * d.largeStepPct) / 100) : d.largeDiff
      return { ...d, smallLatestBasePrice: base, largeLatestBasePrice: base, largeDiff }
    })
  }

  const baseAvgOf = (code: string) => {
    const p = positions.find((x) => x.code === code)
    return p && p.base.shares > 0 ? round3h(p.base.cost / p.base.shares) : 0
  }

  const openLiveEdit = (target: NonNullable<typeof active>) => {
    const plan = strategy.plans.find((p) => p.code === target.code)
    if (!plan) return
    const live = plan.live
    const usingAbs = live?.largeDiff != null && live.largeDiff > 0
    const smallBase = target.smallLatestBasePrice
    const largeBase = target.largeLatestBasePrice
    const pctV = round2h(target.largeStep * 100)
    setLiveEditCode(target.code)
    setLiveDraft({
      initialBasePrice: target.initialBasePrice,
      smallLatestBasePrice: smallBase,
      largeLatestBasePrice: largeBase,
      autoResetBase: plan.autoResetBase !== false,
      smallStepPct: round2h(target.smallStep * 100),
      smallCount: target.smallCount,
      smallShares: target.smallShares,
      largeUnit: usingAbs ? 'abs' : 'pct',
      largeStepPct: pctV,
      largeDiff: round3h(usingAbs ? (live?.largeDiff ?? 0) : largeBase * target.largeStep),
      largeCount: target.largeCount,
      largeShares: target.largeShares,
      turnCompOn: !!live?.turnCompOn,
      turnCompPct: round2h((live?.turnComp ?? 0.003) * 100),
    })
    setLiveOpen(true)
  }

  const editComp = (liveEditCode ? livePortfolio.etfs.find((e) => e.code === liveEditCode) : undefined) || active
  const editPlan = editComp ? strategy.plans.find((p) => p.code === editComp.code) : undefined
  const editBaseAvg = editComp ? baseAvgOf(editComp.code) : 0
  const editHasFill = (() => {
    const out = { small: false, large: false }
    if (!editComp) return out
    for (const t of matched.ledgerTrades) {
      if (t.code !== editComp.code || t.source === 'demo') continue
      for (const n of fillNetsOf(t)) out[n] = true
    }
    return out
  })()
  const draftCompRatio = liveDraft.turnCompOn
    ? Math.min(0.05, Math.max(0.0001, liveDraft.turnCompPct / 100))
    : 0
  const draftSmallStep = Math.min(0.15, Math.max(0.0005, liveDraft.smallStepPct / 100))
  const draftSmallNext = previewNext(liveDraft.smallLatestBasePrice, 'small', draftSmallStep, draftCompRatio)
  const draftLargeStep =
    liveDraft.largeUnit === 'abs'
      ? Math.min(0.5, Math.max(0.0005, liveDraft.largeDiff / Math.max(0.001, liveDraft.largeLatestBasePrice)))
      : Math.min(0.5, Math.max(0.0005, liveDraft.largeStepPct / 100))
  const draftLargeNext = previewNext(liveDraft.largeLatestBasePrice, 'large', draftLargeStep, draftCompRatio)

  const saveLiveEdit = () => {
    if (!editComp) return
    const initialBase = Math.max(0.001, liveDraft.initialBasePrice || editComp.initialBasePrice)
    const smallBase = Math.max(0.001, liveDraft.smallLatestBasePrice || editComp.smallLatestBasePrice)
    const largeBase = Math.max(0.001, liveDraft.largeLatestBasePrice || editComp.largeLatestBasePrice)
    const smallStep = Math.min(0.15, Math.max(0.0005, liveDraft.smallStepPct / 100))
    const smallCount = Math.min(20, Math.max(1, Math.round(liveDraft.smallCount)))
    const smallShares = Math.max(100, Math.round(liveDraft.smallShares / 100) * 100)
    const largeStep =
      liveDraft.largeUnit === 'abs'
        ? Math.min(0.5, Math.max(0.0005, liveDraft.largeDiff / largeBase))
        : Math.min(0.5, Math.max(0.0005, liveDraft.largeStepPct / 100))
    const largeDiffAbs =
      liveDraft.largeUnit === 'abs' ? Math.max(0.001, roundTick(liveDraft.largeDiff)) : undefined
    const largeCount = Math.min(20, Math.max(1, Math.round(liveDraft.largeCount)))
    const largeShares = Math.max(100, Math.round(liveDraft.largeShares / 100) * 100)
    const turnComp = Math.min(0.05, Math.max(0.0001, (liveDraft.turnCompPct || 0.3) / 100))
    const live: LiveStrategy = {
      smallStep: Number(smallStep.toFixed(4)),
      smallCount,
      smallShares,
      largeStep: Number(largeStep.toFixed(4)),
      largeDiff: largeDiffAbs,
      largeCount,
      largeShares,
      turnCompOn: liveDraft.turnCompOn,
      turnComp: Number(turnComp.toFixed(4)),
    }
    const summary =
      `实盘微调：初始基准 ${initialBase.toFixed(3)}；小网最新基准 ${smallBase.toFixed(3)}、大网最新基准 ${largeBase.toFixed(3)}（成交后自动更新${liveDraft.autoResetBase ? '开' : '关'}）；` +
      `小网 ${(smallStep * 100).toFixed(2)}%×${smallCount}格/${smallShares.toLocaleString()}份；` +
      `大网 ${(largeStep * 100).toFixed(2)}%（约${roundTick(largeStep * largeBase).toFixed(3)}元）×${largeCount}格/${largeShares.toLocaleString()}份；` +
      `拐点补偿${liveDraft.turnCompOn ? ` ${(turnComp * 100).toFixed(2)}%` : '关'}（历史流水不变）`
    setLiveStrategy(editComp.code, live, summary, {
      initialBasePrice: roundTick(initialBase),
      smallLatestBasePrice: roundTick(smallBase),
      largeLatestBasePrice: roundTick(largeBase),
      autoResetBase: liveDraft.autoResetBase,
    })
    setLiveOpen(false)
    toast.show('已保存实盘微调：初始基准 / 小网最新基准 / 大网最新基准与后续触发线已同步锁定（历史流水未改动）')
  }

  const formComp = livePortfolio.etfs.find((e) => e.code === form.code)
  const formBasePrice = formComp?.smallLatestBasePrice ?? ETF_MAP[form.code]?.refPrice ?? 0
  const formBasePriceLarge = formComp?.largeLatestBasePrice ?? formBasePrice
  const basePriceMismatch =
    Math.abs((form.price || 0) - formBasePrice) > 1e-4 || Math.abs((form.price || 0) - formBasePriceLarge) > 1e-4
  const formPlan = strategy.plans.find((p) => p.code === form.code)
  const formBaseAvg = (() => {
    const p = positions.find((x) => x.code === form.code)
    return p && p.base.shares > 0 ? round3h(p.base.cost / p.base.shares) : 0
  })()

  const autoRan = useRef(false)
  useEffect(() => {
    if (!autoSync.autoOnOpen || autoRan.current) return
    autoRan.current = true
    let alive = true
    syncFiveMin().then((r) => {
      if (alive && r.added > 0) toast.show(r.message)
    })
    return () => {
      alive = false
    }
  }, [autoSync.autoOnOpen, syncFiveMin, toast])

  /** 点击持仓/流水中的标的 → 直达「K线复盘」分时视图核对真实买卖点 */
  const openChart = (code: string) => setUi({ activeCode: code, page: 'chart', chartPeriod: 'intraday' })

  const doExportBackup = () => {
    const r = downloadBackup()
    toast.show(`已导出备份 ${r.filename}（${r.plans} 个标的 · ${r.trades} 笔流水）`)
  }

  const doImportBackup = async (f: File) => {
    try {
      const b = parseBackup(await f.text())
      const ok = window.confirm(
        `确认导入备份并覆盖当前工作区？\n\n备份时间：${new Date(b.exportedAt).toLocaleString('zh-CN')}\n包含 ${b.strategy.plans.length} 个标的、${b.trades.length} 笔流水。\n\n当前本地数据将被替换，建议先导出一份当前备份。`,
      )
      if (!ok) return
      applyBackup(b)
      window.location.reload()
    } catch (e: any) {
      toast.show(`导入失败：${e?.message ?? e}`)
    }
  }

  const openCalibrate = () => {
    const init: Record<string, { shares: string; price: string }> = {}
    for (const e of livePortfolio.etfs) {
      const ps = matched.positionsByCode[e.code]
      const cur = openSharesMap[e.code] ?? 0
      const curCost = round2((ps?.baseCost ?? 0) + (ps?.gridCost ?? 0))
      init[e.code] = {
        shares: String(cur),
        price: cur > 0 ? (curCost / cur).toFixed(3) : '',
      }
    }
    setCalTargets(init)
    setCalOpen(true)
  }

  const openEdit = (t: LedgerTrade) => {
    setEditing(t)
    setEditForm({
      price: t.price,
      shares: t.shares,
      fee: t.fee,
      time: toLocalInput(t.time),
      note: t.note ?? '',
    })
  }

  return (
    <div className="space-y-4">
      {toast.node}

      {/* ====================== 当前运行中实盘策略（默认一行摘要，可展开明细） ====================== */}
      <Card pad={false}>
        <div className="px-3.5 pt-2.5 pb-1 flex items-center justify-between gap-2 flex-wrap">
          <div className="section-title flex items-center gap-1.5">
            <SlidersHorizontal size={14} className="muted" /> 当前运行中实盘策略
            {filterCode && (
              <Badge color="var(--base)" bg="var(--base-bg)">
                仅看 <span className="mono">{filterCode}</span>
              </Badge>
            )}
          </div>
          <span className="text-[10px] muted">
            点吸顶栏选某只可单独查看；微调只改后续触发线，不重算历史流水
          </span>
        </div>

        {livePortfolio.etfs.length ? (
          livePortfolio.etfs
            .filter((c) => !filterCode || c.code === filterCode)
            .map((comp) => {
              const plan: EtfPlan | undefined = strategy.plans.find((p) => p.code === comp.code)
              const logs = plan?.liveLog ?? []
              const expanded = liveExpanded === comp.code
              const baseRec = positions.find((x) => x.code === comp.code)?.base.shares ?? 0
              const baseAvg = baseAvgOf(comp.code)
              const smRange = compRange(comp, 'small')
              const lgRange = compRange(comp, 'large')
              return (
                <div key={comp.code} style={{ borderTop: '1px solid var(--border)' }}>
                  {/* 一行摘要横栏 */}
                  <div className="px-3.5 py-2 flex items-center gap-x-2.5 gap-y-1.5 flex-wrap">
                    <span
                      className="inline-flex items-center shrink-0"
                      title={`两层基准已锁定：初始基准 ${comp.initialBasePrice.toFixed(3)}（永不变）· 小网最新 ${comp.smallLatestBasePrice.toFixed(3)} · 大网最新 ${comp.largeLatestBasePrice.toFixed(3)}；不随 30 秒实时快照 / 未成交 1m K 线变动；仅对应网成交后回算、改/删流水回算或「微调」保存时改写`}
                      aria-label="基准已锁定"
                    >
                      <Lock size={12} style={{ color: comp.basePriceLocked ? 'var(--base)' : 'var(--muted)' }} />
                    </span>
                    <Badge color="var(--base)" bg="var(--base-bg)">
                      <span className="mono">{comp.code}</span> {comp.meta.shortName}
                    </Badge>
                    {plan?.live && (
                      <Badge color="var(--warn)" bg="var(--large-bg)">
                        已微调
                      </Badge>
                    )}
                    {plan?.autoResetBase === false && (
                      <Badge color="var(--muted)" bg="var(--hover)">
                        固定锚点
                      </Badge>
                    )}
                    {comp.turnComp > 0 && (
                      <Badge color="var(--small)" bg="var(--small-bg)">
                        拐点补偿 {(comp.turnComp * 100).toFixed(2)}%
                      </Badge>
                    )}
                    <span
                      className="text-[11.5px] num leading-relaxed flex items-center gap-x-2.5 gap-y-0.5 flex-wrap"
                      style={{ color: 'var(--text)' }}
                    >
                      <span style={{ color: 'var(--muted)' }}>初始基准 {comp.initialBasePrice.toFixed(3)}</span>
                      <span className="inline-flex items-center gap-1.5 flex-wrap">
                        小网最新基准{' '}
                        <b style={{ color: 'var(--small)' }}>{comp.smallLatestBasePrice.toFixed(3)}</b>
                        <NextPair
                          buy={comp.smallNextBuy}
                          sell={comp.smallNextSell}
                          last={comp.meta.refPrice}
                        />
                      </span>
                      <span className="inline-flex items-center gap-1.5 flex-wrap">
                        大网最新基准{' '}
                        <b style={{ color: 'var(--large)' }}>{comp.largeLatestBasePrice.toFixed(3)}</b>
                        <NextPair
                          buy={comp.largeNextBuy}
                          sell={comp.largeNextSell}
                          last={comp.meta.refPrice}
                        />
                      </span>
                      <span className="muted">
                        底仓 {num(comp.baseShares)}份 · 小网 {pct(comp.smallStep, 2)}×{comp.smallCount} · 大网{' '}
                        {pct(comp.largeStep, 2)}×{comp.largeCount}
                      </span>
                    </span>
                    <div className="ml-auto flex items-center gap-1 shrink-0">
                      {logs.length > 0 && (
                        <button
                          className="btn btn-ghost h-6 px-1.5 text-[10.5px]"
                          onClick={() => setLogCode(comp.code)}
                          title="查看微调记录 / 恢复为最初推荐值"
                        >
                          <History size={12} /> 记录
                        </button>
                      )}
                      <button
                        className="btn h-6 px-2 text-[11px]"
                        onClick={() => openLiveEdit(comp)}
                        title="微调实盘策略（不改历史流水）"
                      >
                        <Pencil size={11} /> 微调
                      </button>
                      <button
                        className="btn btn-ghost h-6 w-6 px-0"
                        onClick={() => setLiveExpanded(expanded ? null : comp.code)}
                        title={expanded ? '收起详细参数' : '展开基准价 / 底仓 / 大小网详细参数与区间'}
                        aria-expanded={expanded}
                      >
                        {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      </button>
                    </div>
                  </div>

                  {/* 展开后的详细参数（默认折叠） */}
                  {expanded && (
                    <div className="px-3.5 pb-3 pt-2" style={{ background: 'var(--bg)' }}>
                      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2.5">
                        <div
                          className="rounded-[9px] px-3 py-2.5"
                          style={{ background: 'var(--card)', border: '1.5px solid var(--base)' }}
                        >
                          <div className="text-[10.5px] muted">小网最新基准 / 大网最新基准</div>
                          <div className="flex items-baseline gap-3 flex-wrap mt-0.5 leading-tight">
                            <span className="text-[19px] font-bold num" style={{ color: 'var(--small)' }}>
                              {comp.smallLatestBasePrice.toFixed(3)}
                            </span>
                            <span className="text-[19px] font-bold num" style={{ color: 'var(--large)' }}>
                              {comp.largeLatestBasePrice.toFixed(3)}
                            </span>
                            <span className="text-[10px] muted">
                              小网 / 大网{' '}
                              {comp.smallBaseAdjusted
                                ? comp.largeBaseAdjusted
                                  ? '均已更新'
                                  : '小网已更新'
                                : comp.largeBaseAdjusted
                                  ? '大网已更新'
                                  : '均为初始值'}
                            </span>
                          </div>
                          <div className="text-[10.5px] num mt-1.5 leading-relaxed space-y-0.5">
                            <div style={{ color: 'var(--muted)' }}>
                              初始基准 {comp.initialBasePrice.toFixed(3)}（固定参考 · 永不变）
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              小网最新基准 <b style={{ color: 'var(--small)' }}>{comp.smallLatestBasePrice.toFixed(3)}</b>
                              <NextPair buy={comp.smallNextBuy} sell={comp.smallNextSell} last={comp.meta.refPrice} />
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              大网最新基准 <b style={{ color: 'var(--large)' }}>{comp.largeLatestBasePrice.toFixed(3)}</b>
                              <NextPair buy={comp.largeNextBuy} sell={comp.largeNextSell} last={comp.meta.refPrice} />
                            </div>
                          </div>
                          <div className="text-[10.5px] muted mt-1.5 leading-relaxed num">
                            <span className="inline-flex items-center gap-1" style={{ color: 'var(--base)' }}>
                              <Lock size={10} />
                              {comp.smallBaseAdjusted || comp.largeBaseAdjusted
                                ? '成交/微调已更新 · 已锁定'
                                : '初始锁定 · 不随行情变动'}
                            </span>
                            <br />
                            成交后自动更新{plan?.autoResetBase === false ? '关（固定锚点）' : '开'} · 现价{' '}
                            {comp.meta.refPrice.toFixed(3)}（行情只影响市值/浮盈/破网，不改基准）
                          </div>
                        </div>

                        <div
                          className="rounded-[9px] px-3 py-2.5"
                          style={{ background: 'var(--card)', border: '1px solid var(--border)' }}
                        >
                          <div className="text-[10.5px] muted">实际底仓</div>
                          <div className="text-[16px] font-bold num leading-tight mt-0.5">
                            目标 {num(comp.baseShares)} 份
                          </div>
                          <div className="text-[10.5px] muted mt-1 leading-relaxed num">
                            已录入底仓 {num(baseRec)} 份 · 成交均价 {baseAvg > 0 ? baseAvg.toFixed(3) : '—'}
                            <br />
                            底仓额度 ¥{money(comp.baseAmount, 0)} · 占该标的 {pct(comp.basePct, 1)}
                          </div>
                        </div>

                        <div
                          className="rounded-[9px] px-3 py-2.5"
                          style={{ background: 'var(--card)', border: '1px solid rgba(99,102,241,0.45)' }}
                        >
                          <div className="text-[10.5px] muted">小网规则（等比）</div>
                          <div className="text-[15px] font-bold num leading-tight mt-0.5" style={{ color: 'var(--small)' }}>
                            {pct(comp.smallStep, 2)} × {comp.smallCount} 格
                          </div>
                          <div className="text-[10.5px] muted mt-1 leading-relaxed num">
                            每笔固定 <b style={{ color: 'var(--text)' }}>{num(comp.smallShares)} 份</b>
                            <br />
                            区间 {smRange.low.toFixed(3)} ~ {smRange.high.toFixed(3)}
                            {comp.turnComp > 0 ? '（补偿后）' : ''}
                            <br />
                            下次买卖{' '}
                            <NextPair buy={comp.smallNextBuy} sell={comp.smallNextSell} last={comp.meta.refPrice} />
                          </div>
                        </div>

                        <div
                          className="rounded-[9px] px-3 py-2.5"
                          style={{ background: 'var(--card)', border: '1px solid rgba(245,158,11,0.45)' }}
                        >
                          <div className="text-[10.5px] muted">大网规则（等差）</div>
                          <div className="text-[15px] font-bold num leading-tight mt-0.5" style={{ color: 'var(--large)' }}>
                            {pct(comp.largeStep, 2)}（{roundTick(comp.largeStep * comp.largeLatestBasePrice).toFixed(3)} 元）× {comp.largeCount} 格
                          </div>
                          <div className="text-[10.5px] muted mt-1 leading-relaxed num">
                            每笔固定 <b style={{ color: 'var(--text)' }}>{num(comp.largeShares)} 份</b>
                            <br />
                            区间 {lgRange.low.toFixed(3)} ~ {lgRange.high.toFixed(3)}
                            {comp.turnComp > 0 ? '（补偿后）' : ''}
                            <br />
                            下次买卖{' '}
                            <NextPair buy={comp.largeNextBuy} sell={comp.largeNextSell} last={comp.meta.refPrice} />
                          </div>
                        </div>
                      </div>

                      {comp.turnComp > 0 && (
                        <div
                          className="mt-2.5 rounded-[7px] px-2.5 py-2 text-[10.5px] leading-relaxed"
                          style={{ background: 'var(--large-bg)', border: '1px solid rgba(245,158,11,0.35)' }}
                        >
                          <b>拐点补偿 {(comp.turnComp * 100).toFixed(2)}%</b>：真实买入触发线 = 理论买入价 × (1 −{' '}
                          {(comp.turnComp * 100).toFixed(2)}%)，真实卖出触发线 = 理论卖出价 × (1 +{' '}
                          {(comp.turnComp * 100).toFixed(2)}%)。网格清单、条件单参数卡、K 线复盘水平线与 1m
                          自动记账均已按补偿后的真实触发线联动。
                        </div>
                      )}

                      {logs.length > 0 && (
                        <div className="mt-2 text-[10px] muted">
                          最近微调：{logs[logs.length - 1].text} ·{' '}
                          <button
                            className="underline decoration-dotted"
                            style={{ color: 'var(--base)' }}
                            onClick={() => setLogCode(comp.code)}
                          >
                            查看微调记录 / 恢复为最初推荐值
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })
        ) : (
          <div className="px-3.5 pb-3 pt-1 text-[11.5px] muted">
            还没有启用的标的，请先在策略生成器确认启用{ui.focusLock ? '（当前为实盘专注模式，解锁编辑后可操作）' : '。'}
          </div>
        )}
      </Card>

      {/* ====================== 双层行情：A 实时快照 + B 1m 精细回放 ====================== */}
      <Card pad={false}>
        {/* 通道 A：盘中实时快照（交易时段 30 秒） */}
        <div className="px-3.5 py-2 flex items-center gap-x-2.5 gap-y-1.5 flex-wrap">
          <span className="section-title flex items-center gap-1.5 shrink-0">
            <Radio size={14} style={{ color: 'var(--cash)' }} /> 实时快照
            <Badge color="var(--cash)" bg="var(--cash-bg)">30 秒</Badge>
          </span>
          <span className="text-[10.5px] muted num">
            {quoteAt ? `最近刷新 ${new Date(quoteAt).toLocaleTimeString('zh-CN')}` : '尚未刷新'}
            {' · '}
            {tradingNow ? '交易时段 · 自动轮询中' : '非交易时段 · 暂停轮询'}
          </span>
          <div className="flex items-center gap-x-1.5 gap-y-1 flex-wrap text-[10.5px] num min-w-0">
            {livePortfolio.etfs.map((e) => {
              const q = autoSync.codes[e.code]?.quote
              if (!q) return null
              return (
                <span
                  key={e.code}
                  className="px-1.5 py-0.5 rounded-[5px] inline-flex items-center gap-1"
                  style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
                  title={`当日 ${q.low.toFixed(3)} ~ ${q.high.toFixed(3)} · ${new Date(q.at).toLocaleTimeString('zh-CN')}`}
                >
                  <span className="mono" style={{ color: 'var(--text)' }}>{e.code}</span>
                  <b>{q.price.toFixed(3)}</b>
                  <span style={{ color: q.changePct >= 0 ? 'var(--up)' : 'var(--down)' }}>
                    {q.changePct >= 0 ? '+' : ''}{q.changePct.toFixed(2)}%
                  </span>
                </span>
              )
            })}
          </div>
          <div className="ml-auto flex items-center gap-1.5 flex-wrap shrink-0">
            <Toggle
              checked={autoSync.autoRefresh !== false}
              onChange={(v) => {
                setAutoRefresh(v)
                toast.show(v ? '已开启：交易时段每 30 秒刷新现价 / 高低 / 涨跌幅' : '已关闭自动刷新（仍可手动点「刷新」）')
              }}
              label="自动刷新"
            />
            <button
              className="btn h-7"
              onClick={async () => {
                const n = await refreshLiveQuotes()
                toast.show(n ? `已刷新 ${n} 只标的的实时快照` : '快照获取失败，稍后重试')
              }}
              title="立即拉取最新现价 / 当日最高最低 / 涨跌幅"
            >
              <RefreshCw size={12} /> 刷新
            </button>
          </div>
        </div>

        {/* 通道 B：1m 精细回放 + 自动记账 */}
        <div
          className="px-3.5 py-2 flex items-center gap-x-2.5 gap-y-1.5 flex-wrap"
          style={{ borderTop: '1px solid var(--border)' }}
        >
          <span className="section-title flex items-center gap-1.5 shrink-0">
            <Activity size={14} style={{ color: 'var(--base)' }} /> 1m 自动记账
            <Badge color="var(--base)" bg="var(--base-bg)">精细回放</Badge>
          </span>
          <div className="flex items-center gap-x-1.5 gap-y-1 flex-wrap text-[10.5px] num min-w-0">
            {livePortfolio.etfs.map((e) => {
              const st = autoSync.codes[e.code]
              const c = st?.coverage
              return (
                <span
                  key={e.code}
                  className="px-1.5 py-0.5 rounded-[5px] inline-flex items-center gap-1"
                  style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
                  title={coverageText(e.code) + (c?.warning ? ` · ${c.warning}` : '')}
                >
                  <span>{coverageText(e.code)}</span>
                  {!!st?.lastAdded && <span style={{ color: 'var(--cash)' }}>+{st.lastAdded}</span>}
                  {!!c?.missingMinutes && <span style={{ color: 'var(--warn)' }}>缺 {c.missingMinutes} 根</span>}
                  {st?.lastError && <span style={{ color: 'var(--danger)' }} title={st.lastError}>!</span>}
                </span>
              )
            })}
            {!livePortfolio.etfs.length && <span className="muted">没有已启用的标的</span>}
          </div>
          <div className="ml-auto flex items-center gap-1.5 flex-wrap shrink-0">
            <Toggle
              checked={autoSync.autoOnOpen}
              onChange={(v) => {
                setAutoOnOpen(v)
                toast.show(v ? '已开启：每次打开实盘页自动同步 1 分钟行情' : '已关闭「打开页面自动同步」')
              }}
              label="打开自动同步"
            />
            <button
              className="btn btn-primary h-7"
              disabled={autoSyncing}
              onClick={async () => {
                const r = await syncFiveMin()
                toast.show(r.message)
              }}
              title="只回放上次同步之后的新 1 分钟 K 线并自动记账"
            >
              <RefreshCw size={12} className={autoSyncing ? 'animate-spin' : ''} /> {autoSyncing ? '同步中…' : '同步'}
            </button>
            <button
              className="btn h-7"
              disabled={autoSyncing}
              onClick={async () => {
                const r = await syncFullToday()
                toast.show(r.message)
              }}
              title="补拉当日 09:30 至今全部 1 分钟柱并校验完整性；按分钟时间戳去重，不重复记账"
            >
              <Database size={12} /> 补拉今日全部 1m
            </button>
            <button className="btn h-7" onClick={openCalibrate} title="按券商 App 实际持仓份数 / 成本单价一键校准">
              <Pencil size={12} /> 校准持仓
            </button>
            <button
              className="btn btn-ghost h-7 w-7 px-0"
              onClick={() => setSyncExpanded((v) => !v)}
              title={syncExpanded ? '收起同步说明' : '展开同步说明与最近同步报告'}
              aria-expanded={syncExpanded}
            >
              {syncExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          </div>
        </div>

        {warnedCodes.length > 0 && (
          <div
            className="px-3.5 py-2 flex items-start gap-2 text-[10.5px] leading-relaxed"
            style={{ background: 'var(--large-bg)', borderTop: '1px solid rgba(245,158,11,0.35)' }}
          >
            <AlertTriangle size={13} style={{ color: 'var(--warn)', flexShrink: 0, marginTop: 1 }} />
            <div className="min-w-0 flex-1">
              <b style={{ color: 'var(--warn)' }}>部分分钟数据缺失</b>：{warnedCodes.map((e) => e.code).join('、')} 已用 5m/实时价兜底，可点重试。
              <button
                className="btn btn-ghost h-5 px-1.5 ml-1 text-[10px]"
                style={{ color: 'var(--warn)' }}
                disabled={autoSyncing}
                onClick={() => void syncFullToday()}
              >
                重试
              </button>
            </div>
          </div>
        )}

        {syncExpanded && (
          <div
            className="px-3.5 py-2.5 text-[10.5px] muted leading-relaxed space-y-1.5"
            style={{ borderTop: '1px solid var(--border)' }}
          >
            <div>
              通道 B：东方财富 <span className="mono">klt=1 &amp; fqt=1</span> 逐分钟回放（分时 trends2 兜底），最近 5 天用 1m、更早缺口自动用 5m 补齐。
              阴线按 open→high→low→close、阳线按 open→low→high→close 逐根触发；向下档买入占用共用池、向上高抛档动用底仓并回落买回。
              自动流水标记「自动同步 (1m K线)」，按「标的 + 档位 + 分钟时间戳 + 方向」去重，不重复记账。
            </div>
            <div>
              通道 A 只在交易时段每 30 秒拉现价 / 当日高低 / 涨跌幅，刷新页面各处现价与破网预警条，不写成交流水。
            </div>
            {syncReport && (
              <div style={{ color: syncReport.failed || syncReport.warnings ? 'var(--warn)' : 'var(--cash)' }}>
                最近同步 {new Date(syncReport.at).toLocaleTimeString('zh-CN')} · {syncReport.message}
                {syncReport.stats
                  .filter((x) => x.scanned > 0)
                  .map((x) => ` ｜ ${x.code} 扫 ${x.scanned} 根 → 买 ${x.buys} / 卖 ${x.sells}`)
                  .join('')}
              </div>
            )}
            <div>
              回放起点：上次已同步时间 ＞ 策略启用时间
              {autoSync.enabledAt ? `（${new Date(autoSync.enabledAt).toLocaleString('zh-CN')}）` : '（未记录时默认从当日 00:00 起）'}
              ；每只标的分开记录最后回放时间，只增量回放更新的分钟柱；多日未打开时自动补更早的 5m 缺口，按时间顺序完整遍历，不重复记账、不漏柱。
            </div>
            <div>
              实盘校准边界：月底核对券商对账单时，点流水行尾 ✏️ 校对成交价 / 份数 / 手续费 / 时间（或删除误判流水），全账本立即按时间升序重算；换机用左下角「导出备份 / 导入备份（JSON）」完整转移工作区。
            </div>
          </div>
        )}
      </Card>

      {/* 唯一真相：真实总持仓守恒 + 底仓 / 小网 / 大网联动拆分 */}
      <Card pad={false}>
        <div className="px-3.5 pt-3 pb-2">
          <SectionHeader
            title="真实持仓守恒（底仓 / 小网 / 大网）"
            sub={
              filterCode
                ? `仅看 ${filterCode} · 底仓 + 小网 + 大网 ≡ 实际总持仓（Σ买入 − Σ卖出），卖出自动跨归属扣减`
                : '底仓 + 小网 + 大网 ≡ 实际总持仓（Σ买入 − Σ卖出），卖出自动跨归属扣减'
            }
            icon={<ShieldCheck size={14} />}
            right={
              <div className="flex items-center gap-2 flex-wrap justify-end">
                <span className="text-[10.5px] muted num">
                  合计市值 ¥{money(shownPositions.reduce((s, p) => s + p.mv, 0), 0)} · 底仓回笼现金 ¥
                  {money(shownPositions.reduce((s, p) => s + p.recycled, 0), 2)}
                </span>
                <button
                  className="btn h-6 px-2 text-[10.5px]"
                  onClick={openCalibrate}
                  title="手动设置每只 ETF 的真实持仓份数与成本单价（总成本自动计算）"
                >
                  <Pencil size={11} /> 设置持仓（份数 / 成本价）
                </button>
              </div>
            }
          />
        </div>
        <div className="overflow-auto">
          <table className="grid-table">
            <thead>
              <tr>
                <th>标的</th>
                <th>现价</th>
                <th>实际总持仓</th>
                <th>底仓份数</th>
                <th>小网</th>
                <th>大网</th>
                <th>持仓成本</th>
                <th>合计市值</th>
                <th>浮盈</th>
                <th>底仓回笼现金</th>
              </tr>
            </thead>
            <tbody>
              {shownPositions.map((p) => (
                <tr key={p.code}>
                  <td>
                    <button
                      className="inline-flex items-baseline gap-1 cursor-pointer hover:underline text-left"
                      style={{ color: 'var(--base)' }}
                      onClick={() => openChart(p.code)}
                      title={`点击直达 ${p.code} 分时线，核对真实买卖点`}
                    >
                      <span className="mono font-semibold">{p.code}</span>
                      <span className="muted text-[11px]">{p.name}</span>
                    </button>
                  </td>
                  <td className="num">{p.px.toFixed(3)}</td>
                  <td className="num font-semibold">
                    {p.totalShares.toLocaleString()}
                    <span
                      className="ml-1 text-[10px]"
                      style={{ color: p.conserved && !p.anomaly ? 'var(--cash)' : 'var(--danger)' }}
                      title="底仓 + 小网 + 大网 = 实际总持仓"
                    >
                      {p.conserved && !p.anomaly ? '守恒 ✓' : '⚠️'}
                    </span>
                  </td>
                  <td
                    className="num"
                    style={{ color: p.base.shares < 0 ? 'var(--danger)' : 'var(--base)', fontWeight: 600 }}
                  >
                    {p.base.shares.toLocaleString()}
                    <div className="text-[9.5px] muted font-normal">
                      建仓 {p.base.shares.toLocaleString()} / {p.target.toLocaleString()}
                    </div>
                  </td>
                  <td className="num" style={{ color: 'var(--small)' }}>
                    {p.smallShares.toLocaleString()}
                  </td>
                  <td className="num" style={{ color: 'var(--large)' }}>
                    {p.largeShares.toLocaleString()}
                  </td>
                  <td className="num">
                    ¥{money(p.cost, 2)}
                    <div className="text-[9.5px] muted">
                      均价 {p.totalShares > 0 ? (p.cost / p.totalShares).toFixed(3) : '—'}
                    </div>
                  </td>
                  <td className="num">¥{money(p.mv, 2)}</td>
                  <td className="num" style={{ color: p.pnl >= 0 ? 'var(--up)' : 'var(--down)' }}>
                    {p.pnl >= 0 ? '+' : '-'}¥{money(Math.abs(p.pnl), 2)}
                  </td>
                  <td className="num" style={{ color: p.recycled > 0 ? 'var(--cash)' : 'var(--muted)' }}>
                    ¥{money(p.recycled, 2)}
                  </td>
                </tr>
              ))}
              {!shownPositions.length && (
                <tr>
                  <td colSpan={10} className="text-center muted py-6">
                    {filterCode ? `${filterCode} 暂无持仓记录，可切回「全部」查看` : '还没有启用的标的'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {matched.anomalies.length > 0 && (
          <div
            className="px-3.5 py-2 text-[11px] flex items-start gap-1.5"
            style={{ background: 'var(--danger-bg, rgba(239,68,68,0.10))', color: 'var(--danger)', borderTop: '1px solid rgba(239,68,68,0.35)' }}
          >
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
            <div>
              {matched.anomalies
                .filter((a) => !filterCode || a.code === filterCode)
                .map((a) => `${a.code}：⚠️ 缺少前期买入记录（请补录底仓）${a.missingBuyShares.toLocaleString()} 份`)
                .join('；')}
              。卖出已按底仓超卖标红保留，补录早期买入后会自动配对修正。
            </div>
          </div>
        )}
        <div className="px-3.5 py-2 text-[10.5px] muted leading-relaxed" style={{ borderTop: '1px solid var(--border)' }}>
          账本铁律：总持仓 = Σ买入 − Σ卖出，底仓 + 小网 + 大网严格等于总持仓。卖出优先配对小/大网未平买入（触发价最接近、其次 FIFO），网格不足自动扣减底仓并生成「底仓高抛（待低吸回补）」；底仓回笼现金独立于共用池，不混入网内利润。
        </div>
      </Card>

      {/* 看板 + 操作 */}
      <Card>
        <SectionHeader
          title="交易流水"
          sub={
            filterCode
              ? `仅看 ${filterCode} · ${shownFlows.length} 笔（全部 ${trades.length} 笔）· 已完成配对 ${shownMatches.length} 对${
                  shownBaseSwings.length ? ` + 高抛波段 ${shownBaseSwings.length} 对` : ''
                }`
              : `共 ${trades.length} 笔 · 已完成配对 ${matched.matches.length} 对${
                  matched.baseSwingMatches.length ? ` + 高抛波段 ${matched.baseSwingMatches.length} 对` : ''
                } · 未平 ${matched.openLots.length} 批`
          }
          icon={<BookOpen size={14} />}
          right={
            <>
              <Badge color="var(--cash)" bg="var(--cash-bg)">
                <CheckCircle2 size={11} className="inline mr-1 -mt-[1px]" /> 已实时联动重算
              </Badge>
              <button
                className="btn btn-primary h-7"
                onClick={() => {
                  setSyncBasePrice(true)
                  setOpen(true)
                }}
              >
                <Plus size={12} /> 记一笔
              </button>
              <div className="relative">
                <button
                  className="btn h-7 px-2"
                  onClick={() => setMoreOpen((v) => !v)}
                  title="更多操作（备份 / 恢复 / 演示流水 / 清空）"
                  aria-expanded={moreOpen}
                >
                  <MoreHorizontal size={14} /> 更多
                </button>
                {moreOpen && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setMoreOpen(false)} />
                    <div
                      className="absolute right-0 top-full mt-1 z-50 w-[188px] rounded-[8px] p-1"
                      style={{
                        background: 'var(--card)',
                        border: '1px solid var(--border)',
                        boxShadow: '0 8px 24px rgba(2,6,23,0.20)',
                      }}
                    >
                      <button
                        className="w-full flex items-center gap-2 px-2 h-8 rounded-[6px] text-[11.5px] text-left hover:opacity-75"
                        style={{ color: 'var(--text)' }}
                        onClick={() => {
                          setMoreOpen(false)
                          doExportBackup()
                        }}
                      >
                        <Download size={12} /> 导出备份（JSON）
                      </button>
                      <button
                        className="w-full flex items-center gap-2 px-2 h-8 rounded-[6px] text-[11.5px] text-left hover:opacity-75"
                        style={{ color: 'var(--text)' }}
                        onClick={() => {
                          setMoreOpen(false)
                          backupRef.current?.click()
                        }}
                      >
                        <Upload size={12} /> 导入备份（JSON）
                      </button>
                      <div style={{ borderTop: '1px solid var(--border)' }} className="my-1" />
                      <button
                        className="w-full flex items-center gap-2 px-2 h-8 rounded-[6px] text-[11.5px] text-left hover:opacity-75"
                        style={{ color: 'var(--text)' }}
                        onClick={() => {
                          setMoreOpen(false)
                          if (
                            !window.confirm(
                              '载入演示流水会写入约 15 笔「示例成交」，用于预览配对与池子流转效果。\n\n真实策略不需要它：实盘流水由「记一笔」或 1m 自动记账产生。\n\n继续载入？',
                            )
                          )
                            return
                          seedDemoTrades()
                          toast.show('已载入演示流水（价格取自最近 20 根 K 线区间，可随时清空）')
                        }}
                      >
                        <Database size={12} /> 载入演示流水
                      </button>
                      <button
                        className="w-full flex items-center gap-2 px-2 h-8 rounded-[6px] text-[11.5px] text-left hover:opacity-75 disabled:opacity-40"
                        style={{ color: 'var(--danger)' }}
                        disabled={!trades.length}
                        onClick={() => {
                          setMoreOpen(false)
                          if (
                            !window.confirm(
                              `确定清空全部 ${trades.length} 笔交易流水？此操作不可撤销（配对结果与池占用会同步清零）。`,
                            )
                          )
                            return
                          clearTrades()
                          toast.show(`已清空全部 ${trades.length} 笔交易流水，小网/大网最新基准已回到初始基准`)
                        }}
                      >
                        <Trash2 size={12} /> 清空全部流水
                      </button>
                    </div>
                  </>
                )}
              </div>
              <input
                ref={backupRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) await doImportBackup(f)
                }}
              />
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
              {shownFlows.map((t) => (
                <tr key={t.id}>
                  <td className="muted num" style={{ fontSize: 11 }}>
                    {new Date(t.time).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td>
                    <button
                      className="inline-flex items-baseline gap-1 cursor-pointer hover:underline text-left"
                      style={{ color: 'var(--base)' }}
                      onClick={() => openChart(t.code)}
                      title={`点击直达 ${t.code} 分时线，核对这笔成交价与买卖点`}
                    >
                      <span className="mono font-semibold">{t.code}</span>
                      <span className="muted text-[11px]">{ETF_MAP[t.code]?.shortName}</span>
                    </button>
                  </td>
                  <td title={t.reason || t.note}>
                    <Badge color={NET_COLOR[t.resolvedNet]} bg={`${NET_COLOR[t.resolvedNet]}18`}>
                      {NET_LABEL[t.resolvedNet]}
                    </Badge>
                    {t.inputNet === 'auto' && (
                      <span
                        className="ml-1 text-[9px]"
                        style={{ color: 'var(--cash)' }}
                        title={t.reason || '自动识别归属'}
                      >
                        自动
                      </span>
                    )}
                    {t.side === 'sell' && t.inputNet !== 'auto' && t.inputNet !== t.resolvedNet && (
                      <span
                        className="ml-1 text-[9px]"
                        style={{ color: 'var(--warn)' }}
                        title={`按你记的「${NET_LABEL[t.inputNet]}」卖出，但该网没有未平买入批次，自动扣减底仓并记入「高抛待回补」，后续买入会优先配对结算波段`}
                      >
                        {NET_LABEL[t.inputNet]}高抛·扣底仓
                      </span>
                    )}
                    {t.allocations.length > 1 && (
                      <div className="text-[9px] mt-0.5 muted num">
                        {t.allocations
                          .map((a) => `${NET_LABEL[a.net]} ${a.shares.toLocaleString()}`)
                          .join(' + ')}
                      </div>
                    )}
                    {t.source && SOURCE_LABEL[t.source] && (
                      <div
                        className="text-[9px] mt-0.5"
                        style={{ color: t.source === 'auto' ? 'var(--small)' : 'var(--muted)' }}
                        title={t.note}
                      >
                        {t.source === 'auto' && t.note?.includes('(5m K线)')
                          ? '自动同步 (5m K线·兜底)'
                          : SOURCE_LABEL[t.source]}
                      </div>
                    )}
                  </td>
                  <td>
                    <span className="flex items-center justify-end gap-1 font-medium" style={{ color: t.side === 'buy' ? DIR_BUY : DIR_SELL }}>
                      {t.side === 'buy' ? <ArrowDownLeft size={11} /> : <ArrowUpRight size={11} />}
                      {t.side === 'buy' ? '买入' : '卖出'}
                    </span>
                  </td>
                  <td className="num">{t.price.toFixed(3)}</td>
                  <td className="num">{t.shares.toLocaleString()}</td>
                  <td className="num">¥{money(t.amount, 2)}</td>
                  <td className="num muted">{t.fee.toFixed(2)}</td>
                  <td
                    className="num"
                    title={t.reason || '网格买卖计入共用池；底仓高抛/回补计入底仓回笼现金'}
                    style={{ color: t.delta > 0 ? 'var(--cash)' : t.delta < 0 ? 'var(--muted)' : 'var(--warn)' }}
                  >
                    {t.delta !== 0
                      ? `${t.delta >= 0 ? '+' : '−'}¥${money(Math.abs(t.delta), 2)}`
                      : t.baseDelta !== 0
                        ? `底仓 ${t.baseDelta >= 0 ? '+' : '−'}¥${money(Math.abs(t.baseDelta), 2)}`
                        : '—'}
                  </td>
                  <td>
                    <div className="flex items-center gap-0.5">
                      <button className="btn btn-ghost h-5 px-1" onClick={() => openEdit(t)} title="修改成交价/份数/手续费/时间（自动记账误判可改）">
                        <Pencil size={11} className="muted" />
                      </button>
                      <button className="btn btn-ghost h-5 px-1" onClick={() => toast.show(deleteTrade(t.id))} title="删除这笔流水（自动回算最新基准）">
                        <X size={11} className="muted" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {!shownFlows.length && (
                <tr>
                  <td colSpan={10} className="text-center muted py-8">
                    {filterCode
                      ? `${filterCode} 暂无交易流水，可切回「全部」或点右上角「记一笔」`
                      : '还没有流水。点「记一笔」手动录入，或从右上角「更多」载入演示流水预览配对效果。'}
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
              sub={
                filterCode
                  ? `仅看 ${filterCode} · 含网格低吸高抛配对 + 先卖后买的高抛回补波段，净盈亏已扣双边手续费`
                  : '含网格低吸高抛配对 + 先卖后买的高抛回补波段（卖价 → 买回价），净盈亏已扣双边手续费'
              }
              icon={<Wallet size={14} />}
              right={
                <span className="text-[10.5px] muted num">
                  共 {shownPairs.length} 对（网格 {shownMatches.length}
                  {shownBaseSwings.length ? ` · 高抛波段 ${shownBaseSwings.length}` : ''}）· 净盈亏{' '}
                  <b style={{ color: shownPairsProfit >= 0 ? 'var(--up)' : 'var(--down)' }}>
                    {shownPairsProfit >= 0 ? '+' : '−'}¥{money(Math.abs(shownPairsProfit), 2)}
                  </b>
                </span>
              }
            />
          </div>
          <div className="overflow-auto" style={{ maxHeight: 380 }}>
            <table className="grid-table">
              <thead>
                <tr>
                  <th>平仓时间</th>
                  <th>标的</th>
                  <th>归属 / 类型</th>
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
                {shownPairs.map((m) => {
                  const isSwing = m.kind === 'base-swing'
                  return (
                    <tr key={m.id}>
                      <td className="muted num" style={{ fontSize: 11 }}>
                        {new Date(m.closedAt).toLocaleDateString('zh-CN')}
                      </td>
                      <td className="mono">{m.code}</td>
                      <td>
                        {isSwing ? (
                          <>
                            <Badge color="var(--base)" bg="var(--base-bg)">
                              底仓
                            </Badge>
                            <span
                              className="ml-1 text-[9px]"
                              style={{ color: 'var(--warn)' }}
                              title="先卖出（扣减底仓）→ 回落后买回，结算波段净赚；本金回到底仓回笼现金，不混入共用池"
                            >
                              高抛波段
                            </span>
                          </>
                        ) : (
                          <>
                            <Badge color={NET_COLOR[m.net]} bg={`${NET_COLOR[m.net]}18`}>
                              {NET_LABEL[m.net]}
                            </Badge>
                            <span className="ml-1 text-[9px] muted">网格</span>
                          </>
                        )}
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
                  )
                })}
                {!shownPairs.length && (
                  <tr>
                    <td colSpan={10} className="text-center muted py-8">
                      {filterCode ? `${filterCode} 暂无已完成波段` : '暂无已完成波段'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="space-y-3">
          <Card>
            <SectionHeader
              title="已实现利润（按标的）"
              sub="网格卖出回流进共用池；高抛波段净赚计入底仓回笼现金"
              icon={<Wallet size={14} />}
            />
            <div className="space-y-2">
              {livePortfolio.etfs.map((e) => {
                const gridP = realized[e.code] || 0
                const swingP = matched.baseSwingProfit[e.code] || 0
                const v = round2(gridP + swingP)
                const max = Math.max(1, ...livePortfolio.etfs.map((x) => Math.abs((realized[x.code] || 0) + (matched.baseSwingProfit[x.code] || 0))))
                return (
                  <div key={e.code}>
                    <div className="flex items-center justify-between text-[11px] mb-1 gap-2">
                      <span className="truncate">
                        <span className="mono">{e.code}</span> <span className="muted">{e.meta.shortName}</span>
                      </span>
                      <span className="num shrink-0 text-right">
                        <span style={{ color: v >= 0 ? 'var(--up)' : 'var(--down)', fontWeight: 600 }}>
                          {v >= 0 ? '+' : '−'}¥{money(Math.abs(v), 2)}
                        </span>
                        {(Math.abs(gridP) > 0.004 || Math.abs(swingP) > 0.004) && (
                          <span className="block text-[9px] muted font-normal">
                            网格 {gridP >= 0 ? '+' : '−'}
                            {money(Math.abs(gridP), 2)} · 高抛波段 {swingP >= 0 ? '+' : '−'}
                            {money(Math.abs(swingP), 2)}
                          </span>
                        )}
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
            <SectionHeader title="池的进出" sub="网格买入扣池 / 卖出本金+利润回流" icon={<Wallet size={14} />} />
            <div className="grid grid-cols-2 gap-2">
              {[
                { l: '累计流入', v: poolFlows.filter((f) => f.delta > 0).reduce((s, f) => s + f.delta, 0), c: 'var(--cash)' },
                { l: '累计流出', v: poolFlows.filter((f) => f.delta < 0).reduce((s, f) => s + f.delta, 0), c: 'var(--muted)' },
                { l: '池内净变动', v: poolFlows.reduce((s, f) => s + f.delta, 0), c: 'var(--text)' },
                { l: '已实现网格利润', v: matched.realizedProfit, c: 'var(--up)' },
                {
                  l: '底仓波段净赚',
                  v: round2(Object.values(matched.baseSwingProfit).reduce((s, v) => s + v, 0)),
                  c: 'var(--base)',
                },
                { l: '底仓回笼现金', v: kpi.baseRecycledCash, c: 'var(--base)' },
                { l: '总资产', v: kpi.totalAssets, c: 'var(--text)' },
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
              池余额 = 池总量 + 已实现网格利润 − 网格未平买入占用。总资产 = 持仓市值 ¥{money(kpi.openMarketValue, 2)} + 共用池可用 ¥{money(kpi.poolAvailable, 2)} + 底仓回笼 ¥{money(kpi.baseRecycledCash, 2)}（含先卖后买的高抛波段净赚）。
            </div>
          </Card>
        </div>
      </div>

      {/* 底仓高抛（待低吸回补）与波段结算 */}
      <Card pad={false}>
        <div className="px-3.5 pt-3 pb-2">
          <SectionHeader
            title="底仓高抛（待低吸回补）"
            sub="先卖后买：小网/大网卖出时若该网没有未平买入（如向上高抛档），自动扣底仓并在此登记待回补；买回按「最近一笔高抛先配对」（每卖一笔基准重置，回补价对应最新基准），净赚同时显示在「自动配对结果」并计入底仓回笼现金"
            icon={<ArrowUpRight size={14} />}
            right={
              <span className="text-[10.5px] muted num">
                待回补 {matched.baseHighSells.filter((h) => h.status !== 'closed').reduce((s, h) => s + h.remainingShares, 0).toLocaleString()} 份 ·
                波段净赚 {matched.baseSwingMatches.reduce((s, m) => s + m.netProfit, 0) >= 0 ? '+' : '−'}¥
                {money(Math.abs(matched.baseSwingMatches.reduce((s, m) => s + m.netProfit, 0)), 2)}
              </span>
            }
          />
        </div>
        <div className="overflow-auto" style={{ maxHeight: 260 }}>
          <table className="grid-table">
            <thead>
              <tr>
                <th>高抛时间</th>
                <th>标的</th>
                <th>卖出价</th>
                <th>卖出份数</th>
                <th>剩余待回补</th>
                <th>回笼现金</th>
                <th>回补明细</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {[...matched.baseHighSells]
                .filter((h) => !filterCode || h.code === filterCode)
                .reverse()
                .map((h) => (
                  <tr key={h.id}>
                    <td className="muted num" style={{ fontSize: 11 }}>
                      {new Date(h.sellTime).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className="mono">{h.code}</td>
                    <td className="num">{h.sellPrice.toFixed(3)}</td>
                    <td className="num">{h.shares.toLocaleString()}</td>
                    <td className="num" style={{ color: h.remainingShares > 0 ? 'var(--warn)' : 'var(--muted)' }}>
                      {h.remainingShares.toLocaleString()}
                    </td>
                    <td className="num">¥{money(h.proceeds, 2)}</td>
                    <td className="num text-[10.5px]">
                      {h.buybacks.length
                        ? h.buybacks
                            .map((b) => `@${b.price.toFixed(3)}×${b.shares.toLocaleString()}（${b.netProfit >= 0 ? '+' : '−'}¥${money(Math.abs(b.netProfit), 2)}）`)
                            .join('；')
                        : '—'}
                    </td>
                    <td>
                      <Badge color={h.status === 'closed' ? 'var(--cash)' : 'var(--warn)'} bg={h.status === 'closed' ? 'var(--cash-bg)' : 'var(--large-bg)'}>
                        {h.status === 'closed' ? '已回补' : h.status === 'partial' ? '部分回补' : '待低吸回补'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              {!matched.baseHighSells.filter((h) => !filterCode || h.code === filterCode).length && (
                <tr>
                  <td colSpan={8} className="text-center muted py-6">
                    暂无底仓高抛记录：当某笔卖出超出网格未平持仓时，会自动在此生成待回补记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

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
                const curBase =
                  livePortfolio.etfs.find((e) => e.code === form.code)?.smallLatestBasePrice ??
                  ETF_MAP[form.code]?.refPrice ??
                  0
                const doSync =
                  form.net === 'base' &&
                  form.side === 'buy' &&
                  syncBasePrice &&
                  (Math.abs(form.price - curBase) > 1e-4 ||
                    Math.abs(form.price - formBasePriceLarge) > 1e-4)
                const impact = addTrade({
                  code: form.code,
                  net: form.net,
                  side: form.side,
                  price: form.price,
                  shares: Math.round(form.shares),
                  fee: form.fee,
                  time: new Date(form.time).toISOString(),
                })
                if (doSync) syncLiveBasePrice(form.code, form.price)
                setOpen(false)
                toast.show(
                  doSync
                    ? `${impact}；并同步小网/大网最新基准 → ${form.price.toFixed(3)}`
                    : impact,
                )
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
          <div className="col-span-2">
            <label className="label">归属（默认自动识别）</label>
            <Segmented
              size="md"
              value={form.net}
              options={[
                { value: 'auto', label: '自动识别（推荐）', color: 'var(--cash)' },
                { value: 'base', label: '底仓', color: 'var(--base)' },
                { value: 'small', label: '小网', color: 'var(--small)' },
                { value: 'large', label: '大网', color: 'var(--large)' },
              ]}
              onChange={(v) => setForm({ ...form, net: v as TradeNet })}
            />
            <div className="text-[10px] muted mt-1 leading-relaxed">
              {form.net === 'auto'
                ? form.side === 'sell'
                  ? '卖出优先匹配小/大网未平买入（触发价最接近 → FIFO），本金+净利回流共用池；网格不足自动扣减底仓并生成「底仓高抛（待低吸回补）」。'
                  : '买入先与此前底仓高抛配对回补，其余按成交价贴近的网格档位自动归类，未匹配则归入底仓（不占共用池）。'
                : `手动指定「${form.net === 'base' ? '底仓' : form.net === 'small' ? '小网' : '大网'}」作为优先归属；总持仓守恒与跨归属自动扣减仍严格生效。`}
            </div>
          </div>
          <div>
            <label className="label">方向</label>
            <Segmented
              size="md"
              value={form.side}
              options={[
                { value: 'buy', label: '买入', color: DIR_BUY },
                { value: 'sell', label: '卖出', color: DIR_SELL },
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

        {form.net === 'base' && form.side === 'buy' && basePriceMismatch && (
          <div
            className="mt-3 rounded-[8px] p-2.5"
            style={{ background: 'var(--base-bg)', border: '1px solid rgba(37,99,235,0.38)' }}
          >
            <label className="flex items-start gap-2 cursor-pointer text-[11.5px] leading-relaxed">
              <input
                type="checkbox"
                checked={syncBasePrice}
                onChange={(e) => setSyncBasePrice(e.target.checked)}
                style={{ accentColor: 'var(--base)', marginTop: 2 }}
              />
              <span>
                顺便将本次实际成交价（<b className="num">{form.price.toFixed(3)} 元</b>）同步更新并锁定为小网 / 大网最新基准价
              </span>
            </label>
            <div className="text-[10px] muted mt-1 pl-[22px] leading-relaxed">
              当前小网最新基准 <span className="num">{formBasePrice.toFixed(3)}</span> · 大网最新基准{' '}
              <span className="num">{formBasePriceLarge.toFixed(3)}</span>；同步只改小网/大网最新基准与后续触发线（初始基准永不变），不改已录入流水。
            </div>
            {(formPlan?.liveLog?.length ?? 0) > 0 && (
              <button
                className="btn btn-ghost h-5 px-1 mt-1 text-[10px] underline decoration-dotted"
                style={{ color: 'var(--base)' }}
                onClick={() => {
                  setOpen(false)
                  setLogCode(form.code)
                }}
              >
                查看微调记录 / 恢复为最初推荐值
              </button>
            )}
          </div>
        )}

        {form.net === 'base' && form.side === 'buy' && !basePriceMismatch && (formPlan?.liveLog?.length ?? 0) > 0 && (
          <div className="mt-2 text-[10px] muted">
            <button
              className="underline decoration-dotted"
              style={{ color: 'var(--base)' }}
              onClick={() => {
                setOpen(false)
                setLogCode(form.code)
              }}
            >
              查看微调记录 / 恢复为最初推荐值
            </button>
          </div>
        )}
      </Modal>

      {/* ===== 修改单笔流水（自动记账误判修正） ===== */}
      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title="修改单笔流水"
        footer={
          <>
            <button className="btn" onClick={() => setEditing(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                if (!editing) return
                const t = new Date(editForm.time)
                const impact = updateTrade(editing.id, {
                  price: editForm.price,
                  shares: Math.round(editForm.shares),
                  fee: editForm.fee,
                  time: isNaN(t.getTime()) ? editing.time : t.toISOString(),
                  note: editForm.note,
                })
                setEditing(null)
                toast.show(impact ? `已保存修改 · ${impact}` : '已保存修改，全账本已实时联动重算')
              }}
            >
              保存修改
            </button>
          </>
        }
      >
        {editing && (
          <>
            <div
              className="rounded-[7px] p-2.5 mb-3 text-[11px] leading-relaxed"
              style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
            >
              <span className="mono">{editing.code}</span> {ETF_MAP[editing.code]?.shortName} ·{' '}
              {editing.inputNet === 'auto' ? '自动识别' : NET_LABEL[editing.resolvedNet]} · {editing.side === 'buy' ? '买入' : '卖出'}
              {editing.source === 'auto' && (
                <Badge color="var(--small)" bg="rgba(99,102,241,0.12)">
                  自动同步 (1m K线)
                </Badge>
              )}
              <div className="muted mt-1 text-[10.5px]">
                若自动触发的价位/份数与券商实际成交有滑点差异，直接改这里；也可删除误判流水。
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <NumberField
                label="成交价"
                value={editForm.price}
                step={0.001}
                onChange={(v) => setEditForm({ ...editForm, price: v })}
              />
              <NumberField
                label="份数"
                value={editForm.shares}
                step={100}
                suffix="份"
                onChange={(v) => setEditForm({ ...editForm, shares: v })}
              />
              <NumberField
                label="手续费"
                value={editForm.fee}
                step={0.01}
                prefix="¥"
                onChange={(v) => setEditForm({ ...editForm, fee: v })}
              />
              <div>
                <label className="label">成交时间</label>
                <input
                  type="datetime-local"
                  className="input"
                  value={editForm.time}
                  onChange={(e) => setEditForm({ ...editForm, time: e.target.value })}
                />
              </div>
              <div className="col-span-2">
                <label className="label">备注</label>
                <input
                  className="input"
                  value={editForm.note}
                  onChange={(e) => setEditForm({ ...editForm, note: e.target.value })}
                />
              </div>
            </div>
          </>
        )}
      </Modal>

      {/* ===== 校准真实持仓（份数 + 成本单价） ===== */}
      <Modal
        open={calOpen}
        onClose={() => setCalOpen(false)}
        title="校准真实持仓（份数 / 成本单价）"
        width={860}
        footer={
          <>
            <button className="btn" onClick={() => setCalOpen(false)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                const targets: Record<string, { shares?: number; cost?: number }> = {}
                for (const [c, v] of Object.entries(calTargets)) {
                  const t: { shares?: number; cost?: number } = {}
                  const sh = Number(v?.shares)
                  const hasSh = v?.shares !== '' && Number.isFinite(sh) && sh >= 0
                  if (hasSh) t.shares = Math.max(0, Math.round(sh))
                  const px = Number(v?.price)
                  // 总成本 = 成本单价 × 真实份数，自动计算（份数为空时沿用账上份数）
                  if (v?.price !== '' && Number.isFinite(px) && px >= 0 && hasSh) {
                    t.cost = round2(px * t.shares!)
                  }
                  if (t.shares !== undefined || t.cost !== undefined) targets[c] = t
                }
                const r = calibrateHoldings(targets)
                setCalOpen(false)
                toast.show(r.message)
              }}
            >
              保存持仓校准
            </button>
          </>
        }
      >
        <div
          className="rounded-[7px] p-2.5 mb-3 text-[11px] muted leading-relaxed"
          style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
        >
          直接按券商 App 填「真实总份数」和「真实成本单价（元/份）」：
          <b style={{ color: 'var(--text)' }}>总成本 = 单价 × 份数</b>自动算，
          <b style={{ color: 'var(--text)' }}>差额盈利 =（现价 − 成本单价）× 份数</b>自动显示。
          份数差异会生成一笔底仓校准流水（不生成高抛待回补）；成本差异记为该标的持仓成本校准（只影响持仓成本 / 浮盈，不改份数、共用池与已实现利润）。
        </div>
        <div className="overflow-auto">
          <table className="grid-table">
            <thead>
              <tr>
                <th>标的</th>
                <th>现价</th>
                <th>账上份数</th>
                <th>真实份数</th>
                <th>真实成本单价（元/份）</th>
                <th>总成本（自动）</th>
                <th>将调整 / 差额盈利</th>
              </tr>
            </thead>
            <tbody>
              {livePortfolio.etfs.map((e) => {
                const cur = openSharesMap[e.code] ?? 0
                const ps = matched.positionsByCode[e.code]
                const curCost = round2((ps?.baseCost ?? 0) + (ps?.gridCost ?? 0))
                const curAvg = cur > 0 ? curCost / cur : 0
                const v = calTargets[e.code] ?? { shares: String(cur), price: cur > 0 ? curAvg.toFixed(3) : '' }
                const pxNow = e.meta.refPrice ?? 0
                const shNum = Number(v.shares)
                const tSh =
                  v.shares !== '' && Number.isFinite(shNum) ? Math.max(0, Math.round(shNum)) : undefined
                const diff = tSh !== undefined ? tSh - cur : 0
                const pxNum = Number(v.price)
                const validPx = v.price !== '' && Number.isFinite(pxNum) && pxNum >= 0
                const tCost = validPx && tSh !== undefined ? round2(pxNum * tSh) : NaN
                const costDiff = Number.isFinite(tCost) ? round2(tCost - curCost) : 0
                const perDiff = validPx && pxNow > 0 ? pxNow - pxNum : NaN
                const pnlTarget = validPx && tSh !== undefined ? round2((pxNow - pxNum) * tSh) : NaN
                return (
                  <tr key={e.code}>
                    <td>
                      <span className="mono">{e.code}</span>{' '}
                      <span className="muted text-[11px]">{e.meta.shortName}</span>
                    </td>
                    <td className="num">{pxNow > 0 ? pxNow.toFixed(3) : '—'}</td>
                    <td className="num">
                      {cur.toLocaleString()}
                      <div className="text-[9.5px] muted">
                        账上均价 {cur > 0 ? curAvg.toFixed(3) : '—'}
                      </div>
                    </td>
                    <td>
                      <input
                        type="number"
                        className="input h-[24px] px-1 w-[104px] text-[11px] num text-right"
                        step={100}
                        min={0}
                        value={v.shares}
                        onChange={(ev) =>
                          setCalTargets({ ...calTargets, [e.code]: { ...v, shares: ev.target.value } })
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        className="input h-[24px] px-1 w-[110px] text-[11px] num text-right"
                        step={0.001}
                        min={0}
                        placeholder="0.000"
                        value={v.price}
                        onChange={(ev) =>
                          setCalTargets({ ...calTargets, [e.code]: { ...v, price: ev.target.value } })
                        }
                      />
                    </td>
                    <td className="num">
                      {Number.isFinite(tCost) ? `¥${money(tCost, 2)}` : <span className="muted">—</span>}
                      <div className="text-[9.5px] muted">
                        {Number.isFinite(tCost) && tSh ? `${tSh.toLocaleString()} 份 × ${pxNum.toFixed(3)}` : '填单价自动算'}
                      </div>
                    </td>
                    <td className="num text-[10.5px]">
                      <span
                        style={{
                          color: diff === 0 ? 'var(--muted)' : diff > 0 ? 'var(--up)' : 'var(--down)',
                        }}
                      >
                        {diff === 0 ? '份数不变' : `${diff > 0 ? '补买' : '减记'} ${Math.abs(diff).toLocaleString()} 份`}
                      </span>
                      <br />
                      <span
                        style={{
                          color: Math.abs(costDiff) < 0.005 ? 'var(--muted)' : 'var(--warn)',
                        }}
                      >
                        {!Number.isFinite(tCost)
                          ? '成本未改'
                          : Math.abs(costDiff) < 0.005
                            ? '成本不变'
                            : `成本 ${costDiff > 0 ? '+' : '−'}¥${money(Math.abs(costDiff), 2)}`}
                      </span>
                      <br />
                      <span
                        style={{
                          color: !Number.isFinite(pnlTarget)
                            ? 'var(--muted)'
                            : pnlTarget >= 0
                              ? 'var(--up)'
                              : 'var(--down)',
                        }}
                        title="（现价 − 成本单价）× 真实份数"
                      >
                        {Number.isFinite(pnlTarget)
                          ? `差额盈利 ${pnlTarget >= 0 ? '+' : '−'}¥${money(Math.abs(pnlTarget), 2)}（每份 ${
                              perDiff >= 0 ? '+' : '−'
                            }${Math.abs(perDiff).toFixed(3)}）`
                          : '差额盈利 —'}
                      </span>
                    </td>
                  </tr>
                )
              })}
              {!livePortfolio.etfs.length && (
                <tr>
                  <td colSpan={7} className="text-center muted py-4">
                    没有已启用的标的
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Modal>

      {/* ===== ✏️ 微调实盘策略 ===== */}
      <Modal
        open={liveOpen}
        onClose={() => setLiveOpen(false)}
        title={`微调实盘策略 · ${editComp?.code ?? ''} ${editComp?.meta.shortName ?? ''}`}
        width={640}
        footer={
          <>
            <button className="btn" onClick={() => setLiveOpen(false)}>
              取消
            </button>
            <button className="btn btn-primary" onClick={saveLiveEdit}>
              保存微调（不改历史流水）
            </button>
          </>
        }
      >
        <div
          className="rounded-[8px] p-2.5 mb-3 flex items-center justify-between gap-2 flex-wrap"
          style={{ background: 'var(--base-bg)', border: '1.5px solid var(--base)' }}
        >
          <div className="text-[11px] leading-relaxed min-w-0">
            <div className="font-semibold flex items-center gap-1" style={{ color: 'var(--base)' }}>
              <Lock size={12} /> 基准价可在这里手动设置，保存后不随 30 秒实时行情 / 未成交 1m 同步变动
            </div>
            <div className="muted text-[10.5px]">
              <span style={{ color: 'var(--muted)' }}>初始基准 {editComp?.initialBasePrice.toFixed(3) ?? '—'}（固定参考）</span>
              ：建档/初始底仓的起始价，保存后可设；小网 / 大网最新基准各自独立——没有成交时等于初始基准，有成交时取该网最新一笔成交价；改/删流水会自动按剩余流水回算。
            </div>
          </div>
          <button
            className="btn btn-primary h-8 shrink-0"
            disabled={!(editBaseAvg > 0)}
            title={
              editBaseAvg > 0
                ? `一键把小网/大网最新基准对齐到底仓实际成交均价 ${editBaseAvg.toFixed(3)}（点保存后生效）`
                : '还没有底仓成交记录，无法对齐'
            }
            onClick={() => editBaseAvg > 0 && setDraftBothBases(editBaseAvg)}
          >
            <RotateCcw size={12} /> 使用底仓实际成交均价（{editBaseAvg > 0 ? editBaseAvg.toFixed(3) : '—'}）
          </button>
        </div>

        <div
          className="rounded-[7px] p-2.5 mb-3 text-[10.5px] muted leading-relaxed"
          style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
        >
          保存后<b style={{ color: 'var(--text)' }}>不会删除或重算任何已录入/已配对的历史流水</b>
          ；只同步更新该标的后续的「网格清单」触发价与条件单参数卡、「K 线复盘」大小网水平虚线与破网预警，以及接下来 1
          分钟 K 线增量自动记账使用的新档位（保留 <span className="mono">lastSyncedAt</span>，不回溯重复记账）。
        </div>

        <div
          className="rounded-[8px] p-2.5 mb-3"
          style={{ background: 'var(--base-bg)', border: '1px solid rgba(37,99,235,0.35)' }}
        >
          <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
            <label className="label mb-0">小网最新基准价 / 大网最新基准价（元，各自独立）</label>
            <button
              className="btn h-6 px-2 text-[10.5px]"
              title="仅填入草稿：两者最新基准同时使用当前现价，点保存后才会改写并锁定"
              onClick={() => editComp && setDraftBothBases(editComp.meta.refPrice)}
            >
              两者都用现价 {editComp?.meta.refPrice.toFixed(3) ?? ''}
            </button>
          </div>
          <div
            className="rounded-[6px] px-2.5 py-2 mb-2.5"
            style={{ background: 'var(--bg)', border: '1px dashed var(--border)' }}
          >
            <div className="flex items-end gap-2 flex-wrap">
              <div className="w-[160px]">
                <div className="text-[10.5px] mb-1 font-medium" style={{ color: 'var(--muted)' }}>
                  初始基准价（初始建仓参考）
                </div>
                <NumberField value={liveDraft.initialBasePrice} step={0.001} onChange={setDraftInitialBase} />
              </div>
              <div className="text-[10px] muted leading-relaxed num pb-1">
                当前 {editComp?.initialBasePrice.toFixed(3) ?? '—'} · 保存后固定参考，不随成交/行情改动
                <br />
                {!editHasFill.small || !editHasFill.large
                  ? `未成交的网（${[!editHasFill.small ? '小网' : '', !editHasFill.large ? '大网' : ''].filter(Boolean).join('、')}）会跟随初始基准`
                  : '小网/大网均已有成交，最新基准保持各自最后一笔成交价'}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="text-[10.5px] mb-1 font-medium" style={{ color: 'var(--small)' }}>
                小网最新基准价
              </div>
              <NumberField value={liveDraft.smallLatestBasePrice} step={0.001} onChange={setDraftSmallBase} />
              <div className="text-[10.5px] mt-1 num leading-relaxed flex items-center gap-1.5 flex-wrap">
                小网最新基准 <b style={{ color: 'var(--small)' }}>{liveDraft.smallLatestBasePrice.toFixed(3)}</b>
                <NextPair buy={draftSmallNext.buy} sell={draftSmallNext.sell} />
              </div>
              <div className="text-[10px] muted mt-0.5 num">
                当前 {editComp?.smallLatestBasePrice.toFixed(3) ?? '—'} · 初始 {editComp?.initialBasePrice.toFixed(3) ?? '—'}
              </div>
            </div>
            <div>
              <div className="text-[10.5px] mb-1 font-medium" style={{ color: 'var(--large)' }}>
                大网最新基准价
              </div>
              <NumberField value={liveDraft.largeLatestBasePrice} step={0.001} onChange={setDraftLargeBase} />
              <div className="text-[10.5px] mt-1 num leading-relaxed flex items-center gap-1.5 flex-wrap">
                大网最新基准 <b style={{ color: 'var(--large)' }}>{liveDraft.largeLatestBasePrice.toFixed(3)}</b>
                <NextPair buy={draftLargeNext.buy} sell={draftLargeNext.sell} />
              </div>
              <div className="text-[10px] muted mt-0.5 num">
                当前 {editComp?.largeLatestBasePrice.toFixed(3) ?? '—'} · 初始 {editComp?.initialBasePrice.toFixed(3) ?? '—'}
              </div>
            </div>
          </div>
          <div
            className="mt-2.5 pt-2 flex items-center justify-between gap-2 flex-wrap"
            style={{ borderTop: '1px dashed var(--border)' }}
          >
            <Toggle
              checked={liveDraft.autoResetBase}
              onChange={(v) => setLiveDraft((d) => ({ ...d, autoResetBase: v }))}
              label="成交后自动更新该网最新基准价（默认开启，与券商一致）"
            />
          </div>
          <div className="text-[10px] muted mt-1 leading-relaxed">
            开启后：小网成交只把<b style={{ color: 'var(--small)' }}>小网最新基准</b>更新为成交价、大网最新基准不变；大网成交只更新
            <b style={{ color: 'var(--large)' }}>大网最新基准</b>。关闭则退回固定锚点模式（只有手动微调才改）。
            修改或删除流水时，会按剩余流水中对应网最后一笔成交价自动回算最新基准。
          </div>
          <div className="text-[10px] muted mt-1 leading-relaxed num">
            <Lock size={9} className="inline mr-0.5" style={{ color: 'var(--base)' }} />
            现价 {editComp?.meta.refPrice.toFixed(3) ?? '—'} · 底仓均价 {editBaseAvg > 0 ? editBaseAvg.toFixed(3) : '—'} ·
            初始基准保存后不随行情/成交改动（当前 {editComp?.initialBasePrice.toFixed(3) ?? '—'}）
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div
            className="rounded-[8px] p-2.5"
            style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
          >
            <div className="text-[11.5px] font-semibold mb-2" style={{ color: 'var(--small)' }}>
              小网规则（等比）
            </div>
            <div className="grid grid-cols-3 gap-2">
              <NumberField
                label="等比步长 %"
                value={liveDraft.smallStepPct}
                step={0.1}
                suffix="%"
                onChange={(v) => setLiveDraft((d) => ({ ...d, smallStepPct: v }))}
              />
              <NumberField
                label="格数"
                value={liveDraft.smallCount}
                step={1}
                suffix="格"
                onChange={(v) => setLiveDraft((d) => ({ ...d, smallCount: v }))}
              />
              <NumberField
                label="每笔份数"
                value={liveDraft.smallShares}
                step={100}
                suffix="份"
                onChange={(v) =>
                  setLiveDraft((d) => ({ ...d, smallShares: Math.max(100, Math.round(v / 100) * 100) }))
                }
              />
            </div>
            <div className="text-[10px] muted mt-1.5">固定 {liveDraft.smallShares.toLocaleString('zh-CN')} 份/笔，100 的整数倍</div>
          </div>

          <div
            className="rounded-[8px] p-2.5"
            style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-[11.5px] font-semibold" style={{ color: 'var(--large)' }}>
                大网规则（等差）
              </span>
              <Segmented
                value={liveDraft.largeUnit}
                options={[
                  { value: 'pct', label: '按 %', color: 'var(--large)' },
                  { value: 'abs', label: '固定元', color: 'var(--large)' },
                ]}
                onChange={(v) => setLiveDraft((d) => ({ ...d, largeUnit: v as 'pct' | 'abs' }))}
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              {liveDraft.largeUnit === 'pct' ? (
                <NumberField
                  label="等差步长 %"
                  value={liveDraft.largeStepPct}
                  step={0.1}
                  suffix="%"
                  onChange={(v) =>
                    setLiveDraft((d) => ({
                      ...d,
                      largeStepPct: v,
                      largeDiff: round3h((d.largeLatestBasePrice * v) / 100),
                    }))
                  }
                />
              ) : (
                <NumberField
                  label="固定价差 元"
                  value={liveDraft.largeDiff}
                  step={0.001}
                  prefix="¥"
                  onChange={(v) =>
                    setLiveDraft((d) => ({
                      ...d,
                      largeDiff: v,
                      largeStepPct: d.largeLatestBasePrice > 0 ? round2h((v / d.largeLatestBasePrice) * 100) : d.largeStepPct,
                    }))
                  }
                />
              )}
              <NumberField
                label="格数"
                value={liveDraft.largeCount}
                step={1}
                suffix="格"
                onChange={(v) => setLiveDraft((d) => ({ ...d, largeCount: v }))}
              />
              <NumberField
                label="每笔份数"
                value={liveDraft.largeShares}
                step={100}
                suffix="份"
                onChange={(v) =>
                  setLiveDraft((d) => ({ ...d, largeShares: Math.max(100, Math.round(v / 100) * 100) }))
                }
              />
            </div>
            <div className="text-[10px] muted mt-1.5 num">
              等价：{liveDraft.largeStepPct.toFixed(2)}% ≈ ¥{liveDraft.largeDiff.toFixed(3)}/格
            </div>
          </div>
        </div>

        <div
          className="rounded-[8px] p-2.5 mt-3"
          style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
        >
          <Toggle
            checked={liveDraft.turnCompOn}
            onChange={(v) => setLiveDraft((d) => ({ ...d, turnCompOn: v }))}
            label="是否开启拐点补偿（按补偿后的真实触发线展示）"
            hint="开启后：真实买入线 = 理论买入价 × (1 − 补偿)，真实卖出线 = 理论卖出价 × (1 + 补偿)"
          />
          {liveDraft.turnCompOn && (
            <div className="mt-2 flex items-end gap-2 flex-wrap">
              <div className="w-[160px]">
                <NumberField
                  label="确认补偿比例 %"
                  value={liveDraft.turnCompPct}
                  step={0.05}
                  suffix="%"
                  onChange={(v) => setLiveDraft((d) => ({ ...d, turnCompPct: v }))}
                />
              </div>
              <div className="text-[10.5px] muted pb-1.5 leading-relaxed">
                例：补偿 {(liveDraft.turnCompPct || 0).toFixed(2)}% 时，理论 0.980 买入线 →{' '}
                <b className="num" style={{ color: 'var(--small)' }}>
                  {(0.98 * (1 - (liveDraft.turnCompPct || 0) / 100)).toFixed(4)}
                </b>
                ，理论 1.000 卖出线 →{' '}
                <b className="num" style={{ color: 'var(--large)' }}>
                  {(1 * (1 + (liveDraft.turnCompPct || 0) / 100)).toFixed(4)}
                </b>
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* ===== 实盘微调记录 / 恢复为最初推荐值 ===== */}
      <Modal
        open={!!logCode}
        onClose={() => setLogCode(null)}
        title={`实盘策略微调记录 · ${logCode ?? ''} ${ETF_MAP[logCode ?? '']?.shortName ?? ''}`}
        width={600}
        footer={
          <>
            <button className="btn" onClick={() => setLogCode(null)}>
              关闭
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                if (!logCode) return
                if (
                  !window.confirm(
                    '恢复为最初推荐值将清除该标的的实盘微调（基准价/大小网/拐点补偿与手动滑块），回到智能推荐参数。\n\n历史流水与配对不会被删除或重算。继续？',
                  )
                )
                  return
                restoreLiveStrategy(logCode)
                toast.show('已恢复为最初推荐值：小网/大网最新基准回到初始基准（历史流水未改动）')
              }}
            >
              <RotateCcw size={12} /> 恢复为最初推荐值
            </button>
          </>
        }
      >
        <div
          className="rounded-[7px] p-2.5 mb-3 text-[11px] muted leading-relaxed"
          style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
        >
          这里只记录「实盘策略微调」的操作历史；恢复为最初推荐值只会清除微调参数并回到智能推荐公式，不会触碰任何历史成交或配对。
        </div>
        {logPlan?.liveLog?.length ? (
          <div className="space-y-0">
            {[...logPlan.liveLog]
              .reverse()
              .map((l, i) => (
                <div
                  key={i}
                  className="flex items-start gap-2 py-2"
                  style={{ borderBottom: '1px dashed var(--border)' }}
                >
                  <span
                    className="chip shrink-0 text-[9.5px]"
                    style={{
                      background:
                        l.kind === 'restore'
                          ? 'var(--cash-bg)'
                          : l.kind === 'base-sync'
                            ? 'var(--base-bg)'
                            : 'var(--large-bg)',
                      color:
                        l.kind === 'restore'
                          ? 'var(--cash)'
                          : l.kind === 'base-sync'
                            ? 'var(--base)'
                            : 'var(--warn)',
                    }}
                  >
                    {l.kind === 'restore' ? '恢复推荐' : l.kind === 'base-sync' ? '底仓同步' : '手动微调'}
                  </span>
                  <div className="flex-1 min-w-0 text-[11px] leading-relaxed" style={{ color: 'var(--text)' }}>
                    {l.text}
                    <div className="text-[10px] muted num mt-0.5">
                      {new Date(l.at).toLocaleString('zh-CN')}
                    </div>
                  </div>
                </div>
              ))}
          </div>
        ) : (
          <div className="text-[11.5px] muted py-4 text-center">还没有微调记录</div>
        )}
      </Modal>
    </div>
  )
}
