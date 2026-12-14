import type { CorrelationMatrix, EtfCategory, EtfMeta } from '../types'
import { getSeries, guessCategory, guessT0, pearson, saveSeries, type SeriesData } from './marketData'

/* ============================================================================
 * ETF 元数据注册中心
 *  - 内置 5 只跨资产 ETF
 *  - 用户自定义 ETF（持久化到 LocalStorage）
 *  - 相关性：内置精确值 → 用户手动覆盖 → 按资产类别兜底
 * ==========================================================================*/

export const CATEGORIES: EtfCategory[] = ['高波科技', '成长宽基', '中盘宽基', '红利价值', '商品避险', '债券']

/** 类别 → 默认年化波动率（自定义标的未填波动率时使用，保证 K 线形态合理） */
export const CATEGORY_VOL: Record<EtfCategory, number> = {
  高波科技: 0.32,
  成长宽基: 0.26,
  中盘宽基: 0.21,
  红利价值: 0.14,
  商品避险: 0.15,
  债券: 0.05,
}

/** 权益类资产（用于相关性兜底的大类划分） */
const EQUITY: EtfCategory[] = ['高波科技', '成长宽基', '中盘宽基', '红利价值']

export const BUILTIN_ETFS: EtfMeta[] = [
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
    category: '红利价值',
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

/** 兼容旧命名 */
export const DEMO_ETFS = BUILTIN_ETFS

export const ETF_MAP: Record<string, EtfMeta> = Object.fromEntries(BUILTIN_ETFS.map((e) => [e.code, e]))

/* ------------------------------ 内置相关性 ------------------------------ */
/** 顺序：513180, 159915, 510500, 510880, 518880 */
const CORR_ROWS: number[][] = [
  [1.0, 0.72, 0.62, 0.15, -0.12],
  [0.72, 1.0, 0.78, 0.21, -0.06],
  [0.62, 0.78, 1.0, 0.42, 0.08],
  [0.15, 0.21, 0.42, 1.0, 0.05],
  [-0.12, -0.06, 0.08, 0.05, 1.0],
]

export const CORRELATION: CorrelationMatrix = (() => {
  const m: CorrelationMatrix = {}
  BUILTIN_ETFS.forEach((a, i) => {
    m[a.code] = {}
    BUILTIN_ETFS.forEach((b, j) => {
      m[a.code][b.code] = CORR_ROWS[i][j]
    })
  })
  return m
})()

/* --------------------------- 类别兜底相关性 --------------------------- */
/**
 * 同类别 0.75（触发同向提示）
 * 不同权益大类 0.20
 * 股票 vs 商品/债券 -0.10
 * 商品 vs 债券 0.05
 */
export function categoryCorr(a: EtfCategory, b: EtfCategory): number {
  if (a === b) return 0.75
  const ea = EQUITY.includes(a)
  const eb = EQUITY.includes(b)
  if (ea && eb) return 0.2
  if (ea !== eb) return -0.1
  return 0.05
}

/* ------------------------------ 持久化 ------------------------------ */
const K_CUSTOM = 'etf-grid-lab:custom-etfs:v1'
const K_CORR = 'etf-grid-lab:corr-overrides:v1'
const K_OVERRIDE = 'etf-grid-lab:etf-overrides:v1'

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

let corrOverrides: Record<string, number> = {}
let customEtfs: EtfMeta[] = []
/** 内置标的被用户改过的字段（现价 / 分位等），重启后仍然生效 */
let metaOverrides: Record<string, Partial<EtfMeta>> = {}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function persist() {
  try {
    localStorage.setItem(K_CUSTOM, JSON.stringify(customEtfs))
    localStorage.setItem(K_CORR, JSON.stringify(corrOverrides))
    localStorage.setItem(K_OVERRIDE, JSON.stringify(metaOverrides))
  } catch (e) {
    console.warn('[etfRegistry] persist failed', e)
  }
}

/* ------------------------------ 订阅 ------------------------------ */
const listeners = new Set<() => void>()
export function subscribeMeta(cb: () => void) {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
function notify() {
  listeners.forEach((l) => l())
}

/* ------------------------------ 初始化 ------------------------------ */
function hydrate() {
  customEtfs = readJson<EtfMeta[]>(K_CUSTOM, []).filter((m) => m && m.code)
  customEtfs.forEach((m) => {
    // 保留建档时的 custom 标记：自动抓取行情的标的不算「手动录入」
    ETF_MAP[m.code] = { ...m, custom: m.custom ?? true }
  })
  corrOverrides = readJson<Record<string, number>>(K_CORR, {})
  metaOverrides = readJson<Record<string, Partial<EtfMeta>>>(K_OVERRIDE, {})
  // 先把内置标的的覆盖字段合并进来，再合并自定义标的（自定义优先）
  Object.entries(metaOverrides).forEach(([code, patch]) => {
    const base = ETF_MAP[code]
    if (base && !base.custom) Object.assign(base, patch)
  })
  // 旧缓存迁移：把已缓存序列的长周期分位同步到元数据，避免重启后回到 1 年口径的旧值
  Object.keys(ETF_MAP).forEach((code) => {
    const m = ETF_MAP[code]
    const s = getSeries(code)
    if (!m || !s || m.dataSource !== 'remote') return
    if (s.pct3y !== undefined) {
      m.pct3y = s.pct3y
      m.percentile = s.pct3y
    }
    if (s.pct1y !== undefined) m.pct1y = s.pct1y
    if (s.pctAll !== undefined) m.pctAll = s.pctAll
    if (s.sampleDays !== undefined) m.sampleDays = s.sampleDays
    if (s.listedShort !== undefined) m.listedShort = s.listedShort
    if (s.atrPct !== undefined) m.atrPct = s.atrPct
    if (s.histMaxDD !== undefined) m.histMaxDD = s.histMaxDD
    m.pctBasis = 'price'
  })
}
hydrate()

/* ------------------------------ API ------------------------------ */
export const getMeta = (code: string): EtfMeta | undefined => ETF_MAP[code]

export const isCustom = (code: string) => Boolean(ETF_MAP[code]?.custom)

export function listCustom(): EtfMeta[] {
  return customEtfs.map((m) => ETF_MAP[m.code]).filter(Boolean)
}

/** 新增自定义 ETF（同代码覆盖，返回最终 meta） */
export function registerEtf(meta: EtfMeta): EtfMeta {
  // custom 决定是否出现在「手动录入的标的」：自动抓取行情建档的标的不算手动
  const finalMeta: EtfMeta = { ...meta, custom: meta.custom ?? true }
  ETF_MAP[finalMeta.code] = finalMeta
  const idx = customEtfs.findIndex((m) => m.code === finalMeta.code)
  if (idx >= 0) customEtfs[idx] = finalMeta
  else customEtfs.push(finalMeta)
  persist()
  notify()
  return finalMeta
}

/** 更新任意标的字段（自定义标的会同步持久化，内置标的仅内存生效） */
export function updateEtfMeta(code: string, patch: Partial<EtfMeta>) {
  const m = ETF_MAP[code]
  if (!m) return
  Object.assign(m, patch)
  if (m.custom) {
    const idx = customEtfs.findIndex((x) => x.code === code)
    if (idx >= 0) customEtfs[idx] = { ...m }
  }
  metaOverrides[code] = { ...(metaOverrides[code] || {}), ...patch }
  persist()
  notify()
}

export function removeCustomEtf(code: string) {
  delete ETF_MAP[code]
  customEtfs = customEtfs.filter((m) => m.code !== code)
  delete metaOverrides[code]
  persist()
  notify()
}

/** 把拉取到的真实行情写入注册表（并持久化序列与元数据） */
/** 去掉基金公司后缀，得到便于列表展示的短名 */
const FUND_HOUSE = /(华夏|华泰柏瑞|易方达|国泰|南方|嘉实|广发|富国|汇添富|博时|天弘|鹏华|招商|华安|工银瑞信|工银|平安|建信|银华|万家|国联安|景顺长城|中银|中欧|大成|海富通|华宝|西部利得|永赢|国投瑞银|浦银安盛|方正富邦|申万菱信|中信保诚|兴证全球|交银施罗德|摩根|泰康|人保|新华|融通|长城|长信|诺安|前海开源|金鹰|浙商|东财|华富|摩根士丹利|中金|国寿安保)$/

export function applySeries(data: SeriesData): EtfMeta {
  saveSeries(data.code, data)
  const cleanName = (data.name || '')
    .replace(/\(.*\)|（.*）/g, '')
    .replace(FUND_HOUSE, '')
    .trim()
  const shortName = cleanName || `ETF ${data.code}`
  const short = cleanName ? (cleanName.length > 10 ? cleanName.slice(0, 10) : cleanName) : `ETF ${data.code}`
  const patch: Partial<EtfMeta> = {
    name: data.name,
    shortName: short,
    refPrice: data.price,
    prevClose: data.prevClose,
    // 主口径：长周期（3 年，样本不足则全部历史）前复权价格分位，直接驱动底仓公式
    percentile: data.pct3y,
    pct1y: data.pct1y,
    pct3y: data.pct3y,
    pctAll: data.pctAll,
    sampleDays: data.sampleDays,
    firstDate: data.firstDate,
    listedShort: data.listedShort,
    pctBasis: 'price',
    annualVol: data.vol1y,
    atrPct: data.atrPct,
    histMaxDD: data.histMaxDD,
    settlement: guessT0(data.code, data.name) ? 'T+0' : 'T+1',
    market: /^513/.test(data.code) ? 'HK' : 'A',
    dataSource: 'remote',
    updatedAt: data.updatedAt,
  }

  // 首次抓取的代码：直接建档（归入手动池，后续可编辑）
  if (!ETF_MAP[data.code]) {
    registerEtf({
      code: data.code,
      name: data.name || `ETF ${data.code}`,
      shortName: short || data.code,
      market: /^513/.test(data.code) ? 'HK' : 'A',
      settlement: guessT0(data.code, data.name) ? 'T+0' : 'T+1',
      refPrice: data.price,
      percentile: data.pct3y,
      annualVol: data.vol1y,
      category: guessCategory(data.code, data.name),
      indexName: data.name || data.code,
      lotSize: 100,
      // 自动抓取的标的不是「手动录入」，不进离线表单列表
      custom: false,
      pct1y: data.pct1y,
      pct3y: data.pct3y,
      pctAll: data.pctAll,
      sampleDays: data.sampleDays,
      firstDate: data.firstDate,
      listedShort: data.listedShort,
      pctBasis: 'price',
      prevClose: data.prevClose,
      atrPct: data.atrPct,
      histMaxDD: data.histMaxDD,
      dataSource: 'remote',
      updatedAt: data.updatedAt,
    })
    return ETF_MAP[data.code]
  }

  updateEtfMeta(data.code, patch)
  return ETF_MAP[data.code]
}

/** 序列是否真实行情 */
export function hasRealSeries(code: string): boolean {
  return Boolean(getSeries(code)?.bars?.length)
}

/** 序列元信息（用于 UI 展示更新时间 / 来源） */
export function seriesOf(code: string) {
  return getSeries(code)
}

/* ------------------------------ 相关性 ------------------------------ */
/** 真实数据：优先用手动覆盖，其次近 250 日皮尔逊，再退内置矩阵 / 类别兜底 */
export function corrOf(a: string, b: string): number {
  if (a === b) return 1
  const ov = corrOverrides[pairKey(a, b)]
  if (typeof ov === 'number') return ov
  const real = pearson(getSeries(a), getSeries(b))
  if (typeof real === 'number') return real
  const builtin = CORRELATION[a]?.[b]
  if (typeof builtin === 'number') return builtin
  const ma = ETF_MAP[a]
  const mb = ETF_MAP[b]
  if (!ma || !mb) return 0.2
  return categoryCorr(ma.category, mb.category)
}

/** 该相关系数是否来自真实序列计算 */
export function isCorrReal(a: string, b: string): boolean {
  if (a === b) return false
  if (corrOverrides[pairKey(a, b)] !== undefined) return false
  return typeof pearson(getSeries(a), getSeries(b)) === 'number'
}

/** 相关系数来源标签，便于 UI 标注口径 */
export function corrSource(a: string, b: string): 'override' | 'real' | 'builtin' | 'category' {
  // 对角线恒等于 1，不算「类别兜底」
  if (a === b) return 'real'
  if (corrOverrides[pairKey(a, b)] !== undefined) return 'override'
  if (typeof pearson(getSeries(a), getSeries(b)) === 'number') return 'real'
  if (typeof CORRELATION[a]?.[b] === 'number') return 'builtin'
  return 'category'
}

/** 该相关性是否来自「按类别兜底」而非精确历史值 */
export function isCorrApprox(a: string, b: string): boolean {
  return corrSource(a, b) === 'category'
}

export function getCorrOverride(a: string, b: string): number | undefined {
  return corrOverrides[pairKey(a, b)]
}

export function setCorrOverride(a: string, b: string, value: number | null) {
  const k = pairKey(a, b)
  if (value === null || Number.isNaN(value)) delete corrOverrides[k]
  else corrOverrides[k] = Math.max(-1, Math.min(1, value))
  persist()
  notify()
}

/** 低相关互补经典模板：恒生科技 + 上证红利 + 黄金 */
export const CLASSIC_TEMPLATE = ['513180', '510880', '518880']

/** 所有涉及自定义标的的相关性对（用于手动微调） */
export function customCorrPairs(): { a: string; b: string; corr: number; approx: boolean }[] {
  const codes = Object.keys(ETF_MAP)
  const out: { a: string; b: string; corr: number; approx: boolean }[] = []
  for (const cu of customEtfs) {
    for (const other of codes) {
      if (other === cu.code) continue
      out.push({ a: cu.code, b: other, corr: corrOf(cu.code, other), approx: isCorrApprox(cu.code, other) })
    }
  }
  return out
}
