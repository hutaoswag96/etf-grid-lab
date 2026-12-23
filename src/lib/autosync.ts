import type {
  AutoCodeState,
  AutoHeld,
  AutoSyncState,
  AutoUpHeld,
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
 * 1 分钟 K 线半自动 / 全自动记账引擎（5m 仅作更早缺口兜底）
 *
 *  只处理当前已启用策略的 ETF（通常 3–5 只），且只回放 since 之后的新分钟柱：
 *    since = 该标的 lastSyncedAt ＞ 策略 enabledAt ＞ 当日 00:00（北京时间）
 *
 *  每根 K 线的路径顺序：
 *    阴线（close < open）： open → high → low → close（先卖后买）
 *    阳线（close ≥ open）： open → low → high → close（先买后卖）
 *  相邻点之间（按价格穿越顺序成交）：
 *    上行 → ① 已买入的向下档位触及 sellPrice 记卖出并回流池
 *           ② 向上高抛档位（基准价上方）触及 sellPrice：动用底仓，扣减后仍 ≥ 最小底仓保留份数时
 *              记一笔 base 卖出，资金回流共用池，进入 upHeld 等待回落买回
 *    下行 → ① upHeld 待买回档位触及 buyPrice（= 上一格高抛价 / 理论买回价）：用池现金买回 base
 *           ② 待触发的向下档位触及 buyPrice 且共用池可用余额 / 抽水上限充足时记买入并占用池
 *
 *  小网（等比）与大网（等差）各自维护 fixed 每笔份数，买入后该档进入 held，
 *  卖出后移除；所有自动流水标记 source='auto'、note 以「自动同步 (1m K线)」开头，
 *  写入前按确定性 id（标+档位+分钟时间戳+方向）去重，避免重复记账。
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

/** 流水备注里标明真实粒度：1m 精细 / 5m 兜底 */
function barTag(bar: FiveMinBar): string {
  return bar.granularity === 1 ? '1m' : '5m'
}

export interface CodeSyncStat {
  code: string
  scanned: number
  buys: number
  sells: number
  skippedPool: number
  lastBar?: string
  error?: string
  /** 实际覆盖模式与完整性（来自数据通道） */
  mode?: '1m' | '1m+5m' | '5m'
  oneMinCount?: number
  fiveMinCount?: number
  missingMinutes?: number
  warning?: string
}

export interface ReplayInput {
  strategy: Strategy
  portfolio: PortfolioResult
  trades: Trade[]
  state: AutoSyncState
  /** 已成功抓取的分钟柱（key=code，1m 优先 + 5m 补缺）；失败标的由 failedCodes 标出 */
  barsByCode: Record<string, FiveMinBar[] | undefined>
  failedCodes?: string[]
  /** 每只标的的实际覆盖范围（可选，写入同步状态供 UI 展示） */
  coverageByCode?: Record<string, import('../types').BarCoverage | undefined>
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
  // 与 store 使用同一上下文（实盘网格档位），保证自动识别归属与页面展示完全一致
  const baseMatched = matchTrades(trades, { strategy, portfolio })
  const basePool = computePool(strategy, cashByCode, baseMatched, trades)
  // 底仓高抛回笼现金独立于共用池：回笼进底仓现金口袋，回落买回从该口袋扣款
  const recycledCash: Record<string, number> = { ...baseMatched.baseRecycledCash }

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
      stat.error = '1分钟/5分钟K线获取失败'
      nextCodes[code] = { ...prevState, lastRunAt: runIso, lastError: stat.error }
      continue
    }

    const cov = input.coverageByCode?.[code]
    if (cov) {
      stat.mode = cov.mode
      stat.oneMinCount = cov.oneMinCount
      stat.fiveMinCount = cov.fiveMinCount
      stat.missingMinutes = cov.missingMinutes
      stat.warning = cov.warning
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
        sellPrice: h.sellPrice,
        shares: old.shares,
        buyCost: round2(old.price * old.shares + old.fee),
      }
    }

    // 向上高抛档（基准价上方，动用底仓）：小网等比 / 大网等差
    const upLevels: GridLevel[] = [...comp.smallUpGrids, ...comp.largeUpGrids].filter(
      (l) => l.shares > 0 && l.dir === 'up',
    )
    const upMap = new Map<string, GridLevel>(upLevels.map((l) => [l.id, l]))
    const minKeep = comp.minKeepShares

    // 高抛后待买回状态：剔除用户已删除的高抛卖出流水
    const upHeld: Record<string, AutoUpHeld> = {}
    for (const [lid, p] of Object.entries(prevState.upHeld ?? {})) {
      const old = tradeById.get(p.tradeId)
      if (!old || old.side !== 'sell' || !upMap.has(lid)) continue
      upHeld[lid] = {
        ...p,
        sellPrice: old.price,
        buyPrice: p.buyPrice,
        shares: old.shares,
      }
    }

    // 当前底仓可用份数：联动账本按真实总持仓守恒推导出的底仓（含跨归属扣减），高抛卖出扣减、回落买回补回
    let baseHeld = baseMatched.positionsByCode[code]?.baseShares ?? 0

    let lastSyncedTs = prevState.lastSyncedAt ? Date.parse(prevState.lastSyncedAt) : NaN
    let lastPrice: number | undefined
    let skippedPool = 0

    const pushAuto = (
      lv: GridLevel,
      side: 'buy' | 'sell',
      bar: FiveMinBar,
      shares: number,
      opts?: { net?: Trade['net']; note?: string; price?: number },
    ): Trade | null => {
      const price = opts?.price ?? (side === 'buy' ? lv.buyPrice : lv.sellPrice)
      const amount = round2(price * shares)
      const fee = calcFee(amount, strategy.fee)
      const isUp = lv.dir === 'up'
      const id = isUp
        ? `auto-${code}-${lv.net}-up${Math.abs(lv.index)}-${bar.ts}-${side}`
        : `auto-${code}-${lv.net}-${lv.index}-${bar.ts}-${side}`
      if (allIds.has(id)) return null
      const note =
        opts?.note ??
        `自动同步 (${barTag(bar)} K线) · ${NET_LABEL[lv.net]}第${Math.abs(lv.index)}档${side === 'buy' ? '买入' : '卖出'} @ ${fmtBarTime(bar)}`
      const trade: Trade = {
        id,
        strategyId: strategy.id,
        code,
        net: opts?.net ?? lv.net,
        side,
        price,
        shares,
        fee,
        time: new Date(bar.ts).toISOString(),
        note,
        source: 'auto',
        // 记录触发网（高抛卖出 net='base' 但触发网仍为 small/large），用于成交后重置对应网基准
        gridNet: lv.net,
      }
      allIds.add(id)
      outTrades.push(trade)
      return trade
    }

    /** 上行：向下档已买入待卖 + 向上高抛档（动用底仓）统一按触发价从低到高穿越 */
    const tryUpward = (to: number, bar: FiveMinBar) => {
      const EPS = 1e-9
      type Ev = { kind: 'held'; lv: GridLevel; price: number } | { kind: 'up'; lv: GridLevel; price: number }
      const evs: Ev[] = []
      for (const [lid, h] of Object.entries(held)) {
        const lv = levelMap.get(lid)
        if (!lv) continue // 策略参数已变，保留原状态不动
        // 成交后基准重置会重排档位价格，已持仓批次仍按买入时登记的止盈价卖出
        const tp = h.sellPrice ?? lv.sellPrice
        if (tp <= to + EPS) evs.push({ kind: 'held', lv, price: tp })
      }
      for (const lv of upLevels) {
        if (upHeld[lv.id]) continue // 已高抛待买回，等回落成交后才重新挂出
        if (lv.sellPrice <= to + EPS) evs.push({ kind: 'up', lv, price: lv.sellPrice })
      }
      // 上行依次穿越：卖出价低的先成交；同价时网格卖出优先于新开高抛
      evs.sort((a, b) => a.price - b.price || (a.kind === b.kind ? 0 : a.kind === 'held' ? -1 : 1))
      for (const ev of evs) {
        const lv = ev.lv
        if (ev.kind === 'held') {
          const h = held[lv.id]
          if (!h) continue
          const trade = pushAuto(lv, 'sell', bar, h.shares, { price: ev.price })
          if (!trade) continue
          const proceedsNet = round2(trade.price * h.shares - trade.fee)
          addAvail(code, proceedsNet)
          occupied[code] = round2((occupied[code] ?? 0) - h.buyCost)
          delete held[lv.id]
          stat.sells++
        } else {
          const shares = lv.shares
          if (!(shares > 0) || upHeld[lv.id]) continue
          // 动用底仓：扣减后不得低于「最小底仓保留份数」
          if (baseHeld - shares < minKeep - 1e-9) continue
          const trade = pushAuto(lv, 'sell', bar, shares, {
            net: 'base',
            note: `自动同步 (${barTag(bar)} K线) · ${NET_LABEL[lv.net]}第${Math.abs(lv.index)}档高抛卖出（动用底仓） @ ${fmtBarTime(bar)}`,
          })
          if (!trade) continue
          const proceedsNet = round2(trade.price * shares - trade.fee)
          recycledCash[code] = round2((recycledCash[code] ?? 0) + proceedsNet)
          baseHeld -= shares
          upHeld[lv.id] = {
            levelId: lv.id,
            tradeId: trade.id,
            sellPrice: lv.sellPrice,
            buyPrice: lv.buyPrice,
            shares,
            ts: bar.ts,
          }
          stat.sells++
        }
      }
    }

    /** 下行：高抛待买回（回落买回底仓）+ 向下档待触发买入统一按触发价从高到低穿越 */
    const tryDownward = (to: number, bar: FiveMinBar) => {
      const EPS = 1e-9
      type Ev = { kind: 'buyback'; lv: GridLevel; price: number } | { kind: 'buy'; lv: GridLevel; price: number }
      const evs: Ev[] = []
      for (const [lid, p] of Object.entries(upHeld)) {
        const lv = upMap.get(lid)
        if (!lv) continue
        // 高抛待买回同样按卖出时登记的回落价买回，不受后续基准重置影响
        const bp = p.buyPrice ?? lv.buyPrice
        if (bp >= to - EPS) evs.push({ kind: 'buyback', lv, price: bp })
      }
      for (const lv of levels) {
        if (held[lv.id] || !(lv.shares > 0)) continue
        if (lv.buyPrice >= to - EPS) evs.push({ kind: 'buy', lv, price: lv.buyPrice })
      }
      // 下行依次穿越：买入价高的先成交；同价时先买回底仓再新开网格
      evs.sort((a, b) => b.price - a.price || (a.kind === b.kind ? 0 : a.kind === 'buyback' ? -1 : 1))
      for (const ev of evs) {
        const lv = ev.lv
        if (ev.kind === 'buyback') {
          const p = upHeld[lv.id]
          if (!p) continue
          const shares = p.shares
          const buybackPrice = p.buyPrice ?? lv.buyPrice
          const amount = round2(buybackPrice * shares)
          const fee = calcFee(amount, strategy.fee)
          const cost = round2(amount + fee)
          if (!(cost > 0)) continue
          if ((recycledCash[code] ?? 0) + 1e-6 < cost) {
            skippedPool++
            continue
          }
          const trade = pushAuto(lv, 'buy', bar, shares, {
            net: 'base',
            price: buybackPrice,
            note: `自动同步 (${barTag(bar)} K线) · ${NET_LABEL[lv.net]}第${Math.abs(lv.index)}档回落买回（补回底仓） @ ${fmtBarTime(bar)}`,
          })
          if (!trade) continue
          recycledCash[code] = round2((recycledCash[code] ?? 0) - cost)
          baseHeld += shares
          delete upHeld[lv.id]
          stat.buys++
        } else {
          if (held[lv.id]) continue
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
            sellPrice: lv.sellPrice,
            shares: lv.shares,
            buyCost: cost,
            ts: bar.ts,
          }
          stat.buys++
        }
      }
    }

    /** 沿路径判断：上行处理卖出与高抛，下行处理买回与低吸 */
    const step = (from: number, to: number, bar: FiveMinBar) => {
      if (!Number.isFinite(from) || !Number.isFinite(to)) return
      const EPS = 1e-9
      if (to > from + EPS) tryUpward(to, bar)
      else if (to < from - EPS) tryDownward(to, bar)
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
      upHeld,
      lastRunAt: runIso,
      lastAdded: stat.buys + stat.sells,
      ...(cov ? { coverage: cov } : {}),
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

/** 语义化别名：主数据源已升级为 1m，保留旧函数名兼容既有调用 */
export const replayIntraday = replayFiveMin
