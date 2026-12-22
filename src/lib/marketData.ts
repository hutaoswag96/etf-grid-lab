import type { KBar } from '../types'
import { searchCatalog } from './etfCatalog'
import { computeRiskFeatures } from './risk'

/* ============================================================================
 * 行情数据服务
 *  1) 东方财富 push2 / push2his —— 会回显 Origin，静态站点可直接 fetch
 *  2) 东方财富 JSONP —— fetch 被 CORS 拦截时的无跨域兜底
 *  3) 腾讯 ifzq —— 日 K 线备用源（Access-Control-Allow-Origin: *）
 *  4) 用户自建代理（Vercel / Cloudflare Worker，见根目录 api/etf.js）
 * ==========================================================================*/

export const K_PROXY = 'etf-grid-lab:api-proxy:v1'

/** 解析 6 位 ETF 代码 → 交易所 / 东方财富 secid */
export function parseCode(input: string): { code: string; exchange: 'sh' | 'sz'; secid: string } | null {
  const code = String(input).trim().replace(/\D/g, '')
  if (!/^\d{6}$/.test(code)) return null
  const head = code[0]
  const exchange: 'sh' | 'sz' = head === '5' || head === '6' ? 'sh' : 'sz'
  const secid = `${exchange === 'sh' ? 1 : 0}.${code}`
  return { code, exchange, secid }
}

export function symbolOf(code: string): string {
  const p = parseCode(code)
  return p ? `${p.exchange}${p.code}` : code
}

/** 常见 T+0 ETF 判断：跨境(QDII) / 商品 / 债券 / 货币 */
export function guessT0(code: string, name = ''): boolean {
  if (/^(513|518|511|501|506)/.test(code)) return true
  if (/^159(9|0[0-9]{2})/.test(code) && /黄金|白银|原油|豆粕|有色|商品|国债|债券|信用|货币|短融|现金/.test(name)) return true
  return /黄金|白银|原油|豆粕|有色|商品|国债|债券|信用债|货币|短融|恒生|港股|香港|纳斯达克|标普|道琼斯|德国|法国|日经|东南亚|中概|海外|亚太|美国|印度|越南|沙特|日韩|QDII/i.test(
    name,
  )
}

/** 按名称猜资产类别（用于首次抓取时初始化） */
export function guessCategory(code: string, name = ''): '高波科技' | '成长宽基' | '中盘宽基' | '红利价值' | '商品避险' | '债券' {
  // 黄金股 / 矿业股是权益，不是商品期货
  if (/黄金股|金矿|矿业/i.test(name)) return '成长宽基'
  if (/黄金|白银|原油|豆粕|有色|商品|能源化工/i.test(name)) return '商品避险'
  if (/国债|债券|信用|短融|城投|政金/i.test(name)) return '债券'
  if (/红利|价值|低波|高股息|银行|公用|电力|煤炭|公路|港口|水务/i.test(name)) return '红利价值'
  if (/半导体|芯片|科技|科创|人工智能|云计算|游戏|创新药|纳斯达克|标普|恒生科技/i.test(name)) return '高波科技'
  if (/中证500|中证1000|中盘|创业板|成长/i.test(name) || code.startsWith('1599')) return '中盘宽基'
  return '成长宽基'
}

/** 基金公司后缀，用于把「证券ETF国泰」清洗成「证券ETF」 */
const FUND_HOUSE =
  /(华夏|华泰柏瑞|易方达|国泰|南方|嘉实|广发|富国|汇添富|博时|天弘|鹏华|招商|华安|工银瑞信|工银|平安|建信|银华|万家|国联安|景顺长城|中银|中欧|大成|海富通|华宝|西部利得|永赢|国投瑞银|浦银安盛|方正富邦|申万菱信|中信保诚|兴证全球|交银施罗德|摩根士丹利|摩根|泰康|人保|新华|融通|长城|长信|诺安|前海开源|金鹰|浙商|东财|华富|中金|国寿安保|华商|民生加银|中加|德邦|红土|恒生前海|兴银|东吴|汇安|蜂巢|惠升|尚正|天治|益民|九泰|国金|华润元大|中信建投|山西|湘财|财通|东方|光大|富荣|金信|中航|国海富兰克林|汇丰晋信|上投摩根|太平|华泰证券资管)$/

/** 去掉基金公司后缀与括号注释，得到列表用的短名 */
export function cleanEtfName(raw: string, code = ''): string {
  const cleaned = String(raw || '')
    .replace(/\(.*\)|（.*）/g, '')
    .replace(FUND_HOUSE, '')
    .trim()
  if (!cleaned) return code ? `ETF ${code}` : 'ETF'
  return cleaned.length > 10 ? cleaned.slice(0, 10) : cleaned
}

export interface EtfSearchItem {
  code: string
  /** 接口返回的原始名，可能带基金公司后缀 */
  name: string
  /** 清洗后的短名 */
  shortName: string
  secid: string
  category: '高波科技' | '成长宽基' | '中盘宽基' | '红利价值' | '商品避险' | '债券'
  /** remote=在线搜索命中，local=本地名册兜底 */
  source: 'remote' | 'local'
  /** 本地名册命中时的提示（例如该标的可能停牌/改名） */
  note?: string
}

export interface QuoteData {
  code: string
  name: string
  price: number
  prevClose: number
  changePct?: number
  /** 当日最高 / 最低（实时快照通道） */
  high?: number
  low?: number
  /** 交易时点（ISO），来自行情时间戳 */
  time?: string
}

export interface SeriesData {
  code: string
  name: string
  bars: KBar[]
  /** 最新日收益率序列（与 bars 对齐，首日缺失） */
  returns: { date: string; ret: number }[]
  vol1y: number
  /** 近 60 日平均真实振幅占比（0.023 = 2.3%） */
  atrPct: number
  /** 全样本真实最大回撤（正数，0.42 = -42%） */
  histMaxDD: number
  /** 近 250 日价格分位（%） */
  pct1y: number
  /** 近 750 日价格分位（%）；样本不足 750 支时等同于全部历史 */
  pct3y: number
  /** 全部样本价格分位（%） */
  pctAll: number
  /** 参与分位计算的交易日数量 */
  sampleDays: number
  /** 序列首日（YYYY-MM-DD） */
  firstDate: string
  /** 上市不满 3 年（样本 < 750 支） */
  listedShort: boolean
  price: number
  prevClose: number
  source: 'eastmoney' | 'tencent' | 'proxy'
  updatedAt: string
}

