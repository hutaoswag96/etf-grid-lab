import { Copy } from 'lucide-react'
import type { EtfComputation, GridLevel } from '../types'
import { money, pct, roundTick } from '../lib/fee'
import { ActionChip } from './ui'

const num = (v: number) => v.toLocaleString('zh-CN')
const distText = (p: number, last: number) => {
  if (!(last > 0) || !(p > 0)) return undefined
  const d = (p / last - 1) * 100
  return `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)}%`
}

/* ============================================================================
 * 券商条件单「6 个填空项」卡片
 *  - 券商网格条件单只支持固定每笔份数，这里按 App 表单顺序排成 6 行，直接照抄
 *  - 订单列表页（网格清单）与策略页（今日操作清单）共用同一份算法，避免两处不一致
 * ==========================================================================*/

export interface TicketData {
  net: 'small' | 'large'
  isSmall: boolean
  down: GridLevel[]
  up: GridLevel[]
  step: number
  stepAbs: number
  stepText: string
  shares: number
  minKeep: number
  maxHold: number
  lower: number
  upper: number
  /** 复制到剪贴板的整段文字 */
  text: string
}

export function buildTicket(comp: EtfComputation, net: 'small' | 'large'): TicketData {
  const isSmall = net === 'small'
  const meta = comp.meta
  // 条件单基准价取各自网最新基准（小网用 smallLatestBasePrice / 大网用 largeLatestBasePrice）
  const price = isSmall ? comp.smallLatestBasePrice : comp.largeLatestBasePrice
  const down = isSmall ? comp.smallGrids : comp.largeGrids
  const up = isSmall ? comp.smallUpGrids : comp.largeUpGrids
  const step = isSmall ? comp.smallStep : comp.largeStep
  const shares = isSmall ? comp.smallShares : comp.largeShares
  const minKeep = comp.minKeepShares
  const maxHold = isSmall ? comp.smallMaxHold : comp.largeMaxHold

  const filled = down.filter((g) => g.shares > 0)
  const lower = filled.length ? Math.min(...filled.map((g) => g.buyPrice)) : price
  const ups = up.filter((g) => g.shares > 0)
  const fromGrids = ups.length ? Math.max(...ups.map((g) => g.sellPrice)) : 0
  // 区间上限至少预留 +25%，底仓不多时也不至于只铺到现价
  const upper = Math.max(roundTick(price * 1.25), fromGrids)

  const stepAbs = roundTick(price * step)
  const stepText = isSmall
    ? `跌 ${pct(step, 1)} 买 / 涨 ${pct(step, 1)} 卖`
    : `跌 ${stepAbs.toFixed(3)} 元 买 / 涨 ${stepAbs.toFixed(3)} 元 卖`

  const text = [
    `【${meta.code} ${meta.shortName} · ${isSmall ? '小网（等比）' : '大网（等差）'} 条件单】`,
    `${isSmall ? '小网最新基准价' : '大网最新基准价'}（实盘起始）：${price.toFixed(3)}`,
    `价格区间：${lower.toFixed(3)} ~ ${upper.toFixed(3)}`,
    `触发步长：${stepText}`,
    `每笔委托数量：${shares.toLocaleString('zh-CN')} 份（固定）`,
    `最小底仓保留：${minKeep.toLocaleString('zh-CN')} 份`,
    `最大持仓上限：${maxHold.toLocaleString('zh-CN')} 份`,
    ...(comp.turnComp > 0
      ? [`拐点补偿：确认 ${(comp.turnComp * 100).toFixed(2)}%（真实买入线=理论线×(1−补偿)，真实卖出线=理论线×(1+补偿)）`]
      : []),
    `（先买底仓 ${comp.baseShares.toLocaleString('zh-CN')} 份；建议开启「回落拐点」确认）`,
  ].join('\n')

  return { net, isSmall, down, up, step, stepAbs, stepText, shares, minKeep, maxHold, lower, upper, text }
}

