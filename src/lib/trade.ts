import type {
  BaseHighSell,
  LedgerAnomaly,
  LedgerTrade,
  NetKind,
  PairMatch,
  PoolSnapshot,
  PoolWarning,
  PositionSummary,
  Strategy,
  Trade,
} from '../types'
import { round2, round4 } from './fee'
import type { PortfolioResult } from './engine'

/* ============================================================================
 * 唯一真相 · 纯函数联动账本引擎
 *
 *  输入：全部交易流水（任意顺序）+ 可选策略/实盘组合上下文
 *  输出：按时间升序全量重算后的持仓、配对、底仓高抛/回补、现金与盈亏
 *
 *  铁律 1（总持仓守恒）：
 *      实际总持仓 = Σ买入份数 − Σ卖出份数
 *      baseShares + smallShares + largeShares ≡ 实际总持仓（由构造保证）
 *  铁律 2（智能配对与跨归属扣减）：
 *      卖出先配同标的未平网格买入（触发价最接近 → 时间 FIFO），净盈亏扣双边手续费，
 *      本金+利润回流共用池；网格不够则自动扣减底仓，生成「底仓高抛（待低吸回补）」，
 *      回笼现金进入独立的「底仓回笼现金」，不混入网内利润。
 *      后续买入优先与待回补的高抛记录配对成完整波段，恢复底仓份数并结算波段净赚。
 *      若先卖后买（无前期买入）：绝不吞掉卖出，标红警示并生成待补录底仓的高抛记录。
 *  铁律 3（资产恒等式）：
 *      总资产 = 持仓总市值 + 共用池可用现金 + 底仓回笼现金
 * ==========================================================================*/

export interface OpenLot {
  tradeId: string
  code: string
  net: NetKind
  shares: number
  price: number
  /** 分摊到剩余份数的买入手续费；超卖形成的负批次为负成本 */
  fee: number
  cost: number
  time: string
}

export interface MatchResult {
  /** 网格买卖配对（一买一卖 = 一个波段），已扣双边手续费 */
  matches: PairMatch[]
  /** 底仓高抛 → 低吸回补的完整波段（与网格利润分开统计） */
  baseSwingMatches: PairMatch[]
  /** 剩余未平批次（含超卖形成的负批次，合计份数 = 实际总持仓） */
  openLots: OpenLot[]
  /** 按时间升序、归属已解析的流水 */
  ledgerTrades: LedgerTrade[]
  /** 每笔流水 id → 解析结果 */
  byTrade: Record<string, LedgerTrade>
  /** 单只标的真实总持仓守恒快照 */
  positionsByCode: Record<string, PositionSummary>
  /** 底仓高抛（待低吸回补）记录 */
  baseHighSells: BaseHighSell[]
  /** 底仓回笼现金（含波段净赚，独立于共用池） */
  baseRecycledCash: Record<string, number>
  /** 底仓高抛波段累计净赚（按标的） */
  baseSwingProfit: Record<string, number>
  /** 异常超卖 / 缺少前期买入 */
  anomalies: LedgerAnomaly[]
  realizedProfit: number
  realizedByCode: Record<string, number>
  realizedByNet: Record<NetKind, number>
  totalFee: number
  pairedShares: Record<string, number>
}

export interface LedgerContext {
  strategy?: Strategy
  /** 实盘运行组合（用于自动识别买入贴近哪一档网格） */
  portfolio?: PortfolioResult
}

const key = (code: string, net: NetKind) => `${code}::${net}`
const NET_NAME: Record<NetKind, string> = { base: '底仓', small: '小网', large: '大网' }

function parseTime(s: string): number {
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : 0
}

/** 按触发价最接近、其次时间 FIFO 排序候选批次 */
function byPriceThenFifo(takePrice: number): (a: OpenLot, b: OpenLot) => number {
  return (a, b) => {
    const d = Math.abs(a.price - takePrice) - Math.abs(b.price - takePrice)
    if (Math.abs(d) > 1e-9) return d
    const ta = parseTime(a.time)
    const tb = parseTime(b.time)
    return ta - tb || a.tradeId.localeCompare(b.tradeId)
  }
}