/* ------------------------------ 基础工具 ------------------------------ */
export function getProxy(): string {
  try {
    const saved = localStorage.getItem(K_PROXY)
    if (saved) return saved
  } catch {
    /* ignore */
  }
  return (import.meta as any).env?.VITE_API_PROXY || ''
}

export function setProxy(url: string) {
  try {
    if (url) localStorage.setItem(K_PROXY, url)
    else localStorage.removeItem(K_PROXY)
  } catch {
    /* ignore */
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, label = 'timeout'): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label)), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

/** JSONP：绕过 CORS，把回调挂到 window 上 */
function jsonp(url: string, cbParam = 'cb', timeout = 12000): Promise<any> {
  return new Promise((resolve, reject) => {
    const name = `__etf_cb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const script = document.createElement('script')
    const cleanup = () => {
      try {
        delete (window as any)[name]
      } catch {
        ;(window as any)[name] = undefined
      }
      script.remove()
      clearTimeout(timer)
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('JSONP 超时'))
    }, timeout)
    ;(window as any)[name] = (data: any) => {
      cleanup()
      resolve(data)
    }
    script.onerror = () => {
      cleanup()
      reject(new Error('JSONP 加载失败'))
    }
    script.src = `${url}${url.includes('?') ? '&' : '?'}${cbParam}=${name}`
    document.head.appendChild(script)
  })
}

async function fetchJson(url: string, timeout = 12000): Promise<any> {
  const res = await withTimeout(fetch(url, { mode: 'cors', credentials: 'omit' }), timeout, '请求超时')
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    // 个别接口返回 JSONP 包裹
    const m = text.match(/^[^(]*\((.*)\)[^)]*$/s)
    if (m) return JSON.parse(m[1])
    throw new Error('返回数据解析失败')
  }
}

/** 通过自建代理转发（自动带上目标 URL 参数） */
async function viaProxy<T>(target: string, pick: (j: any) => T, timeout = 15000): Promise<T> {
  const proxy = getProxy()
  if (!proxy) throw new Error('未配置代理')
  const url = `${proxy}${proxy.includes('?') ? '&' : '?'}url=${encodeURIComponent(target)}`
  const j = await fetchJson(url, timeout)
  return pick(j)
}

/** 腾讯实时行情（GBK 编码，需按 ArrayBuffer 解码） */
async function fetchTencentQuote(symbol: string): Promise<QuoteData | null> {
  try {
    const res = await withTimeout(fetch(`https://qt.gtimg.cn/q=${symbol}`, { mode: 'cors' }), 10000, '腾讯行情超时')
    if (!res.ok) return null
    const buf = await res.arrayBuffer()
    let text = ''
    try {
      text = new TextDecoder('gbk').decode(buf)
    } catch {
      text = new TextDecoder().decode(buf)
    }
    const m = text.match(/="([\s\S]*)"/)
    if (!m) return null
    const f = m[1].split('~')
    const price = Number(f[3])
    const prev = Number(f[4])
    if (!(price > 0)) return null
    let name = (f[1] || '').trim()
    if (name.includes('\uFFFD')) name = ''
    const high = Number(f[33])
    const low = Number(f[34])
    return {
      code: (f[2] || '').trim(),
      name,
      price: Number(price.toFixed(4)),
      prevClose: Number((prev > 0 ? prev : price).toFixed(4)),
      changePct: Number.isFinite(Number(f[32])) ? Number(f[32]) : undefined,
      high: Number.isFinite(high) && high > 0 ? high : undefined,
      low: Number.isFinite(low) && low > 0 ? low : undefined,
      time: new Date().toISOString(),
    }
  } catch {
    return null
  }
}

/* ------------------------------ 接口地址 ------------------------------ */
const EM_RT = (secid: string) =>
  `https://push2.eastmoney.com/api/qt/stock/get?secid=${secid}&fields=f43,f57,f58,f59,f60,f170&ut=fa5fd1943c7b386f172d6893dbfba10b`

const EM_KLINE = (secid: string, lmt: number) =>
  `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57&klt=101&fqt=1&end=20500101&lmt=${lmt}`

const TX_KLINE = (symbol: string, lmt: number) =>
  `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,,,${lmt},qfq`

/** 东方财富代码/名称联想搜索（支持中文、拼音首字母、部分代码） */
const EM_SEARCH = (kw: string, count = 20) =>
  `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(
    kw,
  )}&type=14&token=D43BF722C8E33BDC906FB84D85E326E8&count=${count}`

/* ------------------------------ 解析器 ------------------------------ */
function pickRealtime(j: any, code: string): QuoteData {
  const d = j?.data?.diff?.[0] || j?.data
  if (!d) throw new Error('无行情数据')
  const dec = Number(d.f59 ?? 3)
  const factor = Math.pow(10, Number.isFinite(dec) ? dec : 3)
  const price = Number(d.f43) / factor
  const prevClose = Number(d.f60) / factor
  if (!Number.isFinite(price) || price <= 0) throw new Error('行情价格无效')
  return {
    code: String(d.f57 ?? code),
    name: String(d.f58 ?? '').trim(),
    price: Number(price.toFixed(4)),
    prevClose: Number((Number.isFinite(prevClose) && prevClose > 0 ? prevClose : price).toFixed(4)),
    changePct: Number.isFinite(Number(d.f170)) ? Number(d.f170) / 100 : undefined,
  }
}

/** 统一整理：按日期升序、去重、剔除无效价（ETF 历史常因复权/停牌出现乱序或空行） */
function normalizeBars(bars: KBar[]): KBar[] {
  const seen = new Set<string>()
  const out: KBar[] = []
  for (const b of bars) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date))) continue
    if (!(b.close > 0) || !Number.isFinite(b.close)) continue
    if (seen.has(b.date)) continue
    seen.add(b.date)
    out.push({
      date: b.date,
      open: b.open > 0 ? b.open : b.close,
      high: Math.max(b.high > 0 ? b.high : b.close, b.close),
      low: Math.min(b.low > 0 ? b.low : b.close, b.close),
      close: b.close,
      volume: Number.isFinite(b.volume) ? b.volume : 0,
    })
  }
  out.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0))
  return out
}

