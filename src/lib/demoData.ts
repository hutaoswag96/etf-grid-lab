import type { EtfMeta, KBar } from '../types'
import { ETF_MAP } from './etfRegistry'
import { getSeries } from './marketData'

/* 元数据与相关性已迁至 etfRegistry，这里保留同名导出以兼容既有引用 */
export {
  ETF_MAP,
  DEMO_ETFS,
  BUILTIN_ETFS,
  CORRELATION,
  corrOf,
  CLASSIC_TEMPLATE,
  CATEGORIES,
  CATEGORY_VOL,
  categoryCorr,
  getMeta,
  isCustom,
  listCustom,
  registerEtf,
  updateEtfMeta,
  removeCustomEtf,
  isCorrApprox,
  getCorrOverride,
  setCorrOverride,
  customCorrPairs,
  subscribeMeta,
  applySeries,
  hasRealSeries,
  seriesOf,
  isCorrReal,
  corrSource,
  getCorrOverride as corrOverrideOf,
} from './etfRegistry'

/* --------------------------- 演示 K 线（确定性生成） --------------------------- */
function mulberry32(seed: number) {
  return function () {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function hashCode(code: string) {
  let h = 2166136261
  for (let i = 0; i < code.length; i++) {
    h ^= code.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function gauss(rnd: () => number) {
  let u = 0
  let v = 0
  while (u === 0) u = rnd()
  while (v === 0) v = rnd()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/**
 * 生成近 1 年日 K（250 个交易日）。
 * 用估值百分位反推漂移项：低分位 → 长期下行、当前价接近区间低位；高分位反之。
 * 结果对同一 code 完全确定性，且末根收盘价严格等于参考价。
 */
export function generateKline(meta: EtfMeta, days = 250): KBar[] {
  const rnd = mulberry32(hashCode(meta.code) ^ 0x9e3779b9)
  const sigma = Math.max(0.02, meta.annualVol) / Math.sqrt(252)
  const p = meta.percentile / 100
  const drift = (0.5 - p) * sigma * 0.16

  const closes: number[] = []
  let logp = 0
  for (let i = 0; i < days; i++) {
    logp += drift + gauss(rnd) * sigma
    closes.push(logp)
  }
  const last = closes[closes.length - 1]
  const shifted = closes.map((c) => Math.exp(c - last))
  const scale = meta.refPrice

  const dates: string[] = []
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  while (dates.length < days) {
    const wd = d.getDay()
    if (wd !== 0 && wd !== 6)
      dates.push(
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
      )
    d.setDate(d.getDate() - 1)
  }
  dates.reverse()

  const bars: KBar[] = []
  let prevClose = shifted[0] * scale
  for (let i = 0; i < days; i++) {
    const close = shifted[i] * scale
    const open = prevClose * (1 + gauss(rnd) * sigma * 0.35)
    const hi = Math.max(open, close) * (1 + Math.abs(gauss(rnd)) * sigma * 0.5)
    const lo = Math.min(open, close) * (1 - Math.abs(gauss(rnd)) * sigma * 0.5)
    bars.push({
      date: dates[i],
      open: Number(open.toFixed(4)),
      close: Number(close.toFixed(4)),
      low: Number(lo.toFixed(4)),
      high: Number(hi.toFixed(4)),
      volume: Math.round((0.6 + rnd()) * 5_000_000),
    })
    prevClose = close
  }
  const fix = meta.refPrice / bars[bars.length - 1].close
  return bars.map((b) => ({
    ...b,
    open: Number((b.open * fix).toFixed(4)),
    close: Number((b.close * fix).toFixed(4)),
    low: Number((b.low * fix).toFixed(4)),
    high: Number((b.high * fix).toFixed(4)),
  }))
}

const klineCache = new Map<string, { price: number; vol: number; bars: KBar[] }>()

export function invalidateKline(code?: string) {
  if (code) klineCache.delete(code)
  else klineCache.clear()
}

export function klineOf(code: string): KBar[] {
  const meta = ETF_MAP[code]
  if (!meta) return []
  // 有真实行情序列时优先使用真实 K 线
  const real = getSeries(code)
  if (real?.bars?.length) {
    const bars = real.bars
    const last = bars[bars.length - 1]
    // 盘中实时价常滞后于最后一根日 K 的收盘，统一成同一份价格源
    if (Math.abs(last.close - meta.refPrice) > 1e-9) {
      const patched = bars.slice()
      patched[patched.length - 1] = {
        ...last,
        close: meta.refPrice,
        high: Math.max(last.high, meta.refPrice),
        low: Math.min(last.low, meta.refPrice),
      }
      return patched
    }
    return bars
  }
  const hit = klineCache.get(code)
  // 现价或波动率变更后自动重建，保证 K 线末根与最新参考价一致
  if (hit && hit.price === meta.refPrice && hit.vol === meta.annualVol) return hit.bars
  const bars = generateKline(meta)
  klineCache.set(code, { price: meta.refPrice, vol: meta.annualVol, bars })
  return bars
}

/** 近 20 日涨跌幅（用于 KPI / 列表展示） */
export function recentChange(code: string): number {
  const k = klineOf(code)
  if (k.length < 21) return 0
  return (k[k.length - 1].close - k[k.length - 21].close) / k[k.length - 21].close
}
