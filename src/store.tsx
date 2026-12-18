import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AllocMode,
  AutoSyncState,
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
import { computePool, matchTrades, openPositionShares, type MatchResult } from './lib/trade'
import { storage } from './lib/storage'
import { computeBasePct, calcFee, round2 } from './lib/fee'
import { allocatePlans, setPlanWeight } from './lib/allocate'
import { computeSmartGrid, featuresOf } from './lib/smartGrid'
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
import { fetchEtfSeries, fetchFiveMinBars, type FiveMinBar } from './lib/marketData'
import { replayFiveMin, type CodeSyncStat } from './lib/autosync'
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
  activeCode: string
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
  addTrade: (t: Omit<Trade, 'id' | 'strategyId'>) => void
  /** 修改单笔流水（修改自动记账误判的成交价/份数/手续费等） */
  updateTrade: (
    id: string,
    patch: Partial<Pick<Trade, 'price' | 'shares' | 'fee' | 'time' | 'side' | 'net' | 'note'>>,
  ) => void
  deleteTrade: (id: string) => void
  seedDemoTrades: () => void
  clearTrades: () => void
  /** 5 分钟 K 线自动记账状态与最近一次同步报告 */
  autoSync: AutoSyncState
  autoSyncing: boolean
  syncReport: SyncReport | null
  /** 一键同步已启用标的的 5 分钟 K 线并自动记账（只回放上次同步之后的新柱子） */
  syncFiveMin: () => Promise<SyncReport>
  setAutoOnOpen: (v: boolean) => void
  /** 确认启用：保存规则并把「策略启用时间」记入自动同步起点（不生成任何成交单） */
  confirmEnable: () => void
  /** 实盘微调策略（基准价/小网/大网/拐点补偿）：只改后续触发线，不删除也不重算历史流水 */
  setLiveStrategy: (code: string, live: LiveStrategy, summary: string) => void
  /** 记底仓时顺手把实际成交价同步为网格起始基准价 */
  syncLiveBasePrice: (code: string, price: number, summary?: string) => void
  /** 恢复为最初推荐值：清空实盘微调并回到智能推荐参数（历史流水保持不变） */
  restoreLiveStrategy: (code: string) => void
  /** 按券商 App 实际持仓份数一键校准（差异记为底仓调整流水） */
  calibratePositions: (targets: Record<string, number>) => number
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
      activeCode: '513180',
    }),
  )
  const [autoSync, setAutoSync] = useState<AutoSyncState>(() => storage.loadAutoSync())
  const [autoSyncing, setAutoSyncing] = useState(false)
  const [syncReport, setSyncReport] = useState<SyncReport | null>(null)
  const autoSyncingRef = useRef(false)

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
  const matched = useMemo(() => matchTrades(trades), [trades])
  const pool = useMemo(() => computePool(strategy, cashByCode, matched), [strategy, cashByCode, matched])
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
      let plans = s.plans.map((p) => (p.code === code ? { ...p, ...patch } : p))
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
      if (mode === 'append') {
        // 只补缺失的模板标的；已在列表里的模板标的顺手勾上，不改用户权重
        next = prev.map((p) =>
          inTpl(p.code)
            ? { ...p, enabled: true, weightPct: p.weightPct > 0 ? p.weightPct : tplWeight.get(p.code)! }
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
            ? { ...old, enabled: true, weightPct: tplWeight.get(code)! }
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

  const addTrade = useCallback(
    (t: Omit<Trade, 'id' | 'strategyId'>) => {
      const trade: Trade = {
        ...t,
        id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        strategyId: strategy.id,
      }
      setTrades((prev) => [...prev, trade])
    },
    [strategy.id],
  )

  const updateTrade = useCallback<Store['updateTrade']>((id, patch) => {
    setTrades((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)))
  }, [])

  const deleteTrade = useCallback((id: string) => {
    setTrades((prev) => prev.filter((t) => t.id !== id))
  }, [])

  /* ---------------------- 5 分钟 K 线自动记账 ---------------------- */
  const syncFiveMin = useCallback(async (): Promise<SyncReport> => {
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
      const failedCodes: string[] = []
      const results = await Promise.allSettled(
        codes.map(async (code) => ({ code, bars: await fetchFiveMinBars(code) })),
      )
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') barsByCode[r.value.code] = r.value.bars
        else failedCodes.push(codes[i])
      })
      const out = replayFiveMin({
        strategy,
        portfolio: livePortfolio,
        trades,
        state: autoSync,
        barsByCode,
        failedCodes,
      })
      const fresh = out.trades.filter((t) => !trades.some((x) => x.id === t.id))
      if (fresh.length) {
        setTrades((prev) => {
          const ids = new Set(prev.map((t) => t.id))
          const add = fresh.filter((t) => !ids.has(t.id))
          return add.length ? [...prev, ...add] : prev
        })
      }
      setAutoSync(out.state)
      const buys = out.stats.reduce((s, x) => s + x.buys, 0)
      const sells = out.stats.reduce((s, x) => s + x.sells, 0)
      const failed = out.stats.filter((x) => x.error).length
      const added = fresh.length
      const message =
        failed > 0 && added === 0
          ? `5分钟K线：${failed} 只获取失败，本次未产生新记录`
          : `同步完成：新增自动记账 ${added} 笔（买 ${buys} · 卖 ${sells}）${failed ? `，${failed} 只获取失败` : ''}`
      const report: SyncReport = {
        at: new Date().toISOString(),
        added,
        buys,
        sells,
        failed,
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
  }, [strategy, livePortfolio, trades, autoSync, syncReport])

  const setAutoOnOpen = useCallback((v: boolean) => {
    setAutoSync((s) => ({ ...s, autoOnOpen: v }))
  }, [])

  const confirmEnable = useCallback(() => {
    const now = new Date().toISOString()
    setStrategyRaw((s) => ({
      ...s,
      updatedAt: now,
      // 启用时锁定各标的的起始参考价（已有 startPrice 的不覆盖，保留最早启用时的锚点）
      plans: s.plans.map((p) =>
        p.enabled && !(p.startPrice && p.startPrice > 0)
          ? { ...p, startPrice: ETF_MAP[p.code]?.refPrice ?? undefined }
          : p,
      ),
    }))
    setAutoSync((s) => (s.enabledAt ? s : { ...s, enabledAt: now }))
  }, [])

  /** 实盘微调策略：只写 plan.live / liveLog，不动 trades / autoSync */
  const setLiveStrategy = useCallback((code: string, live: LiveStrategy, summary: string) => {
    const now = new Date().toISOString()
    setStrategyRaw((s) => ({
      ...s,
      updatedAt: now,
      plans: s.plans.map((p) =>
        p.code === code
          ? {
              ...p,
              live: { ...live, updatedAt: now },
              liveLog: [...(p.liveLog ?? []), { at: now, kind: 'manual' as const, text: summary }].slice(-40),
            }
          : p,
      ),
    }))
  }, [])

  const syncLiveBasePrice = useCallback((code: string, price: number, summary?: string) => {
    if (!(price > 0)) return
    const now = new Date().toISOString()
    setStrategyRaw((s) => {
      const target = s.plans.find((p) => p.code === code)
      if (!target) return s
      const prev = target.live?.basePrice ?? target.startPrice ?? ETF_MAP[code]?.refPrice ?? price
      return {
        ...s,
        updatedAt: now,
        plans: s.plans.map((p) =>
          p.code === code
            ? {
                ...p,
                live: { ...(p.live ?? {}), basePrice: Number(price.toFixed(4)), updatedAt: now },
                liveLog: [
                  ...(p.liveLog ?? []),
                  {
                    at: now,
                    kind: 'base-sync' as const,
                    text:
                      summary ??
                      `记底仓按实际成交价同步基准价 ${prev.toFixed(3)} → ${price.toFixed(3)}`,
                  },
                ].slice(-40),
              }
            : p,
        ),
      }
    })
  }, [])

  const restoreLiveStrategy = useCallback((code: string) => {
    const now = new Date().toISOString()
    setStrategyRaw((s) => ({
      ...s,
      updatedAt: now,
      plans: s.plans.map((p) =>
        p.code === code
          ? {
              ...p,
              live: undefined,
              smallAuto: true,
              largeAuto: true,
              basePctAuto: true,
              liveLog: [
                ...(p.liveLog ?? []),
                { at: now, kind: 'restore' as const, text: '恢复为最初推荐值（清除实盘微调；历史流水不变）' },
              ].slice(-40),
            }
          : p,
      ),
    }))
  }, [])

  const calibratePositions = useCallback(
    (targets: Record<string, number>): number => {
      const open = openPositionShares(matched)
      let count = 0
      for (const [code, targetRaw] of Object.entries(targets)) {
        const meta = ETF_MAP[code]
        if (!meta) continue
        const cur = open[code] ?? 0
        const target = Math.max(0, Math.round(targetRaw))
        const diff = target - cur
        if (!diff) continue
        addTrade({
          code,
          net: 'base',
          side: diff > 0 ? 'buy' : 'sell',
          price: meta.refPrice,
          shares: Math.abs(diff),
          fee: 0,
          time: new Date().toISOString(),
          note: `持仓校准（按券商 App 实际 ${target.toLocaleString()} 份，账上 ${cur.toLocaleString()} 份，差异 ${diff > 0 ? '+' : ''}${diff.toLocaleString()} 份）`,
          source: 'calibrate',
        })
        count++
      }
      return count
    },
    [addTrade, matched],
  )

  /** 演示流水：按当前网格档位与预算生成，保证占用不超池、配对可复现 */
  /**
   * 演示流水：按当前标的真实 K 线「最近 15 个交易日」的实际价格生成，
   * 保证 K 线复盘图上的 B/S 气泡落在对应 K 线附近（而非理论网格价）。
   */
  const seedDemoTrades = useCallback(() => {
    const out: Trade[] = []
    let seq = 0
    const push = (
      code: string,
      net: Trade['net'],
      side: Trade['side'],
      price: number,
      shares: number,
      date: string,
    ) => {
      if (!(price > 0) || shares <= 0) return
      const amount = round2(price * shares)
      out.push({
        id: `demo-${seq++}`,
        strategyId: strategy.id,
        code,
        net,
        side,
        price: round2(price),
        shares,
        fee: calcFee(amount, strategy.fee),
        time: new Date(`${date}T14:55:00`).toISOString(),
        note: '演示数据（取自近 15 个交易日真实行情）',
        source: 'demo',
      })
    }
    const lot = (price: number, amount: number) =>
      Math.max(100, Math.floor(amount / Math.max(price, 0.001) / 100) * 100)

    portfolio.etfs.forEach((e) => {
      const bars = klineOf(e.code).slice(-15)
      if (bars.length < 6) return
      const at = (k: number) => bars[Math.min(bars.length - 1, Math.max(0, k))]

      // 底仓：区间首日收盘买入 60% 底仓额度（不占备用金池）
      const b0 = at(0)
      push(e.code, 'base', 'buy', b0.close, lot(b0.close, e.baseAmount * 0.6), b0.date)

      // 小网：第 3 根买、第 6 根卖，卖价限定在该根的 [close, high] 区间内
      const b1 = at(2)
      const s1 = at(5)
      const sz1 = lot(b1.close, e.smallBudget * 0.24)
      const sellPrice = Math.min(s1.high, Math.max(s1.close, b1.close * 1.006))
      push(e.code, 'small', 'buy', b1.close, sz1, b1.date)
      if (sellPrice > 0) push(e.code, 'small', 'sell', sellPrice, sz1, s1.date)

      // 小网第二笔：第 10 根买入，尚未卖出
      const b2 = at(9)
      push(e.code, 'small', 'buy', b2.close, lot(b2.close, e.smallBudget * 0.16), b2.date)

      // 大网：第 12 根买入，尚未卖出
      const b3 = at(11)
      push(e.code, 'large', 'buy', b3.close, lot(b3.close, e.largeBudget * 0.28), b3.date)
    })

    setTrades(out)
  }, [strategy.id, strategy.fee, portfolio])

  const clearTrades = useCallback(() => setTrades([]), [])

  const resetAll = useCallback(() => {
    storage.resetAll()
    setStrategyRaw(storage.loadStrategy())
    setTrades([])
    setAutoSync({ autoOnOpen: false, codes: {} })
    setSyncReport(null)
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
    addTrade,
    updateTrade,
    deleteTrade,
    seedDemoTrades,
    clearTrades,
    autoSync,
    autoSyncing,
    syncReport,
    syncFiveMin,
    setAutoOnOpen,
    confirmEnable,
    setLiveStrategy,
    syncLiveBasePrice,
    restoreLiveStrategy,
    calibratePositions,
    resetAll,
  }

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useStore() {
  const s = useContext(Ctx)
  if (!s) throw new Error('useStore must be used inside StoreProvider')
  return s
}
