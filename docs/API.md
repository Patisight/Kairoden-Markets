# Kairoden Markets · 本地数据服务 API（v2.3.1）

- Base：`http://127.0.0.1:<port>/api`
- 认证：除 `/health`、`/auth/status`、`/auth/setup`、`/auth/login` 外，均需 `Authorization: Bearer <token>`。
- 响应：成功 `{ "ok": true, "data": ... }`；失败 `{ "error": "..." }`（HTTP 400/401/403/429）。
- 服务只监听 `127.0.0.1`；端口由主进程随机分配。

## 认证与用户

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 服务/版本/市场/ Brain 状态 |
| GET | `/auth/status` | 是否需初始化、随附数据/Brain 是否存在 |
| POST | `/auth/setup` | 首次初始化：管理员、数据模式、Brain 导入 |
| POST | `/auth/login` | 登录（`remember` 默认 true → 365 天），返回 token |
| POST | `/auth/refresh` | 滑动续期，返回新 token |
| GET | `/me` | 当前用户 |
| POST | `/me/password` | 修改密码（旧 token 失效） |
| GET | `/admin/users` | 管理员：用户列表 |
| POST | `/admin/users` | 管理员：新建用户 + 默认模拟盘 |
| POST | `/admin/users/:id/status` | 管理员：启用/停用 |
| POST | `/admin/users/:id/reset-password` | 管理员：重置密码 |
| GET | `/admin/audit` | 管理员：审计日志 |
| GET | `/admin/migration-report` | 迁移报告 |

## 账户 / 交易 / 收益

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/overview` | 总览：账户、指数、市场、最近成交、通知、心跳 |
| GET | `/accounts` | 账户摘要 |
| POST | `/accounts` | 新建模拟/真实记录账户 |
| GET | `/accounts/:id/positions` | 持仓 + 实时行情 |
| POST | `/accounts/:id/recompute` | 按成交流水重算持仓/现金/快照 |
| PUT | `/accounts/:id/real-positions` | 真实记录账户手工持仓（只读盘） |
| GET | `/orders` | 委托列表（accountId/status） |
| POST | `/orders` | **403**：人类不参与交易，Kairoden通过内部工具下单 |
| POST | `/accounts/:id/order-preview` | 成本测算：滑点/费用/现金/成交后成本/仓位 |
| DELETE | `/orders/:id` | 撤销未成交委托 |
| GET | `/trades` | 成交流水（accountId/code/limit，最多 500 笔；含成交后成本/持仓） |
| GET | `/trades/summary` | 全账本聚合：笔数/费用/已实现/胜率/分标的 |
| GET | `/performance` | TWR/单波最大回撤/回撤区间/基准/月度/统计 |
| GET | `/performance/compare` | 多账户收益对比 |

## 行情 / K 线 / 搜索

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/market/quotes?codes=a,b` | 实时行情/缓存降级 |
| GET | `/market/indices` | 主要指数 |
| GET | `/market/kline?code&period&adjust&limit&force` | K 线 |
| GET | `/market/search?q` | 股票代码/名称搜索 |
| GET | `/chart?code&period&adjust&limit` | K 线 + 指标 + 成交标记 + 画线 + 评价/资讯/研究/自选 |
| GET | `/search?q` | 全局搜索（标的/资讯/研究/Brain） |
| GET | `/drawings?code` | 画线列表 |
| POST | `/drawings` | 保存水平线/趋势线/矩形 |
| DELETE | `/drawings/:id` | 删除画线 |

## 资讯 / 研究 / 评价 / 反馈 / 自选

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/intel?category&q&deleted` | 资讯列表（含总数） |
| GET | `/intel/:id` | 全文 + 标记已读 |
| DELETE | `/intel/:id` | 软删除 |
| POST | `/intel/:id/restore` | 恢复 |
| GET | `/research?category&q&status&deleted` | 研究列表 |
| GET | `/research/:id` | 研究全文 |
| POST | `/research` | 新建（结论/风险必填） |
| PUT | `/research/:id` | 编辑 |
| DELETE | `/research/:id` | 软删除 |
| POST | `/research/:id/restore` | 恢复 |
| POST | `/research/:id/supersede` | 标记被新研究取代 |
| GET | `/evaluations?code&rating&approval&q` | 评价列表 |
| GET | `/evaluations/:id` | 评价全文 |
| POST | `/evaluations` | 五步法入库（不合格拒收，待审批） |
| POST | `/evaluations/:id/approve` | 批准/拒绝 |
| GET | `/feedback?code&status` | 反馈列表 |
| POST | `/feedback` | 提交追问/反馈 |
| POST | `/feedback/:id/answer` | 回填回答 |
| GET | `/watchlist` | 自选 + 分组 |
| POST | `/watchlist` | 添加（单个/批量） |
| PUT | `/watchlist/:id` | 分组/备注/排序 |
| DELETE | `/watchlist/:id` | 移除 |
| POST | `/watchlist/reorder` | 批量排序 |
| GET | `/watchlist/industries` | 行业/分组分布 |

## 日记

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/diary/tree` | 普通日记 + 心跳日记树 |
| GET | `/diary?path=` | 读取（仅 journal/） |
| GET | `/diary/template?date=` | 8 节模板 |
| POST | `/diary` | 创建/覆盖今日日记 |
| PUT | `/diary` | 保存普通日记 |
| POST | `/diary/quick` | 追加到今日日记 |

