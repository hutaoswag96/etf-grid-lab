import type {
  EtfComputation,
  EtfMeta,
  EtfPlan,
  GridLevel,
  PoolWarning,
  RiskMode,
  Strategy,
} from '../types'
import { ETF_MAP, corrOf } from './demoData'
import { clamp, computeBasePct, defaultGridParams, floorLot, round2, round4, roundTick } from './fee'
import { effectiveGrid, computeSmartGrid, featuresOf } from './smartGrid'
import {
  applyTurnComp,
  avgNetProfit,
  buildGrids,
  buildUpGrids,
  capitalUsed,
  maxDrawdownDepth,
  totalNetProfit,
  upCountOf,
} from './grid'
import type { MatchResult } from './trade'

/**
 * 依据标的的风险特征（60日均振幅 / 年化波动 / 历史最大回撤）+ 当前分位，
 * 生成一份默认方案：底仓跟随分位，大小网按标的智能定制。
 */
export function makePlan(code: string, riskMode: RiskMode, weightPct = 0, enabled = true): EtfPlan {
  const meta = ETF_MAP[code]
  const basePct = meta ? computeBasePct(meta.percentile, riskMode) : 0.4
  const fallback = defaultGridParams(riskMode)
  // 建档时就把该标的的智能推荐值写进去（之后仍随行情刷新自动重算）
  const smart = meta ? computeSmartGrid(featuresOf(meta), meta.percentile, riskMode) : null
  // 初始基准价在建档这一刻锁定（3 位小数）；小网/大网最新基准初始值相同，之后各自独立
  const initBase = meta && meta.refPrice > 0 ? roundTick(meta.refPrice) : undefined
  return {
    code,
    weightPct,
    basePct,
    riskMode,
    small: smart ? { ...smart.small } : { ...fallback.small },
    large: smart ? { ...smart.large } : { ...fallback.large },
    smallShare: 0.375,
    maxPoolShare: 0.5,
    basePctAuto: true,
    smallAuto: true,
    largeAuto: true,
    enabled,
    startPrice: initBase,
    initialBasePrice: initBase,
    smallLatestBasePrice: initBase,
    largeLatestBasePrice: initBase,
    autoResetBase: true,
  }
}