function pickEastmoneyKline(j: any): { name: string; bars: KBar[] } {
  const d = j?.data
  if (!d?.klines?.length) throw new Error('无 K 线数据')
  const bars: KBar[] = d.klines.map((line: string) => {
    const [date, open, close, high, low, volume] = line.split(',')
    return {
      date,
      open: Number(open),
      high: Number(high),
      low: Number(low),
      close: Number(close),
      volume: Number(volume),
    }
  })
  return { name: String(d.name ?? '').trim(), bars: normalizeBars(bars) }
}

function pickTencentKline(j: any, symbol: string): { name: string; bars: KBar[] } {
  const node = j?.data?.[symbol]
  const rows: any[] = node?.qfqday || node?.day || []
  if (!rows.length) throw new Error('无 K 线数据')
  const bars: KBar[] = rows.map((r: any[]) => ({
    date: String(r[0]),
    open: Number(r[1]),
    close: Number(r[2]),
    high: Number(r[3]),
    low: Number(r[4]),
    volume: Number(r[5]),
  }))
  return { name: '', bars: normalizeBars(bars) }
}

/* ------------------------------ 统计计算 ------------------------------ */
export function computeStats(bars: KBar[], price: number, prevClose: number) {
  const sorted = normalizeBars(bars)
  const returns: { date: string; ret: number }[] = []
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1].close
    const b = sorted[i].close
    if (a > 0 && b > 0) returns.push({ date: sorted[i].date, ret: b / a - 1 })
  }

  // 年化波动率：近 250 个交易日日收益标准差 × √252
  const last = returns.slice(-250).map((r) => r.ret)
  const mean = last.reduce((s, v) => s + v, 0) / (last.length || 1)
  const variance = last.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, last.length - 1)
  const vol1y = Math.sqrt(Math.max(0, variance)) * Math.sqrt(252)

  // 复权断层 / 数据错行会让单日涨跌超过 28%（ETF 有涨跌停，真实波动不可能到这），
  // 这类日期的收盘价不参与分位统计，避免把整段历史算歪。
  const dirty = new Set<number>()
  for (let i = 1; i < sorted.length; i++) {
    const r = sorted[i].close / sorted[i - 1].close - 1
    if (Math.abs(r) > 0.28) dirty.add(i)
  }
  const cleanCloses = sorted
    .map((b, i) => (dirty.has(i) ? NaN : b.close))
    .filter((c) => Number.isFinite(c) && c > 0)

  const cur =
    Number.isFinite(price) && price > 0 ? price : cleanCloses[cleanCloses.length - 1] || prevClose

  // 风险特征：60 日均振幅 + 全样本最大回撤（与策略层的智能网格共用同一套口径）
  const risk = computeRiskFeatures(sorted)

  /** 历史收盘价中 ≤ 当前价的天数占比（0=历史最低附近，100=历史最高附近） */
  const rank = (window: number) => {
    const arr = window > 0 ? cleanCloses.slice(-window) : cleanCloses
    if (!arr.length) return 50
    const below = arr.filter((c) => c <= cur).length
    return Number(((below / arr.length) * 100).toFixed(1))
  }

  return {
    returns,
    vol1y: Number(vol1y.toFixed(4)),
    atrPct: risk.atrPct,
    histMaxDD: risk.histMaxDD,
    pct1y: rank(250),
    pct3y: rank(750),
    pctAll: rank(0),
    sampleDays: cleanCloses.length,
    firstDate: sorted[0]?.date ?? '',
    listedShort: cleanCloses.length < 750,
  }
}

/* ------------------------------ 主流程 ------------------------------ */
/**
 * 拉取单只 ETF 的行情 + 近 750 日（约 3 年）日 K，并计算波动率与价格百分位。
 * 依次尝试：直连东方财富 → JSONP → 自建代理 → 腾讯 K 线兜底
 */
export async function fetchEtfSeries(input: string): Promise<SeriesData> {
  const parsed = parseCode(input)
  if (!parsed) throw new Error('请输入 6 位 ETF 代码')
  const { code, secid } = parsed
  const symbol = symbolOf(code)

  let quote: QuoteData | null = null
  let name = ''
  let bars: KBar[] = []
  let source: SeriesData['source'] = 'eastmoney'

  const errors: string[] = []

  /* 1) 直连（东方财富会回显 Origin，静态站点可直接跨域） */
  try {
    const j = await fetchJson(`${EM_RT(secid)}`)
    quote = pickRealtime(j, code)
    name = quote.name
  } catch (e: any) {
    errors.push(`行情直连: ${e?.message ?? e}`)
  }
  try {
    const j = await fetchJson(`${EM_KLINE(secid, 1250)}`, 15000)
    const r = pickEastmoneyKline(j)
    bars = r.bars
    if (!name) name = r.name
  } catch (e: any) {
    errors.push(`K线直连: ${e?.message ?? e}`)
  }

  /* 2) JSONP 兜底（无 CORS 场景） */
  if (!bars.length) {
    try {
      const j = await jsonp(EM_KLINE(secid, 1250))
      const r = pickEastmoneyKline(j)
      bars = r.bars
      name = name || r.name
      source = 'eastmoney'
    } catch (e: any) {
      errors.push(`K线JSONP: ${e?.message ?? e}`)
    }
  }
  if (!quote) {
    try {
      const j = await jsonp(EM_RT(secid))
      quote = pickRealtime(j, code)
      name = name || quote.name
    } catch (e: any) {
      errors.push(`行情JSONP: ${e?.message ?? e}`)
    }
  }

  /* 3) 腾讯兜底：实时行情（GBK）+ 日 K */
  if (!quote) {
    const tq = await fetchTencentQuote(symbol)
    if (tq) {
      quote = tq
      name = name || tq.name
      if (source === 'eastmoney' && !bars.length) source = 'tencent'
    } else {
      errors.push('腾讯行情: 无数据')
    }
  }
  if (!bars.length) {
    try {
      const j = await fetchJson(TX_KLINE(symbol, 750), 15000)
      const r = pickTencentKline(j, symbol)
      bars = r.bars
      source = 'tencent'
    } catch (e: any) {
      errors.push(`腾讯K线: ${e?.message ?? e}`)
    }
  }

  /* 4) 自建代理（跨域全被拦时的最后兜底） */
  if (!bars.length || !quote) {
    try {
      if (!bars.length) {
        const r = await viaProxy(EM_KLINE(secid, 1250), (j) => pickEastmoneyKline(j))
        bars = r.bars
        name = name || r.name
        source = 'proxy'
      }
      if (!quote) {
        quote = await viaProxy(EM_RT(secid), (j) => pickRealtime(j, code))
        name = name || quote!.name
      }
    } catch (e: any) {
      errors.push(`代理: ${e?.message ?? e}`)
    }
  }

  if (!bars.length) {
    throw new Error(`行情获取失败（${errors.slice(-2).join('；') || '网络不可用'}）`)
  }

  const lastClose = bars[bars.length - 1].close
  const price = quote?.price ?? lastClose
  const prevClose = quote?.prevClose ?? bars[bars.length - 2]?.close ?? lastClose
  const stats = computeStats(bars, price, prevClose)
  bars = normalizeBars(bars)

  return {
    code,
    name: name || `ETF ${code}`,
    bars,
    returns: stats.returns,
    vol1y: stats.vol1y,
    atrPct: stats.atrPct,
    histMaxDD: stats.histMaxDD,
    pct1y: stats.pct1y,
    pct3y: stats.pct3y,
    pctAll: stats.pctAll,
    sampleDays: stats.sampleDays,
    firstDate: stats.firstDate,
    listedShort: stats.listedShort,
    price,
    prevClose,
    source,
    updatedAt: new Date().toISOString(),
  }
}

