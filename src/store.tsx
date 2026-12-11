import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type {
  ColorScheme,
  EtfCategory,
  EtfMeta,
  EtfPlan,
  RiskMode,
  Strategy,
  Theme,
  Trade,
} from './types'
import { computeKpi, computePortfolio, makePlan, type PortfolioResult } from './lib/engine'
import { computePool, matchTrades, type MatchResult } from './lib/trade'
import { storage } from './lib/storage'
import { defaultGridParams, computeBasePct, calcFee, round2 } from './lib/fee'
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
} from './lib/demoData'
import { fetchEtfSeries } from './lib/marketData'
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
  matched: MatchResult
  pool: PoolSnapshot
  kpi: ReturnType<typeof computeKpi>
  cashByCode: Record<string, number>
  ui: UiState
  pal: Palette
  updateStrategy: (patch: Partial<Strategy>) => void
  updatePlan: (code: string, patch: Partial<EtfPlan>) => void
  applyRiskMode: (mode: RiskMode) => void
  addEtf: (code: string, weightPct?: number) => void
  addCustomEtf: (input: CustomEtfInput) => string
  editEtf: (code: string, patch: Partial<EtfMeta>) => void
  /** 输入 6 位代码 → 拉行情/K线 → 计算波动率与分位 → 加入组合 */
  queryAddEtf: (code: string) => Promise<{ ok: boolean; message: string; meta?: EtfMeta }>
  /** 刷新组合内全部标的行情 */
  refreshQuotes: (codes?: string[]) => Promise<{ ok: number; fail: number }>
  setCorr: (a: string, b: string, value: number | null) => void
  removeEtf: (code: string) => void
  loadTemplate: () => void
  setUi: (patch: Partial<UiState>) => void
  addTrade: (t: Omit<Trade, 'id' | 'strategyId'>) => void
  deleteTrade: (id: string) => void
  seedDemoTrades: () => void
  clearTrades: () => void
  resetAll: () => void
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

  /* ------------------------------ 持久化 ------------------------------ */
  useEffect(() => storage.saveStrategy(strategy), [strategy])
  useEffect(() => storage.saveTrades(trades), [trades])
  useEffect(() => storage.saveUi(ui), [ui])

  /* ------------------------------ 主题 ------------------------------ */
  useEffect(() => {
    const html = document.documentElement
    html.classList.toggle('dark', ui.theme === 'dark')
    html.setAttribute('data-scheme', ui.scheme)
    html.style.colorScheme = ui.theme
  }, [ui.theme, ui.scheme])

  /* ------------------------------ 派生计算 ------------------------------ */
  // metaTick 参与依赖：自定义标的现价/分位/类别变更后需要重算底仓与网格
  const portfolio = useMemo(() => computePortfolio(strategy), [strategy, metaTick])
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
    setStrategyRaw((s) => ({
      ...s,
      updatedAt: new Date().toISOString(),
      plans: s.plans.map((p) => (p.code === code ? { ...p, ...patch } : p)),
    }))
  }, [])

  const applyRiskMode = useCallback((mode: RiskMode) => {
    setStrategyRaw((s) => {
      const g = defaultGridParams(mode)
      return {
        ...s,
        riskMode: mode,
        updatedAt: new Date().toISOString(),
        plans: s.plans.map((p) => {
          const meta = ETF_MAP[p.code]
          return {
            ...p,
            riskMode: mode,
            basePct: meta ? computeBasePct(meta.percentile, mode) : p.basePct,
            small: { ...g.small },
            large: { ...g.large },
          }
        }),
      }
    })
  }, [])

  const addEtf = useCallback((code: string, weightPct = 20) => {
    setStrategyRaw((s) => {
      if (s.plans.some((p) => p.code === code)) return s
      return {
        ...s,
        updatedAt: new Date().toISOString(),
        plans: [...s.plans, makePlan(code, s.riskMode, weightPct)],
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
        return {
          ...s,
          updatedAt: new Date().toISOString(),
          plans: [...s.plans, makePlan(code, s.riskMode, 20)],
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
          return {
            ...s,
            updatedAt: new Date().toISOString(),
            plans: [...s.plans, makePlan(data.code, s.riskMode, 20)],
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
    setStrategyRaw((s) => ({
      ...s,
      updatedAt: new Date().toISOString(),
      plans: s.plans.filter((p) => p.code !== code),
    }))
  }, [])

  const loadTemplate = useCallback(() => {
    setStrategyRaw((s) => ({
      ...s,
      name: '低相关互补经典组合',
      updatedAt: new Date().toISOString(),
      plans: CLASSIC_TEMPLATE.map((code, i) => makePlan(code, s.riskMode, [40, 35, 25][i])),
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

  const deleteTrade = useCallback((id: string) => {
    setTrades((prev) => prev.filter((t) => t.id !== id))
  }, [])

  /** 演示流水：按当前网格档位与预算生成，保证占用不超池、配对可复现 */
  const seedDemoTrades = useCallback(() => {
    const now = Date.now()
    const day = 86400000
    const out: Trade[] = []
    let seq = 0
    const push = (
      code: string,
      net: Trade['net'],
      side: Trade['side'],
      price: number,
      shares: number,
      offsetDays: number,
    ) => {
      if (shares <= 0) return
      const amount = round2(price * shares)
      out.push({
        id: `demo-${seq++}`,
        strategyId: strategy.id,
        code,
        net,
        side,
        price,
        shares,
        fee: calcFee(amount, strategy.fee),
        time: new Date(now - offsetDays * day).toISOString(),
        note: '演示数据',
      })
    }

    portfolio.etfs.forEach((e, i) => {
      const scale = 0.55 // 演示只建 55% 的底仓，留出加仓空间
      const baseShares = Math.floor((e.baseAmount * scale) / e.meta.refPrice / 100) * 100
      push(e.code, 'base', 'buy', e.meta.refPrice, baseShares, 32 - i)

      const s1 = e.smallGrids.find((g) => g.shares > 0)
      const s2 = e.smallGrids.filter((g) => g.shares > 0)[1]
      const l1 = e.largeGrids.find((g) => g.shares > 0)

      if (s1) {
        push(e.code, 'small', 'buy', s1.buyPrice, s1.shares, 22 - i) // 已配对
        push(e.code, 'small', 'sell', s1.sellPrice, s1.shares, 15 - i)
      }
      if (s2) push(e.code, 'small', 'buy', s2.buyPrice, s2.shares, 9 - i) // 未平
      if (l1) push(e.code, 'large', 'buy', l1.buyPrice, l1.shares, 5 - i) // 未平
    })

    setTrades(out)
  }, [strategy.id, strategy.fee, portfolio])

  const clearTrades = useCallback(() => setTrades([]), [])

  const resetAll = useCallback(() => {
    storage.resetAll()
    setStrategyRaw(storage.loadStrategy())
    setTrades([])
  }, [])

  const value: Store = {
    strategy,
    trades,
    portfolio,
    matched,
    pool,
    kpi,
    cashByCode,
    ui,
    pal,
    updateStrategy,
    updatePlan,
    applyRiskMode,
    addEtf,
    addCustomEtf,
    editEtf,
    setCorr,
    queryAddEtf,
    refreshQuotes,
    removeEtf,
    loadTemplate,
    setUi,
    addTrade,
    deleteTrade,
    seedDemoTrades,
    clearTrades,
    resetAll,
  }

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useStore() {
  const s = useContext(Ctx)
  if (!s) throw new Error('useStore must be used inside StoreProvider')
  return s
}
