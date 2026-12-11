import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ServerCog,
  Settings2,
  Zap,
} from 'lucide-react'
import { useStore } from '../store'
import type { EtfCategory, EtfMeta } from '../types'
import { Modal, NumberField, Segmented, Select, Badge } from './ui'
import { BUILTIN_ETFS, CATEGORIES, CATEGORY_VOL, ETF_MAP } from '../lib/etfRegistry'
import { getProxy, setProxy } from '../lib/marketData'

const SETTLE_OPTS = [
  { value: 'T+1', label: 'T+1' },
  { value: 'T+0', label: 'T+0' },
]

export function AddEtfModal({
  open,
  onClose,
  editCode,
  onEdit,
}: {
  open: boolean
  onClose: () => void
  editCode?: string | null
  onEdit?: (code: string) => void
}) {
  const { strategy, addCustomEtf, editEtf, queryAddEtf, refreshQuotes, setUi } = useStore()
  const [code, setCode] = useState('')
  const [loading, setLoading] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [result, setResult] = useState<EtfMeta | null>(null)
  const [manualOpen, setManualOpen] = useState(false)
  const [proxyOpen, setProxyOpen] = useState(false)
  const [proxyDraft, setProxyDraft] = useState(getProxy())
  const inputRef = useRef<HTMLInputElement>(null)

  const [form, setForm] = useState({
    code: '',
    name: '',
    settlement: 'T+1' as 'T+0' | 'T+1',
    refPrice: 1,
    percentile: 50,
    category: '成长宽基' as EtfCategory,
  })

  useEffect(() => {
    if (!open) return
    setErr(null)
    setResult(null)
    setLoading(false)
    setProxyOpen(false)
    setManualOpen(Boolean(editCode))
    if (editCode) {
      const m = ETF_MAP[editCode]
      setCode(editCode)
      if (m) {
        setForm({
          code: m.code,
          name: m.shortName,
          settlement: m.settlement,
          refPrice: m.refPrice,
          percentile: m.percentile,
          category: m.category,
        })
      }
    } else {
      setCode('')
      setForm({ code: '', name: '', settlement: 'T+1', refPrice: 1, percentile: 50, category: '成长宽基' })
      setTimeout(() => inputRef.current?.focus(), 80)
    }
  }, [open, editCode])

  const isEditing = Boolean(editCode)

  const runQuery = async (raw?: string) => {
    const target = (raw ?? code).replace(/\D/g, '')
    if (!/^\d{6}$/.test(target)) {
      setErr('请输入 6 位 ETF 代码，如 588000 / 512880 / 159949')
      setManualOpen(true)
      setForm((f) => ({ ...f, code: target }))
      return
    }
    setLoading(true)
    setErr(null)
    setResult(null)
    const r = await queryAddEtf(target)
    setLoading(false)
    if (r.ok && r.meta) {
      setResult(r.meta)
      setCode(target)
      setUi({ activeCode: target })
      const m = r.meta
      setForm({
        code: target,
        name: m.shortName,
        settlement: m.settlement,
        refPrice: m.refPrice,
        percentile: m.percentile,
        category: m.category,
      })
      // 其余标的若还是演示数据，顺手同步为真实行情，相关性才能用真实皮尔逊
      const stale = strategy.plans.map((p) => p.code).filter((c) => c !== target)
      if (stale.length) {
        setSyncing(true)
        await refreshQuotes(stale)
        setSyncing(false)
      }
    } else {
      setErr(r.message)
      setManualOpen(true)
      setForm((f) => ({ ...f, code: target }))
    }
  }

  const submitManual = () => {
    const c = form.code.trim() || code
    if (!/^\d{6}$/.test(c)) {
      setErr('ETF 代码应为 6 位数字')
      return
    }
    if (!form.name.trim()) {
      setErr('请填写 ETF 名称')
      return
    }
    if (form.refPrice <= 0) {
      setErr('参考价需大于 0')
      return
    }
    if (isEditing && editCode) {
      editEtf(editCode, {
        refPrice: form.refPrice,
        percentile: form.percentile,
        category: form.category,
        settlement: form.settlement,
        shortName: form.name.trim(),
        name: form.name.trim(),
        annualVol: CATEGORY_VOL[form.category] ?? 0.2,
      })
      onClose()
      return
    }
    addCustomEtf({
      code: c,
      name: form.name.trim(),
      settlement: form.settlement,
      refPrice: form.refPrice,
      percentile: form.percentile,
      category: form.category,
    })
    onClose()
  }

  const inPlans = (c: string) => strategy.plans.some((p) => p.code === c)

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={620}
      title={isEditing ? `编辑标的 ${editCode}` : '添加标的 · 输入代码自动抓取行情'}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
          {manualOpen && (
            <button className="btn" onClick={submitManual}>
              {isEditing ? '保存修改' : '用离线数据加入'}
            </button>
          )}
        </>
      }
    >
      {/* ===== 极简查询 ===== */}
      {!isEditing && (
        <div>
          <div className="flex items-stretch gap-2">
            <input
              ref={inputRef}
              className="input mono text-[15px] tracking-[0.14em]"
              style={{ height: 36, flex: 1 }}
              placeholder="输入 6 位 ETF 代码，如 588000"
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(e) => {
                setCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                setErr(null)
                setResult(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !loading) runQuery()
              }}
            />
            <button
              className="btn btn-primary"
              style={{ height: 36, minWidth: 116, justifyContent: 'center' }}
              disabled={loading || code.length !== 6}
              onClick={() => runQuery()}
            >
              {loading ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
              {loading ? '抓取行情…' : '查询并添加'}
            </button>
          </div>
          {syncing && (
            <div className="flex items-center gap-1.5 text-[10.5px] mt-1.5" style={{ color: 'var(--muted)' }}>
              <Loader2 size={11} className="animate-spin" /> 正在把组合内其他标的同步为真实行情（用于计算真实相关系数）…
            </div>
          )}
          <div className="text-[10.5px] muted mt-1.5 leading-relaxed">
            自动识别交易所（5/6 → 上海 sh、0/1/3 → 深圳 sz），自动判断跨境 / 商品 / 债券 ETF 的 T+0；按近 250 日收益算年化波动率，按近 1 年 / 3 年价格区间算估值分位。
          </div>

          {/* 成功结果 */}
          {result && (
            <div
              className="mt-2.5 rounded-[7px] p-2.5 animate-in"
              style={{ background: 'var(--cash-bg)', border: '1px solid rgba(16,185,129,0.35)' }}
            >
              <div className="flex items-center gap-1.5 mb-1.5">
                <Check size={13} style={{ color: 'var(--cash)' }} />
                <span className="text-[12px] font-semibold" style={{ color: 'var(--cash)' }}>
                  已按真实行情加入组合
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Chip k="名称" v={`${result.code} ${result.shortName}`} />
                <Chip k="现价" v={result.refPrice.toFixed(3)} />
                <Chip k="昨收" v={(result.prevClose ?? result.refPrice).toFixed(3)} />
                <Chip k="年化波动" v={`${(result.annualVol * 100).toFixed(1)}%`} />
                <Chip k="近1年分位" v={`${result.percentile.toFixed(1)}%`} />
                <Chip k="近3年分位" v={`${(result.pct3y ?? 0).toFixed(1)}%`} />
                <Chip k="交易制度" v={result.settlement} />
              </div>
            </div>
          )}

          {/* 失败降级 */}
          {err && (
            <div
              className="mt-2.5 rounded-[7px] p-2.5"
              style={{ background: 'var(--up-bg)', border: '1px solid rgba(239,68,68,0.35)' }}
            >
              <div className="flex items-start gap-1.5">
                <AlertTriangle size={13} style={{ color: 'var(--danger)', marginTop: 1 }} />
                <div className="min-w-0 flex-1">
                  <div className="text-[11.5px] font-semibold" style={{ color: 'var(--danger)' }}>
                    行情抓取失败
                  </div>
                  <div className="text-[10.5px] muted mt-0.5 leading-relaxed">
                    {err}
                    <br />
                    常见原因：跨域被拦截 / 网络不可达。可配置自建代理（Vercel 或 Cloudflare Worker，仓库内附 <code>api/etf.js</code>），或直接用下方离线表单补充。
                  </div>
                  <div className="flex gap-1.5 mt-1.5">
                    <button className="btn h-6 text-[11px]" onClick={() => setProxyOpen((v) => !v)}>
                      <ServerCog size={11} /> 配置代理地址
                    </button>
                    <button className="btn h-6 text-[11px]" onClick={() => setManualOpen(true)}>
                      <Settings2 size={11} /> 离线手动补充
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 代理配置 */}
          {proxyOpen && (
            <div className="mt-2 p-2 rounded-[7px]" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
              <label className="label">代理地址（可留空）</label>
              <div className="flex gap-1.5">
                <input
                  className="input"
                  placeholder="https://your-app.vercel.app/api/etf"
                  value={proxyDraft}
                  onChange={(e) => setProxyDraft(e.target.value)}
                />
                <button
                  className="btn shrink-0"
                  onClick={() => {
                    setProxy(proxyDraft.trim())
                    setErr('代理已保存，再次点击「查询并添加」即可重试')
                  }}
                >
                  保存
                </button>
              </div>
              <div className="text-[10px] muted mt-1 leading-relaxed">
                调用方式：代理地址 + <code>?url=目标接口</code>，返回原始 JSON。Vercel 直接部署仓库根的 <code>api/etf.js</code>；Cloudflare Worker 用 <code>api/worker.js</code>。
              </div>
            </div>
          )}
        </div>
      )}

      {/* ===== 内置快捷 ===== */}
      {!isEditing && (
        <div className="mt-3 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
          <div className="flex items-center justify-between mb-1.5">
            <div className="text-[11px] muted">内置示例（点击即抓真实行情）</div>
            <span className="text-[10px] muted">已在组合则变为刷新</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {BUILTIN_ETFS.map((m) => (
              <button
                key={m.code}
                className="btn h-7 text-[11px]"
                disabled={loading}
                onClick={() => {
                  setCode(m.code)
                  runQuery(m.code)
                }}
                title={inPlans(m.code) ? '已在组合，点击刷新行情' : '抓取真实行情并加入'}
              >
                {loading ? (
                  <Loader2 size={10} className="animate-spin" />
                ) : inPlans(m.code) ? (
                  <RefreshCw size={10} />
                ) : (
                  <Zap size={10} />
                )}
                {m.code} {m.shortName}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ===== 离线手动补充（折叠） ===== */}
      <div className="mt-3 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
        <button
          className="flex items-center gap-1.5 text-[11.5px] font-semibold"
          onClick={() => setManualOpen((v) => !v)}
          style={{ color: manualOpen ? 'var(--text)' : 'var(--muted)' }}
        >
          <ChevronDown
            size={13}
            style={{ transform: manualOpen ? 'none' : 'rotate(-90deg)', transition: 'transform .15s' }}
          />
          {isEditing ? '标的档案（现价 / 分位 / 类别）' : '离线手动补充（抓取失败时的兜底）'}
        </button>

        {manualOpen && (
          <div className="mt-2.5 space-y-3 animate-in">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">ETF 代码</label>
                <input
                  className="input mono"
                  placeholder="如 588000"
                  inputMode="numeric"
                  maxLength={6}
                  value={form.code}
                  onChange={(e) => setForm({ ...form, code: e.target.value.replace(/\D/g, '').slice(0, 6) })}
                />
              </div>
              <div>
                <label className="label">ETF 名称</label>
                <input
                  className="input"
                  placeholder="如 科创50ETF"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </div>
              <div>
                <label className="label">交易制度</label>
                <Segmented
                  size="md"
                  value={form.settlement}
                  options={SETTLE_OPTS.map((o) => ({ ...o }))}
                  onChange={(v) => setForm({ ...form, settlement: v as 'T+0' | 'T+1' })}
                />
              </div>
              <div>
                <label className="label">资产类别</label>
                <Select
                  value={form.category}
                  onChange={(v) => setForm({ ...form, category: v as EtfCategory })}
                  options={CATEGORIES.map((c) => ({
                    value: c,
                    label: `${c}（默认波动 ${(CATEGORY_VOL[c] * 100).toFixed(0)}%）`,
                  }))}
                />
              </div>
              <NumberField
                label="当前参考价（元）"
                value={form.refPrice}
                step={0.001}
                prefix="¥"
                onChange={(v) => setForm({ ...form, refPrice: v })}
              />
              <div>
                <label className="label">
                  估值历史百分位：
                  <span className="num" style={{ color: 'var(--text)' }}>{form.percentile.toFixed(1)}%</span>
                </label>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={0.1}
                  value={form.percentile}
                  onChange={(e) => setForm({ ...form, percentile: Number(e.target.value) })}
                />
              </div>
            </div>
            <div className="text-[10px] muted">
              离线数据没有真实 K 线，K 线页用「参考价 + 类别波动率」模拟绘制；之后点「刷新行情」即可换成真实序列。
            </div>
            <button className="btn btn-primary w-full justify-center" onClick={submitManual}>
              <Plus size={12} /> {isEditing ? '保存修改' : '用离线数据加入组合'}
            </button>
          </div>
        )}
      </div>

      {/* ===== 已手动录入标的 ===== */}
      {!isEditing && (
        <div className="mt-3 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
          <div className="text-[10.5px] muted mb-1.5">手动录入的标的（点击编辑现价 / 分位）</div>
          <div className="flex flex-wrap gap-1.5">
            {Object.values(ETF_MAP)
              .filter((m) => m.custom)
              .map((m) => (
                <button
                  key={m.code}
                  className="chip"
                  style={{ background: 'var(--base-bg)', color: 'var(--base)' }}
                  onClick={() => onEdit?.(m.code)}
                >
                  {m.code} {m.shortName} · {m.refPrice.toFixed(3)}
                </button>
              ))}
            {!Object.values(ETF_MAP).some((m) => m.custom) && (
              <span className="text-[10.5px] muted">暂无手动录入标的</span>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}

function Chip({ k, v }: { k: string; v: string }) {
  return (
    <span className="chip" style={{ background: 'var(--hover)', color: 'var(--muted)', gap: 4 }}>
      <span style={{ opacity: 0.75 }}>{k}</span>
      <span className="num" style={{ color: 'var(--text)', fontWeight: 600 }}>
        {v}
      </span>
    </span>
  )
}