function cloneLot(l: OpenLot): OpenLot {
  return { ...l }
}

function consumeLot(
  lot: OpenLot,
  take: number,
  sell: Trade,
  sellFeePerShare: number,
): { buyFeeShare: number; sellFeeShare: number; buyCost: number; sellProceeds: number; netProfit: number; grossProfit: number } {
  const buyFeeShare = round2((lot.fee / lot.shares) * take)
  const sellFeeShare = round2(sellFeePerShare * take)
  const buyCost = round2(lot.price * take + buyFeeShare)
  const sellProceeds = round2(sell.price * take - sellFeeShare)
  return {
    buyFeeShare,
    sellFeeShare,
    buyCost,
    sellProceeds,
    netProfit: round2(sellProceeds - buyCost),
    grossProfit: round2((sell.price - lot.price) * take),
  }
}

/** 自动识别一笔买入应归属哪个口袋 */
function resolveAutoBuyNet(
  t: Trade,
  ctx: LedgerContext | undefined,
  baseSharesNow: number,
): { net: NetKind; reason: string } {
  const comp = ctx?.portfolio?.etfs.find((e) => e.code === t.code)
  if (comp) {
    const levels = [
      ...comp.smallGrids.filter((l) => l.shares > 0).map((l) => ({ net: 'small' as const, price: l.buyPrice })),
      ...comp.largeGrids.filter((l) => l.shares > 0).map((l) => ({ net: 'large' as const, price: l.buyPrice })),
    ]
    const anchorRef = Math.max(comp.smallLatestBasePrice || 0, comp.largeLatestBasePrice || 0, comp.basePrice || 0)
    const tol = Math.max(0.0015, anchorRef * 0.004)
    let best: { net: 'small' | 'large'; price: number; diff: number } | null = null
    for (const lv of levels) {
      const diff = Math.abs(lv.price - t.price)
      if (diff <= tol && (!best || diff < best.diff - 1e-9)) best = { ...lv, diff }
    }
    if (best) {
      return {
        net: best.net,
        reason: `成交价贴近${NET_NAME[best.net]}买入档 ${best.price.toFixed(3)}，自动归入网格并占用共用池`,
      }
    }
  }
  return {
    net: 'base',
    reason: baseSharesNow <= 0
      ? '自动识别为初始底仓建仓（不占用共用池）'
      : '未匹配到网格档位，自动归入底仓（不占用共用池）',
  }
}

