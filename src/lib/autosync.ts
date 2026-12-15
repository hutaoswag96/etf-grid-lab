import type {
  AutoCodeState,
  AutoHeld,
  AutoSyncState,
  EtfPlan,
  GridLevel,
  Strategy,
  Trade,
} from '../types'
import type { PortfolioResult } from './engine'
import type { FiveMinBar } from './marketData'
import { calcFee, round2 } from './fee'
import { computePool, matchTrades } from './trade'

/* ============================================================================
 * 5 分钟 K 线半自动 / 全自动记账引擎
 *
 *  只处理当前已启用策略的 ETF（通常 3–5 只），且只回放 since 之后的新 5m K 线：
 *    since = 该标的 lastSyncedAt ＞ 策略 enabledAt ＞ 当日 00:00（北京时间）
 *
 *  每根 5m K 线的路径顺序：
 *    阴线（close < open）： open → high → low → close（先卖后买）
 *    阳线（close ≥ open）： open → low → high → close（先买后卖）
 *  相邻点之间：
 *    上行 → 检查全部「已买入待卖出」档位，触及 sellPrice 记卖出并回流池
 *    下行 → 检查全部「待触发买入」档位，触及 buyPrice 且共用池可用余额充足时记买入并占用池
 *
 *  小网（等比）与大网（等差）各自维护 fixed 每笔份数，买入后该档进入 held，
 *  卖出后移除；所有自动流水标记 source='auto'、note 以「自动同步 (5m K线)」开头，
 *  写入前按确定性 id 去重，避免重复记账。
 * ==========================================================================*/

const NET_LABEL: Record<'small' | 'large', string> = { small: '小网', large: '大网' }

function defaultSince(now: number): number {
  // 北京时间当日 00:00 对应的毫秒时间戳
  const cst = new Date(now + 8 * 3600 * 1000)
  const y = cst.getUTCFullYear()
  const m = cst.getUTCMonth()
  const d = cst.getUTCDate()
  return Date.UTC(y, m, d) - 8 * 3600 * 1000
}

