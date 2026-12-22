import { useRef } from 'react'
import {
  CandlestickChart,
  Download,
  LayoutGrid,
  Lock,
  Moon,
  NotebookPen,
  Palette,
  Rows3,
  Settings2,
  Sun,
  Unlock,
  Upload,
  Wallet,
} from 'lucide-react'
import { useStore, type PageKey } from '../store'
import { money } from '../lib/fee'
import { applyBackup, downloadBackup, parseBackup } from '../lib/backup'
import { LogoMark } from './Logo'

const NAV: { key: PageKey; label: string; icon: typeof LayoutGrid; hint: string }[] = [
  { key: 'generator', label: '策略生成器', icon: LayoutGrid, hint: '组合 · 大小网参数' },
  { key: 'orders', label: '网格清单', icon: Rows3, hint: '触发价 · 条件单助手' },
  { key: 'ledger', label: '实盘记录本', icon: NotebookPen, hint: '流水 · 配对 · 共用池' },
  { key: 'chart', label: 'K线复盘', icon: CandlestickChart, hint: 'BS点 · 破网预警' },
]

export function Sidebar() {
  const { ui, setUi, pool, kpi, strategy, resetAll, toggleFocusLock } = useStore()
  const backupRef = useRef<HTMLInputElement>(null)
  const locked = ui.focusLock
  /** 锁定实盘 / 专注记账：隐藏配置页入口；解锁需一次简洁确认 */
  const nav = locked ? NAV.filter((n) => n.key === 'ledger' || n.key === 'chart') : NAV
  const onToggleLock = () => {
    const ok = window.confirm(
      locked
        ? '解锁编辑模式？\n\n将重新显示「策略生成器」和「网格清单」，可以修改策略参数、抽水上限与标的配置。'
        : '锁定实盘 / 专注记账模式？\n\n锁定后隐藏「策略生成器」「网格清单」入口，所有参数修改按钮、抽水上限滑块、删除标的按钮进入只读/隐藏状态，\n只保留日常用的「实盘记录本」和「K线复盘」，防止误触改乱策略。\n\n随时可点「解锁编辑模式」恢复。',
    )
    if (!ok) return
    toggleFocusLock()
  }

  return (
    <aside
      className="hidden md:flex flex-col shrink-0 h-screen sticky top-0"
      style={{ width: 220, background: 'var(--card)', borderRight: '1px solid var(--border)' }}
    >
      {/* Logo */}
      <div className="px-4 pt-5 pb-4">
        <div className="flex items-center gap-2.5">
          <LogoMark size={30} />
          <div className="leading-none">
            <div className="text-[13px] font-bold tracking-tight">ETF Grid Lab</div>
            <div className="text-[10px] muted mt-1">量化网格实验室</div>
          </div>
        </div>
      </div>

      {/* Nav */}
      <nav className="px-2 space-y-[2px]">
        {locked && (
          <div
            className="flex items-center gap-1.5 px-2.5 h-7 rounded-[7px] mb-1.5 text-[10.5px] font-medium"
            style={{ background: 'var(--cash-bg)', color: 'var(--cash)', border: '1px solid rgba(16,185,129,0.35)' }}
          >
            <Lock size={11} /> 实盘专注模式 · 配置已锁定
          </div>
        )}
        {nav.map((n) => {
          const active = ui.page === n.key
          const Icon = n.icon
          return (
            <button
              key={n.key}
              onClick={() => setUi({ page: n.key })}
              className="w-full flex items-center gap-2.5 px-2.5 h-9 rounded-[7px] text-left transition-colors"
              style={{
                background: active ? 'var(--hover)' : 'transparent',
                color: active ? 'var(--text)' : 'var(--muted)',
                fontWeight: active ? 600 : 500,
                border: '1px solid transparent',
                borderColor: active ? 'var(--border)' : 'transparent',
              }}
            >
              <Icon size={15} strokeWidth={active ? 2.2 : 1.9} />
              <span className="text-[12.5px]">{n.label}</span>
              {active && <span className="ml-auto w-1 h-1 rounded-full" style={{ background: 'var(--base)' }} />}
            </button>
          )
        })}
      </nav>

      {/* 池状态 */}
      <div className="mt-4 mx-2 p-2.5 rounded-[8px]" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
        <div className="flex items-center gap-1.5 mb-1.5">
          <Wallet size={12} className="muted" />
          <span className="text-[10.5px] muted font-medium">
            {strategy.capitalMode === 'shared' ? '共用备用金池' : '单标的独立池'}
          </span>
        </div>
        <div className="text-[15px] font-semibold num" style={{ color: 'var(--cash)' }}>
          ¥{money(kpi.poolAvailable, 0)}
        </div>
        <div className="mt-1.5 h-[3px] rounded-full overflow-hidden" style={{ background: 'var(--border)' }}>
          <div
            className="h-full rounded-full"
            style={{
              width: `${Math.min(100, Math.max(0, kpi.poolUsage * 100))}%`,
              background: kpi.poolUsage > 0.85 ? 'var(--danger)' : 'var(--base)',
            }}
          />
        </div>
        <div className="text-[10px] muted mt-1 num">
          占用 {money(pool.occupiedTotal, 0)} / {money(pool.poolTotal, 0)}
        </div>
      </div>

      <div className="flex-1" />

      {/* 底部工具 */}
      <div className="px-2 pb-3 space-y-[2px]">
        <button
          className="w-full flex items-center justify-center gap-1.5 px-2.5 h-9 rounded-[7px] text-[12px] font-semibold transition-colors mb-1.5"
          onClick={onToggleLock}
          title={locked ? '解锁后恢复策略生成器 / 网格清单，可修改参数' : '锁定后隐藏配置页，只保留实盘记录本与 K 线复盘，防误触'}
          style={{
            background: locked ? 'var(--cash-bg)' : 'var(--base-bg)',
            color: locked ? 'var(--cash)' : 'var(--base)',
            border: `1px solid ${locked ? 'rgba(16,185,129,0.42)' : 'rgba(37,99,235,0.38)'}`,
          }}
        >
          {locked ? <Unlock size={13} /> : <Lock size={13} />}
          {locked ? '解锁编辑模式' : '锁定实盘 / 专注记账'}
        </button>
        <button
          className="w-full flex items-center gap-2 px-2.5 h-8 rounded-[6px] text-[11.5px] muted hover:opacity-80"
          onClick={() => setUi({ scheme: ui.scheme === 'cn' ? 'us' : 'cn' })}
          title="切换 A股红涨绿跌 / 美股绿涨红跌"
        >
          <Palette size={13} />
          {ui.scheme === 'cn' ? '红涨绿跌（A股）' : '绿涨红跌（美股）'}
        </button>
        <button
          className="w-full flex items-center gap-2 px-2.5 h-8 rounded-[6px] text-[11.5px] muted hover:opacity-80"
          onClick={() => setUi({ theme: ui.theme === 'dark' ? 'light' : 'dark' })}
        >
          {ui.theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
          {ui.theme === 'dark' ? '浅色（日常复盘）' : '深色（盯盘沉浸）'}
        </button>
        <div className="my-1" style={{ borderTop: '1px solid var(--border)' }} />
        <button
          className="w-full flex items-center gap-2 px-2.5 h-8 rounded-[6px] text-[11.5px] muted hover:opacity-80"
          onClick={() => {
            const r = downloadBackup()
            alert(`已导出备份：${r.filename}\n包含 ${r.plans} 个标的配置、${r.trades} 笔流水及全部个人设置。`)
          }}
          title="把策略、费率、锁定状态、共用池与全部交易流水打包为 JSON 下载"
        >
          <Download size={13} /> 导出备份（JSON）
        </button>
        <input
          ref={backupRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            try {
              const b = parseBackup(await f.text())
              const ok = window.confirm(
                `确认导入备份并覆盖当前工作区？\n\n备份时间：${new Date(b.exportedAt).toLocaleString('zh-CN')}\n包含 ${b.strategy.plans.length} 个标的、${b.trades.length} 笔流水。\n\n当前本地数据将被替换（覆盖后自动重算全账本），建议先导出一份当前备份。`,
              )
              if (!ok) return
              applyBackup(b)
              window.location.reload()
            } catch (err: any) {
              alert(`导入失败：${err?.message ?? err}`)
            }
          }}
        />
        <button
          className="w-full flex items-center gap-2 px-2.5 h-8 rounded-[6px] text-[11.5px] muted hover:opacity-80"
          onClick={() => backupRef.current?.click()}
          title="上传之前导出的 JSON 备份，完整恢复工作区（带确认提示）"
        >
          <Upload size={13} /> 导入备份（JSON）
        </button>
        {!locked && (
          <button
            className="w-full flex items-center gap-2 px-2.5 h-8 rounded-[6px] text-[11.5px] muted hover:opacity-80"
            onClick={() => {
              if (confirm('确定清空本地保存的策略与全部交易流水？此操作不可撤销。')) resetAll()
            }}
          >
            <Settings2 size={13} />
            重置本地数据
          </button>
        )}
      </div>
    </aside>
  )
}

export function MobileTabBar() {
  const { ui, setUi } = useStore()
  const nav = ui.focusLock ? NAV.filter((n) => n.key === 'ledger' || n.key === 'chart') : NAV
  return (
    <div
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 flex items-stretch"
      style={{ background: 'var(--card)', borderTop: '1px solid var(--border)', paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      {nav.map((n) => {
        const active = ui.page === n.key
        const Icon = n.icon
        return (
          <button
            key={n.key}
            onClick={() => setUi({ page: n.key })}
            className="flex-1 flex flex-col items-center justify-center gap-1 py-2"
            style={{ color: active ? 'var(--base)' : 'var(--muted)' }}
          >
            <Icon size={17} strokeWidth={active ? 2.3 : 1.9} />
            <span className="text-[10px]" style={{ fontWeight: active ? 600 : 500 }}>
              {n.label.replace('策略', '').replace('本', '')}
            </span>
          </button>
        )
      })}
    </div>
  )
}