export function matchTrades(trades: Trade[], ctx?: LedgerContext): MatchResult {
  // 时间升序；同一时刻买先于卖，避免同分钟买卖被误判为超卖
  const sorted = [...trades]
    .map((t, i) => ({ t, i }))
    .sort(
      (a, b) =>
        parseTime(a.t.time) - parseTime(b.t.time) ||
        (a.t.side === 'buy' ? 0 : 1) - (b.t.side === 'buy' ? 0 : 1) ||
        a.i - b.i,
    )
    .map((x) => x.t)

  const matches: PairMatch[] = []
  const baseSwingMatches: PairMatch[] = []
  const realizedByCode: Record<string, number> = {}
  const realizedByNet: Record<NetKind, number> = { base: 0, small: 0, large: 0 }
  const baseSwingProfit: Record<string, number> = {}
  const baseRecycledCash: Record<string, number> = {}
  const pairedShares: Record<string, number> = {}
  const initialBaseCost: Record<string, number> = {}
  const anomalyMap: Record<string, LedgerAnomaly> = {}
  const allocations: Record<string, LedgerTrade['allocations']> = {}
  const reasons: Record<string, string> = {}
  let totalFee = 0

  // 每只标的的未平买入批次与待回补高抛队列
  const gridLots: Record<string, OpenLot[]> = {}
  const baseLots: Record<string, OpenLot[]> = {}
  const highSells: Record<string, BaseHighSell[]> = {}
  const totals: Record<string, number> = {}
  const costAdjustByCode: Record<string, number> = {}

  const getGrid = (code: string) => (gridLots[code] ??= [])
  const getBase = (code: string) => (baseLots[code] ??= [])
  const getHigh = (code: string) => (highSells[code] ??= [])
  const addAlloc = (id: string, a: LedgerTrade['allocations'][number]) => {
    if (!allocations[id]) allocations[id] = []
    allocations[id].push(a)
  }

  // 成本校准单（source='calibrate' + costAdjust）：不参与份数/配对/资金池，只把金额差摊到当前未平批次成本
  for (const t of sorted) {
    if (t.source === 'calibrate' && typeof t.costAdjust === 'number' && Number.isFinite(t.costAdjust)) {
      costAdjustByCode[t.code] = round2((costAdjustByCode[t.code] ?? 0) + t.costAdjust)
    }
  }

  for (const t of sorted) {
    const code = t.code
    const shares = Math.max(0, Math.round(t.shares || 0))
    const price = Number(t.price || 0)
    const fee = Number(t.fee || 0)
    if (!shares || !price) continue
    totalFee += fee
    const inputNet = t.net ?? 'auto'
    const feePerShare = fee / shares
    const allLotsOf = () => [...getGrid(code), ...getBase(code)]
    const baseSharesNow = getBase(code).reduce((s, l) => s + l.shares, 0)

    if (t.side === 'buy') {
      totals[code] = round2((totals[code] ?? 0) + shares)
      let remaining = shares

      // ① 先与「底仓高抛（待低吸回补）」配对，恢复底仓份数并结算波段净赚
      //    后进先出（LIFO）：最近一笔高抛先回补 —— 每卖出一笔最新基准就重置为该卖价，
      //    回落买回价是针对最近那笔高抛算出来的（其买回价最高、最先被触发）；更早的高抛要等更低买回价。
      const pendingHigh = getHigh(code)
        .filter((h) => h.remainingShares > 0)
        .reverse()
      for (const hs of pendingHigh) {
        if (remaining <= 0) break
        if (hs.remainingShares <= 0) continue
        const take = Math.min(remaining, hs.remainingShares)
        const buyFeeShare = round2((fee / shares) * take)
        // 卖出费 = 卖出总额（按价×份数，含费前）− 净回笼现金；按份数比例分摊（旧实现误把净回笼额当成手续费）
        const sellFeeTotal = Math.max(0, round2(hs.sellPrice * hs.shares - hs.proceeds))
        const sellFeeShare = round2((sellFeeTotal / hs.shares) * take)
        const buyCost = round2(price * take + buyFeeShare)
        const sellProceeds = round2((hs.proceeds / hs.shares) * take)
        const grossProfit = round2((hs.sellPrice - price) * take)
        const netProfit = round2(sellProceeds - buyCost)
        const holdDays = Math.max(0, Math.round((parseTime(t.time) - parseTime(hs.sellTime)) / 86400000))
        const pid = `base-swing-${hs.sellTradeId}->${t.id}-${baseSwingMatches.length}`
        baseSwingMatches.push({
          id: pid,
          code,
          net: 'base',
          kind: 'base-swing',
          buyTradeId: t.id,
          sellTradeId: hs.sellTradeId,
          shares: take,
          buyPrice: price,
          sellPrice: hs.sellPrice,
          buyFeeShare,
          sellFeeShare,
          grossProfit,
          netProfit,
          netReturn: buyCost > 0 ? round4(netProfit / buyCost) : 0,
          holdDays,
          closedAt: t.time,
        })
        baseSwingProfit[code] = round2((baseSwingProfit[code] || 0) + netProfit)
        // 回笼现金只扣掉本次回补的实际支出，波段净赚留在底仓现金口袋，不混入网内利润
        baseRecycledCash[code] = round2((baseRecycledCash[code] || 0) - buyCost)
        hs.buybacks.push({
          tradeId: t.id,
          time: t.time,
          price,
          shares: take,
          cost: buyCost,
          grossProfit,
          netProfit,
        })
        hs.remainingShares = round2(hs.remainingShares - take)
        hs.status = hs.remainingShares <= 1e-9 ? 'closed' : 'partial'
        addAlloc(t.id, { net: 'base', shares: take, kind: 'base-swing' })
        remaining -= take
      }
      const buybackShares = shares - remaining

      // ② 剩余买入按归属入账（自动识别优先匹配网格档位，否则归入底仓）
      if (remaining > 0) {
        const resolved: NetKind =
          inputNet === 'auto' ? resolveAutoBuyNet(t, ctx, baseSharesNow).net : inputNet
        const lot: OpenLot = {
          tradeId: t.id,
          code,
          net: resolved,
          shares: remaining,
          price,
          fee,
          cost: round2(price * remaining + fee),
          time: t.time,
        }
        if (resolved === 'base') {
          getBase(code).push(lot)
          initialBaseCost[code] = round2((initialBaseCost[code] || 0) + lot.cost)
        } else getGrid(code).push(lot)
        addAlloc(t.id, {
          net: resolved,
          shares: remaining,
          kind: resolved === 'base' ? 'base-buy' : 'grid',
        })
        if (inputNet === 'auto' && buybackShares <= 0) {
          reasons[t.id] = resolveAutoBuyNet(t, ctx, baseSharesNow).reason
        }
      }
      if (buybackShares > 0) {
        const profit = baseSwingMatches
          .filter((m) => m.buyTradeId === t.id)
          .reduce((s, m) => s + m.netProfit, 0)
        reasons[t.id] = `优先回补底仓高抛 ${buybackShares.toLocaleString()} 份，结算波段净赚 ${profit >= 0 ? '+' : '−'}¥${moneyAbs(profit)}`
      }
      continue
    }

    /* ----------------------------- 卖出 ----------------------------- */
    totals[code] = round2((totals[code] ?? 0) - shares)
    let remaining = shares
    const grid = getGrid(code)
    const base = getBase(code)

    // 候选优先级：
    //  auto → 先网格（小/大网按触发价最接近 → FIFO），网格不足再扣底仓
    //  small/large → 先对应网格网，再另一网格网，再底仓
    //  base → 先底仓，再网格（仍严格守恒，不吞单）
    let candidates: OpenLot[]
    if (inputNet === 'base') {
      candidates = [...[...base].sort(byPriceThenFifo(price)), ...[...grid].sort(byPriceThenFifo(price))]
    } else {
      const sortGrid = byPriceThenFifo(price)
      const preferred = inputNet === 'small' || inputNet === 'large'
        ? [...grid.filter((l) => l.net === inputNet).sort(sortGrid), ...grid.filter((l) => l.net !== inputNet).sort(sortGrid)]
        : [...grid].sort(sortGrid)
      candidates = [...preferred, ...[...base].sort(sortGrid)]
    }

    for (const lot of candidates) {
      if (remaining <= 0) break
      if (lot.shares <= 0) continue
      const pool = lot.net === 'base' ? base : grid
      const idx = pool.indexOf(lot)
      if (idx < 0) continue
      const take = Math.min(remaining, lot.shares)
      const calc = consumeLot(cloneLot(lot), take, t, feePerShare)
      const holdDays = Math.max(0, Math.round((parseTime(t.time) - parseTime(lot.time)) / 86400000))

      if (lot.net === 'base') {
        if (t.source === 'calibrate') {
          // 持仓校准减记：只修正底仓份数，不生成高抛待回补、不计回笼现金
          addAlloc(t.id, { net: 'base', shares: take, kind: 'base-sell' })
        } else {
          // 跨归属扣减底仓：底仓份数真实减少，并生成「底仓高抛（待低吸回补）」记录
          const hs: BaseHighSell = {
            id: `hs-${t.id}-${getHigh(code).length}`,
            code,
            sellTradeId: t.id,
            sellTime: t.time,
            sellPrice: price,
            shares: take,
            remainingShares: take,
            proceeds: calc.sellProceeds,
            buybacks: [],
            status: 'pending',
          }
          getHigh(code).push(hs)
          baseRecycledCash[code] = round2((baseRecycledCash[code] || 0) + calc.sellProceeds)
          addAlloc(t.id, { net: 'base', shares: take, kind: 'base-sell' })
        }
      } else {
        const pid = `${lot.tradeId}->${t.id}-${matches.length}`
        matches.push({
          id: pid,
          code,
          net: lot.net,
          kind: 'grid',
          buyTradeId: lot.tradeId,
          sellTradeId: t.id,
          shares: take,
          buyPrice: lot.price,
          sellPrice: price,
          buyFeeShare: calc.buyFeeShare,
          sellFeeShare: calc.sellFeeShare,
          grossProfit: calc.grossProfit,
          netProfit: calc.netProfit,
          netReturn: calc.buyCost > 0 ? round4(calc.netProfit / calc.buyCost) : 0,
          holdDays,
          closedAt: t.time,
        })
        realizedByCode[code] = round2((realizedByCode[code] || 0) + calc.netProfit)
        realizedByNet[lot.net] = round2(realizedByNet[lot.net] + calc.netProfit)
        pairedShares[key(code, lot.net)] = (pairedShares[key(code, lot.net)] || 0) + take
        addAlloc(t.id, { net: lot.net, shares: take, kind: 'grid' })
      }

      lot.shares = round2(lot.shares - take)
      lot.fee = round2(lot.fee - calc.buyFeeShare)
      lot.cost = round2(lot.cost - calc.buyCost)
      if (lot.shares <= 1e-9) pool.splice(idx, 1)
      remaining -= take
    }

    // ③ 异常超卖：绝不吞掉，保留负批次使总持仓守恒，生成待补录底仓高抛 + 红色警示
    if (remaining > 0) {
      const orphanProceeds = round2(price * remaining - feePerShare * remaining)
      const orphan: OpenLot = {
        tradeId: t.id,
        code,
        net: 'base',
        shares: -remaining,
        price,
        fee: 0,
        cost: -orphanProceeds,
        time: t.time,
      }
      getBase(code).push(orphan)
      const hs: BaseHighSell = {
        id: `hs-${t.id}-orphan`,
        code,
        sellTradeId: t.id,
        sellTime: t.time,
        sellPrice: price,
        shares: remaining,
        remainingShares: remaining,
        proceeds: orphanProceeds,
        buybacks: [],
        status: 'pending',
      }
      getHigh(code).push(hs)
      baseRecycledCash[code] = round2((baseRecycledCash[code] || 0) + orphanProceeds)
      addAlloc(t.id, { net: 'base', shares: remaining, kind: 'orphan-sell' })
      const a = (anomalyMap[code] ??= {
        code,
        missingBuyShares: 0,
        sellTradeIds: [],
        message: '⚠️ 缺少前期买入记录（请补录底仓）',
      })
      a.missingBuyShares = round2(a.missingBuyShares + remaining)
      a.sellTradeIds.push(t.id)
    }

    // 卖出原因摘要
    const allocs = allocations[t.id] ?? []
    const gridPart = allocs.filter((a) => a.kind === 'grid')
    const basePart = allocs.filter((a) => a.kind === 'base-sell' || a.kind === 'orphan-sell')
    if (basePart.length && !gridPart.length) {
      reasons[t.id] = `网格无足够未平批次，自动扣减${NET_NAME[basePart[0].net]} ${basePart.reduce((s, a) => s + a.shares, 0).toLocaleString()} 份并生成「底仓高抛（待低吸回补）」`
    } else if (gridPart.length && basePart.length) {
      reasons[t.id] = `自动匹配网格 ${gridPart.reduce((s, a) => s + a.shares, 0).toLocaleString()} 份，不足部分自动扣减底仓 ${basePart.reduce((s, a) => s + a.shares, 0).toLocaleString()} 份`
    } else if (gridPart.length) {
      const profit = matches
        .filter((m) => m.sellTradeId === t.id)
        .reduce((s, m) => s + m.netProfit, 0)
      reasons[t.id] = `自动匹配${NET_NAME[gridPart[0].net]}未平买入 ${gridPart.reduce((s, a) => s + a.shares, 0).toLocaleString()} 份，本笔净赚 ${profit >= 0 ? '+' : '−'}¥${moneyAbs(profit)}`
    }
  }

  // 把成本校准金额按份数比例摊到未平批次（优先底仓批次，避免影响网格占用池；无底仓时再摊到网格批次）
  for (const [code, adj] of Object.entries(costAdjustByCode)) {
    if (Math.abs(adj) < 0.005) continue
    const baseOpen = (baseLots[code] ?? []).filter((l) => l.shares > 1e-9)
    const gridOpen = (gridLots[code] ?? []).filter((l) => l.shares > 1e-9)
    const lots = baseOpen.length ? baseOpen : gridOpen
    const total = lots.reduce((s, l) => s + l.shares, 0)
    if (!(total > 0)) continue
    let remain = adj
    lots.forEach((lot, i) => {
      const part = i === lots.length - 1 ? remain : round2(adj * (lot.shares / total))
      lot.cost = round2(lot.cost + part)
      remain = round2(remain - part)
    })
  }

  // 汇总每只标的的真实总持仓守恒快照
  const positionsByCode: Record<string, PositionSummary> = {}
  const codes = new Set([
    ...Object.keys(totals),
    ...Object.keys(gridLots),
    ...Object.keys(baseLots),
    ...Object.keys(initialBaseCost),
  ])
  for (const code of codes) {
    const gl = gridLots[code] ?? []
    const bl = baseLots[code] ?? []
    const smallLots = gl.filter((l) => l.net === 'small')
    const largeLots = gl.filter((l) => l.net === 'large')
    const smallShares = round2(smallLots.reduce((s, l) => s + l.shares, 0))
    const largeShares = round2(largeLots.reduce((s, l) => s + l.shares, 0))
    const totalShares = round2(totals[code] ?? 0)
    // 由总持仓倒推底仓：保证 base + small + large ≡ 总持仓（绝对铁律）
    const baseShares = round2(totalShares - smallShares - largeShares)
    const baseCost = round2(bl.reduce((s, l) => s + l.cost, 0))
    const smallCost = round2(smallLots.reduce((s, l) => s + l.cost, 0))
    const largeCost = round2(largeLots.reduce((s, l) => s + l.cost, 0))
    positionsByCode[code] = {
      code,
      totalShares,
      baseShares,
      smallShares,
      largeShares,
      gridShares: round2(smallShares + largeShares),
      baseCost,
      smallCost,
      largeCost,
      gridCost: round2(smallCost + largeCost),
      initialBaseCost: initialBaseCost[code] ?? 0,
      conserved: Math.abs(baseShares + smallShares + largeShares - totalShares) < 1e-6,
    }
  }

  const openLots = [
    ...Object.values(gridLots).flat(),
    ...Object.values(baseLots).flat(),
  ].filter((l) => Math.abs(l.shares) > 1e-9)

  const ledgerTrades: LedgerTrade[] = sorted.map((t) => {
    const allocs = allocations[t.id] ?? []
    const byNet: Record<NetKind, number> = { base: 0, small: 0, large: 0 }
    for (const a of allocs) byNet[a.net] += a.shares
    const resolvedNet = (Object.entries(byNet).sort((a, b) => b[1] - a[1])[0]?.[0] ?? (t.net === 'auto' ? 'base' : t.net)) as NetKind
    return {
      ...t,
      net: resolvedNet,
      resolvedNet,
      inputNet: t.net ?? 'auto',
      allocations: allocs,
      reason: reasons[t.id],
    }
  })

  return {
    matches,
    baseSwingMatches,
    openLots,
    ledgerTrades,
    byTrade: Object.fromEntries(ledgerTrades.map((t) => [t.id, t])),
    positionsByCode,
    baseHighSells: Object.values(highSells).flat(),
    baseRecycledCash,
    baseSwingProfit,
    anomalies: Object.values(anomalyMap),
    realizedProfit: round2(Object.values(realizedByCode).reduce((s, v) => s + v, 0)),
    realizedByCode,
    realizedByNet,
    totalFee: round2(totalFee),
    pairedShares,
  }
}

