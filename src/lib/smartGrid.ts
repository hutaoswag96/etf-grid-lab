import type { EtfMeta, EtfPlan, GridSpec, RiskMode } from '../types'
import { klineOf } from './demoData'
import { clamp } from './fee'
import { computeRiskFeatures, type RiskFeatures } from './risk'
import { upCountOf } from './grid'

/* ============================================================================
 * 智能网格参数：不再给所有标的套同一套固定步长，
 * 而是按每只 ETF 的 atrPct / annualVol / histMaxDD + 当前分位定制专属大小网。
 *
 * 小网（等比，吃日常波段）：步长由 atrPct 驱动
 * 大网（等差，防破网）：抗跌深度由 histMaxDD 与当前分位共同驱动
 * ==========================================================================*/

export type { RiskFeatures } from './risk'
export { computeRiskFeatures } from './risk'

/** 网格步长最小刻度：0.5% */
export const STEP_UNIT = 0.005

/** 四舍五入到 0.5% 刻度 */
export function roundToHalf(v: number, unit = STEP_UNIT): number {
  return Math.round(v / unit) * unit
}

export interface SmartGrid {
  mode: RiskMode
  small: GridSpec
  large: GridSpec
  /** 小网覆盖的累计跌幅 = 1 - (1-step)^count */
  smallDepth: number
  /** 大网覆盖的累计跌幅 = count × step（等差） */
  largeDepth: number
  /** 按回撤 + 分位定出的目标抗跌深度 */
  targetDepth: number
  /** 高波动深回撤标的自动扩到 6 格 */
  extended: boolean
  atrPct: number
  annualVol: number
  histMaxDD: number
  percentile: number
}

const featCache = new Map<string, RiskFeatures>()

/** 该标的的风险特征：真实 K 线 → 演示 K 线 → 波动率兜底 */
export function featuresOf(meta: EtfMeta): RiskFeatures {
  const bars = klineOf(meta.code)
  // 缓存键必须含波动率：演示 K 线在波动率变化后会重建，但日期/收盘价可能相同
  const key = bars.length
    ? `${meta.code}|${bars.length}|${bars[0].date}|${bars[bars.length - 1].date}|${bars[bars.length - 1].close}|${meta.annualVol}|${meta.dataSource ?? ''}`
    : `${meta.code}|none|${meta.annualVol}`
  const hit = featCache.get(key)
  if (hit) return hit

  let feat: RiskFeatures
  if (bars.length) {
    feat = { ...computeRiskFeatures(bars), real: meta.dataSource === 'remote' }
    // 真实序列算不出波动率时，退回元数据里的 250 日波动率
    if (!(feat.annualVol > 0) && meta.annualVol > 0) feat.annualVol = meta.annualVol
  } else {
    const vol = meta.annualVol > 0 ? meta.annualVol : 0.2
    feat = { atrPct: (vol / Math.sqrt(252)) * 1.5, annualVol: vol, histMaxDD: 0.3, sampleDays: 0, real: false }
  }
  if (featCache.size > 200) featCache.clear()
  featCache.set(key, feat)
  return feat
}

/** 现价 / 波动率 / K 线变更后清缓存 */
export function invalidateFeatures() {
  featCache.clear()
}

/**
 * 智能计算大小网参数。
 * 激进：smallStep = clamp(roundToHalf(atrPct × 0.85), 1.0%, 3.5%)
 * 保守：smallStep = clamp(roundToHalf(atrPct × 1.25), 1.5%, 4.5%)
 * 小网格数   = clamp(round(20% / smallStep), 8, 14)
 * 激进深度   = clamp(histMaxDD × (0.65 + 0.25 × p), 15%, 35%)
 * 保守深度   = clamp(histMaxDD × (0.85 + 0.35 × p), 22%, 50%)
 * 大网格数   = 5（年化波动 ≥28% 或最大回撤 ≥32% 的标的扩至 6）
 * 大网步长   = roundToHalf(目标深度 / 大网格数)
 */
export function computeSmartGrid(feat: RiskFeatures, percentile: number, mode: RiskMode): SmartGrid {
  const p = clamp(percentile, 0, 100) / 100
  const atr = clamp(feat.atrPct || 0.018, 0.004, 0.12)
  const dd = clamp(feat.histMaxDD || 0.3, 0.05, 0.95)

  const smallStep =
    mode === 'aggressive'
      ? clamp(roundToHalf(atr * 0.85), 0.01, 0.035)
      : clamp(roundToHalf(atr * 1.25), 0.015, 0.045)
  const smallCount = clamp(Math.round(0.2 / smallStep), 8, 14)

  const extended = feat.annualVol >= 0.28 || dd >= 0.32
  const largeCount = extended ? 6 : 5

  const targetDepth =
    mode === 'aggressive'
      ? clamp(dd * (0.65 + 0.25 * p), 0.15, 0.35)
      : clamp(dd * (0.85 + 0.35 * p), 0.22, 0.5)
  const largeStep = clamp(roundToHalf(targetDepth / largeCount), 0.02, 0.1)

  return {
    mode,
    // up：基准价上方也铺卖出档（默认按 +25% 上延目标反推），上涨时底仓才能顺势高抛
    small: { step: Number(smallStep.toFixed(4)), count: smallCount, up: upCountOf('small', smallStep) },
    large: { step: Number(largeStep.toFixed(4)), count: largeCount, up: upCountOf('large', largeStep) },
    smallDepth: Number((1 - Math.pow(1 - smallStep, smallCount)).toFixed(4)),
    largeDepth: Number((largeStep * largeCount).toFixed(4)),
    targetDepth: Number(targetDepth.toFixed(4)),
    extended,
    atrPct: atr,
    annualVol: feat.annualVol,
    histMaxDD: dd,
    percentile: clamp(percentile, 0, 100),
  }
}

/** 方案实际生效的参数：手动拖过的用存值，否则用智能推荐 */
export function effectiveGrid(
  plan: EtfPlan,
  meta: EtfMeta,
  mode: RiskMode,
): {
  small: GridSpec
  large: GridSpec
  smart: SmartGrid
  feat: RiskFeatures
  smallAuto: boolean
  largeAuto: boolean
} {
  const feat = featuresOf(meta)
  const smart = computeSmartGrid(feat, meta.percentile, mode)
  const smallAuto = plan.smallAuto !== false
  const largeAuto = plan.largeAuto !== false
  return {
    feat,
    smart,
    smallAuto,
    largeAuto,
    small: smallAuto ? smart.small : plan.small,
    large: largeAuto ? smart.large : plan.large,
  }
}

/** 「依据」文案：60日均振幅 · 历史最大回撤 · 当前分位 → 定制小网 / 大网 */
export function basisOf(smart: SmartGrid): string {
  const a = (smart.atrPct * 100).toFixed(1)
  const d = (smart.histMaxDD * 100).toFixed(1)
  const p = smart.percentile.toFixed(1)
  return `60日均振幅 ${a}% · 历史最大回撤 -${d}% · 当前分位 ${p}% → 定制小网 ${(
    smart.small.step * 100
  ).toFixed(1)}% / 大网 ${(smart.large.step * 100).toFixed(1)}%`
}
