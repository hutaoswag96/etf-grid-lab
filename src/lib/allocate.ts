import type { AllocMode, EtfPlan } from '../types'
import { ETF_MAP, corrOf } from './etfRegistry'
import { featuresOf } from './smartGrid'
import { clamp } from './fee'

/* ============================================================================
 * 组合资金比例分配
 *
 *  balanced 「安全边际与收益平衡（低估高弹优先）」为默认核心算法：
 *     震荡收益项   swingScore = softCap(atrPct) / 2.0%
 *                  atrPct 来自近 60 日均振幅（featuresOf 自动取真实 K 线 / 演示序列）；
 *                  对极端高波动做平滑封顶：atr > 3.5% 的部分只按 35% 计入，最终 clamp 0.5~2.0
 *     估值安全阀   safetyFactor = (1 − percentile / 100) ^ 1.2
 *                  分位越低安全系数越高；分位 > 70% 后大幅降权，100% 时归零
 *     原始分       score = swingScore × safetyFactor
 *     低相关稳压   与组合内其他标的平均相关性 < 0.3 且属于红利/商品避险/债券类别的防御资产视为稳压资产：
 *                  分散度加权 corrMul = 1 + 0.6 × (0.3 − avgCorr) / 0.3（clamp 1~1.6）
 *                  并保证其在组合内合计占比 ≥ 20%（存在此类资产时）
 *     单标的上限   任何一只 ≤ 40%（启用标的数 ≥ 3 时；仅 2 只时上限自然放宽到 50% 才能合计 100%）
 *     归一化       启用标的合计严格等于 100%（0.1% 精度，尾差补到未触顶的最大项）
 *
 *   equal  平均分配：1/N
 *   custom 自定义：用户拖动某只滑块后进入
 *   （旧存档的 value 低估优先已合并进 balanced，加载时迁移为 balanced 重排）
 * ==========================================================================*/

export const ALLOC_LABEL: Record<AllocMode, string> = {
  balanced: '智能优先（安全边际×震荡收益）',
  value: '低估优先（已合并）',
  equal: '平均分配',
  custom: '自定义',
}

/** 估值安全阀指数 */
export const SAFETY_EXP = 1.2
/** 单只 ETF 占比上限（启用数 ≥ 3 时生效） */
export const MAX_SINGLE_WEIGHT = 0.4
/** 低相关防御/避险标的判定：与组合内其他标的平均相关性 < 0.3，且属于防御/避险类别 */
export const LOW_CORR_THRESHOLD = 0.3
export const DEFENSIVE_CATS = new Set(['红利价值', '商品避险', '债券'])
/** 低相关稳压资产合计占比保底 */
export const DEFENSIVE_FLOOR = 0.2
/** 每只启用标的的保底占比（%）：避免高估值标的被算成 0% 后没有预算、网格空心 */
export const MIN_SINGLE_WEIGHT = 1
/** 消融参数：ATR 基准（2% 日均振幅 = 1.0 分） */
export const ATR_BASE = 0.02

/** 震荡收益项：越活跃分越高，对极端高波动做平滑封顶（3.5% 以上只按 35% 计入） */
export function swingScore(atrPct: number): number {
  const atr = clamp(atrPct || 0.02, 0.004, 0.1)
  const soft = atr <= 0.035 ? atr : 0.035 + (atr - 0.035) * 0.35
  return clamp(soft / ATR_BASE, 0.5, 2.0)
}

/** 估值安全阀：(1 − 分位/100)^1.2 */
export function safetyFactor(percentile: number): number {
  const p = clamp(percentile, 0, 100) / 100
  return Math.pow(Math.max(0, 1 - p), SAFETY_EXP)
}

export interface AllocScore {
  code: string
  /** 近 60 日均振幅（小数） */
  atrPct: number
  /** 震荡收益项 */
  swing: number
  /** 当前历史分位（0-100） */
  percentile: number
  /** 估值安全阀 */
  safety: number
  /** 与组合内其他启用标的的平均相关性 */
  avgCorr: number
  /** 低相关稳压资产（avgCorr < 0.3） */
  lowCorr: boolean
  /** 分散度加权 */
  corrMul: number
  /** 最终评分 */
  score: number
}

