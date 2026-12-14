# ETF Grid Lab

A股 / 港股 ETF **大小交叉网格策略生成器 + 实盘记录本**。
React + TypeScript + Tailwind + ECharts，纯前端可跑（内置 5 只跨资产 ETF 演示数据与相关性矩阵），LocalStorage 持久化，并预留 FastAPI + AKShare 后端适配接口。

**在线演示：** https://hutaoswag96.github.io/etf-grid-lab/ ｜ 推送 `main` 即由 GitHub Actions 自动构建部署到 Pages。

```
npm install
npm run dev      # 开发：http://127.0.0.1:5273
npm run build    # 生产构建 → dist/
npm run preview  # 预览构建产物：http://127.0.0.1:4173
```

---

## 一、目录结构

```
etf-grid-lab/
├── index.html
├── package.json / tsconfig.json / tailwind.config.js / postcss.config.js / vite.config.ts
├── db/
│   └── schema.sql              # SQLite / PostgreSQL 表结构（与 TS 模型一一对应）
└── src/
    ├── main.tsx                # 入口
    ├── App.tsx                 # 布局：左侧 220px 导航 + 右侧顶部 4 KPI + 内容区
    ├── store.tsx               # 全局状态（策略 / 流水 / 主题）+ 派生计算 + 持久化
    ├── types.ts                # 全部数据模型（Interface）
    ├── styles/
    │   └── index.css           # 双主题 CSS 变量 + 组件类 + 等宽数字
    ├── lib/
    │   ├── fee.ts              # 手续费（免5/不免5）、动态底仓公式、默认网格参数、取整
    │   ├── grid.ts             # 等比小网 / 等差大网 生成引擎、资金占用、抗跌深度
    │   ├── engine.ts           # 组合测算、相关性体检、跌幅档位压力测试、KPI 汇总
    │   ├── trade.ts            # 自动配对引擎（FIFO）+ 共用备用金池核算 + 抽水上限
    │   ├── demoData.ts         # 5 只 ETF 演示数据、相关性矩阵、确定性 K 线生成
    │   ├── theme.ts            # 主题调色板（红涨绿跌 / 绿涨红跌）
    │   └── storage.ts          # LocalStorage 实现 + DataPort 后端适配接口
    ├── components/
    │   ├── ui.tsx              # Card / Segmented / SliderRow / NumberField / Modal / Toast
    │   ├── Chart.tsx           # ECharts 封装（主题切换重建、ResizeObserver）
    │   ├── Sidebar.tsx         # 桌面侧栏 + 移动端底部 Tab
    │   └── TopBar.tsx          # 顶栏 + 4 个 KPI 概览卡 + 共用池占用条
    └── pages/
        ├── GeneratorPage.tsx   # 页面1 组合策略生成器（工作台）
        ├── OrdersPage.tsx      # 页面2 网格清单 + 券商条件单助手
        ├── LedgerPage.tsx      # 页面3 实盘记录本 + 共用池流水
        └── ChartPage.tsx       # 页面4 K线复盘 + 双网预警
```

---

## 二、核心数据模型（`src/types.ts`）

| 模型 | 关键字段 | 说明 |
|---|---|---|
| `EtfMeta` | code, name, market, settlement(T+0/T+1), refPrice, percentile, annualVol, atrPct, histMaxDD, category, lotSize | 标的静态档案（后两项来自真实 K 线） |
| `FeeConfig` | commission, transferFee, minFiveExempt | 佣金率 / 规费率 / 是否免5 |
| `GridSpec` | step, count | 单套网格步长与格数 |
| `GridLevel` | net(small/large), index, buyPrice, sellPrice, shares, buyAmount, sellAmount, buyFee, sellFee, netProfit, status | 一格委托 |
| `EtfPlan` | code, weightPct, basePct, riskMode, small, large, smallAuto, largeAuto, smallShare, maxPoolShare, enabled | 单标的方案（`*Auto` 为 false 表示手动微调过） |
| `Strategy` | id, capitalMode(shared/standalone), riskMode, totalCapital, sharedPoolTotal, fee, plans | 组合策略 |
| `Trade` | code, net(base/small/large), side, price, shares, fee, time | 实盘流水 |
| `PairMatch` | buyTradeId, sellTradeId, shares, buyPrice, sellPrice, netProfit, holdDays | 一买一卖配对结果 |
| `PoolSnapshot` | poolTotal, occupiedTotal, realizedProfit, available, byCode{occupied,cap,usage}, warnings | 共用池运行时快照 |
| `DataPort` | listStrategies / saveStrategy / listTrades / saveTrade / getPool / quotes | 后端适配器接口 |

表结构见 `db/schema.sql`（`etf_meta` / `strategy` / `strategy_etf` / `grid_level` / `trade` / `pair_match` / `fee_config` / `pool_state`）。