/* ------------------------------ 序列缓存 ------------------------------ */
const K_SERIES = 'etf-grid-lab:series:v1'

type SeriesStore = Record<string, SeriesData>

let store: SeriesStore | null = null

export function loadSeries(): SeriesStore {
  if (store) return store
  try {
    store = JSON.parse(localStorage.getItem(K_SERIES) || '{}') as SeriesStore
  } catch {
    store = {}
  }
  return store!
}

export function saveSeries(code: string, data: SeriesData) {
  const s = loadSeries()
  s[code] = data
  try {
    localStorage.setItem(K_SERIES, JSON.stringify(s))
  } catch (e) {
    console.warn('[marketData] 本地存储已满，跳过缓存', e)
  }
}

export function getSeries(code: string): SeriesData | undefined {
  return loadSeries()[code]
}

export function clearSeries(code?: string) {
  const s = loadSeries()
  if (code) delete s[code]
  else Object.keys(s).forEach((k) => delete s[k])
  try {
    localStorage.setItem(K_SERIES, JSON.stringify(s))
  } catch {
    /* ignore */
  }
}

/* ------------------------------ 相关性 ------------------------------ */
/** 两个序列按日期对齐后计算皮尔逊相关系数 */
export function pearson(a?: SeriesData, b?: SeriesData): number | null {
  if (!a || !b || a.code === b.code) return null
  const map = new Map(b.returns.map((r) => [r.date, r.ret]))
  const pairs: [number, number][] = []
  for (const r of a.returns) {
    const v = map.get(r.date)
    if (v !== undefined) pairs.push([r.ret, v])
  }
  if (pairs.length < 30) return null
  // 只取最近 250 个共同交易日（不足则用全部共同交易日）
  const use = pairs.slice(-250)
  const n = use.length
  const mx = use.reduce((s, p) => s + p[0], 0) / n
  const my = use.reduce((s, p) => s + p[1], 0) / n
  let num = 0
  let dx = 0
  let dy = 0
  for (const [x, y] of use) {
    num += (x - mx) * (y - my)
    dx += (x - mx) ** 2
    dy += (y - my) ** 2
  }
  if (dx <= 0 || dy <= 0) return null
  return Number((num / Math.sqrt(dx * dy)).toFixed(3))
}

/* ------------------------------ 模糊搜索 ------------------------------ */
/** 是否沪深场内 ETF：6 位代码 + 沪(1)/深(0) 市场 + 名称含 ETF */
function isAshareEtf(row: any): boolean {
  const code = String(row?.Code ?? '')
  if (!/^\d{6}$/.test(code)) return false
  const mkt = String(row?.QuoteID ?? '').split('.')[0]
  if (mkt !== '1' && mkt !== '0') return false
  return /ETF/i.test(String(row?.Name ?? ''))
}

function pickSearch(j: any): EtfSearchItem[] {
  const rows = j?.QuotationCodeTable?.Data ?? j?.Data ?? []
  if (!Array.isArray(rows)) return []
  const seen = new Set<string>()
  const out: EtfSearchItem[] = []
  for (const r of rows) {
    if (!isAshareEtf(r)) continue
    const code = String(r.Code)
    if (seen.has(code)) continue
    seen.add(code)
    const mkt = String(r.QuoteID).split('.')[0]
    const name = String(r.Name)
    out.push({
      code,
      name,
      shortName: cleanEtfName(name, code),
      secid: `${mkt}.${code}`,
      category: guessCategory(code, name),
      source: 'remote',
    })
  }
  return out.slice(0, 12)
}

/**
 * 中文 / 拼音 / 代码片段 → ETF 候选列表。
 * 依次尝试：腾讯联想（浏览器可直连）→ 东财搜索 JSONP → 自建代理 → 本地静态名册。
 */
