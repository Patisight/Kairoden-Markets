# Kairoden Markets · 架构说明（v2.3.1）

## 1. 四层结构

```
┌──────────────────────────── macOS 桌面（Electron） ────────────────────────────┐
│  Vue 3 渲染层                                                                  │
│  总览 / K线 / 持仓 / 交易 / 收益 / 资讯 / 研究 / 评价 / 自选 / 日记             │
│  Kairoden工作台 / 心跳 / 记忆大脑 / 设置 / 关于 / 管理                              │
│        │  HTTP（Bearer Token，仅 127.0.0.1）                                    │
│  Electron 主进程                                                               │
│   ├─ 本地数据服务（Express）                                                   │
│   │   ├─ 账户/持仓/成交/快照/收益(TWR)                                          │
│   │   ├─ 行情/K线（腾讯/新浪/Eastmoney + 本地缓存）                             │
│   │   ├─ 资讯/研究/评价/自选/日记                                               │
│   │   ├─ Brain 索引/搜索/图谱/体检/治理/导入导出                                 │
│   │   └─ Agent 运行时（Provider/流/工具/审批/心跳/子代理）                       │
│   ├─ 系统托盘 / 窗口状态 / 自启动 / 文件对话框                                    │
│   └─ 静态 UI 服务                                                               │
└────────────────────────────────────────────────────────────────────────────────┘
                                     │
┌────────────────────────────────────▼───────────────────────────────────────────┐
│ 本地数据                                                                        │
│  SQLite（kairoden-markets.db）  +  Brain Vault（Markdown）  +  backups/  +  secret.key  │
└────────────────────────────────────────────────────────────────────────────────┘
```

## 2. 进程与启动

1. Electron 主进程启动，读取 `app.getPath('userData')`（或 `KAIRODEN_MARKETS_HOME`）。
2. 若有 `pending-restore.json`，在打开数据库前替换 SQLite（安全副本保留在 `backups/pre-restore/`）。
3. `createAppContext()` 打开 SQLite、加载/创建 JWT 根密钥、初始化 Brain（模板/root 校验/骨架/索引）、启动文件监听。
4. `createServer()` 在 `127.0.0.1:0` 上启动随机端口，渲染层与 API 同源。
5. 主窗口加载 `http://127.0.0.1:<port>/`（生产）；开发模式加载 Vite URL，preload 注入 API Base。
6. 心跳调度器每 30 秒检查；每日备份服务每 6 小时检查（启动后 12 秒首次检查）。

## 3. 数据模型

### 3.1 事实源与缓存

- `trades` 是唯一事实源。`positions`、`accounts.current_capital`、`account_snapshots` 都是派生/缓存。
- 现金 = `accounts.initial_capital + SUM(trades.cash_delta)`（真实记录盘现金为 0）。
- 持仓数量/成本按成交流水按时间顺序重放；买入成本含买入费用；卖出实现盈亏 = 卖出净额 − 成本基础。
- T+1：`available_qty = quantity − 当日买入数量`。
- 费用：佣金（默认万 2.5，最低 5 元）、印花税（卖出 0.05%）、过户费（0.001%）；口径可配置，只影响新成交。

### 3.2 收益

- TWR 使用每日快照与外部现金流（`cash_flows`）计算：`r_t = (V_t − flow_t) / V_{t−1} − 1`，累计 `∏(1+r)−1`。
- 基准为沪深 300 日线；回撤基于 TWR 指数；月度收益按累计指数首尾计算。
- 胜率/盈亏比来自卖出流水；集中度为最大持仓市值占比；Sharpe 使用日收益年化。

### 3.3 多用户

- `users` 鉴权；`accounts/positions/orders/trades/snapshots/watchlist/drawings/agent_*` 按 `user_id` 隔离。
- `intel_items/research_items/stock_evaluations` 共享知识库；Brain 为单工作区共享（单机场景）。
- 管理员可创建/停用用户、重置密码、查看审计与迁移报告。

## 4. Brain

### 4.1 目录

- `root/`：宪法、治理、权威表、权限、架构、工作契约、日记/研究标准；只读。
- 用户层：`identity / theses / knowledge / world / facts / insights / journal / system / skills / visualizations / assets`。
- 导出包结构符合 `BRAIN_PACKAGE_SPEC v1.0`：`manifest.json` + 每文件 SHA-256 + 计数 + 排除项 + 隐私声明。

### 4.2 索引