/** 单标的完整测算 */
export function computeEtfPlan(
  plan: EtfPlan,
  meta: EtfMeta,
  budget: number,
  fee: Strategy['fee'],
  riskMode: RiskMode = plan.riskMode,
  /** 是否套用实盘微调（ledger/orders/chart/自动记账=true；策略生成器推荐视图=false） */
  applyLive = true,
): EtfComputation {
  // 默认跟随分位自动推导底仓；用户手动拖过滑块（basePctAuto=false）才用存值
  const basePct =
    plan.basePctAuto === false
      ? clamp(plan.basePct, 0, 1)
      : clamp(computeBasePct(meta.percentile, riskMode), 0, 1)
  const baseAmount = round2(budget * basePct)
  const cashAmount = round2(budget - baseAmount)
  const smallShare = clamp(plan.smallShare, 0.05, 0.95)
  const smallBudget = round2(cashAmount * smallShare)
  const largeBudget = round2(cashAmount - smallBudget)

  // 大小网参数：默认按该标的的真实波动特征智能定制，手动拖过则用存值；
  // 实盘微调（plan.live）优先级最高，且不改写历史成交，只影响之后的触发线
  const live = applyLive ? plan.live : undefined
  const grid = effectiveGrid(plan, meta, riskMode)
  // 两层基准：initialBasePrice 永久冻结；smallLatestBasePrice / largeLatestBasePrice 各自独立。
  // 实盘视图只认 plan 里持久化的两层基准（初始化/成交回算/手动微调写入），兼容旧存档字段；
  // 绝不回退到会随 30 秒快照 / 1m 同步变化的 meta.refPrice（现价只用于市值、浮盈、破网距离）
  const legacyBase = live?.basePrice && live.basePrice > 0 ? roundTick(live.basePrice) : undefined
  const legacyStart = plan.startPrice && plan.startPrice > 0 ? roundTick(plan.startPrice) : undefined
  const initialAnchor =
    plan.initialBasePrice && plan.initialBasePrice > 0
      ? plan.initialBasePrice
      : (legacyStart ?? legacyBase)
  const smallAnchor =
    plan.smallLatestBasePrice && plan.smallLatestBasePrice > 0
      ? plan.smallLatestBasePrice
      : (plan.smallBasePrice && plan.smallBasePrice > 0
          ? plan.smallBasePrice
          : (legacyBase ?? legacyStart ?? initialAnchor))
  const largeAnchor =
    plan.largeLatestBasePrice && plan.largeLatestBasePrice > 0
      ? plan.largeLatestBasePrice
      : (plan.largeBasePrice && plan.largeBasePrice > 0
          ? plan.largeBasePrice
          : (legacyBase ?? legacyStart ?? initialAnchor))
  const initialBasePrice = roundTick(initialAnchor ?? meta.refPrice)
  const smallLatestBasePrice = applyLive ? roundTick(smallAnchor ?? meta.refPrice) : roundTick(meta.refPrice)
  const largeLatestBasePrice = applyLive ? roundTick(largeAnchor ?? meta.refPrice) : roundTick(meta.refPrice)
  const basePrice = smallLatestBasePrice
  const smallBaseAdjusted = applyLive && Math.abs(smallLatestBasePrice - initialBasePrice) > 1e-9
  const largeBaseAdjusted = applyLive && Math.abs(largeLatestBasePrice - initialBasePrice) > 1e-9
  const basePriceAdjusted = smallBaseAdjusted || largeBaseAdjusted
  const basePriceLocked = applyLive && (smallAnchor !== undefined || largeAnchor !== undefined)

  const smallSpec = {
    ...grid.small,
    step: live?.smallStep != null ? live.smallStep : grid.small.step,
    count: live?.smallCount != null ? live.smallCount : grid.small.count,
  }
  const largeStepLive =
    live?.largeDiff != null && live.largeDiff > 0
      ? live.largeDiff / largeLatestBasePrice
      : live?.largeStep != null
        ? live.largeStep
        : grid.large.step
  const largeSpec = {
    ...grid.large,
    step: Math.max(0.0005, largeStepLive),
    count: live?.largeCount != null ? live.largeCount : grid.large.count,
  }

  const turnComp = live?.turnCompOn ? clamp(live.turnComp ?? 0.003, 0.0001, 0.05) : 0

  const smallGridsRaw = buildGrids(
    meta.code,
    smallLatestBasePrice,
    'small',
    smallSpec,
    smallBudget,
    fee,
    live?.smallShares,
  )
  const largeGridsRaw = buildGrids(
    meta.code,
    largeLatestBasePrice,
    'large',
    largeSpec,
    largeBudget,
    fee,
    live?.largeShares,
  )
  const smallGrids = applyTurnComp(smallGridsRaw, turnComp, fee)
  const largeGrids = applyTurnComp(largeGridsRaw, turnComp, fee)

  /* 底仓份数 / 每笔固定份数 / 最小保留 / 最大持仓 —— 券商条件单要的 4 个数字 */
  // 底仓目标只按「初始建仓参考价」折算，小网/大网成交重置基准不会让底仓目标漂移
  const baseShares = floorLot(baseAmount / (applyLive ? initialBasePrice : meta.refPrice))
  // 最少保留底仓的一半，防止牛市里向上卖出档把底仓卖光
  const minKeepShares = floorLot(baseShares * 0.5)
  const smallShares = smallGrids[0]?.shares ?? 0
  const largeShares = largeGrids[0]?.shares ?? 0
  const upRoom = Math.max(0, baseShares - minKeepShares)

  const upCountFor = (net: 'small' | 'large', spec: typeof smallSpec, lot: number) => {
    if (!(upRoom > 0) || lot <= 0) return 0
    const want = spec.up ?? upCountOf(net, spec.step)
    // 向上卖出档由底仓（扣除保留部分）供货，不能超过手头可卖的份数
    return clamp(Math.min(want, Math.floor(upRoom / lot)), 0, 14)
  }
  const smallUpGrids = applyTurnComp(
    buildUpGrids(
      meta.code,
      smallLatestBasePrice,
      'small',
      smallSpec.step,
      upCountFor('small', smallSpec, smallShares),
      smallShares,
      fee,
    ),
    turnComp,
    fee,
  )
  const largeUpGrids = applyTurnComp(
    buildUpGrids(
      meta.code,
      largeLatestBasePrice,
      'large',
      largeSpec.step,
      upCountFor('large', largeSpec, largeShares),
      largeShares,
      fee,
    ),
    turnComp,
    fee,
  )

  const smallCapitalUsed = capitalUsed(smallGrids)
  const largeCapitalUsed = capitalUsed(largeGrids)
  const idleCash = round2(cashAmount - smallCapitalUsed - largeCapitalUsed)

  const smallDepth = maxDrawdownDepth(smallLatestBasePrice, smallGrids)
  const largeDepth = maxDrawdownDepth(largeLatestBasePrice, largeGrids)
  // 大小网叠加后的理论最大抗跌深度（以最深的大网档位为准）
  const deepest = Math.max(smallDepth, largeDepth)

  // 下一次网格买入 / 该格止盈卖出触发价（直接取当前生效档位，含拐点补偿后真实触发线）
  const nextPair = (
    grids: GridLevel[],
    base: number,
    net: 'small' | 'large',
    step: number,
  ): { buy: number; sell: number } => {
    const g = grids.find((l) => l.shares > 0)
    if (g) return { buy: roundTick(g.buyPrice), sell: roundTick(g.sellPrice) }
    const buy = roundTick(net === 'small' ? base * (1 - step) : base - base * step)
    const sell = roundTick(net === 'small' ? buy / (1 - step) : buy + base * step)
    return { buy, sell }
  }
  const smallNext = nextPair(smallGrids, smallLatestBasePrice, 'small', smallSpec.step)
  const largeNext = nextPair(largeGrids, largeLatestBasePrice, 'large', largeSpec.step)

  return {
    code: meta.code,
    meta,
    budget,
    basePct,
    baseAmount,
    cashAmount,
    smallBudget,
    largeBudget,
    smallStep: smallSpec.step,
    smallCount: smallGrids.length,
    largeStep: largeSpec.step,
    largeCount: largeGrids.length,
    basePrice: roundTick(basePrice),
    smallLatestBasePrice,
    largeLatestBasePrice,
    initialBasePrice,
    smallNextBuy: smallNext.buy,
    smallNextSell: smallNext.sell,
    largeNextBuy: largeNext.buy,
    largeNextSell: largeNext.sell,
    basePriceAdjusted,
    smallBaseAdjusted,
    largeBaseAdjusted,
    basePriceLocked,
    turnComp,
    smallGrids,
    largeGrids,
    smallUpGrids,
    largeUpGrids,
    baseShares,
    smallShares,
    largeShares,
    minKeepShares,
    smallMaxHold: baseShares + smallShares * smallGrids.length,
    largeMaxHold: baseShares + largeShares * largeGrids.length,
    smallCapitalUsed,
    largeCapitalUsed,
    idleCash,
    maxDrawdownDepth: round4(deepest),
    smallAvgNet: avgNetProfit(smallGrids),
    largeAvgNet: avgNetProfit(largeGrids),
    totalExpectedProfit: round2(totalNetProfit(smallGrids) + totalNetProfit(largeGrids)),
    feat: grid.feat,
    smart: grid.smart,
    smallAuto: grid.smallAuto,
    largeAuto: grid.largeAuto,
  }
}