const moneyAbs = (v: number) => Math.abs(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/* ======================== 共用备用金池运行时核算 ======================== */

/**
 * 池化流转规则（唯一口径）：
 *  - 池总量 poolTotal（共用模式取全局设定，单标的模式取该标的现金配额）
 *  - 网格买入（small/large）→ 从池扣款（记为该标的 occupied）
 *  - 网格卖出止盈 → 本金 + 利润回流池（occupied 释放，利润计入 realizedProfit 扩大可用额度）
 *  - 底仓买入/高抛卖出/低吸回补 → 不进共用池；底仓高抛现金单独记在 ledger.baseRecycledCash，
 *    保证「总资产 = 持仓总市值 + 共用池可用现金 + 底仓回笼现金」严丝合缝
 *  - available = poolTotal + realizedProfit − Σ occupied
 *  - 单标的抽水上限 cap = poolTotal * maxPoolShare；KPI 占比统一以 poolTotal 为分母
 */
export function computePool(
  strategy: Strategy,
  cashByCode: Record<string, number>,
  matched: MatchResult,
  _trades: Trade[] = [],
): PoolSnapshot {
  const warnings: PoolWarning[] = []
  const byCode: PoolSnapshot['byCode'] = {}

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
    // 只有网格未平买入占用备用金；底仓及其高抛回笼现金与池无关
    const occupied = round2(
      matched.openLots
        .filter((l) => l.code === code && l.net !== 'base')
        .reduce((s, l) => s + l.cost, 0),
    )
    const realized = matched.realizedByCode[code] || 0
    const localPool = strategy.capitalMode === 'shared' ? globalPool : round2(cashByCode[code] || 0)
    const cap = round2(localPool * plan.maxPoolShare)
    const available = round2(localPool + realized - occupied)
    byCode[code] = {
      occupied,
      cap,
      realizedProfit: realized,
      available,
      /** 占共用池总量（所有标的同一分母，加总严格等于顶部总占用百分比） */
      shareOfPool: 0,
      usage: cap > 0 ? occupied / cap : 0,
    }
    if (strategy.capitalMode === 'shared') poolTotal = globalPool
    else poolTotal += localPool
    occupiedTotal += occupied
  }

  // 统一用最终 poolTotal 计算各标的占池比例（单标的模式分母为各池合计）
  for (const s of Object.values(byCode)) {
    s.shareOfPool = poolTotal > 0 ? s.occupied / poolTotal : 0
  }

  const realizedProfit = matched.realizedProfit
  const available = round2(poolTotal + realizedProfit - occupiedTotal)
  const baseRecycledCash = round2(Object.values(matched.baseRecycledCash).reduce((s, v) => s + v, 0))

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
  for (const a of matched.anomalies) {
    warnings.push({
      level: 'danger',
      code: a.code,
      title: `${a.code} 缺少前期买入记录`,
      detail: `有 ${a.missingBuyShares.toLocaleString()} 份卖出找不到对应买入，已按底仓超卖标红保留，请补录底仓成交。`,
    })
  }

  return {
    mode: strategy.capitalMode,
    poolTotal: round2(poolTotal),
    occupiedTotal: round2(occupiedTotal),
    realizedProfit,
    available,
    baseRecycledCash,
    byCode,
    warnings,
  }
}

