import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Loader2,
  Plus,
  CornerDownLeft,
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
import { getProxy, searchEtf, setProxy, type EtfSearchItem } from '../lib/marketData'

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
  const [kw, setKw] = useState('')
  const [loading, setLoading] = useState(false)
  const [searching, setSearching] = useState(false)
  const [cands, setCands] = useState<EtfSearchItem[]>([])
  const [candSrc, setCandSrc] = useState<'remote' | 'local' | null>(null)
  const [candNote, setCandNote] = useState<string | null>(null)
  const [hi, setHi] = useState(0)
  const [syncing, setSyncing] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [result, setResult] = useState<EtfMeta | null>(null)
  const [manualOpen, setManualOpen] = useState(false)
  const [advancedPctOpen, setAdvancedPctOpen] = useState(false)
  const [proxyOpen, setProxyOpen] = useState(false)
  const [proxyDraft, setProxyDraft] = useState(getProxy())
  const inputRef = useRef<HTMLInputElement>(null)
  /** 查询序号：快速连续添加时只让最后一次结果落到弹窗上 */
  const runSeq = useRef(0)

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
    setCands([])
    setCandSrc(null)
    setCandNote(null)
    if (editCode) {
      const m = ETF_MAP[editCode]
      setKw(editCode)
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
      setKw('')
      setForm({ code: '', name: '', settlement: 'T+1', refPrice: 1, percentile: 50, category: '成长宽基' })
      setTimeout(() => inputRef.current?.focus(), 80)
    }
  }, [open, editCode])

  const isEditing = Boolean(editCode)

  // 输入联想：中文 / 拼音 / 代码片段都走搜索，命中后一键抓行情
  useEffect(() => {
    if (!open || editCode) return
    const q = kw.trim()
    setHi(0)
    if (!q || /^\d{6}$/.test(q)) {
      setCands([])
      setCandSrc(null)
      setCandNote(null)
      setSearching(false)
      return
    }
    let alive = true
    setSearching(true)
    setCandNote(null)
    const timer = setTimeout(async () => {
      const r = await searchEtf(q)
      if (!alive) return
      setCands(r.items)
      setCandSrc(r.source)
      setCandNote(
        r.items.length
          ? r.source === 'local'
            ? r.note ?? null
            : null
          : `没搜到「${q}」相关的 ETF，可换「证券」「红利」「恒生科技」这类关键词，或直接输入 6 位代码`,
      )
      setSearching(false)
    }, 320)
    return () => {
      alive = false
      clearTimeout(timer)
      setSearching(false)
    }
  }, [kw, open, editCode])

  const runQuery = async (raw?: string) => {
    const seq = ++runSeq.current
    const target = (raw ?? kw).replace(/\D/g, '')
    if (!/^\d{6}$/.test(target)) {
      setErr('请先选中一个候选标的，或输入 6 位 ETF 代码')
      setManualOpen(true)
      setForm((f) => ({ ...f, code: target }))
      return
    }
    setLoading(true)
    setErr(null)
    setResult(null)
    setCands([])
    setCandSrc(null)
    setCandNote(null)
    const r = await queryAddEtf(target)
    if (seq !== runSeq.current) return // 已有更新的查询，丢弃旧结果
    setLoading(false)
    if (r.ok && r.meta) {
      // 快照：后续同步其他标的时不会改动这张成功卡片
      setResult({ ...r.meta })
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
        if (seq === runSeq.current) setSyncing(false)
      }
    } else {
      setErr(r.message)
      setManualOpen(true)
      setForm((f) => ({ ...f, code: target }))
    }
  }

  const submitManual = () => {
    const c = form.code.trim() || kw.replace(/\D/g, '')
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
      title={isEditing ? `编辑标的 ${editCode}` : '添加标的 · 代码或中文名自动抓行情'}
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
              className="input"
              style={{
                height: 36,
                flex: 1,
                letterSpacing: /^[\d\s]*$/.test(kw) ? '0.12em' : undefined,
                fontFamily: /^[\d\s]*$/.test(kw) ? 'var(--mono, ui-monospace)' : undefined,
              }}
              placeholder="输入代码或中文名，如 588000 / 证券 / 恒生科技"
              maxLength={16}
              value={kw}
              onChange={(e) => {
                setKw(e.target.value.slice(0, 16))
                setErr(null)
                setResult(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  if (cands.length) setHi((i) => Math.min(cands.length - 1, i + 1))
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  if (cands.length) setHi((i) => Math.max(0, i - 1))
                } else if (e.key === 'Enter' && !loading) {
                  const pick = cands[hi]
                  runQuery(pick ? pick.code : undefined)
                }
              }}
            />
            <button
              className="btn btn-primary"
              style={{ height: 36, minWidth: 116, justifyContent: 'center' }}
              disabled={loading || (!cands[hi] && kw.replace(/\D/g, '').length !== 6)}
              onClick={() => runQuery(cands[hi] ? cands[hi].code : undefined)}
            >
              {loading ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
              {loading ? '抓取行情…' : cands[hi] ? `添加 ${cands[hi].code}` : '查询并添加'}
            </button>
          </div>

          {/* 搜索候选（中文 / 拼音 / 代码片段） */}
          {(searching || cands.length > 0 || candNote) && (
            <div
              className="mt-1.5 rounded-[7px] overflow-hidden"
              style={{ border: '1px solid var(--border)', background: 'var(--bg)' }}
            >
              {searching && (
                <div className="px-2.5 py-2 text-[11px] muted flex items-center gap-1.5">
                  <Loader2 size={11} className="animate-spin" /> 正在搜索「{kw.trim()}」…
                </div>
              )}
              {!searching && cands.length > 0 && (
                <div className="max-h-[232px] overflow-auto">
                  {cands.map((c, i) => (
                    <button
                      key={c.code}
                      type="button"
                      disabled={loading}
                      className="w-full flex items-center gap-2 px-2.5 py-[7px] text-left"
                      style={{
                        background: i === hi ? 'var(--hover)' : 'transparent',
                        boxShadow: i === hi ? 'inset 2px 0 0 var(--base)' : 'none',
                        borderBottom: i < cands.length - 1 ? '1px solid var(--border)' : 'none',
                      }}
                      onMouseMove={() => hi !== i && setHi(i)}
                      onClick={() => runQuery(c.code)}
                      title={`${c.code} ${c.name}`}
                    >
                      <span className="mono text-[11.5px] shrink-0" style={{ color: 'var(--text)' }}>
                        {c.code}
                      </span>
                      <span className="text-[12px] truncate flex-1 min-w-0">{c.shortName}</span>
                      <span className="text-[10px] muted shrink-0">{c.category}</span>
                      {inPlans(c.code) && (
                        <span className="chip shrink-0" style={{ background: 'var(--base-bg)', color: 'var(--base)' }}>
                          已在组合
                        </span>
                      )}
                      <CornerDownLeft size={10} className="muted shrink-0" />
                    </button>
                  ))}
                </div>
              )}
              {!searching && candNote && (
                <div
                  className="px-2.5 py-1.5 text-[10px] muted leading-relaxed"
                  style={{ borderTop: cands.length ? '1px solid var(--border)' : 'none' }}
                >
                  {candNote}
                </div>
              )}
            </div>
          )}
          {syncing && (
            <div className="flex items-center gap-1.5 text-[10.5px] mt-1.5" style={{ color: 'var(--muted)' }}>
              <Loader2 size={11} className="animate-spin" /> 正在把组合内其他标的同步为真实行情（用于计算真实相关系数）…
            </div>
          )}
          <div className="text-[10.5px] muted mt-1.5 leading-relaxed">
            支持 <b>代码</b>（588000）、<b>中文</b>（证券 / 红利 / 恒生科技）、<b>拼音简写</b>（zq / hs）模糊搜索：↑↓ 选择、回车添加。选中后自动识别交易所与 T+0，按近 250 日收益算年化波动率，按 <b>近 3 年前复权收盘价分位</b>自动定底仓，全程无需手动填分位。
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
                <Chip k="名称" v={`${result.code} ${result.name}`} />
                <Chip k="现价" v={result.refPrice.toFixed(3)} />
                <Chip k="昨收" v={(result.prevClose ?? result.refPrice).toFixed(3)} />
                <Chip k="年化波动" v={`${(result.annualVol * 100).toFixed(1)}%`} />
                <Chip k="60日均振幅" v={result.atrPct ? `${(result.atrPct * 100).toFixed(1)}%` : '—'} />
                <Chip k="历史最大回撤" v={result.histMaxDD ? `-${(result.histMaxDD * 100).toFixed(1)}%` : '—'} />
                <Chip
                  k={result.listedShort ? '价格分位（全部历史）' : '价格分位（近3年）'}
                  v={`${result.percentile.toFixed(1)}%`}
                />
                <Chip k="近1年分位（参考）" v={`${(result.pct1y ?? result.percentile).toFixed(1)}%`} />
                <Chip k="交易制度" v={result.settlement} />
              </div>
              <div className="text-[10px] muted mt-1.5 leading-relaxed">
                {result.listedShort
                  ? `上市不满 3 年，按全部历史计算（样本 ${result.sampleDays ?? 0} 个交易日${result.firstDate ? `，${result.firstDate} 起` : ''}）`
                  : `分位由近 3 年前复权收盘价（${result.sampleDays ?? 0} 个交易日）自动算出，已直接用于底仓比例`}
                {result.atrPct && result.histMaxDD
                  ? `；大小网步长按 60 日均振幅 ${(result.atrPct * 100).toFixed(1)}% 与历史最大回撤 -${(
                      result.histMaxDD * 100
                    ).toFixed(1)}% 智能定制。`
                  : ''}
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
                onClick={() => runQuery(m.code)}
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
            </div>
            <div className="text-[10px] muted">
              离线数据没有真实 K 线，K 线页用「参考价 + 类别波动率」模拟绘制；之后点「刷新行情」即可换成真实序列。
              分位与底仓比例由系统自动计算，无需手动填写。
            </div>

            {/* 高级：手动覆盖分位（默认折叠，日常无需干预） */}
            <div className="rounded-[7px]" style={{ border: '1px solid var(--border)' }}>
              <button
                type="button"
                className="w-full flex items-center gap-1.5 px-2 py-1.5 text-[11px]"
                style={{ color: advancedPctOpen ? 'var(--text)' : 'var(--muted)' }}
                onClick={() => setAdvancedPctOpen((v) => !v)}
              >
                <ChevronDown
                  size={12}
                  style={{ transform: advancedPctOpen ? 'none' : 'rotate(-90deg)', transition: 'transform .15s' }}
                />
                高级：手动覆盖分位
                <span className="ml-auto num text-[10px]" style={{ color: 'var(--muted)' }}>
                  {form.percentile.toFixed(1)}%
                </span>
              </button>
              {advancedPctOpen && (
                <div className="px-2 pb-2 animate-in">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={0.1}
                    value={form.percentile}
                    onChange={(e) => setForm({ ...form, percentile: Number(e.target.value) })}
                  />
                  <div className="text-[10px] muted leading-relaxed mt-1">
                    正常流程不需要动这里：抓取真实行情后会按<b>近 3 年前复权收盘价分位</b>（历史收盘价 ≤ 现价的占比）自动写入并驱动动态底仓。
                    只有在你确信需要用别处算出的估值分位时才手动覆盖。
                  </div>
                </div>
              )}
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
