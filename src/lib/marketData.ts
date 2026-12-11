import type { KBar } from '../types'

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
  if (/黄金|白银|原油|豆粕|有色|商品|能源化工/i.test(name)) return '商品避险'
  if (/国债|债券|信用|短融|城投|政金/i.test(name)) return '债券'
  if (/红利|价值|低波|高股息/i.test(name)) return '红利价值'
  if (/半导体|芯片|科技|科创|人工智能|云计算|游戏|创新药|纳斯达克|标普|恒生科技/i.test(name)) return '高波科技'
  if (/中证500|中证1000|中盘|创业板|成长/i.test(name) || code.startsWith('1599')) return '中盘宽基'
  return '成长宽基'
}

export interface QuoteData {
  code: string
  name: string
  price: number
  prevClose: number
  changePct?: number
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
  pct1y: number
  pct3y: number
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
    return {
      code: (f[2] || '').trim(),
      name,
      price: Number(price.toFixed(4)),
      prevClose: Number((prev > 0 ? prev : price).toFixed(4)),
      changePct: Number.isFinite(Number(f[32])) ? Number(f[32]) : undefined,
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
  return { name: String(d.name ?? '').trim(), bars }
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
  return { name: '', bars }
}

/* ------------------------------ 统计计算 ------------------------------ */
export function computeStats(bars: KBar[], price: number, prevClose: number) {
  const closes = bars.map((b) => b.close).filter((c) => Number.isFinite(c) && c > 0)
  const returns: { date: string; ret: number }[] = []
  for (let i = 1; i < bars.length; i++) {
    const a = bars[i - 1].close
    const b = bars[i].close
    if (a > 0 && b > 0) returns.push({ date: bars[i].date, ret: b / a - 1 })
  }

  // 年化波动率：近 250 个交易日日收益标准差 × √252
  const last = returns.slice(-250).map((r) => r.ret)
  const mean = last.reduce((s, v) => s + v, 0) / (last.length || 1)
  const variance = last.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, last.length - 1)
  const vol1y = Math.sqrt(Math.max(0, variance)) * Math.sqrt(252)

  const cur = Number.isFinite(price) && price > 0 ? price : closes[closes.length - 1] || prevClose
  const rank = (window: number) => {
    const arr = closes.slice(-window)
    if (!arr.length) return 50
    const below = arr.filter((c) => c <= cur).length
    return Number(((below / arr.length) * 100).toFixed(1))
  }

  return {
    returns,
    vol1y: Number(vol1y.toFixed(4)),
    pct1y: rank(250),
    pct3y: rank(750),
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
    const j = await fetchJson(`${EM_KLINE(secid, 750)}`, 15000)
    const r = pickEastmoneyKline(j)
    bars = r.bars
    if (!name) name = r.name
  } catch (e: any) {
    errors.push(`K线直连: ${e?.message ?? e}`)
  }

  /* 2) JSONP 兜底（无 CORS 场景） */
  if (!bars.length) {
    try {
      const j = await jsonp(EM_KLINE(secid, 750))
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
        const r = await viaProxy(EM_KLINE(secid, 750), (j) => pickEastmoneyKline(j))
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

  return {
    code,
    name: name || `ETF ${code}`,
    bars,
    returns: stats.returns,
    vol1y: stats.vol1y,
    pct1y: stats.pct1y,
    pct3y: stats.pct3y,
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
  const n = pairs.length
  const mx = pairs.reduce((s, p) => s + p[0], 0) / n
  const my = pairs.reduce((s, p) => s + p[1], 0) / n
  let num = 0
  let dx = 0
  let dy = 0
  for (const [x, y] of pairs) {
    num += (x - mx) * (y - my)
    dx += (x - mx) ** 2
    dy += (y - my) ** 2
  }
  if (dx <= 0 || dy <= 0) return null
  return Number((num / Math.sqrt(dx * dy)).toFixed(3))
}
