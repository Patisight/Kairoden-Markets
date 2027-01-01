# Kairoden Markets v0.1.0-beta.1 (Early Access)

> **Early Access / Pre-release**: Initial public open-source release of **Kairoden Markets** (Patisight / 泊见科技 Kairoden AI Suite). Designed for research, education, and simulated paper trading only.

## Highlights
- Clean open-source baseline with zero personal databases, Brain archives, or hardcoded paths in Git history.
- Strict separation of application code and personal data (`KAIRODEN_MARKETS_HOME` → `data-location.json` pointer → OS user directory), with read-only detection and reuse of legacy local vaults.
- Zero-server channel-isolated remote updater (`Stable` / `Beta`) backed by GitHub Releases with `git ls-remote --tags` fallback.
- Adopted **MITNC-1.0** license and standardized on universal OpenAI-compatible LLM gateways (built-in Anthropic/Claude presets removed).
- Added synthetic test fixtures, `scripts/hygiene-check.mjs`, bilingual docs, and cross-platform CI/Release workflow.

---

## 中文说明（抢先体验版）

> **抢先体验版（Pre-release）**：**Kairoden Markets**（泊见科技 / Patisight Kairoden 系列）首个开源重构版本。仅用于投研、学习与模拟盘演练。

### 本版亮点
- 全新干净开源仓库历史，零个人数据库、零私人记忆快照、零硬编码路径。
- 严格实现程序与个人数据三级分离（`KAIRODEN_MARKETS_HOME` → `data-location.json` 指针 → 系统标准用户目录），并支持只读探测与关联旧版数据目录。
- 上线零服务器通道隔离远程更新（正式版 Stable / 抢先体验版 Beta），并在 GitHub API 限流时自动回退 `git ls-remote --tags`。
- 切换为 **MITNC-1.0** 协议并移除内置 Anthropic/Claude 预设，统一采用通用 OpenAI 兼容模型接口。
- 全面切换为临时目录合成脱敏测试夹具，新增 `scripts/hygiene-check.mjs`、中英双语文档与跨平台 CI/Release 流程。
