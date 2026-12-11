import type { CorrelationMatrix, EtfMeta, KBar } from '../types'

/* ------------------------------- 演示标的池 ------------------------------- */
export const DEMO_ETFS: EtfMeta[] = [
  {
    code: '513180',
    name: '华夏恒生科技ETF(QDII)',
    shortName: '恒生科技ETF',
    market: 'HK',
    settlement: 'T+0',
    refPrice: 0.46,
    percentile: 2.3,
    annualVol: 0.32,
    category: '高波科技',
    indexName: '恒生科技指数',
    lotSize: 100,
  },
  {
    code: '159915',
    name: '易方达创业板ETF',
    shortName: '创业板ETF',
    market: 'A',
    settlement: 'T+1',
    refPrice: 2.3,
    percentile: 3.0,
    annualVol: 0.26,
    category: '成长宽基',
    indexName: '创业板指',
    lotSize: 100,
  },
  {
    code: '510500',
    name: '南方中证500ETF',
    shortName: '中证500ETF',
    market: 'A',
    settlement: 'T+1',
    refPrice: 6.54,
    percentile: 34,
    annualVol: 0.21,
    category: '中盘宽基',
    indexName: '中证500',
    lotSize: 100,
  },
  {
    code: '510880',
    name: '华泰柏瑞上证红利ETF',
    shortName: '上证红利ETF',
    market: 'A',
    settlement: 'T+1',
    refPrice: 3.43,
    percentile: 75,
    annualVol: 0.14,
    category: '高股息价值',
    indexName: '上证红利指数',
    lotSize: 100,
  },
  {
    code: '518880',
    name: '华安黄金ETF',
    shortName: '黄金ETF',
    market: 'A',
    settlement: 'T+0',
    refPrice: 5.85,
    percentile: 80,
    annualVol: 0.15,
    category: '商品避险',
    indexName: '上海金 Au99.99',
    lotSize: 100,
  },
]

export const ETF_MAP: Record<string, EtfMeta> = Object.fromEntries(DEMO_ETFS.map((e) => [e.code, e]))

/* ------------------------------ 相关系数矩阵 ------------------------------ */
/** 顺序：513180, 159915, 510500, 510880, 518880 */
const CORR_ROWS: number[][] = [
  /* 513180 */ [1.0, 0.72, 0.62, 0.15, -0.12],
  /* 159915 */ [0.72, 1.0, 0.78, 0.21, -0.06],
  /* 510500 */ [0.62, 0.78, 1.0, 0.42, 0.08],
  /* 510880 */ [0.15, 0.21, 0.42, 1.0, 0.05],
  /* 518880 */ [-0.12, -0.06, 0.08, 0.05, 1.0],
]

export const CORRELATION: CorrelationMatrix = (() => {
  const m: CorrelationMatrix = {}
  DEMO_ETFS.forEach((a, i) => {
    m[a.code] = {}
    DEMO_ETFS.forEach((b, j) => {
      m[a.code][b.code] = CORR_ROWS[i][j]
    })
  })
  return m
})()

export const corrOf = (a: string, b: string): number => {
  if (a === b) return 1
  return CORRELATION[a]?.[b] ?? 0
}

/** 低相关互补经典模板：恒生科技 + 上证红利 + 黄金 */
export const CLASSIC_TEMPLATE = ['513180', '510880', '518880']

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
  const sigma = meta.annualVol / Math.sqrt(252)
  // 分位 → 漂移（保证视觉上与百分位一致）
  const p = meta.percentile / 100
  const drift = (0.5 - p) * sigma * 0.16

  const closes: number[] = []
  let logp = 0
  for (let i = 0; i < days; i++) {
    logp += drift + gauss(rnd) * sigma
    closes.push(logp)
  }
  // 平移到末值 = 0，再映射为价格
  const last = closes[closes.length - 1]
  const shifted = closes.map((c) => Math.exp(c - last))
  const scale = meta.refPrice

  // 交易日日期序列（跳过周末，含今天）
  const dates: string[] = []
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  while (dates.length < days) {
    const wd = d.getDay()
    if (wd !== 0 && wd !== 6) dates.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)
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
  // 严格对齐参考价
  const fix = meta.refPrice / bars[bars.length - 1].close
  return bars.map((b) => ({
    ...b,
    open: Number((b.open * fix).toFixed(4)),
    close: Number((b.close * fix).toFixed(4)),
    low: Number((b.low * fix).toFixed(4)),
    high: Number((b.high * fix).toFixed(4)),
  }))
}

const klineCache = new Map<string, KBar[]>()
export function klineOf(code: string): KBar[] {
  if (!klineCache.has(code)) {
    const meta = ETF_MAP[code]
    if (!meta) return []
    klineCache.set(code, generateKline(meta))
  }
  return klineCache.get(code)!
}

/** 演示用：近 60 日涨跌幅（用于 KPI 卡） */
export function recentChange(code: string): number {
  const k = klineOf(code)
  if (k.length < 21) return 0
  const a = k[k.length - 21].close
  const b = k[k.length - 1].close
  return (b - a) / a
}
