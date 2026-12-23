import type { FeeConfig, GridLevel, GridSpec } from '../types'
import { calcFee, floorLot, round2, round4, roundTick } from './fee'

/**
 * 小网：等比网格
 *   向下买入档  P[i] = P_base * (1 - step)^i        i = 1..count
 *                卖出价 = P[i] / (1 - step)
 *   向上卖出档  S[k] = P_base / (1 - step)^k        k = 1..up（先高抛，回落后在 S[k]*(1-step) 买回）
 * 大网：等差网格
 *   diff = P_base * step
 *   向下买入档  P[i] = P_base - i * diff，卖出价 = P[i] + diff
 *   向上卖出档  S[k] = P_base + k * diff
 *
 * ⚠ 券商网格条件单只能设「固定每笔份数」，所以同一张网的所有档位共用同一个份数，
 *   份数 = floor(该网预算 Σ所有买入价 / 100) × 100，保证满铺占用不超过预算。
 */
export function downBuyPrices(basePrice: number, net: 'small' | 'large', step: number, count: number): number[] {
  const out: number[] = []
  const s = Math.max(0.0005, step)
  for (let i = 1; i <= Math.max(0, Math.floor(count)); i++) {
    const p = net === 'small' ? basePrice * Math.pow(1 - s, i) : basePrice - i * basePrice * s
    if (!(p > 0.001)) break
    out.push(roundTick(p))
  }
  return out
}

/** 向上卖出档的卖出价 */
export function upSellPrices(basePrice: number, net: 'small' | 'large', step: number, up: number): number[] {
  const out: number[] = []
  const s = Math.max(0.0005, step)
  for (let k = 1; k <= Math.max(0, Math.floor(up)); k++) {
    out.push(roundTick(net === 'small' ? basePrice / Math.pow(1 - s, k) : basePrice + k * basePrice * s))
  }
  return out
}

/** 按 +25% 上延目标反推向上格数（等比/等差各自的算法），至少 3 格 */
export function upCountOf(net: 'small' | 'large', step: number, target = 0.25): number {
  const s = Math.max(0.0005, step)
  const raw = net === 'small' ? Math.log1p(target) / Math.log(1 / (1 - s)) : target / s
  return Math.min(14, Math.max(3, Math.round(raw)))
}

/** 固定每笔份数：预算 ÷ 所有买入触发价之和，向下取整到 100 股 */
export function fixedShares(prices: number[], budget: number): number {
  const sum = prices.reduce((s, p) => s + p, 0)
  if (!(sum > 0) || !(budget > 0)) return 0
  return floorLot(budget / sum)
}

function makeLevel(
  code: string,
  net: 'small' | 'large',
  index: number,
  dir: 'down' | 'up',
  buyPrice: number,
  sellPrice: number,
  shares: number,
  fee: FeeConfig,
): GridLevel {
  const buyAmount = round2(buyPrice * shares)
  const sellAmount = round2(sellPrice * shares)
  const buyFee = calcFee(buyAmount, fee)
  const sellFee = calcFee(sellAmount, fee)
  const netProfit = round2(sellAmount - sellFee - (buyAmount + buyFee))
  return {
    id: `${code}-${net}-${dir === 'up' ? 'u' : ''}${Math.abs(index)}`,
    code,
    net,
    index,
    dir,
    buyPrice: roundTick(buyPrice),
    sellPrice: roundTick(sellPrice),
    shares,
    buyAmount,
    sellAmount,
    buyFee,
    sellFee,
    netProfit,
    netReturn: buyAmount > 0 ? round4(netProfit / (buyAmount + buyFee)) : 0,
    status: 'pending',
  }
}

