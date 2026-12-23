import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AllocMode,
  AutoSyncState,
  BarCoverage,
  ColorScheme,
  EtfCategory,
  EtfMeta,
  EtfPlan,
  LiveStrategy,
  RiskMode,
  Strategy,
  Theme,
  Trade,
} from './types'
import { computeKpi, computePortfolio, makePlan, type PortfolioResult } from './lib/engine'
import { computePool, describeTradeImpact, matchTrades, openPositionShares, type MatchResult } from './lib/trade'
import { storage } from './lib/storage'
import { computeBasePct, round2, roundTick } from './lib/fee'
import { recomputeLatestBases, type LatestBaseChange } from './lib/basePrice'
import { allocatePlans, setPlanWeight } from './lib/allocate'
import { computeSmartGrid, featuresOf } from './lib/smartGrid'
import { buildDemoTrades, demoTradesStale, isDemoTrade } from './lib/demoTrades'
import { palette, type Palette } from './lib/theme'
import {
  CLASSIC_TEMPLATE,
  ETF_MAP,
  CATEGORY_VOL,
  registerEtf,
  setCorrOverride,
  subscribeMeta,
  updateEtfMeta,
  invalidateKline,
  applySeries,
  klineOf,
} from './lib/demoData'
import {
  fetchEtfSeries,
  fetchRealtimeQuotes,
  fetchReplayBars,
  isTradingNow,
  type FiveMinBar,
} from './lib/marketData'
import { replayIntraday, type CodeSyncStat } from './lib/autosync'
import type { PoolSnapshot } from './types'

export type PageKey = 'generator' | 'orders' | 'ledger' | 'chart'

export interface CustomEtfInput {
  code: string
  name: string
  settlement: 'T+0' | 'T+1'
  refPrice: number
  percentile: number
  category: EtfCategory
  annualVol?: number
}

interface UiState {
  theme: Theme
  scheme: ColorScheme
  page: PageKey
  /** 吸顶切换栏的标的筛选：'' = 全部；否则只看这一只 */
  activeCode: string
  /** 实盘专注模式（锁定）：隐藏策略生成器/网格清单，防误触改乱配置 */
  focusLock: boolean
  /** K线复盘周期：intraday=分时今日 / 1m / 5m / day=日K近3年 */
  chartPeriod: 'intraday' | '1m' | '5m' | 'day'
}

interface Store {
  strategy: Strategy
  trades: Trade[]
  portfolio: PortfolioResult
  /** 实盘实际运行组合（应用 plan.live 微调；供实盘记录本/网格清单/K线复盘/5m自动记账使用） */
  livePortfolio: PortfolioResult
  matched: MatchResult
  pool: PoolSnapshot
  kpi: ReturnType<typeof computeKpi>
  cashByCode: Record<string, number>
  ui: UiState
  pal: Palette
  updateStrategy: (patch: Partial<Strategy>) => void
  updatePlan: (code: string, patch: Partial<EtfPlan>) => void
  applyRiskMode: (mode: RiskMode) => void
  /** 一键智能分配各标的占比（balanced / value / equal），总和恒为 100% */
  allocate: (mode: AllocMode) => void
  /** 手动拖某只占比：其余标的自动分摊剩余部分，总和仍为 100%，模式转为 custom */
  setWeight: (code: string, value: number) => void
  addEtf: (code: string, weightPct?: number) => void
  addCustomEtf: (input: CustomEtfInput) => string
  editEtf: (code: string, patch: Partial<EtfMeta>) => void
  /** 输入 6 位代码 → 拉行情/K线 → 计算波动率与分位 → 加入组合 */
  queryAddEtf: (code: string) => Promise<{ ok: boolean; message: string; meta?: EtfMeta }>
  /** 刷新组合内全部标的行情 */
  refreshQuotes: (codes?: string[]) => Promise<{ ok: number; fail: number }>
  setCorr: (a: string, b: string, value: number | null) => void
  removeEtf: (code: string) => void
  /** 套用低相关经典模板：switch=仅勾选模板 3 只（其余保留但取消勾选）；append=只补缺失、不动现有 */
  loadTemplate: (mode?: 'switch' | 'append') => { plans: EtfPlan[]; name: string }
  /** 撤销：把组合还原为快照 */
  restorePlans: (plans: EtfPlan[], name: string) => void
  setUi: (patch: Partial<UiState>) => void
  /** 切换实盘专注模式（锁定后自动离开策略生成器/网格清单，回到实盘记录本） */
  toggleFocusLock: () => void
  /** 新增一笔流水，返回联动重算结果摘要（用于 toast） */
  addTrade: (t: Omit<Trade, 'id' | 'strategyId'>) => string
  /** 修改单笔流水（修改自动记账误判的成交价/份数/手续费等），返回联动结果摘要 */
  updateTrade: (
    id: string,
    patch: Partial<Pick<Trade, 'price' | 'shares' | 'fee' | 'time' | 'side' | 'net' | 'note'>>,
  ) => string | null
  /** 删除一笔流水并按剩余流水回算最新基准，返回摘要（用于 toast） */
  deleteTrade: (id: string) => string
  seedDemoTrades: () => void
  clearTrades: () => void
  /** 1 分钟 K 线自动记账状态与最近一次同步报告 */
  autoSync: AutoSyncState
  autoSyncing: boolean
  syncReport: SyncReport | null
  /** 通道 A 最近一次实时快照时间（ms），0 = 尚未拉取 */
  quoteAt: number
  /** 通道 A：交易时段内每 30 秒批量拉取已启用标的现价/高低/涨跌幅 */
  refreshLiveQuotes: () => Promise<number>
  /** 通道 B：一键同步已启用标的的 1 分钟 K 线并自动记账（只回放上次同步之后的新柱子） */
  syncFiveMin: () => Promise<SyncReport>
  /** 补拉今日 09:30 至今全部 1 分钟柱，按时间戳去重，不重复记账 */
  syncFullToday: () => Promise<SyncReport>
  setAutoOnOpen: (v: boolean) => void
  /** 实时快照自动刷新开关 */
  setAutoRefresh: (v: boolean) => void
  /** 确认启用：保存规则并把「策略启用时间」记入自动同步起点（不生成任何成交单） */
  confirmEnable: () => void
  /**
   * 实盘微调策略（小网/大网基准价、步长、格数、份数、拐点补偿）：
   * 只改后续触发线，不删除也不重算历史流水
   */
  setLiveStrategy: (
    code: string,
    live: LiveStrategy,
    summary: string,
    base?: {
      initialBasePrice?: number
      smallLatestBasePrice?: number
      largeLatestBasePrice?: number
      autoResetBase?: boolean
    },
  ) => void
  /** 记底仓时顺手把实际成交价同步为小网/大网最新基准价（initialBasePrice 永不变） */
  syncLiveBasePrice: (code: string, price: number, summary?: string) => void
  /** 恢复为最初推荐值：清空实盘微调并回到智能推荐参数（历史流水保持不变） */
  restoreLiveStrategy: (code: string) => void
  /** 校准真实持仓：份数差异记底仓调整流水，金额差异记持仓成本校准（不改份数/资金池/已实现利润） */
  calibrateHoldings: (targets: Record<string, { shares?: number; cost?: number }>) => {
    count: number
    message: string
  }
  resetAll: () => void
}

