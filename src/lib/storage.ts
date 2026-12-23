import type { AutoSyncState, DataPort, PoolSnapshot, Strategy, Trade } from '../types'
import { makePlan } from './engine'
import { CLASSIC_TEMPLATE, ETF_MAP } from './demoData'
import { allocatePlans } from './allocate'
import { matchTrades } from './trade'
import { roundTick } from './fee'

const K_STRATEGY = 'etf-grid-lab:strategy:v1'
const K_TRADES = 'etf-grid-lab:trades:v1'
const K_UI = 'etf-grid-lab:ui:v1'
const K_AUTOSYNC = 'etf-grid-lab:autosync:v1'

/* ============================== 默认策略 ============================== */
export function createDefaultStrategy(): Strategy {
  const plans = CLASSIC_TEMPLATE.map((code, i) => makePlan(code, 'aggressive', [40, 35, 25][i] ?? 33))
  const totalCapital = 200000
  return {
    id: 'stg-default',
    name: '低相关互补经典组合',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    capitalMode: 'shared',
    riskMode: 'aggressive',
    allocMode: 'balanced',
    totalCapital,
    sharedPoolTotal: 0, // 0 = 按各标的非底仓现金自动汇总
    fee: { commission: 0.00008, transferFee: 0, minFiveExempt: true },
    plans: allocatePlans(plans, 'balanced'),
    note: '恒生科技 + 上证红利 + 黄金，低相关互补，最大化共用备用金周转率',
  }
}

/* ============================ 持久化实现 ============================ */
export const storage = {
  loadStrategy(): Strategy {
    try {
      const raw = localStorage.getItem(K_STRATEGY)
      if (!raw) return createDefaultStrategy()
      const parsed = JSON.parse(raw) as Strategy
      if (!parsed.plans?.length) return createDefaultStrategy()
      // 老存档：没有 allocMode 或为已下线的 value（低估优先）→ 迁移为默认「智能优先」
      if (!parsed.allocMode || (parsed.allocMode as string) === 'value') {
        parsed.allocMode = 'balanced'
      }
      // 默认「智能优先（安全边际×震荡收益）」为纯算法推导：加载时按定稿公式重排，旧权重自动升级
      if (parsed.allocMode === 'balanced') {
        parsed.plans = allocatePlans(parsed.plans, 'balanced')
      }
      // 两层基准迁移（兼容旧存档）：
      // 初始基准 initialBasePrice = 旧 initialBasePrice → startPrice → live.basePrice → 当前参考价（一次性冻结，永不改动）
      // 小网/大网最新基准默认继承旧单一基准；启动后 store 会按全部历史流水再回算一次
      parsed.plans = parsed.plans.map((p) => {
        const legacyStart = p.startPrice && p.startPrice > 0 ? roundTick(p.startPrice) : undefined
        const legacyBase = p.live?.basePrice && p.live.basePrice > 0 ? roundTick(p.live.basePrice) : undefined
        const refPx = ETF_MAP[p.code]?.refPrice
        const px = refPx && refPx > 0 ? roundTick(refPx) : undefined
        const initial =
          p.initialBasePrice && p.initialBasePrice > 0
            ? roundTick(p.initialBasePrice)
            : (legacyStart ?? legacyBase ?? (p.enabled ? px : undefined))
        const small =
          p.smallLatestBasePrice && p.smallLatestBasePrice > 0
            ? p.smallLatestBasePrice
            : p.smallBasePrice && p.smallBasePrice > 0
              ? p.smallBasePrice
              : (legacyBase ?? legacyStart ?? initial)
        const large =
          p.largeLatestBasePrice && p.largeLatestBasePrice > 0
            ? p.largeLatestBasePrice
            : p.largeBasePrice && p.largeBasePrice > 0
              ? p.largeBasePrice
              : (legacyBase ?? legacyStart ?? initial)
        const { smallBasePrice: _s, largeBasePrice: _l, ...rest } = p
        return {
          ...rest,
          startPrice: legacyStart ?? initial,
          initialBasePrice: initial,
          smallLatestBasePrice: small && small > 0 ? roundTick(small) : undefined,
          largeLatestBasePrice: large && large > 0 ? roundTick(large) : undefined,
          autoResetBase: p.autoResetBase !== false,
        }
      })
      return parsed
    } catch {
      return createDefaultStrategy()
    }
  },
  saveStrategy(s: Strategy) {
    try {
      localStorage.setItem(K_STRATEGY, JSON.stringify(s))
    } catch (e) {
      console.warn('[storage] saveStrategy failed', e)
    }
  },
  loadTrades(): Trade[] {
    try {
      const raw = localStorage.getItem(K_TRADES)
      if (!raw) return []
      const arr = JSON.parse(raw) as Trade[]
      if (!Array.isArray(arr)) return []
      // 一次性旧流水迁移 + 每次加载都用唯一真相账本全量重算（不改写原始成交，只补齐缺失字段）
      if (localStorage.getItem('etf-grid-lab:ledger-version') !== '2') {
        const migrated = arr.map((t, i) => ({
          ...t,
          id: t.id || `legacy-${i}`,
          net: t.net ?? 'auto',
          fee: Number(t.fee) || 0,
          source: t.source ?? 'manual',
          time: typeof t.time === 'string' && Number.isFinite(Date.parse(t.time)) ? t.time : new Date().toISOString(),
        }))
        matchTrades(migrated)
        localStorage.setItem(K_TRADES, JSON.stringify(migrated))
        localStorage.setItem('etf-grid-lab:ledger-version', '2')
        return migrated
      }
      // 即使已是新版本，也跑一次纯函数引擎校验/预热联动结果
      matchTrades(arr)
      return arr
    } catch {
      return []
    }
  },
  saveTrades(t: Trade[]) {
    try {
      localStorage.setItem(K_TRADES, JSON.stringify(t))
    } catch (e) {
      console.warn('[storage] saveTrades failed', e)
    }
  },
  loadUi<T>(fallback: T): T {
    try {
      const raw = localStorage.getItem(K_UI)
      if (!raw) return fallback
      return { ...fallback, ...(JSON.parse(raw) as T) }
    } catch {
      return fallback
    }
  },
  saveUi(ui: unknown) {
    try {
      localStorage.setItem(K_UI, JSON.stringify(ui))
    } catch {
      /* ignore */
    }
  },
  loadAutoSync(): AutoSyncState {
    try {
      const raw = localStorage.getItem(K_AUTOSYNC)
      if (!raw) return { autoOnOpen: false, autoRefresh: true, codes: {} }
      const parsed = JSON.parse(raw) as AutoSyncState
      return {
        autoOnOpen: Boolean(parsed?.autoOnOpen),
        // 老存档默认打开实时快照；用户关掉后持久化保持关闭
        autoRefresh: parsed?.autoRefresh !== false,
        enabledAt: parsed?.enabledAt,
        codes: parsed?.codes && typeof parsed.codes === 'object' ? parsed.codes : {},
      }
    } catch {
      return { autoOnOpen: false, autoRefresh: true, codes: {} }
    }
  },
  saveAutoSync(s: AutoSyncState) {
    try {
      localStorage.setItem(K_AUTOSYNC, JSON.stringify(s))
    } catch (e) {
      console.warn('[storage] saveAutoSync failed', e)
    }
  },
  resetAll() {
    localStorage.removeItem(K_STRATEGY)
    localStorage.removeItem(K_TRADES)
    localStorage.removeItem(K_AUTOSYNC)
    localStorage.removeItem('etf-grid-lab:quotes:v1')
  },
}