export interface PortfolioResult {
  etfs: EtfComputation[]
  totalCapital: number
  /** 实际投入使用（底仓 + 网格已铺） */
  totalDeployed: number
  totalBase: number
  totalGridCapital: number
  /** 取整残差造成的闲置 */
  totalIdle: number
  /** 名义现金（非底仓总额），= totalDeployed 的备用金部分 */
  totalCash: number
  totalExpectedProfit: number
  warnings: PoolWarning[]
  avgCorrelation: number
}

export function computePortfolio(strategy: Strategy, applyLive = false): PortfolioResult {
  const active = strategy.plans.filter((p) => p.enabled && ETF_MAP[p.code])
  const weightSum = active.reduce((s, p) => s + Math.max(0, p.weightPct), 0)
  const etfs: EtfComputation[] = []

  for (const plan of active) {
    const meta = ETF_MAP[plan.code]
    const w = weightSum > 0 ? Math.max(0, plan.weightPct) / weightSum : 1 / Math.max(1, active.length)
    etfs.push(
      computeEtfPlan(plan, meta, round2(strategy.totalCapital * w), strategy.fee, strategy.riskMode, applyLive),
    )
  }

  const totalBase = round2(etfs.reduce((s, e) => s + e.baseAmount, 0))
  const totalCash = round2(etfs.reduce((s, e) => s + e.cashAmount, 0))
  const totalGridCapital = round2(etfs.reduce((s, e) => s + e.smallCapitalUsed + e.largeCapitalUsed, 0))
  const totalIdle = round2(etfs.reduce((s, e) => s + e.idleCash, 0))
  const totalExpectedProfit = round2(etfs.reduce((s, e) => s + e.totalExpectedProfit, 0))

  return {
    etfs,
    totalCapital: strategy.totalCapital,
    totalDeployed: round2(totalBase + totalGridCapital),
    totalBase,
    totalGridCapital,
    totalIdle,
    totalCash,
    totalExpectedProfit,
    warnings: correlationWarnings(active.map((p) => p.code)),
    avgCorrelation: avgCorrelation(active.map((p) => p.code)),
  }
}

