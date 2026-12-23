/* ============================================================================
 * ETF Grid Lab — 核心数据模型
 * 与 SPEC 一一对应，可直接映射到 SQLite / PostgreSQL 表结构
 * ==========================================================================*/

import type { RiskFeatures } from './lib/risk'
import type { SmartGrid } from './lib/smartGrid'

export type Market = 'A' | 'HK'
export type RiskMode = 'conservative' | 'aggressive'
export type CapitalMode = 'shared' | 'standalone'
export type NetKind = 'base' | 'small' | 'large'
export type Side = 'buy' | 'sell'
export type ColorScheme = 'cn' | 'us'
export type Theme = 'light' | 'dark'
/** 组合资金分配模式：balanced=智能优先（安全边际×震荡收益，默认），equal=平均分配，custom=手动；value 已合并进 balanced */
export type AllocMode = 'balanced' | 'value' | 'equal' | 'custom'

/** 资产类别：决定默认波动率与相关性兜底规则 */
export type EtfCategory =
  | '高波科技'
  | '成长宽基'
  | '中盘宽基'
  | '红利价值'
  | '商品避险'
  | '债券'

/** ETF 静态档案（对应表 etf_meta） */
export interface EtfMeta {
  code: string
  name: string
  shortName: string
  market: Market
  /** T+0 可日内回转，T+1 次日可卖 */
  settlement: 'T+0' | 'T+1'
  /** 演示用参考价（元） */
  refPrice: number
  /** 指数历史估值百分位 0-100 */
  percentile: number
  /** 年化波动率（0-1） */
  annualVol: number
  category: EtfCategory
  /** 跟踪指数名 */
  indexName: string
  /** 每手份数：A股 100，港股 ETF 亦按 100 演示 */
  lotSize: number
  /** 用户自定义新增（非内置演示标的） */
  custom?: boolean
  /** 数据来源：remote=真实行情，demo=内置演示 */
  dataSource?: 'remote' | 'demo'
  /** 近 3 年价格百分位（0-100），真实数据才有 */
  pct3y?: number
  /** 行情更新时间（ISO） */
  updatedAt?: string
  /** 昨收 */
  prevClose?: number
  /** 近 250 日价格分位（%） */
  pct1y?: number
  /** 全部样本价格分位（%） */
  pctAll?: number
  /** 参与分位计算的交易日数 */
  sampleDays?: number
  /** 序列首日 YYYY-MM-DD */
  firstDate?: string
  /** 上市不满 3 年（样本 < 750 支） */
  listedShort?: boolean
  /** 分位口径：price=长周期前复权价格分位 */
  pctBasis?: 'price' | 'pe'
  /** 近 60 日平均真实振幅占比（0.023 = 2.3%），来自真实 K 线 */
  atrPct?: number
  /** 全样本真实最大回撤（正数，0.42 = -42%） */
  histMaxDD?: number
}

/** 费率配置（对应表 fee_config） */
export interface FeeConfig {
  /** 佣金率，如 0.00008 = 万0.8 */
  commission: number
  /** 过户费/规费比例，默认 0，如 0.00002 */
  transferFee: number
  /** 免5：true 时无 5 元下限 */
  minFiveExempt: boolean
}

/** 单套网格参数 */
export interface GridSpec {
  /** 步长（小数，如 0.018 = 1.8%） */
  step: number
  /** 向下铺的格数（买入档） */
  count: number
  /** 基准价上方延伸的卖出格数（不给则按 +25% 目标自动推导） */
  up?: number
}

/** 网格档位（对应表 grid_level） */
export interface GridLevel {
  id: string
  code: string
  net: 'small' | 'large'
  /** 向下买格为正（1..N），向上卖格为负（-1..-N） */
  index: number
  /** down=基准价下方买入档，up=基准价上方卖出档 */
  dir?: 'down' | 'up'
  buyPrice: number
  sellPrice: number
  shares: number
  buyAmount: number
  sellAmount: number
  buyFee: number
  sellFee: number
  /** 单格配对净利（扣双边手续费） */
  netProfit: number
  /** 单格收益率 */
  netReturn: number
  status: 'pending' | 'bought'
}

