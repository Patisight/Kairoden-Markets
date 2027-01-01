# 版本管理与远程更新指南

Kairoden Markets 采用「程序代码与个人运行数据分离」架构，所有版本历史均通过 Git 与 GitHub Releases 通道隔离管理。

## 1. 数据与代码边界

| 数据类型 | 存放位置 | 是否纳入 Git |
|---|---|---|
| 源代码、脱敏模板、测试、双语文档 | Git 仓库根目录 | ✅ 是 |
| 个人数据库（`kairoden-markets.db` / 关联的旧 `kairoden-markets.db`） | `KAIRODEN_MARKETS_HOME` 或系统用户数据目录 | ❌ 否 |
| 个人认知档案（`brain/`）、导出归档（`*.zip` / `*.enc`） | 用户数据目录 | ❌ 否 |
| 密钥（`secret.key`）、登录态、日志、备份 | 用户数据目录 | ❌ 否 |
| 构建产物（`out/`、`release/`、`*.exe`、`*.dmg`） | 本地构建目录 / GitHub Releases 附件 | ❌ 否 |

## 2. 发布通道与标签规范

- **正式版（Stable）**：`vX.Y.Z`（如 `v0.1.0`），面向日常稳定使用。
- **抢先体验版（Beta）**：`vX.Y.Z-beta.N` / `vX.Y.Z-rc.N`（如 `v0.1.0-beta.1`），GitHub Actions 自动标记为 Pre-release。
- `Stable` 通道严格拒绝预发布标签；源码更新脚本 `scripts/updater.mjs` 仅切换至已校验标签，不对未标记分支盲目执行 `git pull`。

## 3. 版本发布核对清单

1. 同步更新 `package.json`、`ISSUES_AND_VERSIONS.json`、`CHANGELOG.md`、`CHANGELOG.en.md`、`RELEASE_NOTES.md`。
2. 执行完整门禁：
   ```bash
   npm run hygiene
   npm run typecheck
   npm test
   npm run build
   ```
3. 提交变更并推送标签 `git tag vX.Y.Z-beta.N && git push origin main --tags`。
4. 由 `.github/workflows/ci-and-release.yml` 自动运行 Windows + Ubuntu 验证并发布干净源码归档 Release。
