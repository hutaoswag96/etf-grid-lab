import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Info } from 'lucide-react'

/* ------------------------------- Card ------------------------------- */
export function Card({
  children,
  className = '',
  pad = true,
}: {
  children: React.ReactNode
  className?: string
  pad?: boolean
}) {
  return <div className={`card ${pad ? 'card-pad' : ''} ${className}`}>{children}</div>
}

export function SectionHeader({
  title,
  sub,
  right,
  icon,
}: {
  title: string
  sub?: string
  right?: React.ReactNode
  icon?: React.ReactNode
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
      <div className="flex items-start gap-2 min-w-0 flex-1">
        {icon && <div className="mt-[2px] muted">{icon}</div>}
        <div className="min-w-0">
          <div className="section-title truncate">{title}</div>
          {sub && <div className="text-[11px] muted mt-0.5 leading-relaxed">{sub}</div>}
        </div>
      </div>
      {right && (
        <div className="flex items-center gap-1.5 shrink-0 ml-auto w-full sm:w-auto justify-end sm:justify-start">
          {right}
        </div>
      )}
    </div>
  )
}

/* ------------------------------ Toggle ------------------------------ */
export function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label?: string
  hint?: string
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="flex items-center gap-2 text-left group"
      title={hint}
    >
      <span
        className="relative rounded-full transition-colors shrink-0"
        style={{
          width: 30,
          height: 17,
          background: checked ? 'var(--base)' : 'var(--border)',
        }}
      >
        <span
          className="absolute rounded-full bg-white transition-all"
          style={{ width: 13, height: 13, top: 2, left: checked ? 15 : 2 }}
        />
      </span>
      {label && <span className="text-[12px] font-medium">{label}</span>}
    </button>
  )
}

