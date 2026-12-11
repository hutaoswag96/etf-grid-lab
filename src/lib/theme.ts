import type { Theme } from '../types'

export interface Palette {
  bg: string
  card: string
  border: string
  text: string
  muted: string
  up: string
  upBg: string
  down: string
  downBg: string
  small: string
  large: string
  base: string
  cash: string
  gridLine: string
  axisLabel: string
}

export function palette(theme: Theme, scheme: 'cn' | 'us' = 'cn'): Palette {
  const dark = theme === 'dark'
  const upColor = scheme === 'cn' ? '#ef4444' : '#10b981'
  const downColor = scheme === 'cn' ? '#10b981' : '#ef4444'
  return {
    bg: dark ? '#0b0e14' : '#f8fafc',
    card: dark ? '#131722' : '#ffffff',
    border: dark ? '#232936' : '#e2e8f0',
    text: dark ? '#f1f5f9' : '#0f172a',
    muted: dark ? '#94a3b8' : '#64748b',
    up: upColor,
    upBg: dark
      ? scheme === 'cn'
        ? 'rgba(239,68,68,0.14)'
        : 'rgba(16,185,129,0.14)'
      : scheme === 'cn'
        ? '#fef2f2'
        : '#ecfdf5',
    down: downColor,
    downBg: dark
      ? scheme === 'cn'
        ? 'rgba(16,185,129,0.14)'
        : 'rgba(239,68,68,0.14)'
      : scheme === 'cn'
        ? '#ecfdf5'
        : '#fef2f2',
    small: '#6366f1',
    large: '#f59e0b',
    base: '#2563eb',
    cash: '#10b981',
    gridLine: dark ? '#2a3141' : '#e8edf4',
    axisLabel: dark ? '#94a3b8' : '#64748b',
  }
}

export const SEMANTIC = {
  small: '#6366f1',
  large: '#f59e0b',
  base: '#2563eb',
  cash: '#10b981',
  danger: '#ef4444',
  warn: '#f59e0b',
}
