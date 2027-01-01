---
type: root-architecture
layer: root
version: 1
status: immutable
updated: 2026-11-09
tags: [root, architecture, harness, memory]
---

# 记忆与 Agent 架构（根部层）

## 一、四层结构

```
桌面终端 / 服务器
  ├─ 平台层：行情、持仓、交易、资讯、研究、评价（SQLite/HTTP）
  ├─ 根部记忆层 root/：宪法、权限、架构、治理、核心权威表（只读）
  ├─ 用户记忆层：identity/theses/knowledge/facts/insights/journal/system（Agent CRUD）
  └─ Agent 运行时：LLM + 工具 + 心跳 + 子代理 + 审批
```

- 平台是计算器与数据源；记忆是灵魂；Agent 是决策者。
- 根部层不存行情、不存用户持仓、不替用户做判断；它规定“怎么记、怎么改、谁是权威”。
- 用户层可以自由生长，但受 Harness 的硬约束与审计。

## 二、启动与同步

1. 应用启动时，从安装包 `resources/brain/root/` 读取根部层。
2. 计算根部层文件哈希；与用户目录 `brain/root/` 对比。
3. 不一致（升级、缺失、被篡改）→ 备份旧根部到 `.backups/root-<时间>/`，用安装包版本覆盖。
4. 重新索引；Agent 的 system prompt 与心跳简报加载根部宪法、治理、权威表。
5. 根部层仅随软件/服务器发布更新；运行中的 Agent 无写权限。

## 三、Harness 强制点

| 强制点 | 行为 |
|---|---|
| 路径守卫 | `root/**` 的 write/replace/delete/move/repair 直接拒绝 |
| 根层同步 | 启动校验哈希，发现篡改即恢复并留痕 |
| 同题拦截 | 新页标题/basename 与已有页相同/高度相似，拒绝新建 |
| schema 检查 | 权威目录新页必须有 frontmatter（type + updated/date） |
| 体量闸门 | 状态文件超过 40KB，拒绝继续追加；要求归档/切档 |
| 生命周期 | supersede/archive/delete 工具化；软删除进 `.trash`，归档留锚点 |
| 审计 | `memory_audit` 输出重复/超体量/断链/缺 schema/过期清单 |
| 心跳质量 | 记忆读取、原文核对、子代理、产出字数、日记与下一次安排入质量门禁 |

这些不是提示词，而是代码级拒绝；模型可以说服自己“这次特殊”，但 Harness 不会。

## 四、用户层进化路径

- 调教：用户说“以后都这样” → 写入 `identity/rules.md`、`identity/mindset.md` 或对应权威页；先读原文，避免重复。
- 研究：新研究写入 `insights/research/`，接入 thesis；同题修订标 superseded。
- 事实：写入 `facts/`，只收可验证事实，带来源与日期。
- 交易：`journal/performance-log.md` + `strategy-state` 一行式；模拟盘，需批准。
- 整理：审计 → 合并/归档/修链；不删除历史。

## 五、失败模式与修复

| 症状 | 根因 | 修复 |
|---|---|---|
| 同一问题多处展开 | 无唯一权威 | 核心权威表 + 同题拦截 |
| 文件越更越大 | 只追加不归档 | 40KB 闸门 + 热尾冷档工具 |
| 新旧版本混用 | 无生命周期 | superseded + 归档 + 检索降权 |
| 断链/孤立页 | 无网络约束 | 写后 memory_links + 审计 + repair |
| 根部被改乱 | 无只读层 | root 同步 + 路径守卫 |
| 心跳空转 | 只有提示词 | 质量门禁 + 子代理 + 自动深化 |

## 六、版本与变更

- 根部层版本：`root/VERSION`；每次发布递增。
- 变更根部层 = 发布新软件/服务器版本，不在用户会话里改。
- 用户层变更 = Agent 日常 CRUD + 审计；必须留痕。
- 任何架构级修改都要同时更新：本文件、`root/10-memory-governance.md`、`root/authority.json`、Harness 实现与测试。

## 关联

- [[root/00-constitution]] · [[root/10-memory-governance]] · [[root/20-authority-map]] · [[root/30-agent-permissions]]