/**
 * 预留后端适配器：后端 FastAPI + AKShare + SQLite 时实现同名接口后替换即可。
 * 前端所有读写都走这个接口，切换后端不改组件。
 */
export const localPort: DataPort = {
  async listStrategies() {
    return [storage.loadStrategy()]
  },
  async saveStrategy(s) {
    storage.saveStrategy(s)
  },
  async deleteStrategy() {
    localStorage.removeItem(K_STRATEGY)
  },
  async listTrades() {
    return storage.loadTrades()
  },
  async saveTrade(t) {
    const all = storage.loadTrades().filter((x) => x.id !== t.id)
    all.push(t)
    storage.saveTrades(all)
  },
  async deleteTrade(id) {
    storage.saveTrades(storage.loadTrades().filter((x) => x.id !== id))
  },
  async getPool(strategyId) {
    const raw = localStorage.getItem(`etf-grid-lab:pool:${strategyId}`)
    return raw ? (JSON.parse(raw) as PoolSnapshot) : null
  },
  async savePool(strategyId, p) {
    localStorage.setItem(`etf-grid-lab:pool:${strategyId}`, JSON.stringify(p))
  },
}

/**
 * 后端接口约定（供 FastAPI 实现）：
 *   GET  /api/strategies                 -> Strategy[]
 *   PUT  /api/strategies/:id             -> Strategy
 *   GET  /api/trades?strategyId=xx       -> Trade[]
 *   POST /api/trades                     -> Trade
 *   GET  /api/quotes?codes=513180,159915 -> QuoteSnapshot[]（AKShare: fund_etf_hist_em / index_value_hist_funddb）
 *   GET  /api/pool/:strategyId           -> PoolSnapshot
 */
export const API_SCHEMA = {
  strategies: 'GET /api/strategies',
  saveStrategy: 'PUT /api/strategies/:id',
  trades: 'GET /api/trades?strategyId=:id',
  addTrade: 'POST /api/trades',
  quotes: 'GET /api/quotes?codes=:list',
  pool: 'GET /api/pool/:id',
}