/** 单只标的的核心评分（安全边际 × 震荡收益 × 低相关分散加权） */
export function scoreOf(code: string, peers: string[] = []): AllocScore {
  const m = ETF_MAP[code]
  const others = peers.filter((c) => c !== code)
  let avgCorr = 0
  let atrPct = 0.02
  let percentile = 50
  if (m) {
    const feat = featuresOf(m)
    atrPct = feat.atrPct > 0 ? feat.atrPct : m.atrPct ?? (m.annualVol || 0.2) / Math.sqrt(252) * 1.5
    percentile = clamp(m.percentile ?? 50, 0, 100)
    if (others.length) {
      avgCorr = others.reduce((s, c) => s + corrOf(code, c), 0) / others.length
    }
  }
  const swing = swingScore(atrPct)
  const safety = safetyFactor(percentile)
  const lowCorr =
    others.length > 0 && avgCorr < LOW_CORR_THRESHOLD && DEFENSIVE_CATS.has(m?.category ?? '')
  const corrMul = lowCorr ? clamp(1 + 0.6 * ((LOW_CORR_THRESHOLD - avgCorr) / LOW_CORR_THRESHOLD), 1, 1.6) : 1
  return {
    code,
    atrPct,
    swing,
    percentile,
    safety,
    avgCorr: Number(avgCorr.toFixed(3)),
    lowCorr,
    corrMul: Number(corrMul.toFixed(3)),
    score: Math.max(0, swing * safety * corrMul),
  }
}

/** 单只标的在指定模式下的相对权重（>0，供旧接口/调试使用） */
export function rawWeight(
  code: string,
  mode: Exclude<AllocMode, 'custom'>,
  peers: string[] = [],
): number {
  if (mode === 'equal') return 1
  // balanced（及历史存档的 value）统一使用「安全边际与收益平衡」评分
  const s = scoreOf(code, peers)
  return s.score > 0 ? s.score : 1e-4
}

/** 把一组数值按 0.1% 精度归一化到 100，并把尾差补到最大项 */
function normalizeTo100(raw: number[]): number[] {
  const safe = raw.map((v) => (Number.isFinite(v) && v > 0 ? v : 0))
  const sum = safe.reduce((s, v) => s + v, 0)
  if (!(sum > 0)) return raw.map(() => Math.round((100 / raw.length) * 10) / 10)
  const out = safe.map((v) => Math.round((v / sum) * 1000) / 10)
  const diff = Math.round((100 - out.reduce((s, v) => s + v, 0)) * 10) / 10
  if (diff !== 0 && out.length) {
    let idx = 0
    for (let i = 1; i < out.length; i++) if (out[i] > out[idx]) idx = i
    out[idx] = Math.round((out[idx] + diff) * 10) / 10
  }
  return out
}

/**
 * 按单标的上限（%）做迭代封顶：超出上限的部分按「剩余空间」比例分给未触顶的标的。
 * 调用前权重合计应为 100。对 n≥3 且 cap=40 恒可行（3×40=120≥100）。
 */
function capWeights(weights: number[], cap: number): number[] {
  const n = weights.length
  if (!n) return weights
  const w = [...weights]
  for (let iter = 0; iter < Math.max(2, n * 2); iter++) {
    const capped = w.map((v, i) => (v > cap + 1e-9 ? i : -1)).filter((i) => i >= 0)
    if (!capped.length) break
    let excess = 0
    for (const i of capped) {
      excess += w[i] - cap
      w[i] = cap
    }
    const uncapped = w.map((v, i) => (v < cap - 1e-9 ? i : -1)).filter((i) => i >= 0)
    if (!uncapped.length) break
    const room = uncapped.reduce((s, i) => s + (cap - w[i]), 0)
    if (room <= 1e-9) break
    for (const i of uncapped) {
      const take = Math.min(cap - w[i], (excess * (cap - w[i])) / room)
      w[i] += take
    }
  }
  return w
}

