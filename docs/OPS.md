# Kairoden Markets · 运维手册（v2.3.1）

## 1. 运行形态

- 一个 macOS 应用进程（Electron），内部拉起本地 Express 服务（随机 `127.0.0.1` 端口）与 SQLite。
- 不需要单独启动服务器、数据库或 Python。
- 数据默认在 `~/Library/Application Support/kairoden/`；可用 `KAIRODEN_MARKETS_HOME` 覆盖。

## 2. 启动 / 退出 / 后台

- 启动：打开「Kairoden Markets」。
- 关闭窗口：默认隐藏到菜单栏（心跳继续）。可在「设置 → 外观与行为」关闭该行为。
- 退出：菜单栏图标 → 退出，或 `⌘Q`。
- 单实例：再次打开会唤回已有窗口。

## 3. 数据目录

```
kairoden/
├── kairoden-markets.db
├── kairoden-markets.db-wal / -shm     # 运行时存在
├── brain/
├── backups/
│   ├── manual/
│   ├── auto/
│   ├── brain-files/
│   ├── brain-import/
│   ├── brain-root/
│   └── pre-restore/
├── logs/
├── exports/
├── secret.key
└── pending-restore*.json
```

- 不要在应用运行时手工修改/删除 SQLite 文件。
- Brain 可由 Obsidian/VSCode 直接编辑；保存后应用自动重建索引。

## 4. 健康检查

- 应用内：总览底部状态、设置 → 安全 → 运行健康检查、关于 → 运行环境。
- HTTP：`GET http://127.0.0.1:<port>/api/health`（需要知道端口；日记/日志中会显示？如不知道，可从进程参数 `--kairoden-api=` 查看）。
- 返回版本、时间、市场状态、Brain 文档数/root 版本。

## 5. 备份策略

- 每日自动：服务启动 12 秒后检查一次，之后每 6 小时检查；每天只做一次；保留最近 7 份（设置可改）。
- 手动：设置 → 数据与备份 → 立即备份。
- 导入前：Brain 导入自动完整备份。
- 恢复：
  - DB：设置 → 数据与备份 → 恢复 DB → 重启；当前库先存 `backups/pre-restore/`。
  - Brain：记忆大脑 → 导入导出 → 备份与回滚。

## 6. 日志与审计

- `logs/`：应用/恢复日志。
- `audit_log` 表：登录、交易、审批、设置、导入导出、备份、迁移。
- Brain 变更：`brain_audit`，包含操作、路径、备份路径、用户、时间。
- 日志不含 API Key/密码/Token。

## 7. 端口与安全

- 只监听 `127.0.0.1`；端口随机；不要做端口转发/公网暴露。
- 本地服务 Token 7 天过期；改密/停用用户立即失效。
- API Key 加密存储；导出 Brain 不含密钥。

## 8. 常见故障

| 现象 | 排查 |
|---|---|
| 启动空白/打不开 | 查看 `logs/`；确认应用已允许；尝试删除 `pending-restore.json`（确认不需要恢复）。 |
| 数据库损坏 | 用设置中的备份恢复；不要手工执行 `VACUUM` 以外的写操作。 |
| 迁移中断 | 旧库只读；删掉新数据目录重来；迁移事务回滚。 |
| 行情失败 | 检查网络/代理；界面会降级到缓存并标记；可换网络后刷新。 |
| 模型 401/超时 | 设置 → 模型 → 测试连接；检查 Base URL/模型/Key/代理。 |
| 心跳未运行 | 检查启用、安静时段、每日上限、模型；手动运行看错误。 |
| 导入冲突 | 用预览逐项选择；导入前备份可回滚。 |
| 数据库恢复未生效 | 需要应用重启；检查 `pending-restore.applied-*.json` 与 `logs/restore.log`。 |

## 9. 升级与回滚

- 升级：退出应用 → 替换 .app → 启动。启动会校验 root、执行 schema 初始化；用户层 Brain 不覆盖。
- 回滚软件：保留旧版 .app；数据库/Brain 向后兼容由 schema 版本与备份保障。
- 升级前建议手动备份一次。
- 旧版本数据库迁移前自动备份（初始化/迁移事务）。

## 10. 发布构建

```bash
npm install
npm test
npm run typecheck
npm run dist:mac
shasum -a 256 release/Kairoden Markets-2.1.0-arm64.dmg
```

- 产物：`release/Kairoden Markets-2.1.0-arm64.dmg`、`release/mac-arm64/Kairoden Markets.app`。
- 未签名；正式分发前配置 Apple Developer ID、公证与更新通道。
- 校验和随发布记录；安装包内 `resources/seed` 含随附 Brain 与迁移样本。