- 扫描 `.md`（排除 `.trash/.backups/.obsidian/...`），解析 YAML frontmatter、首个 H1、`[[wikilink]]`、`#tag`。
- 写入 `brain_docs/brain_links/brain_tags`；链接解析顺序：精确路径 → basename → 标题。
- 文件监听（chokidar）在外部编辑器修改后自动重建索引。
- 搜索：标题/路径/标签/正文加权 + 中文 bigram + 同义词表；返回片段。

### 4.3 治理与安全

- root 写入直接拒绝；启动时按 `root-manifest.json` 校验，失败备份并恢复模板 root。
- 写入前自动备份到 `backups/brain-files/<timestamp>/<path>`，并写 `brain_audit`。
- 软删除进 `.trash`；`supersede` 保留旧文并标记；归档章节剪切到 `journal/archive/` 并留锚点。
- 同题新建拦截；权威目录新页要求 `type + updated/date`；状态文件 >40KB 拒绝追加。
- 导入：拒绝绝对路径、`../`、脚本/可执行扩展名；SHA-256 校验；导入前完整备份。

## 5. Agent 运行时

### 5.1 Provider

- OpenAI 兼容协议；Base URL / 模型 / 子模型 / 温度 / 输出上限 / 上下文窗口。
- API Key 使用 AES-256-GCM 加密，密钥由本地 `secret.key` 派生；导出 Brain 不包含密钥。
- 支持流式 SSE；工具调用增量聚合；OpenAI Chat Completions 的 `tool_calls` 统一映射为内部消息结构。

### 5.2 对话循环

1. 系统提示：root 宪法/治理/权威表/权限/工作契约/研究标准 + `system/kairoden-agent.md` + 当前组合摘要。
2. 加载会话历史（含工具消息）；超过阈值自动压缩早期消息为摘要。
3. 调模型（流式）→ 文本增量推送到 SSE；工具调用逐个执行。
4. 工具结果持久化；记录 `agent_tool_calls`；todo 更新推送到 UI。
5. 高风险工具抛出 `ApprovalRequired` → 写入 `approvals`，Agent 结束本轮并提示用户审批。
6. 审批通过后执行工具（绕过审批），结果以用户消息回填会话；拒绝则不执行。

### 5.3 工具

行情/K线、组合/持仓/委托/成交、模拟下单、研究/资讯/评价/自选、Brain 搜索/读/写/追加/精确替换/链接/图谱/体检/审计/移动/删除/supersede、todo、schedule_heartbeat、联网搜索/抓取、子代理（research/verify/redteam/memory）。

子代理只读、最多 4 步、返回素材；主会话成稿。

### 5.4 心跳

- 状态机：`tick(30s) → enabled? → 非安静时段? → 未运行? → 到点? → execute`。
- `execute`：创建会话 → 注入心跳简报 → Agent 运行 → 质量门禁（工具 ≥3 + 产出 ≥1）→ 不达标自动深化一次 → 写心跳日记 → 安排下一次。
- `heartbeat_state` 持久化 next_wake_at / 原因 / 上次状态 / 当日次数；重启后可恢复；安静时段顺延到结束。
- 质量结果 `done / low_quality / error / stopped` 写入 `heartbeat_runs`，可审计。

## 6. 行情

- 报价：腾讯 `qt.gtimg.cn`（GBK）→ 新浪 `hq.sinajs.cn`（备用）→ 本地缓存（24h，标记 stale）→ 本地 K 线收盘价。
- K 线：Eastmoney（日/周/月/分钟，前复权/不复权）；本地缓存优先（≥120 根）；周/月可由日线聚合。
- 数据新鲜度：界面显示来源、时间、是否 stale。

## 7. 安全

- `127.0.0.1` 监听；Bearer JWT（HMAC-SHA256，7 天）；密码 scrypt 加盐；`token_version` 支持失效。
- Markdown 渲染 DOMPurify；导入路径校验；Web fetch 拒绝内网/回环地址与内网 DNS 解析。
- 无遥测；日志不写密钥；导出默认排除凭据。

## 8. 打包

- electron-builder，macOS arm64，DMG；`resources/seed` 与 `resources/brain_template` 以 extraResources 打入。
- 静态 UI 在 `app.asar/out/renderer`，由本地 Express 提供；使用 hash 路由避免深层路径资源解析问题。
- better-sqlite3 原生模块 asarUnpack。
- 当前构建未签名/未公证；安装需右键打开。

## 9. 已知边界

- 未实现券商真实导入、移动端、局域网多客户端、远程更新通道。
- 附件上传/解析（图片/PDF/Word/Excel）未接入 Agent。
- 完整 1514 万条 K 线未随安装包分发；支持从完整旧库迁移。
- 数据库恢复需要重启；Brain 恢复独立于数据库。