function Field({ k, v, hint, color }: { k: string; v: string; hint?: string; color?: string }) {
  return (
    <div className="py-[5px]" style={{ borderBottom: '1px dashed var(--border)' }}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[10.5px] muted shrink-0">{k}</span>
        <span className="text-[12px] font-semibold num text-right" style={{ color: color ?? 'var(--text)' }}>
          {v}
        </span>
      </div>
      {hint && (
        <div className="text-[9.5px] text-right mt-[1px]" style={{ color: 'var(--muted)' }}>
          {hint}
        </div>
      )}
    </div>
  )
}

export function OrderTicketCard({
  comp,
  net,
  onCopy,
  highlight = false,
}: {
  comp: EtfComputation
  net: 'small' | 'large'
  onCopy: (text: string, label: string) => void
  /** 傻瓜模式里的主卡片：字号略大、边框加强 */
  highlight?: boolean
}) {
  const t = buildTicket(comp, net)
  const color = t.isSmall ? 'var(--small)' : 'var(--large)'
  const bg = t.isSmall ? 'var(--small-bg)' : 'var(--large-bg)'
  const price = t.isSmall ? comp.smallLatestBasePrice : comp.largeLatestBasePrice
  const curPx = comp.meta.refPrice
  const nextBuy = t.isSmall ? comp.smallNextBuy : comp.largeNextBuy
  const nextSell = t.isSmall ? comp.smallNextSell : comp.largeNextSell
  const downRows = t.down.filter((g) => g.shares > 0)
  const upRows = t.up.filter((g) => g.shares > 0)

  return (
    <div
      className="rounded-[10px] p-3"
      style={{
        background: 'var(--card)',
        border: `${highlight ? 1.5 : 1}px solid ${color}`,
        boxShadow: '0 1px 2px rgba(15,23,42,0.04)',
      }}
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="w-1.5 h-4 rounded-full shrink-0" style={{ background: color }} />
          <span className="text-[12.5px] font-semibold truncate" style={{ color }}>
            {t.isSmall ? '小网单 · 等比' : '大网单 · 等差'}
          </span>
          <span className="chip shrink-0 num" style={{ background: bg, color }}>
            {pct(t.step, 1)} × {t.down.length} 格
          </span>
        </div>
        <button
          className="btn h-6 px-2 text-[10.5px] shrink-0"
          style={{ color }}
          onClick={() => onCopy(t.text, t.isSmall ? '小网参数' : '大网参数')}
        >
          <Copy size={11} /> 复制
        </button>
      </div>

      {/* 一眼看清：这一刻该在哪买、在哪卖 */}
      <div
        className="mb-2 rounded-[7px] px-2 py-1.5 flex items-center gap-x-1.5 gap-y-1 flex-wrap"
        style={{ background: 'var(--bg)', border: `1px solid ${color}55` }}
      >
        <span className="text-[10.5px] muted shrink-0">现在这一对</span>
        <ActionChip
          side="buy"
          price={nextBuy}
          size="sm"
          sub={curPx > 0 && curPx <= nextBuy + 0.0005 ? '买点已到' : `等跌 ${distText(nextBuy, curPx) ?? ''}`}
        />
        <span className="muted text-[11px]">→</span>
        <ActionChip
          side="sell"
          price={nextSell}
          size="sm"
          sub={
            curPx > 0 && Math.abs(curPx - nextSell) <= 0.0005
              ? '卖点已到'
              : curPx > nextSell
                ? '现价已在其上方'
                : `等涨 ${distText(nextSell, curPx) ?? ''}`
          }
        />
      </div>

      <Field
        k={t.isSmall ? '① 小网最新基准价（实盘起始）' : '① 大网最新基准价（实盘起始）'}
        v={`${price.toFixed(3)} 元`}
        hint="App 里填「触发基准价」（各自网最新基准价）"
      />
      <Field
        k="② 价格区间"
        v={`${t.lower.toFixed(3)} ~ ${t.upper.toFixed(3)}`}
        hint={`下 -${((1 - t.lower / price) * 100).toFixed(1)}% / 上 +${(((t.upper - price) / price) * 100).toFixed(1)}%（高抛档 ${t.up.length} 个${t.up.length < 3 ? '，受底仓份数限制' : ''}）`}
        color={color}
      />
      <Field
        k="③ 触发步长"
        v={t.stepText}
        hint={t.isSmall ? '等比：卖价 = 买价 ÷ (1 − 步长)' : `等差：每格固定 ${t.stepAbs.toFixed(3)} 元价差`}
      />
      <Field k="④ 每笔委托数量" v={`${t.shares.toLocaleString('zh-CN')} 份（固定）`} hint="所有档位同一份数，100 的整数倍" />
      <Field k="⑤ 最小底仓保留" v={`${t.minKeep.toLocaleString('zh-CN')} 份`} hint="再跌也不卖破这个数，防止把底仓卖光" />
      <Field
        k="⑥ 最大持仓上限"
        v={`${t.maxHold.toLocaleString('zh-CN')} 份`}
        hint={`底仓 ${comp.baseShares.toLocaleString('zh-CN')} + 本网 ${t.down.length} 格满铺`}
      />

      {/* 逐格买卖价：每行一对，照这个在券商 App 填 */}
      {(downRows.length > 0 || upRows.length > 0) && (
        <div className="mt-2 rounded-[7px] overflow-hidden" style={{ border: '1px solid var(--border)' }}>
          <div
            className="px-2 py-1 flex items-center justify-between text-[10px] font-semibold"
            style={{ background: 'var(--bg)', color: 'var(--text)' }}
          >
            <span>逐格买卖价（低吸档：跌到「买」→ 涨到「卖」）</span>
            <span className="num font-normal muted">现价 {curPx.toFixed(3)}</span>
          </div>
          <div className="max-h-[196px] overflow-auto">
            {downRows.map((g) => (
              <div
                key={g.id}
                className="flex items-center gap-1.5 px-2 py-[3px]"
                style={{ borderTop: '1px solid var(--border)' }}
              >
                <span className="num w-4 shrink-0 text-[10px]" style={{ color }}>
                  {g.index}
                </span>
                <ActionChip side="buy" price={g.buyPrice} size="sm" />
                <span className="muted text-[10px]">→</span>
                <ActionChip side="sell" price={g.sellPrice} size="sm" />
                <span className="ml-auto num text-[10px] muted whitespace-nowrap">
                  {num(g.shares)} 份 · +¥{g.netProfit.toFixed(0)}
                </span>
              </div>
            ))}
            {upRows.length > 0 && (
              <div
                className="px-2 py-1 text-[9.5px] font-semibold"
                style={{ background: 'var(--bg)', color: 'var(--muted)', borderTop: '1px solid var(--border)' }}
              >
                高抛档（用底仓先卖后买回：涨到「卖」→ 回落到「买」）
              </div>
            )}
            {upRows.map((g) => (
              <div
                key={g.id}
                className="flex items-center gap-1.5 px-2 py-[3px]"
                style={{ borderTop: '1px solid var(--border)' }}
              >
                <span className="num w-4 shrink-0 text-[10px]" style={{ color }}>
                  抛{-g.index}
                </span>
                <ActionChip side="sell" price={g.sellPrice} size="sm" />
                <span className="muted text-[10px]">→</span>
                <ActionChip side="buy" price={g.buyPrice} size="sm" />
                <span className="ml-auto num text-[10px] muted whitespace-nowrap">
                  {num(g.shares)} 份 · +¥{g.netProfit.toFixed(0)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mt-2 text-[9.5px] muted leading-relaxed">
        建议开启「回落拐点 / 反弹确认」再触发；两张单互不干扰，先挂大网再挂小网。预算 ¥{money(t.isSmall ? comp.smallBudget : comp.largeBudget, 0)}
        ，满铺占用 ¥{money(t.isSmall ? comp.smallCapitalUsed : comp.largeCapitalUsed, 0)}。
        {comp.turnComp > 0 && (
          <span style={{ color: 'var(--warn)' }}>
            {' '}
            已开启拐点补偿 {(comp.turnComp * 100).toFixed(2)}%：价格区间与逐格点位已按补偿后的真实触发线展示。
          </span>
        )}
      </div>
    </div>
  )
}
