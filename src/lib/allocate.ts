import type { AllocMode, EtfPlan } from '../types'
import { ETF_MAP, corrOf } from './etfRegistry'
import { clamp } from './fee'

/* ============================================================================
 * 组合资金比例分配
 *   balanced 智能均衡：波动率反比 × 低估加权 × 低相关加分（每日风险贡献接近，独立/负相关资产偏多）
 *   value    低估优先：历史百分位越低分得越多
 *   equal    平均分配：1/N
 *   custom   自定义：用户拖动滑块后进入
 * 约定：weightPct 之和恒等于 100（仅统计 enabled 的标的），预算 = 总资金 × weightPct/100
 * ==========================================================================*/

export const ALLOC_LABEL: Record<AllocMode, string> = {
  balanced: '智能均衡',
  value: '低估优先',
  equal: '平均分配',
  custom: '自定义',
}

/** 单只标的在指定模式下的相对权重（>0） */
export function rawWeight(
  code: string,
  mode: Exclude<AllocMode, 'custom'>,
  peers: string[] = [],
): number {
  const m = ETF_MAP[code]
  if (!m) return 1
  if (mode === 'equal') return 1
  const p = clamp(m.percentile ?? 50, 0, 100)
  if (mode === 'value') return 100 - p + 10
  const vol = Math.max(0.05, m.annualVol || 0.2)
  const riskW = 1 / vol
  const valueW = 0.6 + 0.9 * (1 - p / 100) // 分位越低越加码：p=0 → 1.5，p=100 → 0.6
  // 低相关加分：与组合内其他标的的平均相关性越低（越独立 / 负相关），权重越高
  // avgCorr = -0.5 → ×1.53 ／ 0 → ×1.25 ／ 0.2 → ×1.14 ／ 0.7 → ×0.87 ／ 1 → ×0.70
  const others = peers.filter((c) => c !== code)
  let corrW = 1
  if (others.length) {
    const avg = others.reduce((s, c) => s + corrOf(code, c), 0) / others.length
    corrW = clamp(1.25 - 0.55 * avg, 0.7, 1.85)
  }
  return riskW * valueW * corrW
}

/** 把一组数值按 0.1% 精度归一化到 100，并把尾差补到最大项 */
function normalizeTo100(raw: number[]): number[] {
  const sum = raw.reduce((s, v) => s + v, 0)
  if (!(sum > 0)) return raw.map(() => Math.round((100 / raw.length) * 10) / 10)
  const out = raw.map((v) => Math.round((v / sum) * 1000) / 10)
  const diff = Math.round((100 - out.reduce((s, v) => s + v, 0)) * 10) / 10
  if (diff !== 0 && out.length) {
    let idx = 0
    for (let i = 1; i < out.length; i++) if (out[i] > out[idx]) idx = i
    out[idx] = Math.round((out[idx] + diff) * 10) / 10
  }
  return out
}

/** 按模式重算所有「启用中」标的的占比；未勾选的保持原值（不参与归一化） */
export function allocatePlans(plans: EtfPlan[], mode: Exclude<AllocMode, 'custom'>): EtfPlan[] {
  const active = plans.filter((p) => p.enabled && p.code)
  if (!active.length) return plans
  const codes = active.map((p) => p.code)
  const pcts = normalizeTo100(active.map((p) => rawWeight(p.code, mode, codes)))
  const map: Record<string, number> = {}
  active.forEach((p, i) => (map[p.code] = pcts[i]))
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
