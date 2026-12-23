import type { EtfPlan, LedgerTrade } from '../types'
import { roundTick } from './fee'

/* ============================================================================
 * 成交后重置对应网基准价（贴合券商条件单「成交即重置基准」）
 *  - 小网成交只改 smallBasePrice；大网成交只改 largeBasePrice
 *  - initialBasePrice 永不改动；autoResetBase=false 时退回固定锚点模式
 *  - 实时行情 / K 线同步不触发本函数，只在真实成交后调用
 * ==========================================================================*/

export interface BaseFill {
  code: string
  net: 'small' | 'large'
  price: number
}

export interface BaseResetChange {
  code: string
  net: 'small' | 'large'
  from: number
  to: number
}

/** 从已解析流水判断这笔成交触发了哪张网（小网/大网） */
export function fillNetsOf(t: {
  gridNet?: 'small' | 'large'
  net?: LedgerTrade['net']
  allocations?: LedgerTrade['allocations']
}): ('small' | 'large')[] {
  if (t.gridNet === 'small' || t.gridNet === 'large') return [t.gridNet]
  const set = new Set<'small' | 'large'>()
  for (const a of t.allocations ?? []) {
    if (a.kind === 'grid' && (a.net === 'small' || a.net === 'large')) set.add(a.net)
  }
  return [...set]
}

/**
 * 纯函数：把一批成交按时间顺序应用到各标的的小/大网基准上。
 * 同一标的同一张网多笔成交时取最后一笔（fills 按时间升序传入即可）。
 */
export function applyFillBaseReset(
  plans: EtfPlan[],
  fills: BaseFill[],
): { plans: EtfPlan[]; changes: BaseResetChange[] } {
  const latest = new Map<string, BaseFill>()
  for (const f of fills) {
    if (!(f.price > 0)) continue
    latest.set(`${f.code}::${f.net}`, f)
  }
  if (!latest.size) return { plans, changes: [] }

  const changes: BaseResetChange[] = []
  let anyChanged = false
  const nextPlans = plans.map((p) => {
    if (p.autoResetBase === false) return p
    const s = latest.get(`${p.code}::small`)
    const l = latest.get(`${p.code}::large`)
    if (!s && !l) return p
    let changed = false
    const next: EtfPlan = { ...p }
    if (s) {
      const to = roundTick(s.price)
      const from = p.smallBasePrice ?? 0
      if (Math.abs(to - from) > 1e-9) {
        next.smallBasePrice = to
        changes.push({ code: p.code, net: 'small', from, to })
        changed = true
      }
    }
    if (l) {
      const to = roundTick(l.price)
      const from = p.largeBasePrice ?? 0
      if (Math.abs(to - from) > 1e-9) {
        next.largeBasePrice = to
        changes.push({ code: p.code, net: 'large', from, to })
        changed = true
      }
    }
    if (!changed) return p
    anyChanged = true
    return next
  })
  return { plans: anyChanged ? nextPlans : plans, changes }
}
