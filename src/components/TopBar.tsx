import { useState } from 'react'
import { ArrowDownRight, ArrowUpRight, Check, ChevronDown, ChevronUp, Lock, Moon, Radio, Sun, Unlock } from 'lucide-react'
import { useStore } from '../store'
import { money, round2 } from '../lib/fee'
import { ETF_MAP } from '../lib/demoData'

export function TopBar() {
  const { ui, setUi, strategy, updateStrategy, toggleFocusLock, autoSync, quoteAt } = useStore()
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
        <div className="hidden lg:flex items-center gap-2.5 text-[10.5px] muted">
          <span className="inline-flex items-center gap-1 num" title="实时快照：交易时段每 30 秒刷新现价 / 当日高低 / 涨跌幅">
            <Radio size={12} style={{ color: autoSync.autoRefresh !== false ? 'var(--cash)' : 'var(--muted)' }} />
            {autoSync.autoRefresh === false
              ? '快照已暂停'
              : quoteAt
                ? `快照 ${new Date(quoteAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
                : '快照待刷新'}
          </span>
          <span className="inline-flex items-center gap-1">
            <Check size={12} style={{ color: 'var(--cash)' }} />
            本地已保存
          </span>
        </div>
        <input
          className="input hidden sm:block"
          style={{ width: 160, height: 28, opacity: ui.focusLock ? 0.55 : 1 }}
          value={strategy.name}
          disabled={ui.focusLock}
          onChange={(e) => updateStrategy({ name: e.target.value })}
          title={ui.focusLock ? '实盘专注模式已锁定，解锁后可修改策略名称' : '策略名称（自动保存）'}
        />
        <button
          className="btn h-7 px-2 gap-1"
          onClick={() => {
            const ok = window.confirm(
              ui.focusLock
                ? '解锁编辑模式？\n\n将重新显示「策略生成器」和「网格清单」，可以修改策略参数、抽水上限与标的配置。'
                : '锁定实盘 / 专注记账模式？\n\n锁定后隐藏「策略生成器」「网格清单」入口，所有参数修改按钮、抽水上限滑块、删除标的按钮进入只读/隐藏状态，\n只保留日常用的「实盘记录本」和「K线复盘」，防止误触改乱策略。\n\n随时可点「解锁编辑模式」恢复。',
            )
            if (ok) toggleFocusLock()
          }}
          title={ui.focusLock ? '实盘专注模式已锁定 · 点击解锁编辑' : '锁定实盘：隐藏策略生成器与网格清单，专注记账'}
          style={
            ui.focusLock
              ? { borderColor: 'rgba(16,185,129,0.45)', color: 'var(--cash)', background: 'var(--cash-bg)' }
              : undefined
          }
        >
          {ui.focusLock ? <Unlock size={13} /> : <Lock size={13} />}
          <span className="text-[11px] font-semibold hidden sm:inline">{ui.focusLock ? '解锁编辑' : '锁定实盘'}</span>
        </button>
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
  const { kpi, pool, matched, strategy, portfolio, ui, setUi } = useStore()
  const [poolOpen, setPoolOpen] = useState(false)
  const gridProfit = kpi.realizedProfit
  const swingProfit = round2(Object.values(matched.baseSwingProfit).reduce((s, v) => s + v, 0))
  // 累计已实现收益 = 网格配对利润 + 先卖后买的高抛波段净赚（两者合计才是真正落袋的收益）
  const profit = round2(gridProfit + swingProfit)
  const profitUp = profit >= 0
  const poolRows = Object.entries(pool.byCode)
  // 统一分母：各标的占比 = 该标的占用 / 共用池总量；用最大项吸收四舍五入残差，保证小标签之和严格等于顶部总占用
  const r1 = (v: number) => Math.round(v * 10) / 10
  const totalUsagePct = r1(pool.poolTotal > 0 ? (pool.occupiedTotal / pool.poolTotal) * 100 : 0)
  const sharePcts = poolRows.map(([code, s]) => ({
    code,
    pct: r1(pool.poolTotal > 0 ? (s.occupied / pool.poolTotal) * 100 : 0),
  }))
  const residual = r1(totalUsagePct - sharePcts.reduce((s, x) => s + x.pct, 0))
  if (residual !== 0 && sharePcts.length) {
    const biggest = sharePcts.reduce((a, b) => (b.pct > a.pct ? b : a))
    biggest.pct = r1(biggest.pct + residual)
  }
  const shareMap = Object.fromEntries(sharePcts.map((x) => [x.code, x.pct]))

  const cards = [
    {
      label: strategy.capitalMode === 'shared' ? '共用池剩余可用现金' : '独立池剩余可用现金',
      value: `¥${money(kpi.poolAvailable, 2)}`,
      color: 'var(--cash)',
      sub: `${strategy.capitalMode === 'shared' ? '池总量' : '各池合计'} ¥${money(pool.poolTotal, 0)} · 占用 ${totalUsagePct.toFixed(1)}%`,
      title: '可用现金含已实现利润回流；各标的占比统一按共用池总量计算',
      bar: kpi.poolUsage,
      barColor: kpi.poolUsage > 0.85 ? 'var(--danger)' : 'var(--base)',
    },
    {
      label: '累计已实现收益（网格 + 波段）',
      value: `${profitUp ? '+' : '−'}¥${money(Math.abs(profit), 2)}`,
      color: profitUp ? 'var(--up)' : 'var(--down)',
      sub: `网格 ${gridProfit >= 0 ? '+' : '−'}¥${money(Math.abs(gridProfit), 2)}${
        matched.baseSwingMatches.length ? ` · 高抛波段 ${swingProfit >= 0 ? '+' : '−'}¥${money(Math.abs(swingProfit), 2)}` : ''
      } · 已完成 ${matched.matches.length + matched.baseSwingMatches.length} 对 · 未平 ${matched.openLots.length} 批`,
      title:
        '网格配对利润回流共用池；先卖后买的高抛波段净赚计入底仓回笼现金。两者合计 = 累计已实现收益',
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
    <div className="mb-4">
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
        {cards.map((c, i) => {
          const isPool = i === 0
          return (
            <div key={c.label} className="card px-3.5 py-3 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[10.5px] muted tracking-wide truncate">{c.label}</div>
                {isPool && (
                  <button
                    className="btn btn-ghost h-5 px-1.5 text-[10px] shrink-0"
                    style={{ color: 'var(--base)' }}
                    onClick={() => setPoolOpen((v) => !v)}
                    title="点击展开 / 收起各标的池占用明细"
                  >
                    {poolOpen ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                    {poolOpen ? '收起' : '各标的占用'}
                  </button>
                )}
              </div>
              <div className="kpi-value mt-1" style={{ color: c.color }}>
                {c.value}
              </div>
              <div className="text-[10.5px] muted mt-1 num truncate" title={(c as any).title}>{c.sub}</div>
              {c.bar !== null && (
                <>
                  <div className="mt-2 h-[3px] rounded-full overflow-hidden" style={{ background: 'var(--border)' }}>
                    <div
                      className="h-full rounded-full transition-all"
                      style={{ width: `${Math.min(100, c.bar * 100)}%`, background: c.barColor }}
                    />
                  </div>
                  {isPool && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] muted num">
                      {poolRows.map(([code, s]) => (
                        <button
                          key={code}
                          className="inline-flex items-center gap-1 hover:opacity-75"
                          title={`${code} ${ETF_MAP[code]?.shortName ?? ''}：占共用池 ${(shareMap[code] ?? 0).toFixed(1)}%（¥${money(s.occupied, 0)} / 池总量 ¥${money(pool.poolTotal, 0)}）· 占单标的抽水上限 ${(s.usage * 100).toFixed(0)}%`}
                          onClick={() => setUi({ activeCode: code, page: 'ledger' })}
                        >
                          <i
                            className="inline-block w-2 h-[3px] rounded-full"
                            style={{
                              background: s.usage >= 1 ? 'var(--danger)' : s.usage >= 0.9 ? 'var(--warn)' : 'var(--base)',
                            }}
                          />
                          <span className="mono">{code}</span>
                          <span>{(shareMap[code] ?? 0).toFixed(1)}%</span>
                        </button>
                      ))}
                      {!poolRows.length && <span>尚未启用任何标的</span>}
                    </div>
                  )}
                </>
              )}
            </div>
          )
        })}
      </div>
      {poolOpen && (
        <div
          className="card px-3.5 py-2.5 mt-2"
          style={{ background: 'var(--bg)' }}
        >
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[11px] font-semibold">
              {strategy.capitalMode === 'shared' ? '共用备用金池 · 各标的占用明细' : '单标的独立池 · 各标的占用明细'}
            </span>
            <span className="text-[10px] muted num">
              已占用（网格）¥{money(pool.occupiedTotal, 0)} / 总量 ¥{money(pool.poolTotal, 0)} · 可用 ¥{money(kpi.poolAvailable, 0)}
            </span>
          </div>
          <div className="space-y-1.5">
            {poolRows.map(([code, s]) => {
              const meta = ETF_MAP[code]
              return (
                <div key={code} className="flex items-center gap-2.5">
                  <div className="w-[116px] shrink-0 text-[10.5px] truncate">
                    <span className="mono">{code}</span>{' '}
                    <span className="muted">{meta?.shortName?.replace('ETF', '')}</span>
                  </div>
                  <div className="flex-1 h-[5px] rounded-full overflow-hidden" style={{ background: 'var(--border)' }}>
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${Math.min(100, s.shareOfPool * 100)}%`,
                        background: s.usage >= 1 ? 'var(--danger)' : s.usage >= 0.9 ? 'var(--warn)' : 'var(--base)',
                      }}
                    />
                  </div>
                  <div className="w-[200px] text-right text-[10px] muted num shrink-0">
                    占池 {(shareMap[code] ?? 0).toFixed(1)}% · ¥{money(s.occupied, 0)} / 抽水上限 {(s.usage * 100).toFixed(0)}%
                  </div>
                </div>
              )
            })}
            {!poolRows.length && <div className="text-[10.5px] muted">尚未启用任何标的</div>}
          </div>
          <div className="mt-2 pt-2 text-[10px] muted num leading-relaxed" style={{ borderTop: '1px dashed var(--border)' }}>
            口径：各标的占比分母统一为共用池总量 ¥{money(pool.poolTotal, 0)}，加总 = 顶部总占用 {totalUsagePct.toFixed(1)}%；
            可用现金含已实现利润回流；底仓高抛回笼现金 ¥{money(kpi.baseRecycledCash, 2)} 单独记账，不混入网内利润。
            总资产 ¥{money(kpi.totalAssets, 2)} = 持仓市值 ¥{money(kpi.openMarketValue, 2)} + 共用池可用 ¥
            {money(kpi.poolAvailable, 2)} + 底仓回笼 ¥{money(kpi.baseRecycledCash, 2)}。
          </div>
        </div>
      )}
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