/* ============================== 相关性体检 ============================== */
export const CORR_ALERT = 0.7

export interface CorrPair {
  a: string
  b: string
  corr: number
}

/** 组合内所有相关系数 > CORR_ALERT 的标的对（按相关度从高到低） */
export function highCorrPairs(codes: string[]): CorrPair[] {
  const out: CorrPair[] = []
  for (let i = 0; i < codes.length; i++) {
    for (let j = i + 1; j < codes.length; j++) {
      const c = corrOf(codes[i], codes[j])
      if (c > CORR_ALERT) out.push({ a: codes[i], b: codes[j], corr: c })
    }
  }
  return out.sort((x, y) => y.corr - x.corr)
}

export function correlationWarnings(codes: string[]): PoolWarning[] {
  const out: PoolWarning[] = []
  for (let i = 0; i < codes.length; i++) {
    for (let j = i + 1; j < codes.length; j++) {
      const c = corrOf(codes[i], codes[j])
      if (c > CORR_ALERT) {
        out.push({
          level: c >= 0.85 ? 'danger' : 'warn',
          code: codes[i],
          title: `${ETF_MAP[codes[i]]?.shortName ?? codes[i]} × ${ETF_MAP[codes[j]]?.shortName ?? codes[j]} 相关性 ${c.toFixed(2)}`,
          detail:
            '所选标的同向涨跌高度重合，共用资金池容易同时被抽血，建议保留其一或搭配低相关资产。',
        })
      }
    }
  }
  return out
}

export function avgCorrelation(codes: string[]): number {
  if (codes.length < 2) return 0
  let sum = 0
  let n = 0
  for (let i = 0; i < codes.length; i++) {
    for (let j = i + 1; j < codes.length; j++) {
      sum += corrOf(codes[i], codes[j])
      n++
    }
  }
  return n ? round4(sum / n) : 0
}

