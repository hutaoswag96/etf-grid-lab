import type { EtfPlan, LedgerTrade } from '../types'
import { roundTick } from './fee'

/* ============================================================================
 * 两层基准价：初始基准（永不改动）+ 小网/大网最新基准（各自独立）
 *  - initialBasePrice：建档/启用时锁定；成交与行情都不得修改
 *  - smallLatestBasePrice / largeLatestBasePrice：初始 = initialBasePrice；
 *    每当对应网有一笔真实成交（1m 自动记账或手动录入），更新为该笔成交价
 *  - 手动修改 / 删除任意流水后，按「剩余流水」中对应网最后一笔成交价全量回算；
 *    若剩余流水已无该网成交，则回到 initialBasePrice
 *  - 30 秒实时快照与未成交 K 线不触发本模块
 *  - 演示流水（source='demo'）只用于预览，绝不参与基准回算
 * ==========================================================================*/

/** 从已解析流水判断这笔成交触发了哪张网（小网/大网） */
export function fillNetsOf(t: {
  source?: string
  gridNet?: 'small' | 'large'
  net?: LedgerTrade['net']
  allocations?: LedgerTrade['allocations']
}): ('small' | 'large')[] {
  // 持仓校准 / 演示流水不是网格真实成交，不参与「最新基准」回算
  if (t.source === 'calibrate' || t.source === 'demo') return []
  if (t.gridNet === 'small' || t.gridNet === 'large') return [t.gridNet]
  const set = new Set<'small' | 'large'>()
  for (const a of t.allocations ?? []) {
    if (a.kind === 'grid' && (a.net === 'small' || a.net === 'large')) set.add(a.net)
  }
  return [...set]
}

export interface LatestBaseChange {
  code: string
  net: 'small' | 'large'
  from: number
  to: number
  /** fill=按最近一笔成交价；initial=已无对应网成交，回到初始基准 */
  source: 'fill' | 'initial'
}

const parseMs = (s: string) => {
  const n = Date.parse(s)
  return Number.isFinite(n) ? n : 0
}

/**
 * 纯函数：按「剩余流水」全量回算每只标的的小网/大网最新基准价。
 * ledgerTrades 为联动账本解析后的流水（含 gridNet / allocations），内部按成交时间升序取最后一笔。
 */
export function recomputeLatestBases(
  plans: EtfPlan[],
  ledgerTrades: LedgerTrade[],
): { plans: EtfPlan[]; changes: LatestBaseChange[]; changed: boolean } {
  // code::net → 该网最后一笔真实成交
  const lastFill = new Map<string, { price: number; ms: number; idx: number }>()
  const sorted = ledgerTrades
    .map((t, idx) => ({ t, idx }))
    .filter(({ t }) => t.source !== 'demo' && t.price > 0)
    .sort((a, b) => parseMs(a.t.time) - parseMs(b.t.time) || a.idx - b.idx)
  for (const { t, idx } of sorted) {
    for (const net of fillNetsOf(t)) {
      lastFill.set(`${t.code}::${net}`, { price: t.price, ms: parseMs(t.time), idx })
    }
  }

  const changes: LatestBaseChange[] = []
  let anyChanged = false
  const nextPlans = plans.map((p) => {
    // 固定锚点模式（用户手动关闭成交自动更新）：不动最新基准，只补齐新字段名
    if (p.autoResetBase === false) {
      const curSmall =
        p.smallLatestBasePrice && p.smallLatestBasePrice > 0
          ? p.smallLatestBasePrice
          : (p.smallBasePrice ?? p.initialBasePrice)
      const curLarge =
        p.largeLatestBasePrice && p.largeLatestBasePrice > 0
          ? p.largeLatestBasePrice
          : (p.largeBasePrice ?? p.initialBasePrice)
      if (
        p.smallLatestBasePrice === curSmall &&
        p.largeLatestBasePrice === curLarge
      ) {
        return p
      }
      anyChanged = true
      const fixed: EtfPlan = { ...p, smallLatestBasePrice: curSmall, largeLatestBasePrice: curLarge }
      delete fixed.smallBasePrice
      delete fixed.largeBasePrice
      return fixed
    }

    const legacyBase = p.live?.basePrice && p.live.basePrice > 0 ? roundTick(p.live.basePrice) : undefined
    const legacyStart = p.startPrice && p.startPrice > 0 ? roundTick(p.startPrice) : undefined
    const initialAnchor =
      p.initialBasePrice && p.initialBasePrice > 0
        ? roundTick(p.initialBasePrice)
        : (legacyStart ?? legacyBase ?? p.smallLatestBasePrice ?? p.smallBasePrice)
    if (!(initialAnchor && initialAnchor > 0)) return p
    const initial = roundTick(initialAnchor)

    const curSmallRaw = p.smallLatestBasePrice ?? p.smallBasePrice ?? initial
    const curLargeRaw = p.largeLatestBasePrice ?? p.largeBasePrice ?? initial
    const curSmall = curSmallRaw > 0 ? roundTick(curSmallRaw) : initial
    const curLarge = curLargeRaw > 0 ? roundTick(curLargeRaw) : initial

    const sFill = lastFill.get(`${p.code}::small`)
    const lFill = lastFill.get(`${p.code}::large`)
    const nextSmall = sFill ? roundTick(sFill.price) : initial
    const nextLarge = lFill ? roundTick(lFill.price) : initial

    const smallChanged = Math.abs(nextSmall - curSmall) > 1e-9
    const largeChanged = Math.abs(nextLarge - curLarge) > 1e-9
    const missingField =
      p.smallLatestBasePrice == null || p.largeLatestBasePrice == null
    if (!smallChanged && !largeChanged && !missingField) return p

    if (smallChanged) {
      changes.push({
        code: p.code,
        net: 'small',
        from: curSmall,
        to: nextSmall,
        source: sFill ? 'fill' : 'initial',
      })
    }
    if (largeChanged) {
      changes.push({
        code: p.code,
        net: 'large',
        from: curLarge,
        to: nextLarge,
        source: lFill ? 'fill' : 'initial',
      })
    }
    anyChanged = true
    const next: EtfPlan = {
      ...p,
      initialBasePrice: initial,
      smallLatestBasePrice: nextSmall,
      largeLatestBasePrice: nextLarge,
    }
    // 清理旧字段名，避免两套值并存造成歧义
    delete next.smallBasePrice
    delete next.largeBasePrice
    return next
  })

  return { plans: anyChanged ? nextPlans : plans, changes, changed: anyChanged }
}
