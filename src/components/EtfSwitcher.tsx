import { useStore } from '../store'

/**
 * 吸顶 ETF 快捷切换栏（方案 A）
 * 钉在页面顶部：策略生成器 / 网格清单 / K 线复盘 都能一键原地切换标的，不用滚回顶部。
 */
export function EtfSwitcher() {
  const { portfolio, ui, setUi } = useStore()
  if (ui.page === 'ledger') return null
  if (!portfolio.etfs.length) return null

  return (
    <div
      className="sticky top-0 z-30 -mx-3.5 md:-mx-6 px-3.5 md:px-6 py-2 mb-3"
      style={{
        background: 'var(--bg)',
        borderBottom: '1px solid var(--border)',
        boxShadow: '0 2px 8px rgba(15,23,42,0.06)',
      }}
    >
      <div className="flex items-center gap-1.5 overflow-x-auto" style={{ scrollbarWidth: 'none' }}>
        <span className="text-[10.5px] muted shrink-0 mr-0.5">切换标的</span>
        {portfolio.etfs.map((e) => {
          const on = e.code === ui.activeCode
          return (
            <button
              key={e.code}
              onClick={() => setUi({ activeCode: e.code })}
              title={`${e.code} ${e.meta.name}`}
              className="shrink-0 flex items-center gap-1.5 h-[30px] px-3 rounded-full text-[11.5px] transition-all whitespace-nowrap"
              style={{
                background: on ? 'var(--base)' : 'var(--card)',
                color: on ? '#fff' : 'var(--text)',
                border: `1px solid ${on ? 'var(--base)' : 'var(--border)'}`,
                fontWeight: on ? 600 : 500,
              }}
            >
              <span className="mono">{e.code}</span>
              <span>{e.meta.shortName.replace(/ETF/i, '')}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
