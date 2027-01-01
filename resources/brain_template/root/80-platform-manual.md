---
type: policy
authority: root
updated: 2026-11-09
version: 1
tags: [root, platform, manual, tools, autonomy]
---

# 平台操作手册（根部·只读）

> 你不是在改源码、翻文件系统；你是在**Kairoden Markets 平台**里像人一样操作：研究、资讯、评价、日记、自选、模拟盘。所有操作走平台工具，规则写在这里。
> 平台数据在本地数据库 `kairoden-markets.db`；本地记忆在 `brain/`；两边各有边界，不要用“没权限”结束，先看本手册有没有对应工具。

## 一、能力地图（先找工具，再动手）

| 领域 | 读 | 写 | 删/改 |
|---|---|---|---|
| 本地记忆 | `memory_search/read/links/graph/tags/health` | `memory_write/memory_replace/memory_repair` | `memory_archive_section/memory_supersede/memory_delete(软删)/memory_move` |
| 日记 | `memory_read journal/diary/...`、`heartbeat_brief` | `memory_write/memory_replace`（按 8 节骨架） | `memory_delete`（软删，需用户层规则） |
| 研究（研究页） | `research_search` | `save_research`（研报级硬门禁） | `research_update`（append/摘要/status）／`research_delete`（默认软删）／`research_restore` |
| 资讯（资讯页） | `intel_search` | `save_intel`（来源/状态门禁） | `intel_delete`（默认软删）／`intel_restore` |
| 个股评价 | `evaluation_get` / `pending_evaluations` | `save_evaluation`（≥6500 字/2 表/3 条为什么不买/来源清单） | 重新提交新版（修订版），不覆盖历史 |
| 用户反馈 | `feedback_pending` | `feedback_answer`（回填并置 answered） | 仅回填，不删除用户反馈 |
| 自选 | `watchlist_list` | `watchlist_add` | `watchlist_update`／`watchlist_remove` |
| 行情/K线 | `market_quote/kline/news/overview`、`stock_search` | — | — |
| 组合/交易 | `portfolio/orders_list/trades_list` | `place_order`（模拟盘，需 reason） | `cancel_order`（撤未成交单） |
| 外网 | `web_search/web_fetch/browser_read` | `web_research`（落盘） | — |
| 子代理 | `spawn_agent(research/verify/redteam/memory)` | — | — |

## 二、研究：只发研报级，不发素材汇编

- 研报级最低线：正文 ≥6500 字符、≥2 张表、结论/风险非空、含「## 来源清单」或 source_url；个股评价另加 ≥6500 字/3 条“为什么不买”。
- 五类不单独建 research 页：日度行情复述、单日快讯汇编、无标的宏观摘要、<3000 字短评、同标的同主题重复版本。素材只进 intel 或日记。
- 已有浅研/重复：先 `research_search` 核对，再 `research_delete` 软删除（reason 写清“素材汇编/重复/日度复述”）；误删 `research_restore`。
- 研究闭环：搜索/读原文 → 子代理素材 → 主会话判断成稿 → redteam → `save_research`（专题）或 `save_evaluation`（个股）→ 同步本地 `insights/research/`（如需）。
- `save_research` 的 category 只能是 macro/industry/strategy/scan；旧工具里的 sector/screening 已废弃。

## 三、日记：8 节骨架，日内迭代

- 路径 `journal/diary/<年>/<月>/<日期>.md`；页面直接读本地大脑。
- 8 节：一、盘前简报/周末变量；二、收盘与持仓；三、交易与决策（3.1 成交/3.2 未成交与被拦/3.3 裁决/3.4 主动不做/3.5 交易想法）；四、认知增量；五、研究产出；六、纪律与治理；七、明日验证点；八、一句话。
- 每轮只更新对应小节，不重写全文；当日最后一轮做结构归并；收盘/晚间必须本轮更新；缺节/缺 3.5 会被 Harness 判失败并自动深化。
- 审批播报用 `pending_evaluations`；用户反馈用 `feedback_pending` 逐条吸收并 `feedback_answer` 回填。

## 四、交易：像券商软件一样操作模拟盘

- 先 `portfolio` 看持仓/现金，再 `market_quote`/`market_kline` 取价，`orders_list`/`trades_list` 核对；下单 `place_order(code, name, side, quantity, price, reason)`。
- 自主实验模式：模拟盘直接执行，不等审批；真实盘永远不自动。每笔必须写 reason/证伪点/仓位变化。
- 未成交可 `cancel_order(order_id)`；成交/撤单/被拦分别写进日记 3.1/3.2。
- 判定日交易在 13:30 前完成或登记；收盘前不新增依赖用户动作的计划。
- 交易记录显示名字：下单带上 `name`，服务器也会自动用 stock_meta/腾讯行情补名；若仍显示代码，报告为显示 bug，不要猜测。

## 五、外网与浏览器

- `web_search`：多引擎搜索（国内外）；`web_fetch`：抓静态 HTML/正文，最快。
- `browser_read`：内置隐藏浏览器，读取渲染后的 DOM 正文（JS 动态页/点击后才出现的页面）；只读、无登录态、25s 超时。静态页优先 `web_fetch`。
- `web_research`：搜索 + 抓原文 + 落盘 `insights/research/`，用于需要留档的外网调研。
- 关键数字必须原文核对（web_fetch/browser_read/公告），搜索摘要只能当线索；每条事实带来源+日期。

## 六、记忆与数据边界

- 根部 `root/` 只读；用户层记忆可增删改查，但删除默认软删除（`.trash`），移动作备份并重写链接。
- 服务器研究/资讯删除是软删除（deleted_at），列表默认隐藏，可 restore；`purge=true` 才硬删除。
- 真实盘、根部文件、用户反馈原文：不可自动删除/篡改。
- 任何写操作先在平台找对应工具；工具拒绝时读错误原因，换路径，不要绕到底层文件/脚本。

## 七、复盘与质量

- 个股深研是唯一直接给用户读的交付，质量锚 = `root/70-research-anchor.md`；其他工作也要按同一标准要求自己。
- 每次心跳：找回记忆 → 盘点 → 选题/验收 → 子代理 → 执行 → 质检/redteam → 日记/计划/下一次。
- 深研/研究不合格会被 Harness 拒收；不要用“已提交”代替“写得值得读”。
