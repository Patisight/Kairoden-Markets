---
type: root-permissions
layer: root
version: 1
status: immutable
updated: 2026-11-09
tags: [root, permissions, agent, safety]
---

# Agent 权限与边界（根部层）

## 一、读

- 全库可读：`root/`、`identity/`、`theses/`、`knowledge/`、`facts/`、`insights/`、`journal/`、`system/`。
- 读取大文件可分段；不得把未读内容当事实。
- 引用旧结论必须核对日期与 `status`；`superseded` 必须标注。

## 二、写

| 操作 | 范围 | 约束 |
|---|---|---|
| 新建/追加/前插 | 用户层 | 必须符合治理协议；新页必须有 frontmatter 与至少 1 个链接 |
| 精确替换 | 用户层 | 先读原文；保留修正轨迹；不得用于清空页面 |
| 整页替换 | 仅非保护文件、新建文件 | `theses/`、`identity/`、`system/`、`world/`、`facts/`、`knowledge/frameworks/` 及状态文件禁止整页覆盖 |
| 归档 | 用户层 | 剪切到归档页，原位置留锚点；自动备份 |
| 软删除 | 用户层 | 移入 `.trash/YYYY-MM-DD/`，保留元数据；不可硬删除；需审批 |
| 改名/移动 | 用户层 | 需审批；可选重写全库 `[[链接]]`；自动备份 |
| 根部层 | `root/` | 禁止任何写入、替换、删除、移动、修复 |

## 三、审计与整理

- Agent 应主动使用 `memory_audit` 发现重复、超体量、缺 schema、断链与过期页面。
- 整理顺序：合并 > 标 superseded > 归档 > 修链 > 软删除。
- 不允许用“新建一篇总览”解决重复；总览只能是索引 + 链接。
- 每次结构性整理必须在 `LOG.md` 留痕，并说明备份位置。

## 四、交易与外部动作

- 只操作模拟盘；真实资金交易永不自动执行。
- 下单类工具必须写 `reason`（逻辑 + 证伪条件 + 仓位约束），并等待用户批准。
- 心跳模式默认禁止自动交易；只能把交易提案写入计划，等待用户批准。
- 研究结论必须给出来源、日期与反方；禁止编造数字、公告、链接。

## 五、权限冲突

- 根部层 > 用户层 `system/kairoden-agent.md` > 用户调教指令 > 模型常识。
- 用户要求与根部层冲突时，先执行根部层，并明确告知用户冲突点；用户要改根部规则，走软件/服务器发布流程。
- 审批被拒或超时 = 未执行；记录原因，不绕过、不重试成“伪删除”。

## 关联

- [[root/00-constitution]] · [[root/10-memory-governance]] · [[root/20-authority-map]] · [[root/40-architecture]]
