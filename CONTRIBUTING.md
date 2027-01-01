# 参与贡献（Contributing Guide）

**简体中文** | [English](CONTRIBUTING.en.md)

欢迎为 **Kairoden Markets** 贡献代码、测试、文档或兼容性改进！

## 设计底线

1. **严禁个人数据与密钥入库**：提交前必须通过 `npm run hygiene`，禁止提交 `*.db*`、`*.enc`、`*.zip`、`secret.key`、`resources/seed/`、`测试反馈报告/` 或硬编码个人路径。
2. **软件与用户数据分离**：任何新持久化数据均写入 `ctx.paths.dataRoot`（由 `KAIRODEN_MARKETS_HOME` 控制），禁止写入仓库目录。
3. **数据库增量兼容**：表结构变更必须在 `src/server/db.ts` 中幂等演进（`CREATE TABLE IF NOT EXISTS` / `addColumnIfMissing`），绝不破坏既有用户账本。
4. **模拟盘边界**：系统仅操作模拟盘；真实账户永远保持只读记录。

## 版本号规范

采用语义化版本（预发布版带 `-beta.N` / `-rc.N` 标识），并与 [ISSUES_AND_VERSIONS.json](ISSUES_AND_VERSIONS.json) 及中英文 `CHANGELOG` 同步更新：
- 正式版标签（如 `v0.1.0`）归入 **Stable** 通道；
- 预发布标签（如 `v0.1.0-beta.1`）归入 **Beta** 通道并自动标记 GitHub Pre-release。

## 本地验证命令

```bash
npm run hygiene
npm run typecheck
npm test
npm run build
```

## 许可协议

所有贡献均按 **MIT + NO CLAUDE License (MITNC-1.0)**（`LicenseRef-MITNC-1.0`）发布。改动用户可见界面或文档时，请同步更新中英文版本。