/** 单标的策略方案（对应表 strategy_etf） */
export interface EtfPlan {
  code: string
  /** 预算权重 %（同组合内归一化前） */
  weightPct: number
  /** 动态底仓比例 0-1（basePctAuto=false 时以此为最终值） */
  basePct: number
  /** 底仓是否跟随分位自动推导（默认 true；手动拖过滑块后置 false） */
  basePctAuto?: boolean
  riskMode: RiskMode
  /** 生效的小网/大网参数（smallAuto/largeAuto 为 false 时以此为最终值） */
  small: GridSpec
  large: GridSpec
  /** 小网参数是否跟随智能推荐（默认 true；拖动小网滑块后置 false） */
  smallAuto?: boolean
  /** 大网参数是否跟随智能推荐（默认 true；拖动大网滑块后置 false） */
  largeAuto?: boolean
  /** 小网占「非底仓现金」比例 0-1（0.35~0.40） */
  smallShare: number
  /** 单标的可占用共用池上限比例 0-1（默认 0.5） */
  maxPoolShare: number
  /** 是否启用 */
  enabled: boolean
  /** 旧字段：兼容存档；与 initialBasePrice 同义 */
  startPrice?: number
  /** 初始基准价（建档/启用底仓时锁定）：永不随成交或行情改动，用于锚定策略区间与底仓成本 */
  initialBasePrice?: number
  /** 旧字段：兼容存档（= smallLatestBasePrice / largeLatestBasePrice） */
  smallBasePrice?: number
  largeBasePrice?: number
  /** 小网最新基准价：初始=initialBasePrice；小网成交后=该笔成交价；改/删流水按剩余流水最新成交价回算 */
  smallLatestBasePrice?: number
  /** 大网最新基准价：初始=initialBasePrice；大网成交后=该笔成交价；改/删流水按剩余流水最新成交价回算 */
  largeLatestBasePrice?: number
  /** 成交后自动把对应网的最新基准价更新为本次成交价（默认 true，与券商「成交即重置基准」一致） */
  autoResetBase?: boolean
  /** 实盘运行中的微调覆盖（不改历史流水；为空/缺省时按智能推荐） */
  live?: LiveStrategy
  /** 实盘微调历史记录（最新追加，最多保留 40 条） */
  liveLog?: LiveChangeLog[]
}

/** 实盘运行中策略微调 */
export interface LiveStrategy {
  /** 网格起始基准价（用量实际建仓/券商基准） */
  basePrice?: number
  /** 小网（等比）实际步长（小数，0.025 = 2.5%） */
  smallStep?: number
  smallCount?: number
  /** 小网每笔固定委托份数（100 整数倍） */
  smallShares?: number
  /** 大网步长比例（小数）；若同时存在 largeDiff 则以 largeDiff 为准 */
  largeStep?: number
  /** 大网固定价差（元） */
  largeDiff?: number
  largeCount?: number
  largeShares?: number
  /** 拐点补偿开关与确认比例（0.003 = 0.3%） */
  turnCompOn?: boolean
  turnComp?: number
  updatedAt?: string
}

/** 实盘微调历史 */
export interface LiveChangeLog {
  at: string
  kind: 'manual' | 'base-sync' | 'restore'
  text: string
}

/** 策略组合（对应表 strategy） */
export interface Strategy {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  capitalMode: CapitalMode
  riskMode: RiskMode
  /** 各标的资金占比的分配方式（默认 balanced；用户拖动权重滑块后变 custom） */
  allocMode?: AllocMode
  totalCapital: number
  /** 全局备用金总量（共用池）。0 表示按各标现金自动汇总 */
  sharedPoolTotal: number
  fee: FeeConfig
  plans: EtfPlan[]
  note?: string
}

/** 交易来源：manual 手工 / auto 1分钟K线自动同步 / demo 演示 / calibrate 持仓校准；import 仅兼容历史存档 */
export type TradeSource = 'manual' | 'auto' | 'import' | 'demo' | 'calibrate'