---

## 三、核心公式（严格按 SPEC 实现）

**手续费**（场内 ETF 免印花税）

```
免5 开启： fee = round2(amount × (commission + transferFee))
免5 关闭： fee = round2(max(5, amount × commission) + amount × transferFee)
```

**动态底仓**（历史估值百分位驱动）

```
激进： basePct = clamp(70 − 0.6 × percentile, 15, 70) / 100
保守： basePct = clamp(55 − 0.5 × percentile, 10, 55) / 100
```

**大小网参数 = 按每只标的的真实波动特征智能定制**（不再全场一套固定步长）

三项风险特征，全部从真实前复权 K 线算出（`src/lib/risk.ts`）：

| 特征 | 口径 | 作用 |
|---|---|---|
| `atrPct` | 近 60 个交易日 `TR / 前收` 均值；`TR = max(最高, 前收) − min(最低, 前收)`，无高低价时用 `|日涨跌幅| × 1.4` 估算 | 决定小网步长 |
| `annualVol` | 近 250 日日收益标准差 × `√252` | 判定是否扩到大网 6 格 |
| `histMaxDD` | 全量历史 K 线峰谷法真实最大回撤（已剔除 \|单日涨跌\| > 28% 的复权断层） | 决定大网抗跌深度 |

```
小网（等比，吃日常波段）
激进：smallStep = clamp(round0.5%(atrPct × 0.85), 1.0%, 3.5%)
保守：smallStep = clamp(round0.5%(atrPct × 1.25), 1.5%, 4.5%)
格数：smallCount = clamp(round(20% / smallStep), 8, 14)

大网（等差，防破网）
激进深度：clamp(histMaxDD × (0.65 + 0.25 × percentile/100), 15%, 35%)
保守深度：clamp(histMaxDD × (0.85 + 0.35 × percentile/100), 22%, 50%)
格数：5 格；年化波动 ≥ 28% 或回撤 ≥ 32% 的标的自动扩到 6 格
步长：largeStep = clamp(round0.5%(目标深度 / 格数), 2%, 10%)
```

- `round0.5%` = 四舍五入到 0.5% 最小刻度
- 刷新行情 / 新增标的 / 切换保守激进 → 自动按新特征重算两套参数
- 拖动小网或大网滑块即进入**手动微调**（该组参数不再随行情变化），面板上出现「恢复智能推荐」一键回退；底仓滑块同理
- 每张保守/激进对比卡顶部都有一行**测算依据**：`依据：60日均振幅 2.3% · 历史最大回撤 -41.2% · 当前分位 4.8% → 定制小网 2.0% / 大网 7.0%`

**小网（等比）**：`P[i] = P_base × (1 − step)^i`，卖出价 `P[i] ÷ (1 − step)`
**大网（等差）**：`diff = P_base × step`，`P[i] = P_base − i × diff`，卖出价 `P[i] + diff`

- 网格预算 = 该标的「非底仓现金」× 小网占比（默认 37.5%）/ 剩余给大网
- 每格预算等分 → 份数 `floor(perGrid / P[i] / 100) × 100` → 反算金额、双边手续费、单格净利
- 启用后确认：单格净利 = 卖额 − 卖费 −（买额 + 买费）

**共用备用金池**

```
池总量 poolTotal = 共用模式 ? 全局设定（0 时自动汇总各标的非底仓现金） : 该标的现金
occupied[code] = Σ 未平网格买入成本（底仓不计入）
available      = poolTotal + 已实现利润 − Σ occupied
单标的抽水上限 cap[code] = poolTotal × maxPoolShare（默认 50%）
```

- 任一标的网格买入 → 从池扣款；卖出止盈 → 本金 + 利润回流
- `occupied / cap ≥ 90%` 或池被抽干 → 顶栏 / K线页高亮预警
- 任意两只相关系数 `> 0.70` → 提示「同向涨跌高度重合，共用资金池容易同时被抽血」

**自动配对**：同一 `(code, net)` 内按时间 FIFO 匹配买入批次，按份数比例分摊双边手续费，得到每对波段净盈亏与持有天数。

---

## 四、内置演示数据

| 代码 | 名称 | 类型 | 结算 | 参考价 | 估值分位 | 年化波动 |
|---|---|---|---|---|---|---|
| 513180 | 恒生科技ETF | 高波科技 | T+0 | 0.460 | 2.3% | 32% |
| 159915 | 创业板ETF | 成长宽基 | T+1 | 2.300 | 3.0% | 26% |
| 510500 | 中证500ETF | 中盘宽基 | T+1 | 6.540 | 34% | 21% |
| 510880 | 上证红利ETF | 高股息价值 | T+1 | 3.430 | 75% | 14% |
| 518880 | 黄金ETF | 商品避险 | T+0 | 5.850 | 80% | 15% |