export async function searchEtf(
  keyword: string,
): Promise<{ items: EtfSearchItem[]; source: 'remote' | 'local'; note?: string }> {
  const kw = keyword.trim()
  if (!kw) return { items: [], source: 'local' }

  const localOf = (): EtfSearchItem[] =>
    searchCatalog(kw).map<EtfSearchItem>((e) => ({
      code: e.code,
      name: e.name,
      shortName: cleanEtfName(e.name, e.code),
      secid: `1.${e.code}`,
      category: e.category,
      source: 'local',
    }))

  /** 在线结果为主，本地名册补足（拼音短词在线结果常偏少） */
  const merge = (remote: EtfSearchItem[]): EtfSearchItem[] => {
    const seen = new Set(remote.map((i) => i.code))
    const extra = localOf().filter((i) => !seen.has(i.code))
    return [...remote, ...extra].slice(0, 14)
  }

  const tencent = await searchTencentSuggest(kw)
  if (tencent.length) return { items: merge(tencent), source: 'remote' }

  try {
    const j = await jsonp(EM_SEARCH(kw), 'cb', 8000)
    const items = pickSearch(j)
    if (items.length) return { items: merge(items), source: 'remote' }
  } catch {
    /* 落到下一层 */
  }

  try {
    const j = await viaProxy(EM_SEARCH(kw), (x) => x, 10000)
    const items = pickSearch(j)
    if (items.length) return { items: merge(items), source: 'remote' }
  } catch {
    /* 落到下一层 */
  }

  const local = localOf()
  return {
    items: local,
    source: 'local',
    note: local.length ? '搜索服务不可达，已用本地名册匹配（行情仍会实时抓取）' : '未找到匹配的 ETF',
  }
}

/**
 * 腾讯联想搜索：`smartbox.gtimg.cn/s3?q=中文` 返回一段 `v_hint="sh~513180~恒生科技ETF华夏~hskjetfhx~QDII-ETF^..."`
 * 用 script 注入读取全局变量即可，不受 CORS 限制（实测浏览器可直连）。
 */
function searchTencentSuggest(keyword: string, timeout = 8000): Promise<EtfSearchItem[]> {
  return new Promise((resolve) => {
    const w = window as any
    const script = document.createElement('script')
    let done = false
    const finish = (items: EtfSearchItem[]) => {
      if (done) return
      done = true
      clearTimeout(timer)
      script.remove()
      try {
        delete w.v_hint
      } catch {
        w.v_hint = undefined
      }
      resolve(items)
    }
    const timer = setTimeout(() => finish([]), timeout)
    script.onload = () => finish(parseTencentHint(w.v_hint))
    script.onerror = () => finish([])
    w.v_hint = undefined
    script.src = `https://smartbox.gtimg.cn/s3/?q=${encodeURIComponent(keyword)}&t=all&c=1`
    document.head.appendChild(script)
  })
}

function parseTencentHint(raw: any): EtfSearchItem[] {
  const text = String(raw ?? '')
  if (!text) return []
  const seen = new Set<string>()
  const out: EtfSearchItem[] = []
  for (const line of text.split('^')) {
    const f = line.split('~')
    if (f.length < 5) continue
    const [mkt, code, name, , type] = f
    if (!/^\d{6}$/.test(code)) continue
    if (!/^(sh|sz)$/.test(mkt)) continue
    // 只留场内 ETF：类型为 ETF / QDII-ETF / LOF(ETF) 之类
    if (!/ETF/i.test(type)) continue
    if (seen.has(code)) continue
    seen.add(code)
    out.push({
      code,
      name,
      shortName: cleanEtfName(name, code),
      secid: `${mkt === 'sh' ? 1 : 0}.${code}`,
      category: guessCategory(code, name),
      source: 'remote',
    })
  }
  return out.slice(0, 12)
}

/* ====================== 5 分钟 K 线（自动记账引擎用） ====================== */
export interface FiveMinBar {
  /** 东财口径时间字符串（如 2026-12-15 13:50） */
  time: string
  /** 该 K 线的结束时间（毫秒时间戳，+08:00 解析） */
  ts: number
  open: number
  high: number
  low: number
  close: number
  volume: number
  /** 1m=精细回放；5m=缺口兜底；缺省按 5m 处理（老存档） */
  granularity?: 1 | 5
}

const EM_UT = 'fa5fd1943c7b386f172d6893dbfba10b'

/** 东财 5 分钟 K 线（klt=5, fqt=1 前复权） */
const EM_KLINE_5M = (secid: string, lmt = 1000) =>
  `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57&klt=5&fqt=1&end=20500101&lmt=${lmt}&ut=${EM_UT}`

/** 东财 1 分钟 K 线（klt=1, fqt=1）：实测当日全部分钟柱，忽略 lmt */
const EM_KLINE_1M = (secid: string) =>
  `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57&klt=1&fqt=1&end=20500101&lmt=1000&ut=${EM_UT}`

/** 东财分时接口（ndays=1 当日 / ndays=5 近 5 日，含 OHLC，1m K 线兜底） */
const EM_TRENDS2 = (secid: string, ndays: number) =>
  `https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=${ndays}&iscr=0&fqt=1&ut=${EM_UT}`

/** 批量实时快照：f2=现价 f3=涨跌幅(×100) f15=高 f16=低 f18=昨收 */
const EM_ULIST = (secids: string[]) =>
  `https://push2.eastmoney.com/api/qt/ulist.np/get?secids=${secids.join(',')}&fields=f12,f13,f14,f2,f3,f15,f16,f18,f59&ut=${EM_UT}`

/** 腾讯 5 分钟 K 线（兜底） */
const TX_KLINE_5M = (symbol: string, lmt = 800) =>
  `https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${symbol},m5,,${lmt}`