function fmtBarTime(bar: FiveMinBar): string {
  const t = bar.time || ''
  const hm = t.match(/(\d{2}):(\d{2})/)
  return hm ? `${hm[1]}:${hm[2]}` : new Date(bar.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

export interface CodeSyncStat {
  code: string
  scanned: number
  buys: number
  sells: number
  skippedPool: number
  lastBar?: string
  error?: string
}

export interface ReplayInput {
  strategy: Strategy
  portfolio: PortfolioResult
  trades: Trade[]
  state: AutoSyncState
  /** 已成功抓取的 5m K 线（key=code）；抓取失败的标的缺省或由 failedCodes 标出 */
  barsByCode: Record<string, FiveMinBar[] | undefined>
  failedCodes?: string[]
  now?: number
}

export interface ReplayOutput {
  trades: Trade[]
  state: AutoSyncState
  stats: CodeSyncStat[]
}

export function replayFiveMin(input: ReplayInput): ReplayOutput {
  const { strategy, portfolio, trades, state } = input
  const now = input.now ?? Date.now()
  const failed = new Set(input.failedCodes ?? [])
  const runIso = new Date(now).toISOString()

  const cashByCode: Record<string, number> = {}
  for (const e of portfolio.etfs) cashByCode[e.code] = e.cashAmount
  const baseMatched = matchTrades(trades)
  const basePool = computePool(strategy, cashByCode, baseMatched)

  const shared = strategy.capitalMode === 'shared'
  let globalAvail = basePool.available
  const localAvail: Record<string, number> = {}
  const occupied: Record<string, number> = {}
  const caps: Record<string, number> = {}
  for (const [c, s] of Object.entries(basePool.byCode)) {
    localAvail[c] = s.available
    occupied[c] = s.occupied
    caps[c] = s.cap
  }
  const availOf = (code: string) => (shared ? globalAvail : (localAvail[code] ?? 0))
  const addAvail = (code: string, delta: number) => {
    if (shared) globalAvail = round2(globalAvail + delta)
    else localAvail[code] = round2((localAvail[code] ?? 0) + delta)
  }

  const outTrades: Trade[] = []
  const tradeById = new Map(trades.map((t) => [t.id, t]))
  const existingIds = new Set(tradeById.keys())
  const allIds = new Set(existingIds)
  const stats: CodeSyncStat[] = []
  const nextCodes: Record<string, AutoCodeState> = { ...state.codes }

  const enabled = strategy.plans.filter((p) => p.enabled)
  const planByCode = new Map<string, EtfPlan>(enabled.map((p) => [p.code, p]))

  for (const comp of portfolio.etfs) {
    const code = comp.code
    if (!planByCode.has(code)) continue
    const prevState = state.codes[code] ?? {}
    const stat: CodeSyncStat = { code, scanned: 0, buys: 0, sells: 0, skippedPool: 0 }
    stats.push(stat)

    if (failed.has(code) || input.barsByCode[code] === undefined) {
      stat.error = '5分钟K线获取失败'
      nextCodes[code] = { ...prevState, lastRunAt: runIso, lastError: stat.error }
      continue
    }

    // 该标的起点：优先上次已同步（精确到最后一根已处理K线），其次策略启用时间，最后当日 00:00
    const sinceMs = prevState.lastSyncedAt
      ? Date.parse(prevState.lastSyncedAt)
      : state.enabledAt
        ? Date.parse(state.enabledAt)
        : defaultSince(now)

    const raw = [...(input.barsByCode[code] ?? [])]
      .filter((b) => Number.isFinite(b.ts) && b.ts > sinceMs && b.ts <= now)
      .sort((a, b) => a.ts - b.ts)

    // 同时间戳去重
    const bars: FiveMinBar[] = []
    for (const b of raw) if (!bars.length || bars[bars.length - 1].ts !== b.ts) bars.push(b)

    // 当前生效的向下网格档（小网等比 + 大网等差），固定每笔份数
    const levels: GridLevel[] = [...comp.smallGrids, ...comp.largeGrids].filter(
      (l) => l.shares > 0 && (l.dir ?? 'down') === 'down',
    )
    const levelMap = new Map<string, GridLevel>(levels.map((l) => [l.id, l]))

    // 已买入待卖出状态：剔除用户已删除买入流水的档位，避免孤儿卖单
    const held: Record<string, AutoHeld> = {}
    for (const [lid, h] of Object.entries(prevState.held ?? {})) {
      const old = tradeById.get(h.tradeId)
      if (!old) continue // 用户已删除该买入流水 → 视为误判，剔除该档
      // 用户改过成交价/份数/手续费时，以改写后的流水为准继续跟踪
      held[lid] = {
        ...h,
        buyPrice: old.price,
        shares: old.shares,
        buyCost: round2(old.price * old.shares + old.fee),
      }
    }

    let lastSyncedTs = prevState.lastSyncedAt ? Date.parse(prevState.lastSyncedAt) : NaN
    let lastPrice: number | undefined
    let skippedPool = 0

    const pushAuto = (
      lv: GridLevel,
      side: 'buy' | 'sell',
      bar: FiveMinBar,
      shares: number,
    ): Trade | null => {
      const price = side === 'buy' ? lv.buyPrice : lv.sellPrice
      const amount = round2(price * shares)
      const fee = calcFee(amount, strategy.fee)
      const id = `auto-${code}-${lv.net}-${lv.index}-${bar.ts}-${side}`
      if (allIds.has(id)) return null
      const trade: Trade = {
        id,
        strategyId: strategy.id,
        code,
        net: lv.net,
        side,
        price,
        shares,
        fee,
        time: new Date(bar.ts).toISOString(),
        note: `自动同步 (5m K线) · ${NET_LABEL[lv.net]}第${Math.abs(lv.index)}档${side === 'buy' ? '买入' : '卖出'} @ ${fmtBarTime(bar)}`,
        source: 'auto',
      }
      allIds.add(id)
      outTrades.push(trade)
      return trade
    }

    const trySells = (to: number, bar: FiveMinBar) => {
      const cands: { lv: GridLevel; h: AutoHeld }[] = []
      for (const [lid, h] of Object.entries(held)) {
        const lv = levelMap.get(lid)
        if (!lv) continue // 策略参数已变，保留原状态不动
        if (lv.sellPrice <= to + 1e-9) cands.push({ lv, h })
      }
      // 上行依次穿越：卖出价低的先成交
      cands.sort((a, b) => a.lv.sellPrice - b.lv.sellPrice)
      for (const { lv, h } of cands) {
        const trade = pushAuto(lv, 'sell', bar, h.shares)
        if (!trade) continue
        const proceedsNet = round2(lv.sellPrice * h.shares - trade.fee)
        addAvail(code, proceedsNet)
        occupied[code] = round2((occupied[code] ?? 0) - h.buyCost)
        delete held[lv.id]
        stat.sells++
      }
    }

    const tryBuys = (to: number, bar: FiveMinBar) => {
      const cands = levels.filter(
        (lv) => !held[lv.id] && lv.shares > 0 && lv.buyPrice >= to - 1e-9,
      )
      // 下行依次穿越：买入价高的先成交
      cands.sort((a, b) => b.buyPrice - a.buyPrice)
      for (const lv of cands) {
        const amount = round2(lv.buyPrice * lv.shares)
        const fee = calcFee(amount, strategy.fee)
        const cost = round2(amount + fee)
        if (!(cost > 0)) continue
        const cap = caps[code] ?? 0
        const okAvail = availOf(code) + 1e-6 >= cost
        const okCap = !(cap > 0) || (occupied[code] ?? 0) + cost <= cap + 1e-6
        if (!okAvail || !okCap) {
          skippedPool++
          continue
        }
        const trade = pushAuto(lv, 'buy', bar, lv.shares)
        if (!trade) continue
        addAvail(code, -cost)
        occupied[code] = round2((occupied[code] ?? 0) + cost)
        held[lv.id] = {
          levelId: lv.id,
          tradeId: trade.id,
          buyPrice: lv.buyPrice,
          shares: lv.shares,
          buyCost: cost,
          ts: bar.ts,
        }
        stat.buys++
      }
    }

    /** 沿路径判断：上行只看卖出档，下行只看买入档 */
    const step = (from: number, to: number, bar: FiveMinBar) => {
      if (!Number.isFinite(from) || !Number.isFinite(to)) return
      const EPS = 1e-9
      if (to > from + EPS) trySells(to, bar)
      else if (to < from - EPS) tryBuys(to, bar)
    }

    for (const bar of bars) {
      const bear = bar.close < bar.open
      // 阴线：open → high → low → close；阳线：open → low → high → close
      const path = bear
        ? [bar.open, bar.high, bar.low, bar.close]
        : [bar.open, bar.low, bar.high, bar.close]
      if (lastPrice !== undefined) step(lastPrice, path[0], bar)
      for (let i = 1; i < path.length; i++) step(path[i - 1], path[i], bar)
      lastPrice = bar.close
      lastSyncedTs = bar.ts
      stat.scanned++
      stat.lastBar = new Date(bar.ts).toISOString()
    }

    stat.skippedPool = skippedPool
    const nextState: AutoCodeState = {
      ...prevState,
      held,
      lastRunAt: runIso,
      lastAdded: stat.buys + stat.sells,
    }
    delete nextState.lastError
    if (Number.isFinite(lastSyncedTs)) nextState.lastSyncedAt = new Date(lastSyncedTs).toISOString()
    else if (prevState.lastSyncedAt) nextState.lastSyncedAt = prevState.lastSyncedAt
    nextCodes[code] = nextState
  }

  return {
    trades: outTrades,
    state: { ...state, codes: nextCodes },
    stats,
  }
}
