import type { AutoSyncState, EtfMeta, Strategy, Trade, TradeNet, TradeSource } from '../types'

/* ============================================================================
 * 个人数据 JSON 备份 / 恢复
 *  把整个工作区（策略与共用池、全部流水、锁定状态、界面偏好、自定义标的与覆盖、
 *  自动同步状态与行情缓存）打包成一个 .json 文件，用于换机或防丢。
 * ==========================================================================*/

const KEYS = {
  strategy: 'etf-grid-lab:strategy:v1',
  trades: 'etf-grid-lab:trades:v1',
  ui: 'etf-grid-lab:ui:v1',
  autoSync: 'etf-grid-lab:autosync:v1',
  customEtfs: 'etf-grid-lab:custom-etfs:v1',
  corrOverrides: 'etf-grid-lab:corr-overrides:v1',
  etfOverrides: 'etf-grid-lab:etf-overrides:v1',
  proxy: 'etf-grid-lab:api-proxy:v1',
  series: 'etf-grid-lab:series:v1',
  quotes: 'etf-grid-lab:quotes:v1',
} as const

export interface WorkspaceBackup {
  format: 'etf-grid-lab-backup'
  version: 2
  app: 'ETF Grid Lab'
  exportedAt: string
  strategy: Strategy
  trades: Trade[]
  ui: Record<string, unknown>
  autoSync: AutoSyncState
  customEtfs: EtfMeta[]
  corrOverrides: Record<string, number>
  etfOverrides: Record<string, Partial<EtfMeta>>
  proxy?: string
  series?: Record<string, unknown>
  quotes?: Record<string, unknown>
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

export function buildBackup(): WorkspaceBackup {
  return {
    format: 'etf-grid-lab-backup',
    version: 2,
    app: 'ETF Grid Lab',
    exportedAt: new Date().toISOString(),
    strategy: readJson<Strategy>(KEYS.strategy, null as unknown as Strategy),
    trades: readJson<Trade[]>(KEYS.trades, []),
    ui: readJson<Record<string, unknown>>(KEYS.ui, {}),
    autoSync: readJson<AutoSyncState>(KEYS.autoSync, { autoOnOpen: false, autoRefresh: true, codes: {} }),
    customEtfs: readJson<EtfMeta[]>(KEYS.customEtfs, []),
    corrOverrides: readJson<Record<string, number>>(KEYS.corrOverrides, {}),
    etfOverrides: readJson<Record<string, Partial<EtfMeta>>>(KEYS.etfOverrides, {}),
    proxy: localStorage.getItem(KEYS.proxy) || undefined,
    series: readJson<Record<string, unknown>>(KEYS.series, {}),
    quotes: readJson<Record<string, unknown>>(KEYS.quotes, {}),
  }
}

export function downloadBackup(): { filename: string; trades: number; plans: number } {
  const data = buildBackup()
  const d = new Date()
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`
  const filename = `etf-grid-lab-backup-${stamp}.json`
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return { filename, trades: data.trades?.length ?? 0, plans: data.strategy?.plans?.length ?? 0 }
}

/** 兼容旧版备份：补齐缺失字段，确保加载后联动账本引擎可完整重算 */
function normalizeTrades(arr: unknown[]): Trade[] {
  return arr
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((x, i) => {
      const rawNet = x.net ?? 'auto'
      const net: TradeNet =
        rawNet === 'base' || rawNet === 'small' || rawNet === 'large' ? rawNet : 'auto'
      const source = (x.source ?? 'manual') as TradeSource
      const costAdjust =
        typeof x.costAdjust === 'number' && Number.isFinite(x.costAdjust) && Math.abs(x.costAdjust) >= 0.005
          ? Math.round(x.costAdjust * 100) / 100
          : undefined
      return {
        id: String(x.id ?? `legacy-${i}`),
        strategyId: String(x.strategyId ?? 'stg-default'),
        code: String(x.code ?? ''),
        net,
        side: (x.side === 'sell' ? 'sell' : 'buy') as 'buy' | 'sell',
        price: Number(x.price) || 0,
        shares: Math.max(0, Math.round(Number(x.shares) || 0)),
        fee: Number(x.fee) || 0,
        time: typeof x.time === 'string' && Number.isFinite(Date.parse(x.time)) ? x.time : new Date().toISOString(),
        note: typeof x.note === 'string' ? x.note : undefined,
        source,
        ...(x.gridNet === 'small' || x.gridNet === 'large' ? { gridNet: x.gridNet as 'small' | 'large' } : {}),
        ...(costAdjust !== undefined ? { costAdjust } : {}),
      }
    })
    .filter(
      (t) =>
        t.code &&
        ((t.price > 0 && t.shares > 0) ||
          (t.source === 'calibrate' && typeof t.costAdjust === 'number' && Math.abs(t.costAdjust) >= 0.005)),
    )
}

export function parseBackup(text: string): WorkspaceBackup {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('不是合法的 JSON 文件')
  }
  if (!raw || typeof raw !== 'object') throw new Error('备份文件内容为空或格式错误')
  const b = raw as Partial<WorkspaceBackup>
  if (b.format !== 'etf-grid-lab-backup') throw new Error('不是 ETF Grid Lab 的备份文件（缺少 format 标识）')
  if (!b.strategy || !Array.isArray(b.strategy.plans)) throw new Error('备份中缺少策略配置')
  if (!Array.isArray(b.trades)) throw new Error('备份中缺少交易流水')
  return {
    ...(b as WorkspaceBackup),
    trades: normalizeTrades(b.trades),
    ui: b.ui && typeof b.ui === 'object' ? b.ui : {},
    autoSync: b.autoSync && typeof b.autoSync === 'object'
      ? b.autoSync
      : { autoOnOpen: false, autoRefresh: true, codes: {} },
    customEtfs: Array.isArray(b.customEtfs) ? b.customEtfs : [],
    corrOverrides: b.corrOverrides && typeof b.corrOverrides === 'object' ? b.corrOverrides : {},
    etfOverrides: b.etfOverrides && typeof b.etfOverrides === 'object' ? b.etfOverrides : {},
  }
}

/** 写入恢复后的工作区；调用方确认后执行并刷新页面 */
export function applyBackup(b: WorkspaceBackup): void {
  const write = (key: string, val: unknown) => {
    if (val === undefined || val === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(val))
  }
  write(KEYS.strategy, b.strategy)
  write(KEYS.trades, b.trades)
  write(KEYS.ui, b.ui)
  write(KEYS.autoSync, b.autoSync)
  write(KEYS.customEtfs, b.customEtfs)
  write(KEYS.corrOverrides, b.corrOverrides)
  write(KEYS.etfOverrides, b.etfOverrides)
  if (b.proxy) localStorage.setItem(KEYS.proxy, b.proxy)
  else localStorage.removeItem(KEYS.proxy)
  if (b.series) write(KEYS.series, b.series)
  if (b.quotes) write(KEYS.quotes, b.quotes)
  // 标记已由新账本接管，防止旧迁移逻辑重复处理
  localStorage.setItem('etf-grid-lab:ledger-version', '2')
  // 强制启动对账：按导入流水的最后一笔成交价回算小网/大网最新基准
  localStorage.removeItem('etf-grid-lab:latest-base-version')
}
