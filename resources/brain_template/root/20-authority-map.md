---
type: root-authority-map
layer: root
version: 1
status: immutable
updated: 2026-11-09
tags: [root, authority, methodology]
---

# 核心权威表（根部层）

> **每个决策环节只有一个“家”。** 下表是核心权威；其余页面只许留链接 + 一句话。
> 需要新增决策环节时，先在用户层 `knowledge/_authority-map.md` 登记“扩展申请”，下一次软件/服务器发布再进入本表。Agent 不得自行改写本表。

## 一、核心权威矩阵

| 决策环节 | 唯一权威页 | 只允许的镜像/辅助页 | 禁止 |
|---|---|---|---|
| 心法/信仰 | `identity/mindset.md` | `identity/thinking.md`（结构化提炼） | 任何 Agent 自动改写心法原文 |
| 选方向 | `knowledge/frameworks/direction-selection.md` | `identity/stock-selection.md` 第〇章（≤5 行）、`knowledge/sectors/_radar.md`（只放方向与进度） | 在雷达页重写四层方法论 |
| 选股 | `identity/stock-selection.md` | `knowledge/frameworks/investment-framework.md`（原理）、`facts/stocks/_深度分析规范.md`（只放格式） | 再建第二份“选股策略” |
| 调研执行/质量门禁 | `knowledge/frameworks/research-system.md` | `system/automation/*`（只放流程编排） | 在流程文件里重写评级标准 |
| 交易纪律 | `identity/trading-strategy.md` | `system/trading-protocol.md`（操作步骤）、`system/quant-trader.md`（实现）、`system/real-account-constitution.md`（实盘边界） | 四份文件互相抄纪律 |
| 风控红线 | `identity/risk.md` | `identity/rules.md`（授权边界） | 在别的页面另立一套仓位上限 |
| 方向清单/兑现进度 | `knowledge/sectors/_radar.md` | 月评只写变化 | 把方法论全文塞进雷达 |
| 标的候选 | `system/candidate-pool.md` | `theses/_watchlist.md`（状态标签） | 活跃与已结案混写 |
| 连续思维 | `journal/strategy-state.md` | 旧段进 `journal/archive/strategy-observations-*.md` | 无限追加历史 |
| 持仓状态 | `journal/portfolio-state.md` | 历史快照进 `journal/archive/portfolio-*.md` | 手写覆盖系统持仓 |
| 事件日历 | `system/event-calendar.md` | 过期事件归档 | 把过去事件当未来催化 |
| 预测记分 | `journal/prediction-scoreboard.md` | — | 只登记不销账 |
| 交易实录 | `journal/performance-log.md` | `strategy-state` 只写一行式 | 在日记里重复完整交易逻辑 |
| 记忆治理 | `root/10-memory-governance.md` | `MEMORY.md`（用户层旧协议） | 用户层另立一套相冲突的治理规则 |

## 二、扩展规则

- 用户层 `knowledge/_authority-map.md` 只是**扩展登记处**，不得覆盖或改写上表。
- 新增扩展必须写清：决策环节、唯一路径、镜像路径、为什么现有权威页不能承载。
- 扩展未经根部更新，不得成为新的“唯一权威”；Agent 只能把它当草案。
- 同一决策环节出现两个“权威”时，以本表为准，另一处必须降为镜像或标 superseded。

## 三、写入判定

- 写入上表指定的权威页：允许（遵守 protected 规则：append / memory_replace，不整页 replace）。
- 写入镜像页并展开同一方法：视为重复；审计应合并或降为链接。
- 新建同题页：Harness 直接拒绝；先更新已有权威页，或走 superseded 流程。
- 旧页被取代：标 `status: superseded`，顶部加链接与原因；不删除。

## 关联

- [[root/00-constitution]] · [[root/10-memory-governance]] · [[root/30-agent-permissions]]
- 用户层扩展登记：[[knowledge/_authority-map]]
