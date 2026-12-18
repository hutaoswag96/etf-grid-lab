import type { FeeConfig, Trade } from '../types'
import type { PortfolioResult } from './engine'
import { klineOf } from './demoData'
import { calcFee, round2 } from './fee'

/* ============================================================================
 * 演示流水（仅用于预览配对 / 池子流转 / K 线 B/S 标记）
 *  - 价格全部取自该标的「最近 20 根真实 K 线」的 [low, high] 区间：买入贴低位、卖出贴高位
 *  - 日期与 K 线日期严格一致，B/S 三角标记紧贴对应 K 线上下沿
 *  - 行情刷新 / 换标的导致旧演示流水脱离 K 线时，按新 K 线自动重建（见 demoTradesStale）
 * ==========================================================================*/

export const isDemoTrade = (t: Trade) => t.source === 'demo'

const localDate = (iso: string) => {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function buildDemoTrades(portfolio: PortfolioResult, fee: FeeConfig, strategyId: string): Trade[] {
  const out: Trade[] = []
  let seq = 0
  const push = (code: string, net: Trade['net'], side: Trade['side'], price: number, shares: number, date: string) => {
    if (!(price > 0) || shares <= 0 || !date) return
    const p = Number(price.toFixed(4))
    const amount = round2(p * shares)
    out.push({
      id: `demo-${seq++}`,
      strategyId,
      code,
      net,
      side,
      price: p,
      shares,
      fee: calcFee(amount, fee),
      time: new Date(`${date}T14:55:00`).toISOString(),
      note: '演示数据（取自近 20 个交易日真实 K 线区间）',
      source: 'demo',
    })
  }
  const lot = (price: number, amount: number) =>
    Math.max(100, Math.floor(amount / Math.max(price, 0.001) / 100) * 100)
  /** 买入价落在 K 线下沿附近（low~high 的 12%~28% 分位） */
  const nearLow = (b: { low: number; high: number }) => b.low + (b.high - b.low) * 0.18
  /** 卖出价落在 K 线上沿附近（low~high 的 72%~88% 分位） */
  const nearHigh = (b: { low: number; high: number }) => b.low + (b.high - b.low) * 0.82

  portfolio.etfs.forEach((e) => {
    const all = klineOf(e.code)
    if (all.length < 6) return
    const bars = all.slice(-Math.min(20, all.length))
    const n = bars.length
    const at = (frac: number) => bars[Math.min(n - 1, Math.max(0, Math.round(frac * (n - 1))))]

    // 底仓：区间首日低位附近买入（不占备用金池）
    const b0 = at(0)
    push(e.code, 'base', 'buy', nearLow(b0), lot(nearLow(b0), e.baseAmount * 0.6), b0.date)

    // 小网第 1 笔：低位买 → 后一根高位卖（若卖价未高于买价则保持未平仓）
    const b1 = at(0.16)
    const s1 = at(0.42)
    const buy1 = nearLow(b1)
    const sz1 = lot(buy1, e.smallBudget * 0.24)
    push(e.code, 'small', 'buy', buy1, sz1, b1.date)
    const sell1 = nearHigh(s1)
    if (sell1 > buy1) push(e.code, 'small', 'sell', sell1, sz1, s1.date)

    // 小网第 2 笔：低位买入，尚未卖出
    const b2 = at(0.62)
    push(e.code, 'small', 'buy', nearLow(b2), lot(nearLow(b2), e.smallBudget * 0.16), b2.date)

    // 大网：靠近最近几根的相对低位买入，尚未卖出
    const b3 = at(0.8)
    push(e.code, 'large', 'buy', nearLow(b3), lot(nearLow(b3), e.largeBudget * 0.28), b3.date)
  })
  return out
}

/**
 * 旧演示流水是否已脱离当前 K 线：
 *  - 找不到同日期 K 线；或
 *  - 成交价不在该根 K 线的 [low, high] 区间内（行情刷新 / 真实长周期 K 线替换后常见）
 */
export function demoTradesStale(trades: Trade[]): boolean {
  const demo = trades.filter(isDemoTrade)
  if (!demo.length) return false
  for (const t of demo) {
    const bars = klineOf(t.code)
    if (!bars.length) continue
    const d = localDate(t.time)
    const bar = bars.find((b) => b.date === d)
    if (!bar) return true
    if (t.price < bar.low - 1e-6 || t.price > bar.high + 1e-6) return true
  }
  return false
}
