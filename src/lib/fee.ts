import type { FeeConfig } from '../types'

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
export const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100
export const round4 = (v: number) => Math.round((v + Number.EPSILON) * 10000) / 10000
/**
 * 标准 3 位小数价格取整（ETF 最小报价单位 0.001 元）
 * 统一用四舍五入 + Number.EPSILON 消除 x.xxx999999 浮点误差；
 * 禁止再用 Math.floor(price * 1000) / 1000 向下截断触发价/配对价。
 */
export const roundTick = (p: number) => Math.round((p + Number.EPSILON) * 1000) / 1000

/**
 * 场内 ETF 手续费（免收印花税）
 * 免5 开启：fee = 成交金额 * (佣金率 + 规费率)，保留 2 位小数，无 5 元下限
 * 免5 关闭：fee = max(5, 成交金额 * 佣金率) + 成交金额 * 规费率
 */
export function calcFee(amount: number, fee: FeeConfig): number {
  if (amount <= 0) return 0
  const transfer = amount * fee.transferFee
  if (fee.minFiveExempt) {
    return round2(amount * (fee.commission + fee.transferFee))
  }
  return round2(Math.max(5, amount * fee.commission) + transfer)
}

/** 该笔金额在「免5 关闭」时是否被最低佣金保护（用于提示） */
export function isMinFeeBinding(amount: number, fee: FeeConfig): boolean {
  if (fee.minFiveExempt) return false
  return amount * fee.commission < 5
}

/**
 * 动态底仓比例（历史估值百分位驱动）
 * 激进：basePct = clamp(70 - 0.6 * percentile, 15, 70)
 * 保守：basePct = clamp(55 - 0.5 * percentile, 10, 55)
 * 返回 0-1 的小数
 */
export function computeBasePct(percentile: number, mode: 'aggressive' | 'conservative'): number {
  const p = clamp(percentile, 0, 100)
  const pct = mode === 'aggressive' ? 70 - 0.6 * p : 55 - 0.5 * p
  const bounded = mode === 'aggressive' ? clamp(pct, 15, 70) : clamp(pct, 10, 55)
  return bounded / 100
}

/** 模式默认网格参数（SPEC §二.4） */
export function defaultGridParams(mode: 'aggressive' | 'conservative'): {
  small: { step: number; count: number }
  large: { step: number; count: number }
} {
  if (mode === 'aggressive') {
    return { small: { step: 0.02, count: 11 }, large: { step: 0.055, count: 5 } }
  }
  return { small: { step: 0.028, count: 9 }, large: { step: 0.085, count: 5 } }
}

/** 份数取整到 100 的整数倍 */
export function floorLot(shares: number, lot = 100): number {
  if (!Number.isFinite(shares) || shares <= 0) return 0
  return Math.floor(shares / lot) * lot
}

/** 百分比展示 */
export const pct = (v: number, digits = 2) => `${(v * 100).toFixed(digits)}%`

/** 金额展示 */
export const money = (v: number, digits = 2) =>
  v.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })

/** 价格展示：ETF 价格通常 3 位小数 */
export const price = (v: number) => v.toFixed(3)

/** 万份佣金描述 */
export const commissionLabel = (c: number) => {
  const wan = c * 10000
  return `万${Number(wan.toFixed(3))}`
}