export interface SyncReport {
  at: string
  added: number
  buys: number
  sells: number
  failed: number
  message: string
  stats: CodeSyncStat[]
  /** 本次是否「补拉今日全部 1m」 */
  fullToday?: boolean
  /** 有分钟缺失的标的数 */
  warnings?: number
}

/** 基准价联动变化摘要（用于 toast） */
function baseChangeNote(changes: LatestBaseChange[]): string {
  return changes
    .map(
      (c) =>
        `${c.net === 'small' ? '小网' : '大网'}最新基准 ${c.from.toFixed(3)} → ${c.to.toFixed(3)}${
          c.source === 'initial' ? '（回到初始基准）' : ''
        }`,
    )
    .join('；')
}

const Ctx = createContext<Store | null>(null)

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [strategy, setStrategyRaw] = useState<Strategy>(() => storage.loadStrategy())
  const [trades, setTrades] = useState<Trade[]>(() => storage.loadTrades())
  // 自定义标的/相关性/现价变更时递增，驱动组合测算重算
  const [metaTick, setMetaTick] = useState(0)
  useEffect(() => subscribeMeta(() => setMetaTick((t) => t + 1)), [])
  const [ui, setUiRaw] = useState<UiState>(() =>
    storage.loadUi<UiState>({
      theme: 'dark',
      scheme: 'cn',
      page: 'generator',
      activeCode: '',
      focusLock: false,
      chartPeriod: 'intraday',
    }),
  )
  const [autoSync, setAutoSync] = useState<AutoSyncState>(() => storage.loadAutoSync())
  const [autoSyncing, setAutoSyncing] = useState(false)
  const [syncReport, setSyncReport] = useState<SyncReport | null>(null)
  const [quoteAt, setQuoteAt] = useState(0)
  const autoSyncingRef = useRef(false)
  const quoteBusyRef = useRef(false)

  /* ------------------------------ 持久化 ------------------------------ */
  useEffect(() => storage.saveStrategy(strategy), [strategy])
  useEffect(() => storage.saveTrades(trades), [trades])
  useEffect(() => storage.saveUi(ui), [ui])
  useEffect(() => storage.saveAutoSync(autoSync), [autoSync])

  /* ------------------------------ 主题 ------------------------------ */
  useEffect(() => {
    const html = document.documentElement
    html.classList.toggle('dark', ui.theme === 'dark')
    html.setAttribute('data-scheme', ui.scheme)
    html.style.colorScheme = ui.theme
  }, [ui.theme, ui.scheme])

  /* ------------------------------ 派生计算 ------------------------------ */
  // metaTick 参与依赖：自定义标的现价/分位/类别变更后需要重算底仓与网格
  // portfolio = 策略生成器的推荐视图（不套实盘微调）；livePortfolio = 实盘实际运行策略（带基准价/大小网/拐点补偿微调）
  const portfolio = useMemo(() => computePortfolio(strategy), [strategy, metaTick])
  const livePortfolio = useMemo(() => computePortfolio(strategy, true), [strategy, metaTick])
  const cashByCode = useMemo(
    () => Object.fromEntries(portfolio.etfs.map((e) => [e.code, e.cashAmount])),
    [portfolio],
  )
  // 唯一真相：任何流水增删改或页面加载，都按时间升序全量重算持仓/配对/底仓高抛/池现金
  const matched = useMemo(
    () => matchTrades(trades, { strategy, portfolio: livePortfolio }),
    [trades, strategy, livePortfolio],
  )
  const pool = useMemo(() => computePool(strategy, cashByCode, matched, trades), [strategy, cashByCode, matched, trades])
  const kpi = useMemo(
    () => computeKpi(strategy, matched, pool.available, pool.poolTotal),
    [strategy, matched, pool],
  )
  const pal = useMemo(() => palette(ui.theme, ui.scheme), [ui.theme, ui.scheme])

  /* ------------------------------ 操作 ------------------------------ */
  const updateStrategy = useCallback((patch: Partial<Strategy>) => {
    setStrategyRaw((s) => ({ ...s, ...patch, updatedAt: new Date().toISOString() }))
  }, [])

  const updatePlan = useCallback((code: string, patch: Partial<EtfPlan>) => {
    setStrategyRaw((s) => {
      let plans = s.plans.map((p) => {
        if (p.code !== code) return p
        const merged = { ...p, ...patch }
        // 勾选启用瞬间冻结初始基准与小网/大网当前基准（已有锚点的绝不覆盖），避免跟着实时行情漂移
        if (patch.enabled === true) {
          const rawPx = ETF_MAP[code]?.refPrice
          const px = rawPx && rawPx > 0 ? roundTick(rawPx) : undefined
          if (px) {
            if (!(merged.startPrice && merged.startPrice > 0)) merged.startPrice = px
            if (!(merged.initialBasePrice && merged.initialBasePrice > 0)) merged.initialBasePrice = merged.startPrice
            const legacyLive = merged.live?.basePrice && merged.live.basePrice > 0 ? roundTick(merged.live.basePrice) : undefined
            const legacySmall = merged.smallLatestBasePrice ?? merged.smallBasePrice
            const legacyLarge = merged.largeLatestBasePrice ?? merged.largeBasePrice
            if (!(legacySmall && legacySmall > 0)) merged.smallLatestBasePrice = legacyLive ?? merged.initialBasePrice
            if (!(legacyLarge && legacyLarge > 0)) merged.largeLatestBasePrice = legacyLive ?? merged.initialBasePrice
            if (merged.autoResetBase === undefined) merged.autoResetBase = true
          }
        }
        return merged
      })
      // 勾选 / 取消勾选后，非自定义模式自动重算占比，保证总和恒为 100%
      const mode = s.allocMode ?? 'balanced'
      if (patch.enabled !== undefined && mode !== 'custom') plans = allocatePlans(plans, mode)
      return { ...s, updatedAt: new Date().toISOString(), plans }
    })
  }, [])

  const allocate = useCallback((mode: AllocMode) => {
    // value（低估优先）已合并进默认「智能优先」，防止外部旧调用再写回已下线模式
    const m: AllocMode = (mode as string) === 'value' ? 'balanced' : mode
    setStrategyRaw((s) => ({
      ...s,
      allocMode: m,
      updatedAt: new Date().toISOString(),
      plans: m === 'custom' ? s.plans : allocatePlans(s.plans, m as Exclude<AllocMode, 'custom'>),
    }))
  }, [])

  const setWeight = useCallback((code: string, value: number) => {
    setStrategyRaw((s) => ({
      ...s,
      allocMode: 'custom',
      updatedAt: new Date().toISOString(),
      plans: setPlanWeight(s.plans, code, value),
    }))
  }, [])

  const applyRiskMode = useCallback((mode: RiskMode) => {
    setStrategyRaw((s) => {
      return {
        ...s,
        riskMode: mode,
        updatedAt: new Date().toISOString(),
        plans: s.plans.map((p) => {
          const meta = ETF_MAP[p.code]
          if (!meta) return { ...p, riskMode: mode }
          // 智能推荐参数随模式立即重算；用户手动微调过的那一组保持不动
          const smart = computeSmartGrid(featuresOf(meta), meta.percentile, mode)
          return {
            ...p,
            riskMode: mode,
            basePct: computeBasePct(meta.percentile, mode),
            small: p.smallAuto === false ? p.small : { ...smart.small },
            large: p.largeAuto === false ? p.large : { ...smart.large },
          }
        }),
      }
    })
  }, [])

  const addEtf = useCallback((code: string, weightPct = 20) => {
    setStrategyRaw((s) => {
      if (s.plans.some((p) => p.code === code)) return s
      const plans = [...s.plans, makePlan(code, s.riskMode, weightPct)]
      const mode = s.allocMode ?? 'balanced'
      return {
        ...s,
        updatedAt: new Date().toISOString(),
        plans: mode === 'custom' ? plans : allocatePlans(plans, mode),
      }
    })
  }, [])

  /** 新增自定义 ETF：写入注册表 + 加入组合 */
  const addCustomEtf = useCallback(
    (input: CustomEtfInput) => {
      const code = input.code.trim()
      const shortName = input.name.trim() || code
      registerEtf({
        code,
        name: shortName,
        shortName,
        market: /^513/.test(code) ? 'HK' : 'A',
        settlement: input.settlement,
        refPrice: Math.max(0.001, input.refPrice),
        percentile: Math.min(100, Math.max(0, input.percentile)),
        annualVol: input.annualVol ?? CATEGORY_VOL[input.category] ?? 0.2,
        category: input.category,
        indexName: shortName,
        lotSize: 100,
        custom: true,
      })
      invalidateKline(code)
      setStrategyRaw((s) => {
        if (s.plans.some((p) => p.code === code)) return s
        const plans = [...s.plans, makePlan(code, s.riskMode, 20)]
        const mode = s.allocMode ?? 'balanced'
        return {
          ...s,
          updatedAt: new Date().toISOString(),
          plans: mode === 'custom' ? plans : allocatePlans(plans, mode),
        }
      })
      return code
    },
    [],
  )

  /** 极简添加：输入 6 位代码 → 拉真实行情/K线 → 算波动率与分位 → 加入组合 */
  const queryAddEtf = useCallback(
    async (code: string) => {
      try {
        const data = await fetchEtfSeries(code)
        const meta = applySeries(data)
        setStrategyRaw((s) => {
          if (s.plans.some((p) => p.code === data.code)) return s
          const plans = [...s.plans, makePlan(data.code, s.riskMode, 20)]
          const mode = s.allocMode ?? 'balanced'
          return {
            ...s,
            updatedAt: new Date().toISOString(),
            plans: mode === 'custom' ? plans : allocatePlans(plans, mode),
          }
        })
        return {
          ok: true,
          message: `${meta.shortName} ${data.price.toFixed(3)} · 波动 ${(data.vol1y * 100).toFixed(0)}% · 1年分位 ${data.pct1y.toFixed(0)}%`,
          meta,
        }
      } catch (e: any) {
        return { ok: false, message: e?.message ?? '行情获取失败' }
      }
    },
    [],
  )

  /** 刷新行情（重新拉 K 线与实时价，重算波动率/分位/相关性） */
  const refreshQuotes = useCallback(async (codes?: string[]) => {
    const list = codes ?? strategy.plans.map((p) => p.code)
    let ok = 0
    let fail = 0
    for (const code of list) {
      try {
        const data = await fetchEtfSeries(code)
        applySeries(data)
        ok++
      } catch {
        fail++
      }
    }
    return { ok, fail }
  }, [strategy.plans])

  /** 修改标的现价/分位等字段（持久化自定义标的） */
  const editEtf = useCallback((code: string, patch: Partial<EtfMeta>) => {
    updateEtfMeta(code, patch)
    if (patch.refPrice !== undefined || patch.annualVol !== undefined) invalidateKline(code)
  }, [])

  const setCorr = useCallback((a: string, b: string, value: number | null) => {
    setCorrOverride(a, b, value)
  }, [])

  const removeEtf = useCallback((code: string) => {
    setStrategyRaw((s) => {
      const plans = s.plans.filter((p) => p.code !== code)
      const mode = s.allocMode ?? 'balanced'
      return {
        ...s,
        updatedAt: new Date().toISOString(),
        plans: mode === 'custom' ? plans : allocatePlans(plans, mode),
      }
    })
  }, [])

  const loadTemplate = useCallback(
    (mode: 'switch' | 'append' = 'switch') => {
      const prev = strategy.plans.map((p) => ({
        ...p,
        small: { ...p.small },
        large: { ...p.large },
      }))
      const prevName = strategy.name
      const tplWeight = new Map(CLASSIC_TEMPLATE.map((c, i) => [c, [40, 35, 25][i]]))
      const inTpl = (c: string) => tplWeight.has(c)

      let next: EtfPlan[]
      const frozen = (p: EtfPlan): EtfPlan => {
        const curSmall = p.smallLatestBasePrice ?? p.smallBasePrice
        const curLarge = p.largeLatestBasePrice ?? p.largeBasePrice
        if (
          p.initialBasePrice &&
          p.initialBasePrice > 0 &&
          curSmall &&
          curSmall > 0 &&
          curLarge &&
          curLarge > 0
        ) {
          return p.autoResetBase === undefined ? { ...p, autoResetBase: true } : p
        }
        const rawPx = ETF_MAP[p.code]?.refPrice
        const px = rawPx && rawPx > 0 ? roundTick(rawPx) : undefined
        const legacyLive = p.live?.basePrice && p.live.basePrice > 0 ? roundTick(p.live.basePrice) : undefined
        const initial =
          p.initialBasePrice && p.initialBasePrice > 0
            ? p.initialBasePrice
            : (p.startPrice && p.startPrice > 0 ? p.startPrice : (legacyLive ?? px))
        const next: EtfPlan = {
          ...p,
          startPrice: p.startPrice ?? initial,
          initialBasePrice: initial,
          smallLatestBasePrice: curSmall && curSmall > 0 ? roundTick(curSmall) : (legacyLive ?? initial),
          largeLatestBasePrice: curLarge && curLarge > 0 ? roundTick(curLarge) : (legacyLive ?? initial),
          autoResetBase: p.autoResetBase !== false,
        }
        delete next.smallBasePrice
        delete next.largeBasePrice
        return next
      }
      if (mode === 'append') {
        // 只补缺失的模板标的；已在列表里的模板标的顺手勾上，不改用户权重
        next = prev.map((p) =>
          inTpl(p.code)
            ? frozen({ ...p, enabled: true, weightPct: p.weightPct > 0 ? p.weightPct : tplWeight.get(p.code)! })
            : p,
        )
        for (const code of CLASSIC_TEMPLATE) {
          if (!next.some((p) => p.code === code)) {
            next.push(makePlan(code, strategy.riskMode, tplWeight.get(code)!))
          }
        }
      } else {
        // 模板 3 只勾选启用；用户自选标的留在列表里但取消勾选，随时可勾回
        const tpl = CLASSIC_TEMPLATE.map((code) => {
          const old = prev.find((p) => p.code === code)
          return old
            ? frozen({ ...old, enabled: true, weightPct: tplWeight.get(code)! })
            : makePlan(code, strategy.riskMode, tplWeight.get(code)!)
        })
        const keep = prev
          .filter((p) => !inTpl(p.code))
          .map((p) => ({ ...p, enabled: false }))
        next = [...tpl, ...keep]
      }

      setStrategyRaw((s) => {
        const baseName = (s.name || '当前组合').replace(/( · 已追加经典模板)+$/, '')
        return {
          ...s,
          name: mode === 'append' ? `${baseName} · 已追加经典模板` : '低相关互补经典组合',
          updatedAt: new Date().toISOString(),
          // 模板套用后按「智能优先」自动分配占比（与傻瓜模式的默认逻辑一致）
          allocMode: 'balanced',
          plans: allocatePlans(next, 'balanced'),
        }
      })
      return { plans: prev, name: prevName }
    },
    [strategy.plans, strategy.name, strategy.riskMode],
  )

  const restorePlans = useCallback((plans: EtfPlan[], name: string) => {
    setStrategyRaw((s) => ({
      ...s,
      name,
      updatedAt: new Date().toISOString(),
      plans,
    }))
  }, [])

  const setUi = useCallback((patch: Partial<UiState>) => setUiRaw((u) => ({ ...u, ...patch })), [])

  const toggleFocusLock = useCallback(() => {
    setUiRaw((u) => {
      const next = !u.focusLock
      const hideCurrent = u.page === 'generator' || u.page === 'orders'
      return { ...u, focusLock: next, page: next && hideCurrent ? 'ledger' : u.page }
    })
  }, [])

  const addTrade = useCallback(
    (t: Omit<Trade, 'id' | 'strategyId'>): string => {
      const trade: Trade = {
        ...t,
        id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        strategyId: strategy.id,
      }
      const ctx = { strategy, portfolio: livePortfolio }
      const before = matchTrades(trades, ctx)
      const nextTrades = [...trades, trade]
      const after = matchTrades(nextTrades, ctx)
      setTrades(nextTrades)
      // 成交后按全部剩余流水全量回算：对应网最新基准 = 该网最后一笔成交价（另一张网不动，初始基准永不动）
      const rec = recomputeLatestBases(strategy.plans, after.ledgerTrades)
      let resetNote = ''
      if (rec.changed) {
        setStrategyRaw((s) => {
          const r = recomputeLatestBases(s.plans, after.ledgerTrades)
          return r.changed ? { ...s, updatedAt: new Date().toISOString(), plans: r.plans } : s
        })
        resetNote = baseChangeNote(rec.changes)
      }
      const impact = describeTradeImpact(before, after, trade.id) ?? '已记账，全账本已实时联动重算'
      return resetNote ? `${impact}；${resetNote}` : impact
    },
    [strategy, livePortfolio, trades],
  )

  const updateTrade = useCallback<Store['updateTrade']>((id, patch) => {
    const ctx = { strategy, portfolio: livePortfolio }
    const before = matchTrades(trades, ctx)
    const nextTrades = trades.map((t) => (t.id === id ? { ...t, ...patch } : t))
    const after = matchTrades(nextTrades, ctx)
    setTrades(nextTrades)
    // 修改流水（成交价 / 时间 / 份数）后，按剩余流水的最新成交价重新回算最新基准
    const rec = recomputeLatestBases(strategy.plans, after.ledgerTrades)
    let resetNote = ''
    if (rec.changed) {
      setStrategyRaw((s) => {
        const r = recomputeLatestBases(s.plans, after.ledgerTrades)
        return r.changed ? { ...s, updatedAt: new Date().toISOString(), plans: r.plans } : s
      })
      resetNote = baseChangeNote(rec.changes)
    }
    const impact = describeTradeImpact(before, after, id)
    return [impact, resetNote].filter(Boolean).join('；')
  }, [strategy, livePortfolio, trades])

  const deleteTrade = useCallback<Store['deleteTrade']>((id) => {
    const ctx = { strategy, portfolio: livePortfolio }
    const nextTrades = trades.filter((t) => t.id !== id)
    const after = matchTrades(nextTrades, ctx)
    setTrades(nextTrades)
    // 删除最近一笔成交后，按剩余流水最新成交价回算；该网已无成交则回到初始基准
    const rec = recomputeLatestBases(strategy.plans, after.ledgerTrades)
    if (!rec.changed) return '已删除该笔流水，账本已实时重算'
    setStrategyRaw((s) => {
      const r = recomputeLatestBases(s.plans, after.ledgerTrades)
      return r.changed ? { ...s, updatedAt: new Date().toISOString(), plans: r.plans } : s
    })
    return `已删除该笔流水；${baseChangeNote(rec.changes)}`
  }, [strategy, livePortfolio, trades])

  /* ---------------------- 通道 A：盘中实时快照（30 秒） ---------------------- */
  const quoteCodesKey = strategy.plans
    .filter((p) => p.enabled)
    .map((p) => p.code)
    .join(',')

  const refreshLiveQuotes = useCallback(async (): Promise<number> => {
    if (quoteBusyRef.current) return 0
    const codes = quoteCodesKey ? quoteCodesKey.split(',') : []
    if (!codes.length) return 0
    quoteBusyRef.current = true
    try {
      const quotes = await fetchRealtimeQuotes(codes)
      const at = Date.now()
      for (const [code, q] of Object.entries(quotes)) {
        const m = ETF_MAP[code]
        if (!m) continue
        const next = Number(q.price.toFixed(4))
        if (!(next > 0)) continue
        if (Math.abs(m.refPrice - next) >= 1e-9) {
          updateEtfMeta(code, {
            refPrice: next,
            prevClose: q.prevClose || m.prevClose,
            updatedAt: q.time ?? new Date(at).toISOString(),
          })
          invalidateKline(code)
        } else if (q.prevClose && Math.abs((m.prevClose ?? 0) - q.prevClose) >= 1e-9) {
          updateEtfMeta(code, { prevClose: q.prevClose })
        }
      }
      const got = Object.keys(quotes).length
      if (got) {
        setAutoSync((s) => {
          let dirty = false
          const nextCodes = { ...s.codes }
          const enabled = new Set(quoteCodesKey ? quoteCodesKey.split(',') : [])
          for (const [code, q] of Object.entries(quotes)) {
            if (!enabled.has(code)) continue // 只记录已启用标的，避免无关代码堆积
            nextCodes[code] = {
              ...nextCodes[code],
              quote: {
                price: q.price,
                high: q.high ?? q.price,
                low: q.low ?? q.price,
                changePct: q.changePct ?? 0,
                at,
              },
            }
            dirty = true
          }
          return dirty ? { ...s, codes: nextCodes } : s
        })
        setQuoteAt(at)
      }
      return got
    } finally {
      quoteBusyRef.current = false
    }
  }, [quoteCodesKey])

  useEffect(() => {
    if (!autoSync.autoRefresh) return
    const tick = () => {
      if (document.hidden || !isTradingNow()) return
      void refreshLiveQuotes()
    }
    tick()
    const timer = window.setInterval(tick, 30000)
    return () => window.clearInterval(timer)
  }, [autoSync.autoRefresh, refreshLiveQuotes])

  /* ---------------------- 通道 B：1m K 线自动记账（5m 补更早缺口） ---------------------- */
  const runSync = useCallback(
    async (fullToday = false): Promise<SyncReport> => {
      if (autoSyncingRef.current) {
        return (
          syncReport ?? {
            at: new Date().toISOString(),
            added: 0,
            buys: 0,
            sells: 0,
            failed: 0,
            message: '正在同步中…',
            stats: [],
          }
        )
      }
      autoSyncingRef.current = true
      setAutoSyncing(true)
      try {
        const codes = livePortfolio.etfs.map((e) => e.code)
        const barsByCode: Record<string, FiveMinBar[] | undefined> = {}
        const coverageByCode: Record<string, BarCoverage | undefined> = {}
        const failedCodes: string[] = []
        const latestClose: Record<string, number> = {}
        const now = Date.now()
        const results = await Promise.allSettled(
          codes.map(async (code) => {
            // 回放起点始终是 lastSyncedAt（时间戳去重）；补拉只扩大校验窗口，不回溯重复记账
            const sinceIso = autoSync.codes[code]?.lastSyncedAt ?? autoSync.enabledAt
            const sinceMs = sinceIso ? Date.parse(sinceIso) : undefined
            const replay = await fetchReplayBars(code, {
              sinceMs: Number.isFinite(sinceMs as number) ? sinceMs : undefined,
              now,
              fullToday,
            })
            return { code, replay }
          }),
        )
        results.forEach((r, i) => {
          if (r.status === 'fulfilled') {
            const { code, replay } = r.value
            barsByCode[code] = replay.bars
            coverageByCode[code] = replay.coverage
            // 最新一根 1m 柱收盘价优先，回落到 5m 时也可用
            const ones = replay.bars.filter((b) => b.granularity === 1)
            const pool = ones.length ? ones : replay.bars
            if (pool.length) {
              const latest = pool.reduce((a, b) => (b.ts > a.ts ? b : a))
              if (latest.close > 0) latestClose[code] = latest.close
            }
          } else failedCodes.push(codes[i])
        })
        const out = replayIntraday({
          strategy,
          portfolio: livePortfolio,
          trades,
          state: autoSync,
          barsByCode,
          failedCodes,
          coverageByCode,
          now,
        })
        const fresh = out.trades.filter((t) => !trades.some((x) => x.id === t.id))
        let syncBaseNote = ''
        if (fresh.length) {
          const have = new Set(trades.map((t) => t.id))
          const nextTrades = [...trades, ...fresh.filter((t) => !have.has(t.id))]
          setTrades(nextTrades)
          // 本次自动成交后，按全部剩余流水全量回算对应网最新基准（小网/大网互不影响）
          const after = matchTrades(nextTrades, { strategy, portfolio: livePortfolio })
          const rec = recomputeLatestBases(strategy.plans, after.ledgerTrades)
          if (rec.changed) {
            setStrategyRaw((s) => {
              const r = recomputeLatestBases(s.plans, after.ledgerTrades)
              return r.changed ? { ...s, updatedAt: new Date().toISOString(), plans: r.plans } : s
            })
            syncBaseNote = baseChangeNote(rec.changes)
          }
        }
        setAutoSync(out.state)
        for (const [code, close] of Object.entries(latestClose)) {
          const m = ETF_MAP[code]
          if (!m) continue
          const next = Number(close.toFixed(4))
          if (!(next > 0) || Math.abs(m.refPrice - next) < 1e-9) continue
          updateEtfMeta(code, { refPrice: next })
          invalidateKline(code)
        }
        const buys = out.stats.reduce((s, x) => s + x.buys, 0)
        const sells = out.stats.reduce((s, x) => s + x.sells, 0)
        const failed = out.stats.filter((x) => x.error).length
        const warnings = out.stats.filter((x) => x.warning).length
        const added = fresh.length
        const modes = out.stats.map((x) => x.mode).filter((x): x is NonNullable<typeof x> => Boolean(x))
        const modeText = modes.includes('1m')
          ? '1m 精细模式'
          : modes.includes('1m+5m')
            ? '1m+5m 补齐'
            : modes.includes('5m')
              ? '5m 兜底'
              : '1m 精细模式'
        const message =
          (failed > 0 && added === 0
            ? `${modeText}：${failed} 只获取失败，本次未产生新记录`
            : `${fullToday ? '补拉今日 1m：' : ''}${modeText}：新增自动记账 ${added} 笔（买 ${buys} · 卖 ${sells}）${failed ? `，${failed} 只获取失败` : ''}`) +
          (warnings ? `；${warnings} 只分钟数据缺失（已兜底，可重试）` : '') +
          (syncBaseNote ? `；${syncBaseNote}` : '')
        const report: SyncReport = {
          at: new Date().toISOString(),
          added,
          buys,
          sells,
          failed,
          warnings,
          fullToday,
          message,
          stats: out.stats,
        }
        setSyncReport(report)
        return report
      } catch (e: any) {
        const report: SyncReport = {
          at: new Date().toISOString(),
          added: 0,
          buys: 0,
          sells: 0,
          failed: 0,
          message: `同步失败：${e?.message ?? e}`,
          stats: [],
        }
        setSyncReport(report)
        return report
      } finally {
        autoSyncingRef.current = false
        setAutoSyncing(false)
      }
    },
    [strategy, livePortfolio, trades, autoSync, syncReport],
  )

  const syncFiveMin = useCallback(() => runSync(false), [runSync])
  const syncFullToday = useCallback(() => runSync(true), [runSync])

  const setAutoOnOpen = useCallback((v: boolean) => {
    setAutoSync((s) => ({ ...s, autoOnOpen: v }))
  }, [])

  const setAutoRefresh = useCallback((v: boolean) => {
    setAutoSync((s) => ({ ...s, autoRefresh: v }))
  }, [])

  const confirmEnable = useCallback(() => {
    const now = new Date().toISOString()
    setStrategyRaw((s) => {
      let changed = false
      const plans = s.plans.map((p) => {
        if (!p.enabled) return p
        const curSmall = p.smallLatestBasePrice ?? p.smallBasePrice
        const curLarge = p.largeLatestBasePrice ?? p.largeBasePrice
        if (
          p.initialBasePrice &&
          p.initialBasePrice > 0 &&
          curSmall &&
          curSmall > 0 &&
          curLarge &&
          curLarge > 0
        ) {
          return p
        }
        const rawPx = ETF_MAP[p.code]?.refPrice
        const px = rawPx && rawPx > 0 ? roundTick(rawPx) : undefined
        const legacyLive = p.live?.basePrice && p.live.basePrice > 0 ? roundTick(p.live.basePrice) : undefined
        const initial =
          p.initialBasePrice && p.initialBasePrice > 0
            ? p.initialBasePrice
            : (p.startPrice && p.startPrice > 0 ? p.startPrice : (legacyLive ?? px))
        if (!(initial && initial > 0)) return p
        changed = true
        const next: EtfPlan = {
          ...p,
          startPrice: p.startPrice ?? initial,
          initialBasePrice: initial,
          smallLatestBasePrice: curSmall && curSmall > 0 ? roundTick(curSmall) : (legacyLive ?? initial),
          largeLatestBasePrice: curLarge && curLarge > 0 ? roundTick(curLarge) : (legacyLive ?? initial),
          autoResetBase: p.autoResetBase !== false,
        }
        delete next.smallBasePrice
        delete next.largeBasePrice
        return next
      })
      return changed ? { ...s, updatedAt: now, plans } : s
    })
    setAutoSync((s) => (s.enabledAt ? s : { ...s, enabledAt: now }))
  }, [])

  /** 实盘微调策略：只写 plan.live / liveLog 与小网/大网基准锚点，不动 trades / autoSync */
  const setLiveStrategy = useCallback<Store['setLiveStrategy']>((code, live, summary, base) => {
    const now = new Date().toISOString()
    setStrategyRaw((s) => ({
      ...s,
      updatedAt: now,
      plans: s.plans.map((p) => {
        if (p.code !== code) return p
        const next: EtfPlan = {
          ...p,
          live: { ...live, updatedAt: now },
          liveLog: [...(p.liveLog ?? []), { at: now, kind: 'manual' as const, text: summary }].slice(-40),
        }
        if (base?.initialBasePrice && base.initialBasePrice > 0) {
          next.initialBasePrice = roundTick(base.initialBasePrice)
          next.startPrice = next.initialBasePrice
        }
        if (base?.smallLatestBasePrice && base.smallLatestBasePrice > 0) next.smallLatestBasePrice = roundTick(base.smallLatestBasePrice)
        if (base?.largeLatestBasePrice && base.largeLatestBasePrice > 0) next.largeLatestBasePrice = roundTick(base.largeLatestBasePrice)
        if (base?.autoResetBase !== undefined) next.autoResetBase = base.autoResetBase
        delete next.smallBasePrice
        delete next.largeBasePrice
        return next
      }),
    }))
  }, [])

  /** 记底仓时同步成交价为小网/大网当前基准（initialBasePrice 永不改动） */
  const syncLiveBasePrice = useCallback((code: string, price: number, summary?: string) => {
    if (!(price > 0)) return
    const now = new Date().toISOString()
    const next = roundTick(price)
    setStrategyRaw((s) => {
      const target = s.plans.find((p) => p.code === code)
      if (!target) return s
      const prev =
        target.smallLatestBasePrice ?? target.smallBasePrice ?? target.live?.basePrice ?? target.initialBasePrice ?? target.startPrice ?? ETF_MAP[code]?.refPrice ?? price
      return {
        ...s,
        updatedAt: now,
        plans: s.plans.map((p) => {
          if (p.code !== code) return p
          const nextPlan: EtfPlan = {
            ...p,
            smallLatestBasePrice: next,
            largeLatestBasePrice: next,
            liveLog: [
              ...(p.liveLog ?? []),
              {
                at: now,
                kind: 'base-sync' as const,
                text:
                  summary ??
                  `记底仓按实际成交价同步小网/大网最新基准 ${prev.toFixed(3)} → ${price.toFixed(3)}`,
              },
            ].slice(-40),
          }
          delete nextPlan.smallBasePrice
          delete nextPlan.largeBasePrice
          return nextPlan
        }),
      }
    })
  }, [])

  const restoreLiveStrategy = useCallback((code: string) => {
    const now = new Date().toISOString()
    setStrategyRaw((s) => ({
      ...s,
      updatedAt: now,
      plans: s.plans.map((p) => {
        if (p.code !== code) return p
        const initial =
          p.initialBasePrice && p.initialBasePrice > 0
            ? p.initialBasePrice
            : p.startPrice && p.startPrice > 0
              ? p.startPrice
              : (p.smallLatestBasePrice ?? p.smallBasePrice)
        const nextPlan: EtfPlan = {
          ...p,
          live: undefined,
          smallAuto: true,
          largeAuto: true,
          basePctAuto: true,
          ...(initial && initial > 0 ? { smallLatestBasePrice: initial, largeLatestBasePrice: initial } : {}),
          autoResetBase: true,
          liveLog: [
            ...(p.liveLog ?? []),
            {
              at: now,
              kind: 'restore' as const,
              text: '恢复为最初推荐值（清除实盘微调，小网/大网最新基准回到初始基准；历史流水不变）',
            },
          ].slice(-40),
        }
        delete nextPlan.smallBasePrice
        delete nextPlan.largeBasePrice
        return nextPlan
      }),
    }))
  }, [])

  const calibrateHoldings = useCallback<Store['calibrateHoldings']>(
    (targets) => {
      const now = new Date().toISOString()
      const ctx = { strategy, portfolio: livePortfolio }
      let nextTrades = [...trades]
      let count = 0
      const notes: string[] = []

      for (const [code, tgt] of Object.entries(targets)) {
        const meta = ETF_MAP[code]
        if (!meta) continue
        const curM = matchTrades(nextTrades, ctx)
        const ps = curM.positionsByCode[code]
        const curShares = ps?.totalShares ?? 0
        const wantShares =
          tgt.shares !== undefined && Number.isFinite(tgt.shares)
            ? Math.max(0, Math.round(tgt.shares))
            : curShares
        const wantCost =
          tgt.cost !== undefined && Number.isFinite(tgt.cost) && tgt.cost >= 0
            ? round2(tgt.cost)
            : undefined
        const diff = wantShares - curShares
        let did = false

        // ① 份数差异：生成一笔底仓校准流水（source='calibrate'，不触发高抛待回补）
        if (diff !== 0) {
          const px =
            meta.refPrice > 0
              ? roundTick(meta.refPrice)
              : wantCost && wantShares > 0
                ? roundTick(wantCost / wantShares)
                : 0.001
          nextTrades.push({
            id: `cal-${code}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            strategyId: strategy.id,
            code,
            net: 'base',
            side: diff > 0 ? 'buy' : 'sell',
            price: px,
            shares: Math.abs(diff),
            fee: 0,
            time: now,
            note: `持仓校准（份数 ${curShares.toLocaleString()} → ${wantShares.toLocaleString()}，${
              diff > 0 ? '补买' : '减记'
            } ${Math.abs(diff).toLocaleString()} 份）`,
            source: 'calibrate',
          })
          count++
          did = true
        }

        // ② 金额差异：记录成本校准差额，把当前未平批次成本精确调到目标金额
        if (wantCost !== undefined) {
          const afterShare = matchTrades(nextTrades, ctx)
          const ps2 = afterShare.positionsByCode[code]
          const costNow = round2((ps2?.baseCost ?? 0) + (ps2?.gridCost ?? 0))
          const delta = round2(wantCost - costNow)
          if (Math.abs(delta) >= 0.005) {
            nextTrades.push({
              id: `calcost-${code}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              strategyId: strategy.id,
              code,
              net: 'base',
              side: 'buy',
              price: 0,
              shares: 0,
              fee: 0,
              time: now,
              note: `持仓成本校准（¥${costNow.toFixed(2)} → ¥${wantCost.toFixed(2)}）`,
              source: 'calibrate',
              costAdjust: delta,
            })
            count++
            did = true
          }
        }

        if (did) {
          const shPart =
            diff !== 0 ? `${curShares.toLocaleString()}→${wantShares.toLocaleString()}份` : '份数不变'
          const costPart = wantCost !== undefined ? `成本 ¥${wantCost.toFixed(2)}` : ''
          notes.push(`${code} ${[shPart, costPart].filter(Boolean).join(' / ')}`)
        }
      }

      if (count) {
        setTrades(nextTrades)
        const after = matchTrades(nextTrades, ctx)
        const rec = recomputeLatestBases(strategy.plans, after.ledgerTrades)
        if (rec.changed) {
          setStrategyRaw((s) => {
            const r = recomputeLatestBases(s.plans, after.ledgerTrades)
            return r.changed ? { ...s, updatedAt: new Date().toISOString(), plans: r.plans } : s
          })
        }
      }
      return {
        count,
        message: count
          ? `已校准 ${count} 项：${notes.join('；')}`
          : '份数与成本单价都与账上一致，无需校准',
      }
    },
    [trades, strategy, livePortfolio],
  )

  /** 演示流水：按当前标的真实 K 线最近 20 根的 [low, high] 区间动态生成，B/S 紧贴真实 K 线；保留真实流水 */
  const seedDemoTrades = useCallback(() => {
    setTrades((prev) => [...prev.filter((t) => !isDemoTrade(t)), ...buildDemoTrades(portfolio, strategy.fee, strategy.id)])
  }, [portfolio, strategy.fee, strategy.id])

  /** 已存在的演示流水若脱离当前 K 线（行情刷新/真实长周期 K 线替换），只重建演示部分，真实流水一笔不动 */
  useEffect(() => {
    if (!trades.some(isDemoTrade)) return
    if (!demoTradesStale(trades)) return
    setTrades((prev) => [...prev.filter((t) => !isDemoTrade(t)), ...buildDemoTrades(portfolio, strategy.fee, strategy.id)])
  }, [trades, portfolio, strategy.fee, strategy.id, metaTick])

  const clearTrades = useCallback(() => {
    setTrades([])
    // 清空全部流水：小网/大网最新基准回到初始基准（初始基准永不动）
    setStrategyRaw((s) => {
      const r = recomputeLatestBases(s.plans, [])
      return r.changed ? { ...s, updatedAt: new Date().toISOString(), plans: r.plans } : s
    })
  }, [])

  // 启动一次性对账：旧版「修改/删除流水后未回算」的历史数据，按剩余真实流水重新回算小网/大网最新基准
  useEffect(() => {
    const FLAG = 'etf-grid-lab:latest-base-version'
    if (localStorage.getItem(FLAG) === '1') return
    localStorage.setItem(FLAG, '1')
    setStrategyRaw((s) => {
      const ctx = { strategy: s, portfolio: computePortfolio(s, true) }
      const ledger = matchTrades(trades, ctx).ledgerTrades
      const r = recomputeLatestBases(s.plans, ledger)
      return r.changed ? { ...s, updatedAt: new Date().toISOString(), plans: r.plans } : s
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const resetAll = useCallback(() => {
    storage.resetAll()
    localStorage.removeItem('etf-grid-lab:ledger-version')
    localStorage.removeItem('etf-grid-lab:latest-base-version')
    setStrategyRaw(storage.loadStrategy())
    setTrades([])
    setAutoSync({ autoOnOpen: false, autoRefresh: true, codes: {} })
    setSyncReport(null)
    setQuoteAt(0)
  }, [])

  const value: Store = {
    strategy,
    trades,
    portfolio,
    livePortfolio,
    matched,
    pool,
    kpi,
    cashByCode,
    ui,
    pal,
    updateStrategy,
    updatePlan,
    applyRiskMode,
    allocate,
    setWeight,
    addEtf,
    addCustomEtf,
    editEtf,
    setCorr,
    queryAddEtf,
    refreshQuotes,
    removeEtf,
    loadTemplate,
    restorePlans,
    setUi,
    toggleFocusLock,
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
    confirmEnable,
    setLiveStrategy,
    syncLiveBasePrice,
    restoreLiveStrategy,
    calibrateHoldings,
    resetAll,
  }

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useStore() {
  const s = useContext(Ctx)
  if (!s) throw new Error('useStore must be used inside StoreProvider')
  return s
}