/* ---------------------------- Segmented ---------------------------- */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = 'sm',
}: {
  value: T
  options: { value: T; label: string; icon?: React.ReactNode; color?: string }[]
  onChange: (v: T) => void
  size?: 'sm' | 'md'
}) {
  return (
    <div
      className="inline-flex flex-nowrap items-center p-[2px] rounded-[7px] gap-[2px] shrink-0"
      style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
    >
      {options.map((o) => {
        const active = o.value === value
        return (
          <button
            key={o.value}
            onClick={() => onChange(o.value)}
            className={`flex items-center gap-1 rounded-[5px] transition-all whitespace-nowrap shrink-0 ${
              size === 'sm' ? 'h-[24px] px-3 text-[11.5px]' : 'h-[28px] px-4 text-[12px]'
            }`}
            style={{
              background: active ? 'var(--card)' : 'transparent',
              color: active ? o.color || 'var(--text)' : 'var(--muted)',
              fontWeight: active ? 600 : 500,
              boxShadow: active ? '0 1px 2px rgba(15,23,42,0.08)' : 'none',
            }}
          >
            {o.icon}
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

/* ------------------------------ Slider ------------------------------ */
export function SliderRow({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format,
  hint,
  accent = 'var(--base)',
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
  format: (v: number) => string
  hint?: string
  accent?: string
}) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <span className="text-[11.5px] muted flex items-center gap-1">
          {label}
          {hint && (
            <span title={hint} className="inline-flex">
              <Info size={11} className="opacity-60" />
            </span>
          )}
        </span>
        <span className="text-[12px] font-semibold num" style={{ color: accent }}>
          {format(value)}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{
          background: `linear-gradient(to right, ${accent} 0%, ${accent} ${
            ((value - min) / (max - min)) * 100
          }%, var(--border) ${((value - min) / (max - min)) * 100}%, var(--border) 100%)`,
        }}
      />
    </div>
  )
}

/* --------------------------- NumberField --------------------------- */
export function NumberField({
  label,
  value,
  onChange,
  step = 1,
  suffix,
  prefix,
  width = 'w-full',
  hint,
}: {
  label?: string
  value: number
  onChange: (v: number) => void
  step?: number
  suffix?: string
  prefix?: string
  width?: string
  hint?: string
}) {
  const [text, setText] = useState(String(value))
  useEffect(() => {
    setText(String(value))
  }, [value])
  return (
    <div className={width}>
      {label && <label className="label">{label}</label>}
      <div className="relative flex items-center">
        {prefix && (
          <span className="absolute left-2 text-[11px] muted pointer-events-none">{prefix}</span>
        )}
        <input
          type="number"
          className="input"
          style={{ paddingLeft: prefix ? 18 : 8, paddingRight: suffix ? 30 : 8 }}
          value={text}
          step={step}
          title={hint}
          onChange={(e) => {
            setText(e.target.value)
            const n = Number(e.target.value)
            if (Number.isFinite(n)) onChange(n)
          }}
          onBlur={() => {
            if (!Number.isFinite(Number(text))) setText(String(value))
          }}
        />
        {suffix && (
          <span className="absolute right-2 text-[11px] muted pointer-events-none whitespace-nowrap">{suffix}</span>
        )}
      </div>
    </div>
  )
}

/* --------------------------- Stat / Delta --------------------------- */
export function Delta({ value, digits = 2, suffix = '%' }: { value: number; digits?: number; suffix?: string }) {
  const up = value >= 0
  return (
    <span
      className="num font-semibold"
      style={{ color: up ? 'var(--up)' : 'var(--down)' }}
    >
      {up ? '+' : ''}
      {value.toFixed(digits)}
      {suffix}
    </span>
  )
}

export function Badge({
  children,
  color = 'var(--base)',
  bg,
  border,
}: {
  children: React.ReactNode
  color?: string
  bg?: string
  border?: string
}) {
  return (
    <span
      className="chip"
      style={{ color, background: bg || 'var(--hover)', border: border ? `1px solid ${border}` : 'none' }}
    >
      {children}
    </span>
  )
}

/**
 * 买卖动作标签：红底白字「买」/ 绿底白字「卖」+ 价格，一眼分清在哪里买、在哪里卖。
 * 颜色用固定语义变量 --buy / --sell，不随「红涨绿跌 / 绿涨红跌」方案翻转。
 */
export function ActionChip({
  side,
  price,
  net,
  sub,
  size = 'md',
}: {
  side: 'buy' | 'sell'
  price: number
  /** 可选：小网 / 大网 归属，仅作灰色小字提示 */
  net?: 'small' | 'large'
  /** 可选：附加小字，如「距现价 −3.0%」「已到买点」 */
  sub?: string
  size?: 'sm' | 'md' | 'lg'
}) {
  const color = side === 'buy' ? 'var(--buy)' : 'var(--sell)'
  const bg = side === 'buy' ? 'var(--buy-bg)' : 'var(--sell-bg)'
  const label = side === 'buy' ? '买' : '卖'
  const fs = size === 'lg' ? 14 : size === 'sm' ? 10.5 : 12
  const tagFs = size === 'lg' ? 11 : size === 'sm' ? 9 : 10
  return (
    <span
      className="inline-flex items-center gap-1 rounded-[5px] num font-semibold whitespace-nowrap"
      style={{
        background: bg,
        color,
        border: `1px solid ${color}55`,
        padding: size === 'lg' ? '2px 7px 2px 3px' : size === 'sm' ? '0px 5px 0px 2px' : '1px 6px 1px 3px',
      }}
    >
      <span
        className="inline-flex items-center justify-center rounded-[3px] font-bold"
        style={{
          background: color,
          color: '#fff',
          fontSize: tagFs,
          minWidth: tagFs + 5,
          height: tagFs + 5,
          padding: '0 2px',
          lineHeight: 1,
        }}
      >
        {label}
      </span>
      <span style={{ fontSize: fs, lineHeight: 1.25 }}>{price.toFixed(3)}</span>
      {net && (
        <span className="font-normal" style={{ fontSize: tagFs - 0.5, color: net === 'small' ? 'var(--small)' : 'var(--large)' }}>
          {net === 'small' ? '小网' : '大网'}
        </span>
      )}
      {sub && (
        <span className="font-normal" style={{ fontSize: tagFs, opacity: 0.85 }}>
          {sub}
        </span>
      )}
    </span>
  )
}

/* ------------------------------ Modal ------------------------------ */
export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  width = 520,
}: {
  open: boolean
  onClose: () => void
  title: string
  children: React.ReactNode
  footer?: React.ReactNode
  width?: number
}) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    if (open) window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [open, onClose])

  if (!open) return null
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(2,6,23,0.45)' }}
      onClick={onClose}
    >
      <div
        className="card animate-in w-full"
        style={{ maxWidth: width, maxHeight: '90vh', overflow: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between px-4 h-11"
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          <div className="section-title">{title}</div>
          <button className="btn btn-ghost h-6 px-2" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="p-4">{children}</div>
        {footer && (
          <div
            className="px-4 py-3 flex justify-end gap-2"
            style={{ borderTop: '1px solid var(--border)' }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

/* ------------------------------ Toast ------------------------------ */
export function useToast() {
  const [msg, setMsg] = useState<string | null>(null)
  const timer = useRef<number | null>(null)
  const show = (m: string) => {
    setMsg(m)
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setMsg(null), 2200)
  }
  const node = msg
    ? createPortal(
        <div
          className="fixed left-1/2 -translate-x-1/2 bottom-8 z-[60] flex items-center gap-2 px-3 py-2 rounded-lg text-[12px] font-medium"
          style={{ background: 'var(--text)', color: 'var(--bg)' }}
        >
          <Check size={13} /> {msg}
        </div>,
        document.body,
      )
    : null
  return { show, node }
}

/* --------------------------- Select (native) --------------------------- */
export function Select({
  value,
  onChange,
  options,
  label,
}: {
  value: string
  onChange: (v: string) => void
  options: { value: string; label: string }[]
  label?: string
}) {
  return (
    <div>
      {label && <label className="label">{label}</label>}
      <div className="relative">
        <select
          className="input appearance-none pr-6"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown size={12} className="absolute right-2 top-1/2 -translate-y-1/2 muted pointer-events-none" />
      </div>
    </div>
  )
}
