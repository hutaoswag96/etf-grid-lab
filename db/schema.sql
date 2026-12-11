-- =============================================================================
-- ETF Grid Lab · 数据库表结构（SQLite / PostgreSQL 通用，类型可按需调整）
-- 与 src/types.ts 中的 Interface 一一对应
-- =============================================================================

-- 标的静态档案（后端由 AKShare 定时刷新）
CREATE TABLE IF NOT EXISTS etf_meta (
  code           TEXT PRIMARY KEY,            -- 513180
  name           TEXT NOT NULL,
  short_name     TEXT NOT NULL,
  market         TEXT NOT NULL CHECK (market IN ('A','HK')),
  settlement     TEXT NOT NULL CHECK (settlement IN ('T+0','T+1')),
  ref_price      REAL NOT NULL,               -- 演示/最新参考价
  percentile     REAL NOT NULL,               -- 指数历史估值百分位 0-100
  annual_vol     REAL NOT NULL,               -- 年化波动率 0-1
  category       TEXT,
  index_name     TEXT,
  lot_size       INTEGER NOT NULL DEFAULT 100,
  updated_at     TEXT NOT NULL
);

-- 标的相关系数矩阵（对称，仅存上三角）
CREATE TABLE IF NOT EXISTS etf_correlation (
  code_a         TEXT NOT NULL,
  code_b         TEXT NOT NULL,
  corr           REAL NOT NULL,
  window_days    INTEGER NOT NULL DEFAULT 250,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (code_a, code_b)
);

-- 策略（组合）
CREATE TABLE IF NOT EXISTS strategy (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  capital_mode    TEXT NOT NULL CHECK (capital_mode IN ('shared','standalone')),
  risk_mode       TEXT NOT NULL CHECK (risk_mode IN ('conservative','aggressive')),
  total_capital   REAL NOT NULL,
  shared_pool_total REAL NOT NULL DEFAULT 0,  -- 0 = 按各标的非底仓现金自动汇总
  note            TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

-- 费率（按策略覆盖，默认 万0.8 免5）
CREATE TABLE IF NOT EXISTS fee_config (
  strategy_id     TEXT PRIMARY KEY REFERENCES strategy(id) ON DELETE CASCADE,
  commission      REAL NOT NULL DEFAULT 0.00008,
  transfer_fee    REAL NOT NULL DEFAULT 0,
  min_five_exempt INTEGER NOT NULL DEFAULT 1   -- 1 = 免5
);

-- 单标的方案
CREATE TABLE IF NOT EXISTS strategy_etf (
  strategy_id     TEXT NOT NULL REFERENCES strategy(id) ON DELETE CASCADE,
  code            TEXT NOT NULL REFERENCES etf_meta(code),
  weight_pct      REAL NOT NULL DEFAULT 0,     -- 组合内权重，读取时归一化为预算占比
  base_pct        REAL NOT NULL,               -- 动态底仓比例 0-1
  small_step      REAL NOT NULL,               -- 小网等比步长
  small_count     INTEGER NOT NULL,
  large_step      REAL NOT NULL,               -- 大网等差步长
  large_count     INTEGER NOT NULL,
  small_share     REAL NOT NULL DEFAULT 0.375, -- 小网占非底仓现金比例
  max_pool_share  REAL NOT NULL DEFAULT 0.5,   -- 单标的抽水上限
  enabled         INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (strategy_id, code)
);

-- 网格档位（策略生成时落库，供条件单助手 / 清单页读取）
CREATE TABLE IF NOT EXISTS grid_level (
  id            TEXT PRIMARY KEY,
  strategy_id   TEXT NOT NULL,
  code          TEXT NOT NULL,
  net           TEXT NOT NULL CHECK (net IN ('small','large')),
  idx           INTEGER NOT NULL,              -- 网格序号 1..N
  buy_price     REAL NOT NULL,
  sell_price    REAL NOT NULL,
  shares        INTEGER NOT NULL,              -- 100 的整数倍
  buy_amount    REAL NOT NULL,
  sell_amount   REAL NOT NULL,
  buy_fee       REAL NOT NULL,
  sell_fee      REAL NOT NULL,
  net_profit    REAL NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','bought')),
  UNIQUE (strategy_id, code, net, idx)
);

-- 实盘流水
CREATE TABLE IF NOT EXISTS trade (
  id            TEXT PRIMARY KEY,
  strategy_id   TEXT NOT NULL REFERENCES strategy(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,
  net           TEXT NOT NULL CHECK (net IN ('base','small','large')),
  side          TEXT NOT NULL CHECK (side IN ('buy','sell')),
  price         REAL NOT NULL,
  shares        INTEGER NOT NULL,
  fee           REAL NOT NULL DEFAULT 0,       -- 实收手续费（可覆盖理论值）
  time          TEXT NOT NULL,
  note          TEXT
);
CREATE INDEX IF NOT EXISTS idx_trade_strategy_time ON trade(strategy_id, time);

-- 自动配对结果（一买一卖 = 一个波段；由后端批量重算或写入时增量生成）
CREATE TABLE IF NOT EXISTS pair_match (
  id             TEXT PRIMARY KEY,
  strategy_id    TEXT NOT NULL REFERENCES strategy(id) ON DELETE CASCADE,
  code           TEXT NOT NULL,
  net            TEXT NOT NULL,
  buy_trade_id   TEXT NOT NULL REFERENCES trade(id),
  sell_trade_id  TEXT NOT NULL REFERENCES trade(id),
  shares         INTEGER NOT NULL,
  buy_price      REAL NOT NULL,
  sell_price     REAL NOT NULL,
  buy_fee_share  REAL NOT NULL,
  sell_fee_share REAL NOT NULL,
  gross_profit   REAL NOT NULL,
  net_profit     REAL NOT NULL,
  net_return     REAL NOT NULL,
  hold_days      INTEGER NOT NULL,
  closed_at      TEXT NOT NULL
);

-- 共用池状态快照（可由流水实时重算，落库只做审计留痕）
CREATE TABLE IF NOT EXISTS pool_state (
  strategy_id    TEXT PRIMARY KEY REFERENCES strategy(id) ON DELETE CASCADE,
  pool_total     REAL NOT NULL,
  occupied_total REAL NOT NULL,
  realized_profit REAL NOT NULL,
  available      REAL NOT NULL,
  snapshot_at    TEXT NOT NULL
);

-- 各标的池占用（按标的明细）
CREATE TABLE IF NOT EXISTS pool_state_by_code (
  strategy_id    TEXT NOT NULL,
  code           TEXT NOT NULL,
  occupied       REAL NOT NULL,
  cap            REAL NOT NULL,
  realized_profit REAL NOT NULL,
  usage          REAL NOT NULL,
  snapshot_at    TEXT NOT NULL,
  PRIMARY KEY (strategy_id, code)
);