/** 流水归属：auto=自动识别（默认），或手动指定具体口袋 */
export type TradeNet = NetKind | 'auto'

/** 实盘交易（对应表 trade） */
export interface Trade {
  id: string
  strategyId: string
  code: string
  /** 录入归属；'auto' 由联动账本引擎按真实持仓自动解析 */
  net: TradeNet
  side: Side
  price: number
  shares: number
  /** 实收手续费（用户录入，可覆盖理论值） */
  fee: number
  time: string
  note?: string
  /** 来源标记（老存档无此字段按 manual 处理） */
  source?: TradeSource
  /** 触发该笔的网格归属（自动记账高抛卖出 net='base'，但触发网仍为 small/large，用于成交后重置对应网基准） */
  gridNet?: 'small' | 'large'
  /** 持仓成本校准（仅 source='calibrate'）：只调整当前未平批次成本金额，不改份数、配对、已实现利润与资金池 */
  costAdjust?: number
}

/** 单笔流水在联动账本中的解析结果 */
export interface LedgerTrade extends Trade {
  /** 实际扣减/归属的口袋（auto 已解析为具体归属） */
  resolvedNet: NetKind
  /** 原始录入归属 */
  inputNet: TradeNet
  /** 本笔按份数拆分的实际归属明细 */
  allocations: { net: NetKind; shares: number; kind: 'grid' | 'base-sell' | 'base-swing' | 'base-buy' | 'orphan-sell' }[]
  /** 自动识别 / 跨归属扣减的原因说明 */
  reason?: string
}

/** 底仓高抛（待低吸回补）单条记录 */
export interface BaseHighSell {
  id: string
  code: string
  sellTradeId: string
  sellTime: string
  sellPrice: number
  shares: number
  /** 剩余待回补份数 */
  remainingShares: number
  /** 卖出净回笼现金（扣手续费） */
  proceeds: number
  /** 对应的回补买入明细 */
  buybacks: {
    tradeId: string
    time: string
    price: number
    shares: number
    cost: number
    grossProfit: number
    netProfit: number
  }[]
  status: 'pending' | 'partial' | 'closed'
}

/** 持仓异常（先卖后买 / 缺少前期买入记录） */
export interface LedgerAnomaly {
  code: string
  /** 缺少前期买入记录的份数 */
  missingBuyShares: number
  sellTradeIds: string[]
  message: string
}

/** 单只标的真实总持仓守恒快照 */
export interface PositionSummary {
  code: string
  /** 累计买入份数 − 累计卖出份数（绝对铁律） */
  totalShares: number
  baseShares: number
  smallShares: number
  largeShares: number
  gridShares: number
  /** 剩余未平批次成本 */
  baseCost: number
  smallCost: number
  largeCost: number
  gridCost: number
  /** 累计底仓买入成本（初始建仓投入口径） */
  initialBaseCost: number
  /** 底仓 + 小网 + 大网 === 总持仓 */
  conserved: boolean
}

/** 数据来源粒度：1m 精细回放 / 5m 兜底 / 实时快照 */
export type BarGranularity = '1m' | '5m' | 'snapshot'

/** 盘中实时快照（通道 A）：现价 / 当日高低 / 涨跌幅 */
export interface LiveQuote {
  price: number
  high: number
  low: number
  changePct: number
  /** 快照时间戳（ms） */
  at: number
}

/** 单只标的实际数据覆盖范围（通道 B） */
export interface BarCoverage {
  mode: '1m' | '1m+5m' | '5m'
  /** 最早一根柱子的时间戳（ms） */
  fromTs?: number
  /** 最近一根柱子的时间戳（ms） */
  toTs?: number
  oneMinCount: number
  fiveMinCount: number
  /** 按交易时段估算的应有分钟数（仅当日） */
  expectedMinutes?: number
  missingMinutes?: number
  checkedAt?: string
  source?: string
  warning?: string
}

