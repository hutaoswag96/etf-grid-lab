import { useEffect } from 'react'
import { StoreProvider, useStore } from './store'
import { Sidebar, MobileTabBar } from './components/Sidebar'
import { TopBar, KpiCards } from './components/TopBar'
import { EtfSwitcher } from './components/EtfSwitcher'
import GeneratorPage from './pages/GeneratorPage'
import OrdersPage from './pages/OrdersPage'
import LedgerPage from './pages/LedgerPage'
import ChartPage from './pages/ChartPage'

function Shell() {
  const { ui, setUi } = useStore()
  // 切换页面时回到顶部，保证实盘页等从顶部卡片开始阅读
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [ui.page])
  // 实盘专注模式（锁定）下，禁止停留在策略生成器 / 网格清单
  useEffect(() => {
    if (ui.focusLock && (ui.page === 'generator' || ui.page === 'orders')) setUi({ page: 'ledger' })
  }, [ui.focusLock, ui.page, setUi])
  return (
    <div className="flex min-h-screen" style={{ background: 'var(--bg)' }}>
      <Sidebar />
      <main className="flex-1 min-w-0 px-3.5 md:px-6 py-4 pb-24 md:pb-6" style={{ maxWidth: 1560 }}>
        <TopBar />
        <KpiCards />
        <EtfSwitcher />
        <div key={ui.page} className="animate-in">
          {ui.page === 'generator' && !ui.focusLock && <GeneratorPage />}
          {ui.page === 'orders' && !ui.focusLock && <OrdersPage />}
          {ui.page === 'ledger' && <LedgerPage />}
          {ui.page === 'chart' && <ChartPage />}
        </div>
        <footer className="mt-6 pt-4 text-[10px] muted flex flex-wrap gap-x-4 gap-y-1" style={{ borderTop: '1px solid var(--border)' }}>
          <span>ETF Grid Lab · 大小交叉网格策略生成器与实盘记录本</span>
          <span>数据本地持久化（LocalStorage），预留 FastAPI + AKShare 适配接口</span>
          <span>演示行情为内置模拟序列，实盘前请以券商/交易所报价为准</span>
        </footer>
      </main>
      <MobileTabBar />
    </div>
  )
}

export default function App() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  )
}