/** 向下买入档（等比 / 等差），全档统一份数 */
export function buildGrids(
  code: string,
  basePrice: number,
  net: 'small' | 'large',
  spec: GridSpec,
  budget: number,
  fee: FeeConfig,
  /** 实盘指定的每笔固定份数（100 整数倍）；缺省/<=0 时按预算自动推导 */
  sharesOverride?: number,
): GridLevel[] {
  if (!(basePrice > 0) || budget <= 0) return []
  const step = Math.max(0.0005, spec.step)
  let prices = downBuyPrices(basePrice, net, step, spec.count)
  let shares = sharesOverride && sharesOverride > 0 ? Math.max(100, Math.floor(sharesOverride / 100) * 100) : 0
  if (!shares) {
    shares = fixedShares(prices, budget)
    if (shares < 100 && prices.length) {
      // 预算不足 1 手（如分位极高被降权的小额标的）：保底 1 手/档，只保留预算大致覆盖的档数（至少 1 档），
      // 避免整张网 shares=0 → 没有触发价、K 线复盘画不出小/大网水平线
      shares = 100
      const kept: number[] = []
      let acc = 0
      for (const p of prices) {
        const cost = p * shares
        if (kept.length && acc + cost > budget * 1.0001) break
        acc += cost
        kept.push(p)
      }
      prices = kept.length ? kept : prices.slice(0, 1)
    }
  }
  return prices.map((p, i) => {
    // p 已按 roundTick 保留 3 位；卖出价也从「取整后的真实买入价」派生并再次 roundTick，保证与券商触发线逐分一致
    const sell = net === 'small' ? roundTick(p / (1 - step)) : roundTick(p + basePrice * step)
    return makeLevel(code, net, i + 1, 'down', p, sell, shares, fee)
  })
}

/**
 * 拐点补偿：把理论触发线平移为「真实触发线」并重算金额/手续费/净利。
 *   买入触发价 = 理论价 × (1 − comp)
 *   卖出触发价 = 理论价 × (1 + comp)
 * 对应向下档与向上档（高抛/买回）统一适用；comp <= 0 时原样返回。
 */
export function applyTurnComp(levels: GridLevel[], comp: number, fee: FeeConfig): GridLevel[] {
  const c = Math.max(0, Math.min(0.05, comp || 0))
  if (!(c > 0)) return levels
  return levels.map((l) => {
    if (!(l.shares > 0)) return l
    const buyPrice = roundTick(l.buyPrice * (1 - c))
    const sellPrice = roundTick(l.sellPrice * (1 + c))
    const nl = makeLevel(l.code, l.net, l.index, l.dir ?? 'down', buyPrice, sellPrice, l.shares, fee)
    nl.id = l.id
    return nl
  })
}

/** 基准价上方的卖出档：先高抛，回落后买回（赚同一段价差，把底仓换成现金回流池子） */
export function buildUpGrids(
  code: string,
  basePrice: number,
  net: 'small' | 'large',
  step: number,
  up: number,
  shares: number,
  fee: FeeConfig,
): GridLevel[] {
  if (!(basePrice > 0) || shares <= 0) return []
  const s = Math.max(0.0005, step)
  return upSellPrices(basePrice, net, s, up).map((sell, i) => {
    // 回落买回价 = 上一格卖出价（等比）或 卖出价 − 等差价差，同样统一 roundTick 到 3 位
    const buy = roundTick(net === 'small' ? sell * (1 - s) : sell - basePrice * s)
    return makeLevel(code, net, -(i + 1), 'up', buy, sell, shares, fee)
  })
}

/** 该组网格实际占用资金（含买入手续费） */
export const capitalUsed = (levels: GridLevel[]) =>
  round2(levels.reduce((s, l) => s + l.buyAmount + l.buyFee, 0))

/** 满铺预估净利 */
export const totalNetProfit = (levels: GridLevel[]) => round2(levels.reduce((s, l) => s + l.netProfit, 0))

/** 平均单格净利 */
export const avgNetProfit = (levels: GridLevel[]) => {
  const filled = levels.filter((l) => l.shares > 0)
  if (!filled.length) return 0
  return round2(filled.reduce((s, l) => s + l.netProfit, 0) / filled.length)
}

/** 最低买入触发价 */
export const lowestBuy = (levels: GridLevel[]) =>
  levels.length ? Math.min(...levels.filter((l) => l.shares > 0).map((l) => l.buyPrice), levels[0].buyPrice) : 0

/** 最大抗跌深度（相对基准价的百分比，正数） */
export function maxDrawdownDepth(basePrice: number, levels: GridLevel[]): number {
  const valid = levels.filter((l) => l.shares > 0 && (l.dir ?? 'down') === 'down')
  if (!valid.length) return 0
  const lowest = Math.min(...valid.map((l) => l.buyPrice))
  return round4((basePrice - lowest) / basePrice)
}
