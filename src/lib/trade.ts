import type { NetKind, PairMatch, PoolSnapshot, PoolWarning, Strategy, Trade } from '../types'
import { round2, round4 } from './fee'

/* ============================ 自动配对引擎 ============================ */
/** 同一 (code, net) 内按时间 FIFO 匹配一买一卖，产出波段净盈亏 */
export interface OpenLot {
  tradeId: string
  code: string
  net: NetKind
  shares: number
  price: number
  /** 分摊到剩余份数的买入手续费 */
  fee: number
  cost: number
  time: string
}

export interface MatchResult {
  matches: PairMatch[]
  openLots: OpenLot[]
  realizedProfit: number
  realizedByCode: Record<string, number>
  realizedByNet: Record<NetKind, number>
  totalFee: number
  pairedShares: Record<string, number>
}

const key = (code: string, net: NetKind) => `${code}::${net}`

export function matchTrades(trades: Trade[]): MatchResult {
  const sorted = [...trades].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime())
  const lots: Record<string, OpenLot[]> = {}
  const matches: PairMatch[] = []
  const realizedByCode: Record<string, number> = {}
  const realizedByNet: Record<NetKind, number> = { base: 0, small: 0, large: 0 }
  const pairedShares: Record<string, number> = {}
  let totalFee = 0

  for (const t of sorted) {
    totalFee += t.fee || 0
    const k = key(t.code, t.net)
    if (!lots[k]) lots[k] = []

    if (t.side === 'buy') {
      lots[k].push({
        tradeId: t.id,
        code: t.code,
        net: t.net,
        shares: t.shares,
        price: t.price,
        fee: t.fee,
        cost: round2(t.price * t.shares + t.fee),
        time: t.time,
      })
    } else {
      let remaining = t.shares
      const sellFeePerShare = t.shares > 0 ? t.fee / t.shares : 0
      while (remaining > 0 && lots[k].length > 0) {
        const lot = lots[k][0]
        const take = Math.min(remaining, lot.shares)
        const buyFeeShare = round2((lot.fee / lot.shares) * take)
        const sellFeeShare = round2(sellFeePerShare * take)
        const buyCost = round2(lot.price * take + buyFeeShare)
        const sellProceeds = round2(t.price * take - sellFeeShare)
        const netProfit = round2(sellProceeds - buyCost)
        const holdDays = Math.max(
          0,
          Math.round((new Date(t.time).getTime() - new Date(lot.time).getTime()) / 86400000),
        )
        const pid = `${lot.tradeId}->${t.id}-${matches.length}`
        matches.push({
          id: pid,
          code: t.code,
          net: t.net,
          buyTradeId: lot.tradeId,
          sellTradeId: t.id,
          shares: take,
          buyPrice: lot.price,
          sellPrice: t.price,
          buyFeeShare,
          sellFeeShare,
          grossProfit: round2((t.price - lot.price) * take),
          netProfit,
          netReturn: buyCost > 0 ? round4(netProfit / buyCost) : 0,
          holdDays,
          closedAt: t.time,
        })
        realizedByCode[t.code] = round2((realizedByCode[t.code] || 0) + netProfit)
        realizedByNet[t.net] = round2(realizedByNet[t.net] + netProfit)
        pairedShares[key(t.code, t.net)] = (pairedShares[key(t.code, t.net)] || 0) + take

        lot.shares -= take
        lot.fee = round2(lot.fee - buyFeeShare)
        lot.cost = round2(lot.cost - buyCost)
        remaining -= take
        if (lot.shares <= 0) lots[k].shift()
      }
      // 超卖（无对应买入）部分忽略配对，仅计手续费
    }
  }

  const openLots = Object.values(lots).flat()
  const realizedProfit = round2(Object.values(realizedByCode).reduce((s, v) => s + v, 0))

  return { matches, openLots, realizedProfit, realizedByCode, realizedByNet, totalFee: round2(totalFee), pairedShares }
}

/* ======================== 共用备用金池运行时核算 ======================== */

/**
 * 池化流转规则：
 *  - 池总量 poolTotal（共用模式取全局设定，单标的模式取该标的现金配额）
 *  - 任一标的网格买入 → 从池扣款（记为该标的 occupied）
 *  - 卖出止盈 → 本金 + 利润回流池（occupied 释放，利润计入 realizedProfit 扩大可用额度）
 *  - available = poolTotal + realizedProfit - Σ occupied
 *  - 高抛底仓（source='auto' 且 net='base'）：卖出净额全额回流池、回落买回全额从池扣款；
 *    这些自动卖出产生的已实现利润已在 realizedProfit 里计过一次，需扣除避免重复：
 *      adj = Σ(auto base 卖出净额 − 买入成本) − Σ(auto base 卖出产生的已实现利润)
 *    （没有自动底仓流水时 adj=0，口径与旧版完全一致）
 *  - 单标的抽水上限 cap = poolTotal * maxPoolShare
 */
