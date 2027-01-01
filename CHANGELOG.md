# 更新日志（Changelog）

**简体中文** | [English](CHANGELOG.en.md)

结构化版本与问题台账见 [ISSUES_AND_VERSIONS.json](ISSUES_AND_VERSIONS.json)。

## [v0.1.0-beta.1] - 2027-01-01（抢先体验首版）

### 新增与重构
- **品牌统一与开源独立仓**：完成 **Kairoden Markets**（泊见科技 / Patisight Kairoden 系列）重构，重绘品牌图标（PNG/ICO/ICNS），统一全链路命名与干净的 Git 历史，完全剥离私人数据库、私人记忆快照与内部测试记录。
- **程序与个人数据三级分离（`KAIRODEN_MARKETS_HOME`）**：支持 `环境变量 → data-location.json 指针 → 系统标准用户目录` 分离，默认使用 `kairoden-markets.db`，每位用户部署均为全新独立环境。
- **零服务器通道隔离远程更新**：新增 `src/server/updater.ts`、`scripts/updater.mjs`、`update.bat` / `update.sh` 及「关于」页面更新面板，支持 Stable / Beta 双通道计划校验与 GitHub API 限流时 `git ls-remote --tags` 自动回退。
- **开源合规（`MITNC-1.0`）**：采用标准 `MIT + NO CLAUDE License (MITNC-1.0)`，移除排除供应商预设与适配器，保留通用 OpenAI 兼容协议（OpenCode Go / OpenAI / DeepSeek / Ollama / vLLM 等）。
- **合成脱敏测试夹具与隐私卫生门禁**：全部回归测试改用临时目录内合成的脱敏数据，新增 `scripts/hygiene-check.mjs` 与双平台 GitHub Actions CI/Release 工作流。
- **通用空白模板与校验和重建**：重写 `resources/brain_template/` 通用骨架并重算 `root-manifest.json` SHA-256。