/** 当前综合持仓成本（剩余未平批次） */
export function openPositionCost(matched: MatchResult): number {
  return round2(matched.openLots.reduce((s, l) => s + l.cost, 0))
}

export function openPositionShares(matched: MatchResult): Record<string, number> {
  const m: Record<string, number> = {}
  for (const l of matched.openLots) m[l.code] = round2((m[l.code] || 0) + l.shares)
  return m
}

/**
 * 对比新增/修改前后账本，给「记一笔」生成简短联动结果 toast
 */
export function describeTradeImpact(
  before: MatchResult,
  after: MatchResult,
  tradeId: string,
): string | null {
  const t = after.byTrade[tradeId]
  if (!t) return null
  const name = `${t.code}`
  if (t.side === 'sell') {
    const grid = t.allocations.filter((a) => a.kind === 'grid')
    const base = t.allocations.filter((a) => a.kind === 'base-sell' || a.kind === 'orphan-sell')
    const curBase = after.positionsByCode[t.code]?.baseShares ?? 0
    const profit = after.matches
      .filter((m) => m.sellTradeId === tradeId)
      .reduce((s, m) => s + m.netProfit, 0)
    if (grid.length && !base.length) {
      return `已自动匹配${NET_NAME[grid[0].net]}买入 ${grid.reduce((s, a) => s + a.shares, 0).toLocaleString()} 份，本笔净赚 ${profit >= 0 ? '+' : '−'}¥${moneyAbs(profit)}`
    }
    if (base.length && !grid.length) {
      if (base.some((a) => a.kind === 'orphan-sell')) {
        return `⚠️ ${name} 缺少前期买入记录 ${base.reduce((s, a) => s + a.shares, 0).toLocaleString()} 份，请补录底仓（已标红保留）`
      }
      return `网格不足，已扣减${name}底仓 ${base.reduce((s, a) => s + a.shares, 0).toLocaleString()} 份，当前剩余 ${curBase.toLocaleString()} 份（待低吸回补）`
    }
    if (grid.length && base.length) {
      return `已匹配网格 ${grid.reduce((s, a) => s + a.shares, 0).toLocaleString()} 份（净赚 ${profit >= 0 ? '+' : '−'}¥${moneyAbs(profit)}），并扣减底仓 ${base.reduce((s, a) => s + a.shares, 0).toLocaleString()} 份，剩余 ${curBase.toLocaleString()} 份`
    }
  }
  const swing = t.allocations.filter((a) => a.kind === 'base-swing')
  if (swing.length) {
    const profit = after.baseSwingMatches
      .filter((m) => m.buyTradeId === tradeId)
      .reduce((s, m) => s + m.netProfit, 0)
    return `已优先回补${name}底仓高抛 ${swing.reduce((s, a) => s + a.shares, 0).toLocaleString()} 份，波段净赚 ${profit >= 0 ? '+' : '−'}¥${moneyAbs(profit)}，当前底仓 ${after.positionsByCode[t.code]?.baseShares.toLocaleString() ?? 0} 份`
  }
  const alloc = t.allocations[0]
  const curBase = after.positionsByCode[t.code]?.baseShares ?? 0
  if (alloc?.net === 'base') return `已记入${name}底仓 ${alloc.shares.toLocaleString()} 份，当前底仓 ${curBase.toLocaleString()} 份（不占共用池）`
  if (alloc) return `已记入${name}${NET_NAME[alloc.net]}买入 ${alloc.shares.toLocaleString()} 份，共用池占用已重算`
  return '已记账，全账本已实时联动重算'
}