相关系数矩阵（日收益）：`513180×159915 = 0.72`、`513180×510880 = 0.15`、`513180×518880 = −0.12`、`159915×510500 = 0.78`…

### 低相关经典模板不会删你的标的

点「低相关经典模板」时，若组合里已有模板之外的标的，会先弹确认框，两种方式都**不删除**任何标的：

| 方式 | 行为 |
|---|---|
| 仅切换勾选经典 3 标的 | 恒生科技 / 上证红利 / 黄金 勾选并恢复权重 40/35/25；自选标的留在列表但取消勾选（淡显、可随时勾回，参数不动） |
| 追加模板标的到当前组合 | 现有标的勾选与权重全不变，只补组合里缺的模板标的 |

执行后顶部出现 5 秒提示条，带倒计时进度，点「撤销」可一键还原切换前的组合与权重、组合名。

### 一键抓取真实行情（输入代码或中文名）

「添加标的」只需一个输入框，三种输入方式都支持：

| 输入 | 例子 | 说明 |
|---|---|---|
| 6 位代码 | `588000` | 直接抓行情（最长用，无需选候选） |
| 中文名称 | `证券`、`红利低波`、`恒生科技` | 联想出候选列表，↑↓ 选择、回车或点击添加 |
| 拼音首字母 | `zq`、`hs`、`hb` | 同上（全拼不支持，接口只认首字母） |

搜索链路：**腾讯联想 `smartbox.gtimg.cn`（浏览器可直连，返回 `v_hint` 全局变量，不受 CORS 限制）→ 东财 `searchapi` JSONP → 自建代理 → 本地静态名册（66 只常见 ETF，含中文与拼音）**。在线结果会与本地名册去重合并，拼音短词也能补全。候选行标注代码、清洗后的短名、资产类别，已在组合的标「已在组合」。

选中后自动完成：交易所识别、T+0 判断、实时价 / 昨收、长周期前复权日 K、年化波动率、3 年 / 1 年价格分位，并**直接用于动态底仓比例**（无需手动填分位）。

### 一键抓取真实行情（输入 6 位代码即用）

「添加标的」只需输入 6 位代码 → 「查询并添加」，自动完成：

| 步骤 | 说明 |
|---|---|
| 交易所识别 | `5`/`6` 开头 → 上海 `sh`；`0`/`1`/`3` 开头 → 深圳 `sz`（同时生成东方财富 `secid`：沪 `1.`、深 `0.`） |
| 交易制度 | 代码前缀（513/518/511/501）+ 名称关键词（黄金/原油/债券/恒生/纳指/标普…）自动判 `T+0`，其余 `T+1` |
| 名称 / 现价 / 昨收 | 东方财富 push2 实时行情（失败则腾讯 GBK 行情，再从日 K 末根兜底） |
| 日 K | **前复权（qfq / fqt=1）**日 K，东财取 1250 支（约 5 年），腾讯源取 750 支（约 3 年）；解析后强制按日期升序、去重、剔除非正价 |
| 年化波动率 | 近 250 个交易日日收益率标准差 × √252 |
| 价格分位 | `历史收盘价中 ≤ 当前价的天数占比`，主口径为**近 3 年（750 交易日）**，样本不足 750 支则用全部历史并在界面标注「上市不满 3 年，按全部历史计算」。单日涨跌超过 28% 的异常日（复权断层 / 数据错行）不参与统计 |

**取数链路（浏览器端，静态站点可用）**

1. 东方财富 `push2` / `push2his` 直连 —— 该接口会回显 Origin，GitHub Pages 可直接跨域；
2. 同上走 JSONP（`cb=` 回调）—— 直连被拦时的无 CORS 通道；
3. 腾讯 `qt.gtimg.cn`（实时，GBK 解码）+ `web.ifzq.gtimg.cn`（日 K，`Access-Control-Allow-Origin: *`）；
4. 自建代理 `?url=<目标接口>`：Vercel 用 [`api/etf.js`](./api/etf.js)，Cloudflare Worker 用 [`api/worker.js`](./api/worker.js)，部署后把地址填进「配置代理地址」即可（存 LocalStorage）。

**优雅降级**：全部通道失败时弹红色提示并给出代理配置入口，同时自动展开「离线手动补充」表单（代码已预填），用模拟参数也能继续做网格测算；之后点「刷新行情」可替换为真实序列。

**真实相关系数**：两只标的都有真实序列时，按日期对齐近 250 日收益率计算皮尔逊系数，直接替换内置固定值；只有一只、或尚未刷新时才回退到内置矩阵 / 按资产类别兜底（矩阵里标 `≈`）。相关系数 `> 0.70` 立即触发「同向波动过高」预警。