/** 5 分钟 K 线自动记账：单档持仓状态（已买入待卖出） */
export interface AutoHeld {
  levelId: string
  /** 触发的买入流水 id（用户删除该流水后会被自动剔除） */
  tradeId: string
  buyPrice: number
  /** 买入时确定的卖出触发价（成交后基准重置、档位重新编号时仍按它止盈） */
  sellPrice?: number
  shares: number
  /** 买入占用（金额 + 手续费） */
  buyCost: number
  /** 买入所在 5m K 线时间戳（ms） */
  ts: number
}

/** 向上高抛卖出（动用底仓）后、等待回落买回的状态 */
export interface AutoUpHeld {
  levelId: string
  /** 高抛卖出的自动流水 id（用户删除该流水后自动取消待买回） */
  tradeId: string
  /** 实际卖出价（用户改单后以流水为准） */
  sellPrice: number
  /** 卖出时确定的回落买回价（成交后基准重置时仍按它买回） */
  buyPrice?: number
  /** 实际卖出份数（用户改单后以流水为准） */
  shares: number
  /** 卖出发生的 5m K 线时间戳（ms） */
  ts: number
}

/** 单只 ETF 的自动同步状态 */
export interface AutoCodeState {
  /** 最后已处理的 5 分钟 K 线时间（ISO），下次只回放它之后的柱子 */
  lastSyncedAt?: string
  /** 上次尝试同步时间（ISO，仅用于 UI 展示） */
  lastRunAt?: string
  /** 已买入待卖出的向下网格档位：levelId → 状态 */
  held?: Record<string, AutoHeld>
  /** 已高抛卖出、等待回落到买回价的向上档位：levelId → 待买回状态 */
  upHeld?: Record<string, AutoUpHeld>
  /** 最近一次同步结果 */
  lastAdded?: number
  lastError?: string
  /** 最近一次实时快照（通道 A） */
  quote?: LiveQuote
  /** 实际已覆盖的数据范围（通道 B） */
  coverage?: BarCoverage
}

/** 1 分钟 K 线自动记账全局状态 */
export interface AutoSyncState {
  /** 每次打开实盘页自动同步 */
  autoOnOpen: boolean
  /** 交易时段内每 30 秒自动刷新实时快照（通道 A） */
  autoRefresh?: boolean
  /** 策略启用时间（首次回放的起点） */
  enabledAt?: string
  codes: Record<string, AutoCodeState>
}

/** 配对结果（一买一卖 = 一个波段） */
export interface PairMatch {
  id: string
  code: string
  net: NetKind
  /** grid=网格买卖配对；base-swing=底仓高抛后的低吸回补波段 */
  kind?: 'grid' | 'base-swing'
  buyTradeId: string
  sellTradeId: string
  shares: number
  buyPrice: number
  sellPrice: number
  buyFeeShare: number
  sellFeeShare: number
  grossProfit: number
  netProfit: number
  netReturn: number
  holdDays: number
  closedAt: string
}

/** 共用池运行时状态 */
export interface PoolSnapshot {
  mode: CapitalMode
  poolTotal: number
  occupiedTotal: number
  realizedProfit: number
  available: number
  /** 底仓高抛回笼现金（独立于共用池，用于总资产恒等式） */
  baseRecycledCash: number
  byCode: Record<
    string,
    {
      occupied: number
      cap: number
      realizedProfit: number
      available: number
      /** 占共用池总量（所有标的同一分母） */
      shareOfPool: number
      /** 占该标的单池抽水上限 */
      usage: number
    }
  >
  warnings: PoolWarning[]
}

export interface PoolWarning {
  level: 'info' | 'warn' | 'danger'
  code?: string
  title: string
  detail: string
}

/** 相关性矩阵：corr[a][b] */
export type CorrelationMatrix = Record<string, Record<string, number>>

