---
type: schema
updated: 2027-01-01
---

# Kairoden Markets · SCHEMA（认知网络结构协议）

> 本文件定义 AI-Brain 的目录、命名、frontmatter 与双链规则。具体加载顺序见 [[START]]，写入与防膨胀见 [[MEMORY]]。

## 目录结构（9 层）

```
brain/
├── START.md             ← 认知入口
├── SCHEMA.md            ← 本文件（结构协议）
├── MEMORY.md            ← 记忆固化与防膨胀协议
├── INDEX.md             ← 总索引
├── LOG.md               ← 结构性变更日志
├── identity/            ← ① 身份层（投资原则、风控红线、行为教训）
├── theses/              ← ② 标的认知锚点（每标的一页精炼摘要）
├── knowledge/           ← ③ 知识层（概念/行业/方法论框架）
├── world/               ← ④ 世界观（市场/政策/国际/趋势）
├── facts/               ← ⑤ 事实层（可验证事实、公告与数据）
├── insights/            ← ⑥ 思想层（自研调研、外部研报与多空辩论）
├── journal/             ← ⑦ 工作区（连续思维、持仓快照、日记、预测记分卡）
├── system/              ← ⑧ 系统契约与运维说明
└── skills/              ← ⑨ 可复用分析技能
```

## 事实与思想分层铁律

- **fact（事实层）**：公告、财报、行情、订单等可验证客观数据，严禁混入主观臆测。
- **insight（思想层）**：研究推演、行业观点与外部研报，仅作辩证素材参考，必须标注来源与日期。
- **修正不覆盖**：旧判断被证伪时标 `status: superseded` 并保留修改轨迹，不静默物理删除。

## thesis 认知页推荐结构

每个标的认知页（`theses/<标的>.md`）保持精炼自包含，推荐包含：
1. 一句话定性
2. 当前状态（持仓 / 观察 / 回避）
3. 位置、趋势与量价特征（避免机械猜测绝对顶底）
4. 核心驱动逻辑
5. 动态操作与仓位约束
6. 基本面证伪条件
7. 证据链（双链指向 `facts/` 与 `insights/`）

## 命名规范

| 层 | 命名规则 | 示例 |
|---|---|---|
| `theses/` | `<标的名称>.md`；观察池 `_watchlist.md` | `示例公司.md` |
| `facts/stocks/` | `<标的名称>.md` | `示例公司.md` |
| `facts/macro/` | `<YYYY-MM-DD>-<主题>.md` | `2027-01-01-利率决议纪要.md` |
| `facts/sectors/` | `<YYYY-MM-DD>-<主题>.md` | `2027-01-01-行业产能更新.md` |
| `insights/research/` | `research-<YYYY-MM-DD>-<主题>.md` | `research-2027-01-01-行业景气调研.md` |
| `insights/reports/` | `<YYYY-MM-DD>-<主题>.md` | `2027-01-01-机构观点摘录.md` |
| `insights/debates/` | `<YYYY-MM-DD>-<类型>-<主题>.md` | `2027-01-01-反方推演-示例公司.md` |
| `journal/diary/` | `<YYYY>/<MM>/<YYYY-MM-DD>.md` | `2027/01/2027-01-01.md` |

## frontmatter 规范

- `theses/`：`type: thesis` · `code` · `status` · `updated`
- `facts/`：`type: fact` · `date` · `content_type: fact`
- `insights/research/`：`type: research` · `date` · `content_type: insight`
- `journal/diary/`：`type: diary` · `date`
- `identity/` / `knowledge/` / `world/` / `system/`：`type` · `updated`

## 关联

- 写入与防膨胀：[[MEMORY]] · 总索引：[[INDEX]] · 根部宪法：[[root/00-constitution]]