## Brain

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/brain/stats` | 文档/文件/链接/标签/root 版本/路径 |
| GET | `/brain/tree` | 目录树 |
| GET | `/brain/search?q&limit` | 中文 bigram + 同义词搜索 |
| GET | `/brain/tags` | 标签聚合 |
| GET | `/brain/health` | 孤立/断链/重复/缺 frontmatter/超 40KB/过期/root 不一致 |
| GET | `/brain/audit` | 体检 + 计数 |
| GET | `/brain/graph?focus&depth&limit` | 知识图谱 |
| GET | `/brain/doc?path=` | 读取完整 Markdown + frontmatter |
| POST | `/brain/doc` | 新建/整页保存（root 拒绝） |
| POST | `/brain/append` | 追加 |
| POST | `/brain/replace` | 精确替换 |
| POST | `/brain/move` | 移动/改名 + 重写双链 |
| POST | `/brain/delete` | 软删除到 `.trash` |
| POST | `/brain/supersede` | 标记旧认知被取代 |
| POST | `/brain/archive-section` | 章节归档 |
| POST | `/brain/fix-frontmatter` | 补 frontmatter（备份） |
| POST | `/brain/reindex` | 重建索引 |
| POST | `/brain/verify-root` | 校验/恢复 root |
| GET | `/brain/transactions` | 变更审计 |
| POST | `/brain/export` | 导出包（可选加密） |
| POST | `/brain/import/preview` | 导入预览/冲突/哈希校验 |
| POST | `/brain/import/apply` | 替换/合并/补缺 + 冲突决策 |
| POST | `/brain/rollback` | 回滚 Brain 备份 |
| GET | `/brain/backups` | 导入备份列表 |
| POST | `/brain/templates/update` | 模板只补缺 |
| GET | `/brain/path` | Brain 路径 |
| GET | `/mentor-guidance` | 读取用户长期指引 |
| PUT | `/mentor-guidance` | 写入 `system/mentor-guidance.md`（只影响思想，不产生交易） |

## Agent

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/agent/sessions` | 会话列表 |
| POST | `/agent/sessions` | 新建会话 |
| PATCH | `/agent/sessions/:id` | 重命名 |
| DELETE | `/agent/sessions/:id` | 删除 |
| GET | `/agent/sessions/:id/messages` | 消息 + todos |
| POST | `/agent/sessions/:id/stream` | **SSE 流式对话** |
| POST | `/agent/sessions/:id/messages` | 非流式（测试/自动化） |
| POST | `/agent/sessions/:id/stop` | 停止 |
| POST | `/agent/sessions/:id/compact` | 手动压缩 |
| GET | `/agent/sessions/:id/tool-calls` | 工具审计 |
| GET | `/agent/approvals?status=pending` | 审批列表 |
| POST | `/agent/approvals/:id` | 批准/拒绝并执行 |
| GET | `/agent/todos?sessionId` | 任务清单 |

### SSE 事件

`data: {"type":"delta","text":"..."}`、`tool_start`、`tool_result`、`approval`、`todo`、`usage`、`done`、`error`。

## 心跳

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/heartbeat/state` | 状态/下一次/今日次数/模型就绪 |
| GET | `/heartbeat/preview` | 是否到点、计划、步骤 |
| GET | `/heartbeat/history` | 运行历史与质量 |
| PUT | `/heartbeat/config` | 启用/间隔/安静时段/上限/步数 |
| POST | `/heartbeat/run` | 立即运行（等待完成） |
| POST | `/heartbeat/run-async` | 后台运行 |
| POST | `/heartbeat/stop` | 中止运行中的心跳（当前工具结束后退出） |
| POST | `/heartbeat/schedule` | 安排下一次 |
| POST | `/heartbeat/cancel-next` | 取消下一次 |

## 设置 / Provider / 备份

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/settings` | 应用/Provider/Agent/费用/UI/备份/路径 |
| PUT | `/settings/agent` | 最大步数/压缩/交易审批 |
| PUT | `/settings/trading` | 费用口径 |
| GET/PUT | `/settings/ui` | 主题/字号等 |
| PUT | `/settings/app` | 自启/关闭到托盘 |
| GET/POST | `/providers` | 列表/新增（写操作仅管理员） |
| GET | `/providers/presets` | 内置预设：OpenCode Go / OpenAI 兼容 / DeepSeek / 自定义 |
| PUT/DELETE | `/providers/:id` | 编辑/删除（管理员） |
| POST | `/providers/:id/activate` | 设为当前（管理员） |
| POST | `/providers/:id/test` | 测试连接（管理员） |
| POST | `/providers/:id/models/refresh` | 从 OpenAI 兼容 `/models` 同步模型清单（管理员） |
| POST | `/settings/brain-path` | 迁移 Brain 目录 |
| POST | `/settings/backup` | 手动备份 DB + Brain |
| GET | `/settings/backups` | 备份列表 |
| POST | `/settings/restore-db` | 排队 DB 恢复（重启生效） |
| GET | `/settings/health` | 服务/DB/Brain/Provider 健康 |