/** 单标的完整测算结果 */
export interface EtfComputation {
  code: string
  meta: EtfMeta
  /** 该标的预算（总资金 * 归一化权重） */
  budget: number
  basePct: number
  baseAmount: number
  cashAmount: number
  smallBudget: number
  largeBudget: number
  /** 生效的小网步长 / 格数 */
  smallStep: number
  smallCount: number
  /** 兼容字段：= smallLatestBasePrice（旧逻辑只认单一基准的调用方） */
  basePrice: number
  /** 初始基准价（永不改动） */
  initialBasePrice: number
  /** 小网最新基准价（小网触发价/小网水平虚线由它派生） */
  smallLatestBasePrice: number
  /** 大网最新基准价（大网触发价/大网水平虚线由它派生） */
  largeLatestBasePrice: number
  /** 小网下一次买入触发价 / 该格止盈卖出触发价 */
  smallNextBuy: number
  smallNextSell: number
  /** 大网下一次买入触发价 / 该格止盈卖出触发价 */
  largeNextBuy: number
  largeNextSell: number
  /** 是否偏离初始基准（小网/大网任一被成交重置或手动微调） */
  basePriceAdjusted: boolean
  /** 小网 / 大网基准是否已相对初始值发生变化 */
  smallBaseAdjusted: boolean
  largeBaseAdjusted: boolean
  /** 实盘基准价是否已冻结锁定（不随实时快照/1m K 线同步变动） */
  basePriceLocked: boolean
  /** 生效的拐点补偿比例（0 表示未开启；开启后各档触发线已按补偿后价格生成） */
  turnComp: number
  /** 生效的大网步长 / 格数 */
  largeStep: number
  largeCount: number
  smallGrids: GridLevel[]
  largeGrids: GridLevel[]
  /** 基准价上方的卖出档（吃上涨、把底仓顺势高抛） */
  smallUpGrids: GridLevel[]
  largeUpGrids: GridLevel[]
  /** 底仓份数（按参考价折算，100 整数倍） */
  baseShares: number
  /** 每笔固定委托份数（券商条件单只能设固定份数） */
  smallShares: number
  largeShares: number
  /** 建议最小底仓保留份数（防止牛市把底仓卖光） */
  minKeepShares: number
  /** 各网满铺后的最大持仓上限（底仓 + 该网全部买入档） */
  smallMaxHold: number
  largeMaxHold: number
  smallCapitalUsed: number
  largeCapitalUsed: number
  idleCash: number
  /** 大网最低触发价对应的最大抗跌深度（正数，如 0.28） */
  maxDrawdownDepth: number
  /** 单格平均净利（小/大） */
  smallAvgNet: number
  largeAvgNet: number
  /** 满铺总预估净利 */
  totalExpectedProfit: number
  /** 该标的的风险特征（60日均振幅 / 年化波动 / 历史最大回撤） */
  feat: RiskFeatures
  /** 智能定制依据（两套参数都按同一标的特征推导） */
  smart: SmartGrid
  /** 生效参数是否仍跟随智能推荐 */
  smallAuto: boolean
  largeAuto: boolean
}

/* ------------------------------ 后端接口预留 ----------------------------- */
/** 后端适配器（FastAPI + AKShare / SQLite）实现该接口即可无缝替换 LocalStorage */
export interface DataPort {
  listStrategies(): Promise<Strategy[]>
  saveStrategy(s: Strategy): Promise<void>
  deleteStrategy(id: string): Promise<void>
  listTrades(strategyId: string): Promise<Trade[]>
  saveTrade(t: Trade): Promise<void>
  deleteTrade(id: string): Promise<void>
  getPool(strategyId: string): Promise<PoolSnapshot | null>
  savePool(strategyId: string, p: PoolSnapshot): Promise<void>
  /** 行情：实时净值 / 近1年日K / 波动率 / PE-PB 百分位 */
  quotes?(codes: string[]): Promise<QuoteSnapshot[]>
}

export interface QuoteSnapshot {
  code: string
  price: number
  percentile: number
  annualVol: number
  kline: KBar[]
}

export interface KBar {
  date: string
  open: number
  close: number
  low: number
  high: number
  volume: number
}
