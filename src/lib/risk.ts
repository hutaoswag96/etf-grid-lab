import type { KBar } from '../types'

/* ============================================================================
 * 风险特征（无任何依赖，供行情层与策略层共用，避免循环引用）
 *   atrPct     近 60 日平均真实振幅占比 = mean(TR_i / prevClose)
 *   annualVol  近 250 日日收益标准差 × √252
 *   histMaxDD  全样本真实最大回撤（峰谷法）
 * ==========================================================================*/

export interface RiskFeatures {
  /** 近 60 个交易日平均真实振幅 / 前收（0.023 = 2.3%） */
  atrPct: number
  /** 近 250 日日收益标准差 × √252 */
  annualVol: number
  /** 全样本最大回撤（正数，0.412 = -41.2%） */
  histMaxDD: number
  /** 参与统计的交易日数 */
  sampleDays: number
  /** 是否基于真实行情序列 */
  real: boolean
}

/** 复权断层 / 数据错行造成的单日跳空阈值（ETF 有涨跌停，超过即视为脏数据） */
export const DIRTY_RET = 0.28

export function computeRiskFeatures(bars: KBar[]): Omit<RiskFeatures, 'real'> {
  const n = bars.length
  if (!n) return { atrPct: 0.018, annualVol: 0.22, histMaxDD: 0.3, sampleDays: 0 }

  /* 1) 近 60 日平均真实振幅 ATR%（61 根才能得到 60 个 TR） */
  const seg = bars.slice(-61)
  let trSum = 0
  let trCnt = 0
  for (let i = 1; i < seg.length; i++) {
    const prev = seg[i - 1].close
    const b = seg[i]
    if (!(prev > 0) || !(b.close > 0)) continue
    const chg = b.close / prev - 1
    if (Math.abs(chg) > DIRTY_RET) continue
    // 有真实高低价用真实波幅（含跳空），否则用 |日涨跌幅| × 1.4 估算
    const hasHL = b.high > b.low && b.high > 0 && b.low > 0
    const tr = hasHL ? Math.max(b.high, prev) - Math.min(b.low, prev) : Math.abs(chg) * 1.4 * prev
    trSum += tr / prev
    trCnt++
  }
  const atrPct = trCnt > 0 ? trSum / trCnt : 0.018

  /* 2) 近 250 日年化波动率 */
  const rets: number[] = []
  for (let i = Math.max(1, n - 250); i < n; i++) {
    const prev = bars[i - 1].close
    if (!(prev > 0) || !(bars[i].close > 0)) continue
    const r = bars[i].close / prev - 1
    if (Math.abs(r) > DIRTY_RET) continue
    rets.push(r)
  }
  let annualVol = 0
  if (rets.length > 1) {
    const mean = rets.reduce((s, v) => s + v, 0) / rets.length
    const variance = rets.reduce((s, v) => s + (v - mean) ** 2, 0) / (rets.length - 1)
    annualVol = Math.sqrt(Math.max(0, variance)) * Math.sqrt(252)
  }

  /* 3) 全样本真实最大回撤（峰谷法） */
  let peak = 0
  let maxDD = 0
  for (let i = 0; i < n; i++) {
    const c = bars[i].close
    if (!(c > 0)) continue
    if (i > 0 && Math.abs(c / bars[i - 1].close - 1) > DIRTY_RET) continue
    if (c > peak) peak = c
    if (peak > 0) {
      const dd = (peak - c) / peak
      if (dd > maxDD) maxDD = dd
    }
  }

  return {
    atrPct: Number(atrPct.toFixed(5)),
    annualVol: Number(annualVol.toFixed(4)),
    histMaxDD: Number(maxDD.toFixed(4)),
    sampleDays: n,
  }
}