/** 四舍五入到 0.1% 并把尾差补给未触顶的最大项，保证合计 100 且不越上限 */
function round100WithCap(weights: number[], cap: number): number[] {
  const out = weights.map((v) => Math.round(v * 10) / 10)
  let diff = Math.round((100 - out.reduce((s, v) => s + v, 0)) * 10) / 10
  if (diff !== 0) {
    const order = out
      .map((v, i) => ({ v, i }))
      .sort((a, b) => (diff > 0 ? b.v - a.v : a.v - b.v))
    for (const { i } of order) {
      if (Math.abs(diff) < 1e-9) break
      const next = Math.round((out[i] + diff) * 10) / 10
      if (next <= cap + 1e-9 && next >= 0) {
        out[i] = next
        diff = 0
      }
    }
    // 极端兜底：把所有余差塞给最大项（仅当 cap 不可行时会走到；n≥3 时不应发生）
    if (Math.abs(diff) > 1e-9) {
      let idx = 0
      for (let i = 1; i < out.length; i++) if (out[i] > out[idx]) idx = i
      out[idx] = Math.round((out[idx] + diff) * 10) / 10
    }
  }
  return out
}

/** 把每项抬到不低于 floor，超出的部分按「相对 floor 的富余量」从其它项扣回，总和不变 */
function floorWeights(weights: number[], floor: number): number[] {
  const n = weights.length
  if (!n || !(floor > 0)) return weights
  const w = [...weights]
  for (let iter = 0; iter <= n + 2; iter++) {
    const below = w.map((v, i) => (v < floor - 1e-9 ? i : -1)).filter((i) => i >= 0)
    if (!below.length) break
    let need = 0
    for (const i of below) {
      need += floor - w[i]
      w[i] = floor
    }
    const above = w.map((v, i) => (v > floor + 1e-9 && !below.includes(i) ? i : -1)).filter((i) => i >= 0)
    if (!above.length) break
    const room = above.reduce((s, i) => s + (w[i] - floor), 0)
    if (room <= 1e-9) break
    const take = Math.min(need, room)
    for (const i of above) w[i] -= take * ((w[i] - floor) / room)
  }
  return w
}

/**
 * 默认核心算法「安全边际与收益平衡（低估高弹优先）」。
 * 输入启用中的标的代码，输出各标的占比（百分比，0.1% 精度，合计 = 100）。
 */
export function balancedWeights(codes: string[]): Record<string, number> {
  const uniq = codes.filter((c, i) => c && codes.indexOf(c) === i)
  const n = uniq.length
  if (!n) return {}
  if (n === 1) return { [uniq[0]]: 100 }

  const scores = uniq.map((c) => scoreOf(c, uniq))
  // 原始分按比例转成 0-100 权重；若全部为 0（全部分位=100）则退化为平均
  const sumScore = scores.reduce((s, x) => s + x.score, 0)
  let weights = scores.map((x) => (sumScore > 0 ? (x.score / sumScore) * 100 : 100 / n))

  const cap = n >= 3 ? MAX_SINGLE_WEIGHT * 100 : 100 / n
  const defIdx = scores.map((x, i) => (x.lowCorr ? i : -1)).filter((i) => i >= 0)
  const nonDefIdx = scores.map((x, i) => (!x.lowCorr ? i : -1)).filter((i) => i >= 0)

  // 0) 单只保底 1%：得分极低（例如分位接近 100%）的标的也保留观察仓，保证有预算铺出网格
  const floorW = Math.min(MIN_SINGLE_WEIGHT, 100 / n)
  weights = floorWeights(weights, floorW)

  // 1) 低相关稳压保底：合计 < 20% 时，将其整体抬到 20%，非稳压资产等比缩到 80%
  if (n >= 2 && defIdx.length && nonDefIdx.length) {
    const defSum = defIdx.reduce((s, i) => s + weights[i], 0)
    if (defSum < DEFENSIVE_FLOOR * 100 - 1e-9) {
      const lift = (DEFENSIVE_FLOOR * 100) / Math.max(defSum, 1e-6)
      const shrink = ((1 - DEFENSIVE_FLOOR) * 100) / Math.max(100 - defSum, 1e-6)
      const next = [...weights]
      for (const i of defIdx) next[i] = weights[i] * lift
      for (const i of nonDefIdx) next[i] = weights[i] * shrink
      weights = next
    }
  }

  // 2) 单标的上限 40%（n≥3）迭代封顶并再分配；若封顶后稳压资产跌破 20%，往返修正
  weights = capWeights(weights, cap)
  for (let round = 0; round < 4 && n >= 2 && defIdx.length && nonDefIdx.length; round++) {
    const defSum = defIdx.reduce((s, i) => s + weights[i], 0)
    if (defSum >= DEFENSIVE_FLOOR * 100 - 1e-6) break
    const lift = (DEFENSIVE_FLOOR * 100) / Math.max(defSum, 1e-6)
    const nonSum = nonDefIdx.reduce((s, i) => s + weights[i], 0)
    const shrink = nonSum > 0 ? ((1 - DEFENSIVE_FLOOR) * 100) / nonSum : 1
    const next = [...weights]
    for (const i of defIdx) next[i] = Math.min(cap, weights[i] * lift)
    for (const i of nonDefIdx) next[i] = weights[i] * shrink
    weights = capWeights(next, cap)
  }

  // 3) 再次归一（防止封顶后合计轻微偏离 100）并保证上限与 0.1% 精度
  const total = weights.reduce((s, v) => s + v, 0)
  if (total > 0) weights = weights.map((v) => (v / total) * 100)
  weights = capWeights(weights, cap)
  const rounded = round100WithCap(weights, cap)

  const map: Record<string, number> = {}
  uniq.forEach((c, i) => (map[c] = rounded[i]))
  return map
}

