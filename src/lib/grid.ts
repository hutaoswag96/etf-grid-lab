import type { FeeConfig, GridLevel, GridSpec } from '../types'
import { calcFee, floorLot, round2, round4 } from './fee'

/**
 * 小网：等比网格
 *   P[i] = P_base * (1 - step)^i        i = 1..count
 *   卖出价 = P[i] / (1 - step) = P_base * (1 - step)^(i-1)
 * 大网：等差网格
 *   diff = P_base * step
 *   P[i] = P_base - i * diff
 *   卖出价 = P[i] + diff
 *
 * 资金分配：预算等分到每一格，份数向下取整到 100 的整数倍，
 * 因此实际占用 <= 预算（取整残差回流为闲置现金）。
 */
export function buildGrids(
  code: string,
  basePrice: number,
  net: 'small' | 'large',
  spec: GridSpec,
  budget: number,
  fee: FeeConfig,
): GridLevel[] {
  const levels: GridLevel[] = []
  const count = Math.max(0, Math.floor(spec.count))
  const step = Math.max(0.0005, spec.step)
  if (count === 0 || budget <= 0 || basePrice <= 0) return levels
  const perGrid = budget / count

  for (let i = 1; i <= count; i++) {
    let buyPrice: number
    let sellPrice: number
    if (net === 'small') {
      buyPrice = basePrice * Math.pow(1 - step, i)
      sellPrice = buyPrice / (1 - step)
      if (buyPrice <= 0.001) break
    } else {
      const diff = basePrice * step
      buyPrice = basePrice - i * diff
      if (buyPrice <= 0.001) break
      sellPrice = buyPrice + diff
    }

    // 价格保留 3 位小数（ETF 场内最小变动单位 0.001）
    buyPrice = round4(buyPrice)
    sellPrice = round4(sellPrice)

    const shares = floorLot(perGrid / buyPrice)
    if (shares <= 0) {
      // 预算不足以买入 1 手：保留档位但份数为 0，前端标记为「资金不足」
      levels.push({
        id: `${code}-${net}-${i}`,
        code,
        net,
        index: i,
        buyPrice,
        sellPrice,
        shares: 0,
        buyAmount: 0,
        sellAmount: 0,
        buyFee: 0,
        sellFee: 0,
        netProfit: 0,
        netReturn: 0,
        status: 'pending',
      })
      continue
    }

    const buyAmount = round2(buyPrice * shares)
    const sellAmount = round2(sellPrice * shares)
    const buyFee = calcFee(buyAmount, fee)
    const sellFee = calcFee(sellAmount, fee)
    const netProfit = round2(sellAmount - sellFee - (buyAmount + buyFee))

    levels.push({
      id: `${code}-${net}-${i}`,
      code,
      net,
      index: i,
      buyPrice,
      sellPrice,
      shares,
      buyAmount,
      sellAmount,
      buyFee,
      sellFee,
      netProfit,
      netReturn: buyAmount > 0 ? round4(netProfit / (buyAmount + buyFee)) : 0,
      status: 'pending',
    })
  }
  return levels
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
  const valid = levels.filter((l) => l.shares > 0)
  if (!valid.length) return 0
  const lowest = Math.min(...valid.map((l) => l.buyPrice))
  return round4((basePrice - lowest) / basePrice)
}