export function computePool(
  strategy: Strategy,
  cashByCode: Record<string, number>,
  matched: MatchResult,
  trades: Trade[] = [],
): PoolSnapshot {
  const warnings: PoolWarning[] = []
  const byCode: PoolSnapshot['byCode'] = {}

  // 自动高抛底仓的现金流调整（卖出本金回流池、买回从池扣款）
  const tradeById = new Map(trades.map((t) => [t.id, t]))
  const autoBaseCash: Record<string, number> = {}
  const autoBaseRealized: Record<string, number> = {}
  for (const t of trades) {
    if (t.source !== 'auto' || t.net !== 'base') continue
    const amt = round2(t.price * t.shares)
    const flow = t.side === 'sell' ? round2(amt - t.fee) : -round2(amt + t.fee)
    autoBaseCash[t.code] = round2((autoBaseCash[t.code] || 0) + flow)
  }
  for (const m of matched.matches) {
    if (m.net !== 'base') continue
    if (tradeById.get(m.sellTradeId)?.source !== 'auto') continue
    autoBaseRealized[m.code] = round2((autoBaseRealized[m.code] || 0) + m.netProfit)
  }
  const codesAdj = new Set([...Object.keys(autoBaseCash), ...Object.keys(autoBaseRealized)])
  const baseAdj = (code: string) =>
    round2((autoBaseCash[code] || 0) - (autoBaseRealized[code] || 0))
  const adjTotal = round2([...codesAdj].reduce((s, c) => s + baseAdj(c), 0))

  const globalPool =
    strategy.capitalMode === 'shared'
      ? strategy.sharedPoolTotal > 0
        ? strategy.sharedPoolTotal
        : round2(Object.values(cashByCode).reduce((s, v) => s + v, 0))
      : 0

  let poolTotal = 0
  let occupiedTotal = 0

  for (const plan of strategy.plans) {
    if (!plan.enabled) continue
    const code = plan.code
    // 只有网格买入占用备用金；底仓是已投入资金，与池无关
    const occupied = round2(
      matched.openLots
        .filter((l) => l.code === code && l.net !== 'base')
        .reduce((s, l) => s + l.cost, 0),
    )
    const realized = matched.realizedByCode[code] || 0
    const localPool = strategy.capitalMode === 'shared' ? globalPool : round2(cashByCode[code] || 0)
    const cap = round2(localPool * plan.maxPoolShare)
    const available = round2(localPool + realized + baseAdj(code) - occupied)
    byCode[code] = {
      occupied,
      cap,
      realizedProfit: realized,
      available,
      usage: cap > 0 ? occupied / cap : 0,
    }
    // 共用模式下所有标的共享同一个池，不能按标的累加（否则池总量被放大 N 倍）
    if (strategy.capitalMode === 'shared') poolTotal = globalPool
    else poolTotal += localPool
    occupiedTotal += occupied
  }

  const realizedProfit = matched.realizedProfit
  const available = round2(poolTotal + realizedProfit + adjTotal - occupiedTotal)

  // 抽水上限预警
  for (const [code, s] of Object.entries(byCode)) {
    if (s.cap > 0 && s.usage >= 0.9) {
      warnings.push({
        level: s.usage >= 1 ? 'danger' : 'warn',
        code,
        title: `${code} 占用备用金 ${(s.usage * 100).toFixed(1)}%`,
        detail: `已达单标的抽水上限（${(s.cap / 10000).toFixed(2)} 万）的 ${(s.usage * 100).toFixed(0)}%，该标的继续下跌将无法加仓，建议停止加格或提高上限。`,
      })
    }
  }
  if (poolTotal > 0 && available <= 0) {
    warnings.push({
      level: 'danger',
      title: '共用池已抽干',
      detail: '可用备用金为 0，所有标的新增买入都会被拒绝。请降低底仓比例或补充备用金。',
    })
  }

  return {
    mode: strategy.capitalMode,
    poolTotal: round2(poolTotal),
    occupiedTotal: round2(occupiedTotal),
    realizedProfit,
    available,
    byCode,
    warnings,
  }
}

/** 当前综合持仓成本（剩余未卖出批次） */
export function openPositionCost(matched: MatchResult): number {
  return round2(matched.openLots.reduce((s, l) => s + l.cost, 0))
}

export function openPositionShares(matched: MatchResult): Record<string, number> {
  const m: Record<string, number> = {}
  for (const l of matched.openLots) m[l.code] = (m[l.code] || 0) + l.shares
  return m
}
