---
type: root-governance
layer: root
version: 1
status: immutable
updated: 2026-11-09
tags: [root, memory, governance, lifecycle]
---

# 记忆治理协议（根部层）

> 本协议把“记忆卫生”从建议变成可执行约束。Agent 每次写入都必须过这里的检查；Harness 会强制。

## 一、目录角色

| 目录 | 角色 | 写入策略 |
|---|---|---|
| `root/` | 宪法/权限/架构/治理/核心权威 | 只读，仅开发端发布 |
| `identity/` | 用户调教出的性格、心法、规则、教训 | 用户可写；权威页禁止整页 replace |
| `theses/` | 每标的一页认知锚点 | 一标的一页；旧版本标 superseded |
| `knowledge/` | 方法论、概念、行业、对比 | 方法论一题一权威页；新增须查重 |
| `facts/` | 可验证事实、公告、数据、标的档案 | 只收事实；按标的/主题聚合；带来源与日期 |
| `insights/` | 研究、报告、辩证 | 一篇研究一个文件；同题修订用 superseded 链 |
| `journal/` | 连续思维、持仓、绩效、预测、日记、归档 | 热尾冷档；状态文件 ≤40KB |
| `system/` | 平台/流程/运维文档 | 用户可写；与根部冲突时以根部为准 |

## 二、页面生命周期

每个页面必须有明确状态：

- `active`：当前有效，可作为判断依据。
- `superseded`：被更新版本部分或全部取代；保留原文，顶部加修正说明与链接。
- `archived`：已退出热数据窗口，移到归档；原位置留一行锚点。
- `pointer`：只负责指向新位置，不承载内容。

**禁止**删除历史来判断更新。**禁止**用 `replace` 清空旧页面来“假装删除”。

## 三、写前四查（Harness 会拦截明显违规）

1. **查权威表**：该决策环节是否已有唯一权威页？有则更新它，不新建。
2. **查同题**：新页标题/basename 是否与已有页相同或高度相似？相同则拒绝新建。
3. **查 schema**：`theses/`、`knowledge/`、`facts/`、`insights/`、`identity/`、`system/` 的新页必须有 frontmatter，至少含 `type` 与 `updated` 或 `date`。
4. **查体量**：状态类文件是否已超过 40KB？超过则必须先归档/切档，不能继续追加。

## 四、frontmatter 最低规范

```yaml
---
type: research | fact | thesis | insight | concept | framework | journal | index | archive
status: active | superseded | archived | pointer
updated: YYYY-MM-DD
tags: [主题标签]
---
```

- `theses/` 额外建议：`ticker`、`target_weight`、`current_weight`。
- `insights/research/` 额外建议：`date`、`topic`、`related_codes`。
- 归档页必须含：`archived_from`、`archived_at`、`reason`。
- 缺少 frontmatter 的新页，Harness 拒绝写入；旧页在审计时补齐。

## 五、体量预算与热尾冷档

| 文件/类型 | 阈值 | 超限动作 |
|---|---|---|
| `journal/strategy-state.md` | 40KB | 旧段切到 `journal/archive/strategy-observations-<期间>.md`，正文留锚点 |
| `system/event-calendar.md` | 40KB | 只留未来 30 天；过期事件归档 |
| `system/candidate-pool.md` | 40KB | 活跃/已结案分离；已结案归档 |
| `knowledge/sectors/_radar.md` | 40KB | 方向清单与兑现进度保留；历史评审归档 |
| `journal/performance-log.md` | 40KB | 已了结交易压缩为月度小结 + 归档 |
| `theses/<标的>.md` | 40KB | 按年份/主题分卷，实体页留摘要与链接 |
| `LOG.md` | 200KB | 旧日志归档；保留近期索引 |
| 其他单页 | 100KB | 拆分或归档 |

**热尾冷档 = 剪切到归档页，原位置留锚点；不是删除。** 归档后，用户层检索应优先命中 hot 页面。

## 六、同题与旧版本

- 同题新版本必须链接旧版，并在旧版顶部写：
  `> [YYYY-MM-DD] 本篇已被 [[新篇]] 部分取代，原因：…`
- 旧版 frontmatter 标 `status: superseded`，不删除。
- 同一标的最多保留一个 `theses/<标的>.md` 作为当前认知锚点；历史版本进 `insights/research/` 或归档。
- 同一方法论最多一个权威页；镜像页只能是摘要 + 链接。

## 七、链接与检索

- 新页至少接入 1 个 `[[认知锚点]]` 或概念页；孤立页在审计中列为待处理。
- 归档页不参与 hot 检索加权；`superseded` 页在回答中必须标明“旧版，已被取代”。
- 根治乱局不靠“多写索引”，靠“唯一权威 + 旧页降级 + 新页必须接入网络”。

## 八、审计节奏

- **每次大批写入后**：`memory_audit` 检查重复、缺 schema、超体量、断链。
- **每周**：清理孤立页；合并同题；把过期状态文件切档。
- **每月末**：复核核心权威表、体量预算、superseded 链、归档完整性；在 `LOG.md` 留痕。
- 审计发现的问题必须落到“合并 / 标 superseded / 归档 / 修链 / 保留并说明”五种动作之一，不能只报告不处理。

## 关联

- [[root/00-constitution]] · [[root/20-authority-map]] · [[root/30-agent-permissions]] · [[root/40-architecture]]
