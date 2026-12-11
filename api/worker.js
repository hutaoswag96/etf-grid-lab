/**
 * 极简行情代理 · Cloudflare Worker
 *
 * 部署：Workers & Pages → 创建 Worker → 粘贴本文件 → 部署，得到
 *   https://<worker>.<account>.workers.dev
 * 用法：https://<worker>.workers.dev/?url=<encodeURIComponent(行情接口)>
 * 前端「添加标的 → 配置代理地址」填上面的地址即可。
 */

const ALLOW_HOSTS = [
  'searchapi.eastmoney.com',
  'push2.eastmoney.com',
  'push2his.eastmoney.com',
  'web.ifzq.gtimg.cn',
  'qt.gtimg.cn',
  'smartbox.gtimg.cn',
  'money.finance.sina.com.cn',
]

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
    const url = new URL(request.url)
    const raw = url.searchParams.get('url')
    if (!raw) return json({ error: 'missing ?url=' }, 400)

    let target
    try {
      target = new URL(raw)
    } catch {
      return json({ error: 'invalid url' }, 400)
    }
    if (!ALLOW_HOSTS.includes(target.hostname)) {
      return json({ error: `host not allowed: ${target.hostname}` }, 403)
    }

    try {
      const upstream = await fetch(target.toString(), {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
          Referer: 'https://quote.eastmoney.com/',
          Accept: '*/*',
        },
        cf: { cacheTtl: 20 },
      })
      const text = await upstream.text()
      return new Response(text, {
        status: upstream.status,
        headers: {
          ...CORS,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=20',
        },
      })
    } catch (e) {
      return json({ error: 'upstream failed', detail: String(e?.message || e) }, 502)
    }
  },
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' },
  })
}
