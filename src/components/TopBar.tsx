import { ArrowDownRight, ArrowUpRight, Check, Moon, RotateCcw, Sun } from 'lucide-react'
import { useStore } from '../store'
import { money, round2 } from '../lib/fee'
import { ETF_MAP } from '../lib/demoData'

export function TopBar() {
  const { ui, setUi, strategy, updateStrategy } = useStore()
  const titles: Record<string, { t: string; s: string }> = {
    generator: { t: '组合策略生成器', s: '估值分位驱动底仓 · 大小交叉双网格' },
    orders: { t: '网格清单 & 条件单助手', s: '等比小网 / 等差大网 · 100 份整数倍委托' },
    ledger: { t: '实盘交易记录本', s: '自动配对 · 共用备用金池流水' },
    chart: { t: 'K线复盘 & 破网预警', s: 'BS 成交点 · 大小网价格线叠加' },
  }
  const cur = titles[ui.page]
  return (
    <header className="flex items-center justify-between gap-3 mb-4">
      <div className="min-w-0">
        <h1 className="text-[17px] font-bold tracking-tight leading-tight truncate">{cur.t}</h1>
        <p className="text-[11.5px] muted mt-0.5 truncate">{cur.s}</p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <div className="hidden lg:flex items-center gap-1.5 text-[10.5px] muted">
          <Check size={12} style={{ color: 'var(--cash)' }} />
          本地已保存
        </div>
        <input
          className="input hidden sm:block"
          style={{ width: 180, height: 28 }}
          value={strategy.name}
          onChange={(e) => updateStrategy({ name: e.target.value })}
          title="策略名称（自动保存）"
        />
        <button
          className="btn h-7 px-2"
          onClick={() => setUi({ scheme: ui.scheme === 'cn' ? 'us' : 'cn' })}
          title="切换涨跌配色习惯"
        >
          {ui.scheme === 'cn' ? (
            <>
              <ArrowUpRight size={13} style={{ color: '#ef4444' }} />
              <ArrowDownRight size={13} style={{ color: '#10b981' }} />
            </>
          ) : (
            <>
              <ArrowUpRight size={13} style={{ color: '#10b981' }} />
              <ArrowDownRight size={13} style={{ color: '#ef4444' }} />
            </>
          )}
        </button>
        <button
          className="btn h-7 px-2"
          onClick={() => setUi({ theme: ui.theme === 'dark' ? 'light' : 'dark' })}
          title="切换主题"
        >
          {ui.theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
        </button>
      </div>
    </header>
  )
}

export function KpiCards() {
  const { kpi, pool, matched, strategy, portfolio } = useStore()
  const profit = kpi.realizedProfit
  const profitUp = profit >= 0

  const cards = [
    {
      label: strategy.capitalMode === 'shared' ? '共用池剩余可用现金' : '独立池剩余可用现金',
      value: `¥${money(kpi.poolAvailable, 2)}`,
      color: 'var(--cash)',
      sub: `${strategy.capitalMode === 'shared' ? '池总量' : '各池合计'} ¥${money(pool.poolTotal, 0)} · 占用 ${(
        kpi.poolUsage * 100
      ).toFixed(1)}%`,
      bar: kpi.poolUsage,
      barColor: kpi.poolUsage > 0.85 ? 'var(--danger)' : 'var(--base)',
    },
    {
      label: '累计已实现网格利润',
      value: `${profitUp ? '+' : '−'}¥${money(Math.abs(profit), 2)}`,
      color: profitUp ? 'var(--up)' : 'var(--down)',
      sub: `已完成 ${matched.matches.length} 对 · 未平 ${matched.openLots.length} 批`,
      bar: null as number | null,
    },
    {
      label: '累计税费',
      value: `¥${money(kpi.totalFee, 2)}`,
      color: 'var(--text)',
      sub: `佣金 ${(strategy.fee.commission * 10000).toFixed(2)}‱ · ${strategy.fee.minFiveExempt ? '免5' : '最低5元'}`,
      bar: null as number | null,
    },
    {
      label: '当前综合持仓成本',
      value: `¥${money(kpi.openCost, 2)}`,
      color: 'var(--base)',
      sub: `市值 ¥${money(kpi.openMarketValue, 2)} · 浮盈 ${kpi.openPnl >= 0 ? '+' : '−'}¥${money(Math.abs(kpi.openPnl), 2)}`,
      bar: null as number | null,
    },
  ]

  return (
    <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 mb-4">
      {cards.map((c) => (
        <div key={c.label} className="card px-3.5 py-3">
          <div className="text-[10.5px] muted tracking-wide">{c.label}</div>
          <div className="kpi-value mt-1" style={{ color: c.color }}>
            {c.value}
          </div>
          <div className="text-[10.5px] muted mt-1 num truncate">{c.sub}</div>
          {c.bar !== null && (
            <div className="mt-2 h-[3px] rounded-full overflow-hidden" style={{ background: 'var(--border)' }}>
              <div
                className="h-full rounded-full transition-all"
                style={{ width: `${Math.min(100, c.bar * 100)}%`, background: c.barColor }}
              />
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

export function PoolStrip() {
  const { pool, strategy, kpi } = useStore()
  const rows = Object.entries(pool.byCode)
  return (
    <div className="card px-3.5 py-3 mb-4">
      <div className="flex items-center justify-between mb-2.5">
        <div className="text-[11.5px] font-semibold">
          {strategy.capitalMode === 'shared' ? '共用备用金池 · 各标的占用' : '单标的独立池 · 各标的占用'}
        </div>
        <div className="text-[10.5px] muted num">
          可用 ¥{money(kpi.poolAvailable, 0)} / 总量 ¥{money(pool.poolTotal, 0)}
        </div>
      </div>
      <div className="space-y-2">
        {rows.map(([code, s]) => {
          const meta = ETF_MAP[code]
          const w = Math.min(100, s.usage * 100)
          return (
            <div key={code} className="flex items-center gap-2.5">
              <div className="w-[104px] shrink-0 text-[11px] truncate">
                <span className="mono">{code}</span>{' '}
                <span className="muted">{meta?.shortName?.replace('ETF', '')}</span>
              </div>
              <div className="flex-1 h-[6px] rounded-full overflow-hidden" style={{ background: 'var(--border)' }}>
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${w}%`,
                    background: s.usage >= 1 ? 'var(--danger)' : s.usage >= 0.9 ? 'var(--warn)' : 'var(--base)',
                  }}
                />
              </div>
              <div className="w-[118px] text-right text-[10.5px] muted num shrink-0">
                {(s.usage * 100).toFixed(0)}% · ¥{money(s.occupied, 0)}/{money(s.cap, 0)}
              </div>
            </div>
          )
        })}
        {!rows.length && <div className="text-[11px] muted">尚未启用任何标的</div>}
      </div>
    </div>
  )
}
