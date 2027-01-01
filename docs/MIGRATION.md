# 数据迁移与归档说明

Kairoden Markets 严格区分程序目录与个人数据目录，升级或重新克隆仓库时不会覆盖你的个人资产。

## 1. 数据目录位置

默认位于操作系统标准用户目录：
- Windows：`%APPDATA%\KairodenMarkets\`
- macOS：`~/Library/Application Support/KairodenMarkets/`
- Linux：`~/.local/share/kairoden-markets/`

如需自定义位置，可在启动前设置环境变量 `KAIRODEN_MARKETS_HOME=<目标路径>`，或在 `data-location.json` 中写入指针路径。

## 2. 认知档案包（Brain）导入导出

- **导出格式**：`kairoden-markets-brain-package`（明文 `.zip` 或 AES-256-GCM 加密 `.km-brain.enc`，魔数 `KDMKT-BRAIN-ENC-1`）。
- **隐私默认策略**：导出包自动排除 `secret.key`、API Key、账户密码与登录凭证。
- **回滚保障**：每次覆盖/合并导入前都会在 `backups/` 中留存完整快照，支持一键回滚。

## 3. 历史数据库导入

- 在调用数据库迁移逻辑时，源 SQLite 文件始终以只读模式打开，不会修改原文件。
- 严禁将任何个人数据库、归档包或密钥文件提交到 Git 仓库。