### 自定义标的（任意 A 股 / 港股 ETF）

「添加标的」→「+ 自定义新增 ETF」可录入：代码（6 位）、名称、交易制度（T+0/T+1）、当前参考价、估值历史百分位（0–100%）、资产类别（高波科技 / 成长宽基 / 中盘宽基 / 红利价值 / 商品避险 / 债券）。年化波动率按类别自动取值（32% / 26% / 21% / 14% / 15% / 5%）。

- 列表里的**现价可点击直接改**，改完整套网格与 K 线末根立即按新价重建；分位 / 类别 / 交易制度在自定义表单里改。
- 自定义标的、内置标的的改价、手动相关性全部写入 LocalStorage（`custom-etfs` / `corr-overrides` / `etf-overrides`），刷新后保持。

**相关性兜底规则**（内置矩阵无该代码时）：

| 情形 | 默认相关系数 |
|---|---|
| 同资产类别（如科技 × 科技） | `0.75`（触发同向提示） |
| 不同权益大类（科技 vs 红利） | `0.20` |
| 股票 vs 商品 / 债券 | `-0.10` |
| 商品 vs 债券 | `0.05` |

矩阵中按类别兜底的值显示为 `≈0.75`，鼠标悬停标注「按资产类别兜底」；卡片下方「相关性微调」可逐对手动覆盖（-1 ~ +1），改完即时重算预警，也可「重置」回类别默认。

K 线为按标的波动率与估值分位反推漂移项的**确定性模拟序列**（末根收盘价 = 参考价），仅用于演示图表与 BS 点叠加；实盘请接后端真实行情。

---

## 五、后端接入（预留）

`src/lib/storage.ts` 中的 `DataPort` 已定义完整接口，实现后用 `localPort` 替换即可，组件无需改动：

```
GET  /api/strategies                   -> Strategy[]
PUT  /api/strategies/:id               -> Strategy
GET  /api/trades?strategyId=:id        -> Trade[]
POST /api/trades                       -> Trade
GET  /api/quotes?codes=513180,159915   -> QuoteSnapshot[]  # AKShare:
                                       #   fund_etf_hist_em（日K）
                                       #   index_value_hist_funddb（指数 PE/PB 分位）
GET  /api/pool/:strategyId             -> PoolSnapshot
```

---

## 六、口径声明

1. **比例类数字必须带分母**：小网/大网占比按「非底仓现金」分配，页面已同时给出折算到「该标的配额」的百分比，避免把 37.5% 误读为占总资金。
2. **底仓不占用备用金池**，只有网格买入占用；池余额 = 池总量 + 已实现利润 − 未平网格占用。
3. **单格净利**为扣双边手续费后的净值，份数取整会带来少量闲置现金（页面单列为「闲置现金/取整残差」）。
4. 展示的行情与分位为演示数据，非实时报价；自定义标的的 K 线同样由参考价 + 类别波动率模拟生成。
   - **分位口径**：当前统一使用「长周期前复权价格分位」（无 PE 数据源），界面明示为 `价格分位`；商品 / 债券 / 跨境等无 PE 标的本来就只能这样算。若后续接入 PE/PB 历史序列，会切到 `估值分位` 并按标的类型自动选择。
   - **底仓自动跟随**：`basePctAuto` 默认 `true`，分位或风险模式一变底仓立即重算；只有你拖动「动态底仓比例」滑块才会转成手动覆盖（面板上有「恢复自动」）。
   - `518680 金ETF` 这类近一年腰斩的标的会出现「1 年分位 4%、3 年分位 58%」的差异，属真实行情（四只黄金 ETF 走势一致，已交叉验证），不是计算 Bug。
   - 价格口径统一：列表 / 网格清单基准价 / K 线顶部「最新」都取同一份现价，真实日 K 的最后一根收盘价会同步为实时价（高低价同步扩张），所以不会出现 1.427 与 1.430 两套数字。
5. 实盘页盈亏 / 税费 / 金额统一保留 2 位小数，与配对明细同口径，避免 1 元内尾差。
6. **智能网格参数不是硬编码的经验值**：`atrPct / annualVol / histMaxDD` 全部来自该标的当前缓存的真实 K 线（`etf-grid-lab:series:v1`），刷新行情即刻改变；抓手只有 0.5% 的步长刻度与若干上下限。若某只标的缓存为空（如内置演示数据未刷行情），会退化为演示 K 线的特征，界面上标注「演示数据」。
7. 大网深度受 `histMaxDD` 与当前分位共同约束，因此同一只标的在高分位时防线铺得更深（分位高 → 潜在下跌空间大），低分位时收窄；这是设计意图，不是参数漂移。
