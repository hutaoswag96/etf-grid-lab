/**
 * 极简行情代理 · Vercel Serverless Function（Node 18+）
 *
 * 用法：
 *   GET /api/etf?url=https%3A%2F%2Fpush2his.eastmoney.com%2F...
 *   返回目标接口的原始响应（JSON / JSONP 文本），并补上 CORS 头。
 *
 * 目的：当浏览器直连东方财富 / 腾讯被拦截时（跨域、公司网络、地区限制），
 * 前端可在「添加标的 → 配置代理地址」里填 https://<你的域名>/api/etf 走这个转发。
 *
 * 部署：把本文件放在仓库根目录的 api/ 下，Vercel 零配置即可用（无需 package.json 依赖）。
 */

const ALLOW_HOSTS = [
  'searchapi.eastmoney.com',
  'push2.eastmoney.com',
  'push2his.eastmoney.com',
  'quote.eastmoney.com',
  'web.ifzq.gtimg.cn',
  'qt.gtimg.cn',
  'smartbox.gtimg.cn',
  'money.finance.sina.com.cn',
]

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')

  if (req.method === 'OPTIONS') return res.status(204).end()
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' })

  const raw = req.query?.url || (req.url ? new URL(req.url, 'http://x').searchParams.get('url') : '')
  if (!raw) return res.status(400).json({ error: 'missing ?url=' })

  let target
  try {
    target = new URL(String(raw))
  } catch {
    return res.status(400).json({ error: 'invalid url' })
  }
  if (!ALLOW_HOSTS.includes(target.hostname)) {
    return res.status(403).json({ error: `host not allowed: ${target.hostname}` })
  }

  try {
    const upstream = await fetch(target.toString(), {
      headers: {
        // 带上网关常见头，避免被行情站按空 UA 拒绝
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
        Referer: 'https://quote.eastmoney.com/',
        Accept: '*/*',
      },
    })
    const text = await upstream.text()
    res.status(upstream.status)
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 's-maxage=20, stale-while-revalidate=60')
    return res.send(text)
  } catch (e) {
    return res.status(502).json({ error: 'upstream failed', detail: String(e?.message || e) })
  }
}
