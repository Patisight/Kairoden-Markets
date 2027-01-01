---
type: schema
created: 2027-01-01
updated: 2027-01-01
tags: [schema, memory, consolidation, protocol]
---

# MEMORY.md · 记忆固化与防膨胀协议

> [[SCHEMA]] 规定「记忆长什么样」，本文件规定「记忆怎么写入、怎么进化、怎么防止无限膨胀」。

## 一、六步固化流程

```
1 盘点 → 2 路由 → 3 去重 → 4 修正不覆盖 → 5 收尾 → 6 自检
```

1. **盘点**：列出本轮产生的新事实、判断变化、教训、决策与预判。
2. **路由**：按「一物一位」写入权威目录，不新建重复页面。
3. **去重**：先查 [[INDEX]]、目标文档与台账，已有同主题页则增量更新。
4. **修正不覆盖**：旧认知被证伪时保留原文轨迹并标记 `status: superseded`。
5. **收尾**：更新 frontmatter `updated`，必要时刷新 [[INDEX]]、追加 [[LOG]] 并同步结构化台账。
6. **自检**：确保新笔记有出链、无孤岛、不超体量预算。

## 二、路由表（一物一位）

| 产出类型 | 权威位置 |
|---|---|
| 买卖与仓位决策 | `journal/strategy-state.md` + `journal/performance-log.md` |
| 标的判断变化 | `theses/<标的>.md` |
| 可验证事实 | `facts/stocks\|sectors\|macro\|data/` |
| 自研深度调研 | `insights/research/` + 研究库 |
| 外部重要催化 | `insights/reports/`（仅 A 级高价值信息） |
| 方法论与概念 | `knowledge/frameworks\|concepts\|sectors/` |
| 宏观与趋势 | `world/market\|policy\|global\|trends.md` |
| 反思与新规则 | 经 `propose_reflection` 收集 ≥3 条实证后晋升进 `identity/` |
| 师友切磋 / 协查草稿 | `mentor_dialogues`（采纳后入 `system/mentor-principles.md`） / `insights/aide/` |
| 当日日记 | `journal/diary/<YYYY>/<MM>/<YYYY-MM-DD>.md` |

## 三、体量预算与热尾归档

- 活文档（如 `journal/strategy-state.md`、`journal/prediction-scoreboard.md`、`theses/*`）保留当前有效窗口，超预算旧段落无损搬运至 `journal/archive/` 并留索引链接。
- 归档内容仍可被 FTS5 全文索引按需召回，兼顾「长期进化」与「上下文精炼」。

## 关联

- [[SCHEMA]] · [[START]] · [[INDEX]] · [[root/10-memory-governance]]