/** 平均分配（对照模式） */
export function equalWeights(codes: string[]): Record<string, number> {
  const uniq = codes.filter((c, i) => c && codes.indexOf(c) === i)
  if (!uniq.length) return {}
  const pcts = normalizeTo100(uniq.map(() => 1))
  const map: Record<string, number> = {}
  uniq.forEach((c, i) => (map[c] = pcts[i]))
  return map
}

/** 按模式重算所有「启用中」标的的占比；未勾选的保持原值（不参与归一化） */
export function allocatePlans(plans: EtfPlan[], mode: Exclude<AllocMode, 'custom'>): EtfPlan[] {
  const active = plans.filter((p) => p.enabled && p.code)
  if (!active.length) return plans
  const codes = active.map((p) => p.code)
  const map = mode === 'equal' ? equalWeights(codes) : balancedWeights(codes)
  return plans.map((p) => (map[p.code] !== undefined ? { ...p, weightPct: map[p.code] } : p))
}

/**
 * 手动改某只标的占比：其余标的按现有比例「分摊剩下的部分」，
 * 无论怎么拖，启用中标的的占比之和恒为 100%。
 */
export function setPlanWeight(plans: EtfPlan[], code: string, value: number): EtfPlan[] {
  const active = plans.filter((p) => p.enabled)
  if (!active.some((p) => p.code === code)) return plans
  const v = Math.round(clamp(value, 0, 100) * 10) / 10
  const others = active.filter((p) => p.code !== code)
  if (!others.length) return plans.map((p) => (p.code === code ? { ...p, weightPct: 100 } : p))

  const rest = Math.max(0, 100 - v)
  const otherSum = others.reduce((s, p) => s + Math.max(0, p.weightPct), 0)
  // 其余标的按现有比例切分「剩下的 100 − v」
  const fixed = normalizeTo100(others.map((p) => (otherSum > 0 ? Math.max(0, p.weightPct) : 1))).map(
    (x) => Math.round(((x / 100) * rest) * 10) / 10,
  )
  const diff = Math.round((rest - fixed.reduce((s, x) => s + x, 0)) * 10) / 10
  if (diff !== 0 && fixed.length) {
    let idx = 0
    for (let i = 1; i < fixed.length; i++) if (fixed[i] > fixed[idx]) idx = i
    fixed[idx] = Math.round((fixed[idx] + diff) * 10) / 10
  }

  const map: Record<string, number> = { [code]: v }
  others.forEach((p, i) => (map[p.code] = fixed[i]))
  return plans.map((p) => (map[p.code] !== undefined ? { ...p, weightPct: map[p.code] } : p))
}

/** 供 UI 展示：当前组合的分配评分依据 */
export function allocBreakdown(plans: EtfPlan[]): AllocScore[] {
  const codes = plans.filter((p) => p.enabled).map((p) => p.code)
  return codes.map((c) => scoreOf(c, codes))
}
