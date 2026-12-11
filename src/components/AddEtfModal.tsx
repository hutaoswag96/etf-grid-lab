import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Info, Plus, Save } from 'lucide-react'
import { useStore } from '../store'
import type { EtfCategory } from '../types'
import { Modal, NumberField, Segmented, Select, Badge } from './ui'
import { BUILTIN_ETFS, CATEGORIES, CATEGORY_VOL, ETF_MAP, categoryCorr } from '../lib/etfRegistry'

const SETTLE_OPTS = [
  { value: 'T+1', label: 'T+1' },
  { value: 'T+0', label: 'T+0' },
]

export function AddEtfModal({
  open,
  onClose,
  editCode,
  onAdded,
  onEdit,
}: {
  open: boolean
  onClose: () => void
  editCode?: string | null
  onAdded?: (code: string) => void
  onEdit?: (code: string) => void
}) {
  const { strategy, addEtf, addCustomEtf, editEtf } = useStore()
  const [tab, setTab] = useState<'builtin' | 'custom'>('builtin')
  const [err, setErr] = useState<string | null>(null)

  const [form, setForm] = useState({
    code: '',
    name: '',
    settlement: 'T+1' as 'T+0' | 'T+1',
    refPrice: 1,
    percentile: 50,
    category: '成长宽基' as EtfCategory,
  })

  /* 编辑模式回填 */
  useEffect(() => {
    if (!open) return
    if (editCode) {
      const m = ETF_MAP[editCode]
      setTab('custom')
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
      setTab('builtin')
      setForm({ code: '', name: '', settlement: 'T+1', refPrice: 1, percentile: 50, category: '成长宽基' })
    }
    setErr(null)
  }, [open, editCode])

  const existingCodes = strategy.plans.map((p) => p.code)
  const isEditing = Boolean(editCode)

  /* 相关性预览：新标的 vs 现有持仓 */
  const preview = useMemo(() => {
    const code = form.code.trim()
    return existingCodes
      .filter((c) => c !== code)
      .map((c) => ({
        code: c,
        name: ETF_MAP[c]?.shortName ?? c,
        corr: code && ETF_MAP[c] ? categoryCorr(form.category, ETF_MAP[c].category) : null,
      }))
  }, [form.code, form.category, existingCodes])

  const submit = () => {
    const code = form.code.trim()
    if (!/^\d{5,6}$/.test(code)) {
      setErr('ETF 代码应为 5~6 位数字（如 588000）')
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
      onAdded?.(editCode)
      onClose()
      return
    }
    if (!ETF_MAP[code] && !/^\d{6}$/.test(code)) {
      setErr('新增代码建议为 6 位（沪 5 开头 / 深 1 开头）')
      return
    }
    const finalCode = addCustomEtf({
      code,
      name: form.name.trim(),
      settlement: form.settlement,
      refPrice: form.refPrice,
      percentile: form.percentile,
      category: form.category,
    })
    onAdded?.(finalCode)
    onClose()
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={640}
      title={isEditing ? `编辑标的 ${editCode}` : '添加标的'}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          {tab === 'custom' && (
            <button className="btn btn-primary" onClick={submit}>
              {isEditing ? <Save size={12} /> : <Plus size={12} />}
              {isEditing ? '保存修改' : '添加并加入组合'}
            </button>
          )}
        </>
      }
    >
      {!isEditing && (
        <div className="mb-3">
          <Segmented
            size="md"
            value={tab}
            options={[
              { value: 'builtin', label: '内置标的（5 只）' },
              { value: 'custom', label: '+ 自定义新增 ETF' },
            ]}
            onChange={(v) => setTab(v as 'builtin' | 'custom')}
          />
        </div>
      )}

      {tab === 'builtin' && !isEditing ? (
        <div className="space-y-1.5">
          {BUILTIN_ETFS.map((m) => {
            const inUse = existingCodes.includes(m.code)
            return (
              <div
                key={m.code}
                className="flex items-center gap-2.5 px-2.5 py-2 rounded-[7px]"
                style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
              >
                <div className="w-[132px] shrink-0">
                  <div className="text-[12px] font-semibold flex items-center gap-1.5">
                    <span className="mono">{m.code}</span>
                    <span className="truncate">{m.shortName}</span>
                  </div>
                  <div className="text-[10px] muted">
                    {m.category} · {m.settlement} · {m.indexName}
                  </div>
                </div>
                <div className="w-[62px] text-right shrink-0">
                  <div className="text-[11.5px] num font-semibold">{m.refPrice.toFixed(3)}</div>
                  <div
                    className="text-[10px] num"
                    style={{ color: m.percentile < 20 ? 'var(--base)' : m.percentile > 70 ? 'var(--warn)' : 'var(--muted)' }}
                  >
                    分位 {m.percentile.toFixed(1)}%
                  </div>
                </div>
                <div className="w-[52px] text-right shrink-0 text-[10.5px] muted num">
                  vol {(m.annualVol * 100).toFixed(0)}%
                </div>
                <div className="ml-auto shrink-0">
                  {inUse ? (
                    <Badge color="var(--cash)">已在组合</Badge>
                  ) : (
                    <button
                      className="btn h-6 text-[11px]"
                      onClick={() => {
                        addEtf(m.code, 20)
                        onAdded?.(m.code)
                        onClose()
                      }}
                    >
                      <Plus size={10} /> 加入
                    </button>
                  )}
                </div>
              </div>
            )
          })}
          <div
            className="flex items-center justify-between px-2.5 py-2 rounded-[7px] mt-2 cursor-pointer"
            style={{ background: 'var(--hover)', border: '1px dashed var(--border)' }}
            onClick={() => setTab('custom')}
          >
            <span className="text-[11.5px]" style={{ color: 'var(--base)', fontWeight: 600 }}>
              + 自定义新增 ETF（任意 A 股 / 港股 ETF）
            </span>
            <span className="text-[10px] muted">找不到的标的从这里手动录入</span>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">ETF 代码</label>
              <input
                className="input mono"
                placeholder="如 588000"
                inputMode="numeric"
                maxLength={6}
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value.replace(/[^\d]/g, '').slice(0, 6) })}
              />
              <div className="text-[10px] muted mt-1">沪市 5 开头 / 深市 1 开头，6 位数字</div>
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
                options={CATEGORIES.map((c) => ({ value: c, label: `${c}（默认波动 ${(CATEGORY_VOL[c] * 100).toFixed(0)}%）` }))}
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
                估值历史百分位：<span className="num" style={{ color: 'var(--text)' }}>{form.percentile.toFixed(1)}%</span>
              </label>
              <input
                type="range"
                min={0}
                max={100}
                step={0.1}
                value={form.percentile}
                onChange={(e) => setForm({ ...form, percentile: Number(e.target.value) })}
              />
              <div className="flex justify-between text-[9.5px] muted mt-1">
                <span>0% 极低估</span>
                <span>50%</span>
                <span>100% 极高估</span>
              </div>
            </div>
          </div>

          <div className="rounded-[7px] p-2.5" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
            <div className="text-[10.5px] muted mb-1.5 flex items-center gap-1">
              <Info size={11} /> 相关性预览（内置矩阵无此代码，先按资产类别兜底，保存后可手动微调）
            </div>
            <div className="flex flex-wrap gap-1.5">
              {preview.map((p) => (
                <span
                  key={p.code}
                  className="chip"
                  style={{
                    background: p.corr !== null && p.corr > 0.7 ? 'var(--up-bg)' : 'var(--hover)',
                    color: p.corr !== null && p.corr > 0.7 ? 'var(--danger)' : 'var(--muted)',
                  }}
                >
                  {p.code} {p.name}
                  {p.corr !== null ? ` × ${p.corr.toFixed(2)}` : ''}
                </span>
              ))}
              {!preview.length && <span className="text-[10.5px] muted">组合内暂无其他标的</span>}
            </div>
          </div>

          {isEditing && (
            <div className="text-[10px] muted">
              编辑会同步改写自定义标的档案（现价 / 分位 / 类别 / 交易制度），并重建该标的 K 线。
            </div>
          )}
          {err && (
            <div className="text-[11px] flex items-center gap-1.5" style={{ color: 'var(--danger)' }}>
              <AlertTriangle size={12} /> {err}
            </div>
          )}
        </div>
      )}

      {/* 已自定义标的列表（可编辑） */}
      {!isEditing && (
        <div className="mt-3 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
          <div className="text-[10.5px] muted mb-1.5">已自定义标的（点击编辑现价 / 分位）</div>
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
              <span className="text-[10.5px] muted">暂无自定义标的</span>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