function parseCnTime(s: string): number {
  const m = String(s).match(/^(\d{4})-?(\d{2})-?(\d{2})[ T]?(\d{2}):?(\d{2})/)
  if (!m) return NaN
  return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+08:00`).getTime()
}

function pickEmKline5(j: any): FiveMinBar[] {
  const rows: string[] = j?.data?.klines
  if (!Array.isArray(rows)) return []
  const out: FiveMinBar[] = []
  for (const line of rows) {
    const f = String(line).split(',')
    if (f.length < 6) continue
    const ts = parseCnTime(f[0])
    const open = Number(f[1])
    const close = Number(f[2])
    const high = Number(f[3])
    const low = Number(f[4])
    const volume = Number(f[5]) || 0
    if (!Number.isFinite(ts) || !(open > 0) || !(close > 0)) continue
    out.push({
      time: f[0],
      ts,
      open,
      close,
      high: Math.max(high, open, close),
      low: Math.min(low > 0 ? low : open, open, close),
      volume,
      granularity: 5,
    })
  }
  return out.sort((a, b) => a.ts - b.ts)
}

function pickTencentKline5(j: any, symbol: string): FiveMinBar[] {
  const data = j?.data?.[symbol]
  const rows: any[] = data?.m5 || data?.m5kline || []
  if (!Array.isArray(rows)) return []
  const out: FiveMinBar[] = []
  for (const r of rows) {
    if (!Array.isArray(r) || r.length < 6) continue
    const ts = parseCnTime(String(r[0]))
    const open = Number(r[1])
    const close = Number(r[2])
    const high = Number(r[3])
    const low = Number(r[4])
    const volume = Number(r[5]) || 0
    if (!Number.isFinite(ts) || !(open > 0) || !(close > 0)) continue
    out.push({
      time: `${String(r[0]).slice(0, 4)}-${String(r[0]).slice(4, 6)}-${String(r[0]).slice(6, 8)} ${String(r[0]).slice(8, 10)}:${String(r[0]).slice(10, 12)}`,
      ts,
      open,
      close,
      high: Math.max(high, open, close),
      low: Math.min(low > 0 ? low : open, open, close),
      volume,
      granularity: 5,
    })
  }
  return out.sort((a, b) => a.ts - b.ts)
}

/**
 * 拉取单只 ETF 的 5 分钟 K 线：东财直连 → 东财 JSONP → 腾讯 m5 → 自建代理。
 * 仅对已启用策略的标的调用，不请求全市场。
 */
export async function fetchFiveMinBars(
  input: string,
  opts?: { sinceMs?: number; now?: number },
): Promise<FiveMinBar[]> {
  const parsed = parseCode(input)
  if (!parsed) throw new Error('请输入 6 位 ETF 代码')
  const { secid } = parsed
  const symbol = symbolOf(parsed.code)
  const now = opts?.now ?? Date.now()
  const sinceMs = opts?.sinceMs
  // 多日同步：按距上次同步的时间跨度放大 lmt（5 分钟一根，额外留 160 根缓冲），上限 5000 根
  let lmt = 1000
  if (typeof sinceMs === 'number' && Number.isFinite(sinceMs) && sinceMs < now) {
    const slots = Math.ceil((now - sinceMs) / 300000)
    lmt = Math.min(5000, Math.max(1000, slots + 160))
  }
  const emUrl = EM_KLINE_5M(secid, lmt)

  try {
    const j = await fetchJson(emUrl, 15000)
    const bars = pickEmKline5(j)
    if (bars.length) return bars
  } catch {
    /* 继续兜底 */
  }
  try {
    const j = await jsonp(emUrl, 'cb', 10000)
    const bars = pickEmKline5(j)
    if (bars.length) return bars
  } catch {
    /* 继续兜底 */
  }
  let txBars: FiveMinBar[] = []
  try {
    const j = await fetchJson(TX_KLINE_5M(symbol), 15000)
    const bars = pickTencentKline5(j, symbol)
    if (bars.length) {
      // 腾讯 m5 单次最多约 320 根（≈6.5 个交易日）：若明显截断（早于 lastSyncedAt）先试代理拿完整区间
      const truncated = typeof sinceMs === 'number' && Number.isFinite(sinceMs) && bars.length >= 300 && bars[0].ts > sinceMs + 5 * 60 * 1000
      if (!truncated) return bars
      txBars = bars
    }
  } catch {
    /* 继续兜底 */
  }
  try {
    const bars = await viaProxy(emUrl, pickEmKline5)
    if (bars.length) return bars
  } catch {
    /* ignore */
  }
  if (txBars.length) return txBars
  throw new Error('5分钟K线获取失败（东财/腾讯/代理均不可用）')
}

/* ============================================================================
 * 双层行情：通道 A 实时快照 + 通道 B 1 分钟 K 线精细回放
 * ==========================================================================*/

/** 北京时间当日 00:00 对应的毫秒时间戳 */
export function beijingDayStart(now: number): number {
  const cst = new Date(now + 8 * 3600 * 1000)
  return Date.UTC(cst.getUTCFullYear(), cst.getUTCMonth(), cst.getUTCDate()) - 8 * 3600 * 1000
}

/** 是否 A 股交易时段（北京时间周一至周五 09:30–11:30 / 13:00–15:00，不含法定节假日） */
export function isTradingNow(now = Date.now()): boolean {
  const cst = new Date(now + 8 * 3600 * 1000)
  const dow = cst.getUTCDay()
  if (dow === 0 || dow === 6) return false
  const min = cst.getUTCHours() * 60 + cst.getUTCMinutes()
  return (min >= 9 * 60 + 30 && min < 11 * 60 + 30) || (min >= 13 * 60 && min < 15 * 60)
}

/** 区间内应有的 1 分钟柱数（按交易时段估算，未扣法定节假日） */
export function tradingMinutesBetween(from: number, to: number): number {
  if (!(to > from)) return 0
  const dayMs = 86400000
  const first = beijingDayStart(from)
  const last = beijingDayStart(to)
  let total = 0
  for (let d = first; d <= last && d <= beijingDayStart(Date.now() + 3 * dayMs); d += dayMs) {
    const cst = new Date(d + 8 * 3600 * 1000)
    const dow = cst.getUTCDay()
    if (dow === 0 || dow === 6) continue
    for (const [sh, sm, eh, em] of [
      [9, 30, 11, 30],
      [13, 0, 15, 0],
    ]) {
      const s = d + (sh * 60 + sm) * 60000
      const e = d + (eh * 60 + em) * 60000
      const lo = Math.max(from, s)
      const hi = Math.min(to, e)
      if (hi > lo) total += Math.floor((hi - lo) / 60000)
    }
  }
  return total
}

/** 东财 1 分钟 K 线解析：time,open,close,high,low,volume,amount */
function pickEmMinute(j: any, granularity: 1 | 5 = 1): FiveMinBar[] {
  const rows: string[] = j?.data?.klines
  if (!Array.isArray(rows)) return []
  const out: FiveMinBar[] = []
  for (const line of rows) {
    const f = String(line).split(',')
    if (f.length < 6) continue
    const ts = parseCnTime(f[0])
    const open = Number(f[1])
    const close = Number(f[2])
    const high = Number(f[3])
    const low = Number(f[4])
    if (!Number.isFinite(ts) || !(open > 0) || !(close > 0)) continue
    out.push({
      time: f[0],
      ts,
      open,
      close,
      high: Math.max(high, open, close),
      low: Math.min(low > 0 ? low : open, open, close),
      volume: Number(f[5]) || 0,
      granularity,
    })
  }
  return out.sort((a, b) => a.ts - b.ts)
}

/** trends2 分时解析：time,open,close,high,low,volume,amount,avg */
function pickTrends2(j: any): FiveMinBar[] {
  const data = j?.data
  const rows: string[] = data?.trends
  if (!Array.isArray(rows)) return []
  const out: FiveMinBar[] = []
  for (const line of rows) {
    const f = String(line).split(',')
    if (f.length < 6) continue
    const ts = parseCnTime(f[0])
    const open = Number(f[1])
    const close = Number(f[2])
    const high = Number(f[3])
    const low = Number(f[4])
    if (!Number.isFinite(ts) || !(open > 0) || !(close > 0)) continue
    out.push({
      time: f[0],
      ts,
      open,
      close,
      high: Math.max(high, open, close),
      low: Math.min(low > 0 ? low : open, open, close),
      volume: Number(f[5]) || 0,
      granularity: 1,
    })
  }
  return out.sort((a, b) => a.ts - b.ts)
}

/**
 * 通道 B（1m）：klt=1 当日分钟柱 + trends2 近 5 日分钟柱。
 * 两者都失败时返回空数组，交给调用方用 5m 兜底。
 */
export async function fetchOneMinBars(input: string, opts?: { now?: number }): Promise<FiveMinBar[]> {
  const parsed = parseCode(input)
  if (!parsed) throw new Error('请输入 6 位 ETF 代码')
  const { secid } = parsed
  const kltUrl = EM_KLINE_1M(secid)
  const trendUrl = EM_TRENDS2(secid, 5)

  const collected: FiveMinBar[][] = []
  // 今日 klt=1（实测带 ut 才返回数据，且忽略 lmt，直接给当日全部分钟柱）
  for (const load of [
    () => fetchJson(kltUrl, 15000).then((j) => pickEmMinute(j, 1)),
    () => jsonp(kltUrl, 'cb', 10000).then((j) => pickEmMinute(j, 1)),
    () => viaProxy(kltUrl, (j) => pickEmMinute(j, 1)),
  ]) {
    try {
      const bars = await load()
      if (bars.length) {
        collected.push(bars)
        break
      }
    } catch {
      /* 下一层 */
    }
  }
  // 近 5 日 trends2（补 klt=1 拿不到的历史分钟；含 09:30 首根）
  for (const load of [
    () => fetchJson(trendUrl, 15000).then(pickTrends2),
    () => jsonp(trendUrl, 'cb', 10000).then(pickTrends2),
    () => viaProxy(trendUrl, pickTrends2),
  ]) {
    try {
      const bars = await load()
      if (bars.length) {
        collected.push(bars)
        break
      }
    } catch {
      /* 下一层 */
    }
  }
  if (!collected.length) return []
  const map = new Map<number, FiveMinBar>()
  // 先写 trends2（历史多），再用 klt=1 覆盖同一时间戳（当日更权威）
  for (const bars of [...collected].reverse()) for (const b of bars) map.set(b.ts, b)
  return [...map.values()].sort((a, b) => a.ts - b.ts)
}

export interface ReplayBars {
  bars: FiveMinBar[]
  coverage: import('../types').BarCoverage
}

/** 分时当日接口返回：分钟柱 + 昨收 */
export interface TrendsToday {
  bars: FiveMinBar[]
  prevClose?: number
}

/** 东财 trends2 当日分时（ndays=1）：一次拿全今日 09:30 至今的分钟柱与昨收 */
export async function fetchTrends2Today(input: string): Promise<TrendsToday> {
  const parsed = parseCode(input)
  if (!parsed) throw new Error('请输入 6 位 ETF 代码')
  const url = EM_TRENDS2(parsed.secid, 1)
  const pick = (j: any): TrendsToday => {
    const bars = pickTrends2(j)
    const prev = Number(j?.data?.preClose)
    return { bars, prevClose: Number.isFinite(prev) && prev > 0 ? prev : undefined }
  }
  for (const load of [
    () => fetchJson(url, 15000).then(pick),
    () => jsonp(url, 'cb', 10000).then(pick),
    () => viaProxy(url, pick),
  ]) {
    try {
      const out = await load()
      if (out.bars.length) return out
    } catch {
      /* 下一层 */
    }
  }
  return { bars: [] }
}

export type ChartPeriod = 'intraday' | '1m' | '5m'

export interface ChartBars {
  bars: FiveMinBar[]
  /** 实际数据来源描述（用于界面标注） */
  source: string
  /** 昨收（分时线基准） */
  prevClose?: number
}

/**
 * 复盘图表数据通道：仅拉取当前选中这一只 ETF。
 * 分时（今日）= trends2 当日，1m = klt=1 / trends2 近 5 日，5m = klt=5；均带直连→JSONP→兜底层。
 */
export async function fetchChartBars(input: string, period: ChartPeriod): Promise<ChartBars> {
  const dayStart = beijingDayStart(Date.now())
  if (period === 'intraday') {
    try {
      const t = await fetchTrends2Today(input)
      if (t.bars.length) {
        return { bars: t.bars, source: '东财 trends2 当日分时', prevClose: t.prevClose }
      }
    } catch {
      /* 兜底 */
    }
    const one = await fetchOneMinBars(input).catch(() => [] as FiveMinBar[])
    const todayOne = one.filter((b) => b.ts >= dayStart)
    if (todayOne.length) return { bars: todayOne, source: '东财 klt=1 当日分钟' }
    const five = await fetchFiveMinBars(input).catch(() => [] as FiveMinBar[])
    const todayFive = five.filter((b) => b.ts >= dayStart)
    return { bars: todayFive, source: todayFive.length ? '东财 klt=5 当日兜底' : '暂无分时数据' }
  }
  if (period === '1m') {
    const one = await fetchOneMinBars(input)
    if (one.length) return { bars: one, source: '东财 klt=1 / trends2 近 5 日' }
    const five = await fetchFiveMinBars(input).catch(() => [] as FiveMinBar[])
    return { bars: five, source: five.length ? '1m 不可用 · 5m 兜底' : '暂无分钟数据' }
  }
  const five = await fetchFiveMinBars(input)
  return { bars: five, source: '东财 klt=5 / 腾讯 m5' }
}

/**
 * 组装自动记账数据：1m 接管最近 5 天，更早的缺口用 5m 补齐。
 * 同一时间戳以 1m 为准；1m 完全不可用时整段退回 5m。
 */
export async function fetchReplayBars(
  input: string,
  opts?: { sinceMs?: number; now?: number; fullToday?: boolean },
): Promise<ReplayBars> {
  const now = opts?.now ?? Date.now()
  const sinceMs = Number.isFinite(opts?.sinceMs as number) ? (opts!.sinceMs as number) : undefined
  const one = await fetchOneMinBars(input, { now })
  const oneFirst = one.length ? one[0].ts : undefined

  let five: FiveMinBar[] = []
  let fiveError = ''
  if (!one.length) {
    try {
      five = await fetchFiveMinBars(input, { sinceMs, now })
    } catch (e: any) {
      fiveError = e?.message ?? '5m 获取失败'
    }
  } else if (sinceMs && oneFirst && sinceMs < oneFirst) {
    try {
      // 只取 1m 覆盖不到的更早段落，避免同一时段双重记账
      five = (await fetchFiveMinBars(input, { sinceMs, now })).filter((b) => b.ts < oneFirst)
    } catch (e: any) {
      fiveError = e?.message ?? '5m 补缺失败'
    }
  }

  const map = new Map<number, FiveMinBar>()
  for (const b of five) map.set(b.ts, b)
  for (const b of one) map.set(b.ts, b)
  const bars = [...map.values()].sort((a, b) => a.ts - b.ts)

  const todayStart = beijingDayStart(now)
  const todayOne = one.filter((b) => b.ts >= todayStart && b.ts <= now)
  const expected = tradingMinutesBetween(todayStart, now)
  // 容忍 2 根边界误差（首根 09:30 / 最新一分钟尚未落地）
  const missing = Math.max(0, expected - todayOne.length - 2)
  const mode = one.length ? (five.length ? '1m+5m' : '1m') : '5m'
  let warning = ''
  if (one.length && missing > 0) {
    warning = `部分分钟数据缺失（预计 ${expected} 根，实得 ${todayOne.length} 根），已用 5m/实时价兜底，可点重试`
  } else if (!one.length) {
    warning = `1 分钟接口不可用${fiveError ? `（${fiveError}）` : ''}，本次已用 5m K 线兜底，可点重试`
  }

  return {
    bars,
    coverage: {
      mode,
      // 展示口径对齐本次回放起点，避免把多拉到的更早历史显示成「已同步范围」
      fromTs: bars.length ? (sinceMs ? Math.max(bars[0].ts, sinceMs) : bars[0].ts) : undefined,
      toTs: bars[bars.length - 1]?.ts,
      oneMinCount: one.length,
      fiveMinCount: five.length,
      expectedMinutes: expected,
      missingMinutes: missing,
      checkedAt: new Date(now).toISOString(),
      source: one.length ? 'eastmoney klt=1 / trends2' : 'eastmoney m5',
      warning,
    },
  }
}

/* ------------------------------ 通道 A：实时快照 ------------------------------ */
function pickUlistQuotes(j: any): Record<string, QuoteData> {
  const rows: any[] = j?.data?.diff
  if (!Array.isArray(rows)) throw new Error('无快照数据')
  const out: Record<string, QuoteData> = {}
  for (const d of rows) {
    const code = String(d?.f12 ?? '')
    if (!/^\d{6}$/.test(code)) continue
    const dec = Number(d.f59)
    const factor = Math.pow(10, Number.isFinite(dec) && dec > 0 ? dec : 3)
    const price = Number(d.f2) / factor
    if (!(price > 0)) continue
    const high = Number(d.f15) / factor
    const low = Number(d.f16) / factor
    const prevClose = Number(d.f18) / factor
    out[code] = {
      code,
      name: String(d.f14 ?? '').trim(),
      price: Number(price.toFixed(4)),
      prevClose: Number((prevClose > 0 ? prevClose : price).toFixed(4)),
      changePct: Number.isFinite(Number(d.f3)) ? Number(d.f3) / 100 : undefined,
      high: Number.isFinite(high) && high > 0 ? Number(high.toFixed(4)) : undefined,
      low: Number.isFinite(low) && low > 0 ? Number(low.toFixed(4)) : undefined,
      time: new Date().toISOString(),
    }
  }
  return out
}

/** 批量拉已启用标的的最新现价 / 当日高低 / 涨跌幅（每 30 秒一次） */
export async function fetchRealtimeQuotes(codes: string[]): Promise<Record<string, QuoteData>> {
  const secids = codes
    .map((c) => parseCode(c)?.secid)
    .filter((x): x is string => Boolean(x))
  if (!secids.length) return {}
  const url = EM_ULIST(secids)
  for (const load of [
    () => fetchJson(url, 10000).then(pickUlistQuotes),
    () => jsonp(url, 'cb', 8000).then(pickUlistQuotes),
    () => viaProxy(url, pickUlistQuotes, 10000),
  ]) {
    try {
      const out = await load()
      if (Object.keys(out).length) return out
    } catch {
      /* 下一层 */
    }
  }
  // 东财批量接口偶发空响应（浏览器 Origin 被拒 / 限流）：逐只走腾讯行情兜底，含当日高低
  const fallback = await Promise.all(
    codes.map(async (code) => {
      const q = await fetchTencentQuote(symbolOf(code))
      return q && q.price > 0 ? ([code, q] as const) : null
    }),
  )
  return Object.fromEntries(fallback.filter((x): x is readonly [string, QuoteData] => Boolean(x)))
}