/* ===================== 资金分布压力测试（跌幅档位） ===================== */
export interface DrawdownBucket {
  /** 跌幅档位（正数，如 0.05 表示 -5%） */
  depth: number
  label: string
  base: number
  small: number
  large: number
  idle: number
  /** 该档位下累计已投入占总资金比例 */
  deployedPct: number
}

/**
 * 计算各跌幅档位下的资金分布：
 * 跌幅 d 时，所有 buyPrice >= P_base*(1-d) 的网格都已触发，
 * 按档位累计堆叠 base / 小网 / 大网 / 剩余现金。
 */
export function buildDrawdownCurve(comp: EtfComputation, steps = 18, span = 0.5): DrawdownBucket[] {
  const out: DrawdownBucket[] = []
  const base = comp.meta.refPrice
  for (let i = 0; i <= steps; i++) {
    const depth = (span * i) / steps
    const floorPrice = base * (1 - depth)
    const small = round2(
      comp.smallGrids
        .filter((l) => l.shares > 0 && l.buyPrice >= floorPrice)
        .reduce((s, l) => s + l.buyAmount + l.buyFee, 0),
    )
    const large = round2(
      comp.largeGrids
        .filter((l) => l.shares > 0 && l.buyPrice >= floorPrice)
        .reduce((s, l) => s + l.buyAmount + l.buyFee, 0),
    )
    const idle = round2(Math.max(0, comp.cashAmount - small - large))
    out.push({
      depth,
      label: `-${(depth * 100).toFixed(0)}%`,
      base: comp.baseAmount,
      small,
      large,
      idle,
      deployedPct: (comp.baseAmount + small + large) / (comp.budget || 1),
    })
  }
  return out
}

/* ============================ 组合级 KPI 汇总 ============================ */
export interface KpiSummary {
  poolAvailable: number
  poolTotal: number
  /** 统一口径：网格占用 / 共用池总量（各标的占比小标签用同一分母） */
  poolUsage: number
  realizedProfit: number
  totalFee: number
  openCost: number
  openMarketValue: number
  openPnl: number
  /** 底仓高抛回笼现金（与共用池分开） */
  baseRecycledCash: number
  /** 总资产 = 持仓总市值 + 共用池可用现金 + 底仓回笼现金 */
  totalAssets: number
  anomalyCount: number
  tradeCount: number
  pairCount: number
}

export function computeKpi(
  strategy: Strategy,
  matched: MatchResult,
  available: number,
  poolTotal: number,
): KpiSummary {
  const openCost = round2(matched.openLots.reduce((s, l) => s + l.cost, 0))
  const openShares: Record<string, number> = {}
  for (const l of matched.openLots) openShares[l.code] = (openShares[l.code] || 0) + l.shares
  const openMarketValue = round2(
    Object.entries(openShares).reduce((s, [code, sh]) => s + sh * (ETF_MAP[code]?.refPrice ?? 0), 0),
  )
  const occupied = round2(
    matched.openLots.filter((l) => l.net !== 'base').reduce((s, l) => s + l.cost, 0),
  )
  const baseRecycledCash = round2(Object.values(matched.baseRecycledCash).reduce((s, v) => s + v, 0))
  return {
    poolAvailable: available,
    poolTotal,
    // 不提前四舍五入，保证各标的 shareOfPool 加总严格等于顶部总占用
    poolUsage: poolTotal > 0 ? clamp(occupied / poolTotal, 0, 1) : 0,
    realizedProfit: matched.realizedProfit,
    totalFee: matched.totalFee,
    openCost,
    openMarketValue,
    openPnl: round2(openMarketValue - openCost),
    baseRecycledCash,
    totalAssets: round2(openMarketValue + available + baseRecycledCash),
    anomalyCount: matched.anomalies.length,
    tradeCount: matched.matches.length + matched.openLots.length,
    pairCount: matched.matches.length,
  }
}
