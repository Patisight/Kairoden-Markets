# 更新日志（Changelog）

**简体中文** | [English](CHANGELOG.en.md)

结构化版本与问题台账见 [ISSUES_AND_VERSIONS.json](ISSUES_AND_VERSIONS.json)，详细问题清单见 [docs/ISSUE_LOG.md](docs/ISSUE_LOG.md)。

## [v0.1.0-beta.3] - 2027-01-01（抢先体验版）

### 新增与优化
- **内置中英文彻底分离与实时切换（`KM-13`）**：新增 `src/renderer/src/i18n/zh-CN.ts`（品牌：**泊见投研** / **泊见科技**）与 `src/renderer/src/i18n/en-US.ts`（品牌：**Kairoden Markets** / **Patisight**），支持登录页、侧栏底部与设置页一键切换，同步更新 Electron 菜单、系统托盘与页面标题。
- **经典 K 图标升级与防挤占 UI（`KM-14`）**：升级 `KairodenLogo.vue` 对齐桌面端黑金 K + 折线圆点图标；加宽侧栏（`218px`）与顶栏（`48px`，同步 `titleBarOverlay`），修复品牌名换行裁切与顶栏挤占，增加冷启动慢加载提示与窗口显现兜底。
- **双语文档分离与门禁（`KM-15`）**：拆分 `COMPATIBILITY.md`/`.en.md` 与 `RELEASE_NOTES.md`/`.en.md`，并在 `scripts/hygiene-check.mjs` 及测试中加入双语文件配对与 `i18n` 键集合一致性校验。

## [v0.1.0-beta.2] - 2027-01-01（抢先体验版）

### 新增
- **Windows 桌面端一键应用内升级**：新增主进程 `updates:download-and-install` 与进度推送，在「关于 → 通道隔离远程更新」中支持从 GitHub Releases 自动下载 `.exe`（走系统代理）、校验 `SHA256SUMS.txt` / API digest 后静默覆盖安装并自动重启，个人数据目录保持独立不变。
- **GitHub Actions 自动打包 Windows 安装包**：推送 `v*` 标签后由 `windows-latest` 自动构建 `Kairoden-Markets-Setup-<版本>.exe`、`.blockmap`、`latest.yml`、`kairoden-markets-<tag>.zip` 及 `SHA256SUMS.txt` 并发布至 GitHub Release（macOS `.dmg` 暂未发布）。
- **跨平台纯网页模式**：为 `src/server/cli.ts` 新增 `--open` 自动开浏览器与生产构建托管，新增 `npm run web`、`start-web.bat` 与 `start-web.sh`，Windows / macOS / Linux 用户无需下载 Electron 即可直接使用。
- **更新脚本自动完成依赖与构建**：`update.bat` / `update.sh` 在检测到切换了新标签后自动执行 `npm ci` 与 `npm run build`。

### 修复
- **锚定 `.gitignore` 根目录规则**：修复未锚定的 `brain/` 误忽略 `src/renderer/src/components/brain/` 6 个 Vue 组件的问题，避免全新克隆构建失败。
- **Electron 运行时自动补齐**：新增 `scripts/ensure-electron.mjs`（默认超时自动回退 `npmmirror`），`start.bat` / `start.sh` 改为直接启动原生桌面窗口（`npm run start`）而非开发服务器 `npm run dev`。
- **SQLite 预编译包下载稳定性**：为 `scripts/sqlite-abi.mjs` 增加重试与 `npmmirror` 镜像回退，规避国内网络 `ECONNRESET`。

## [v0.1.0-beta.1] - 2027-01-01（抢先体验首版）

### 新增与重构
- **品牌统一与开源独立仓**：完成 **Kairoden Markets**（泊见科技 / Patisight Kairoden 系列）重构，重绘黑金 K 品牌图标（PNG/ICO/ICNS），统一全链路命名与干净 Git 历史，完全剥离私人数据库、私人记忆快照与内部测试记录。
- **程序与个人数据三级分离（`KAIRODEN_MARKETS_HOME`）**：支持 `环境变量 → data-location.json 指针 → 系统标准用户目录` 分离，默认使用 `kairoden-markets.db`，每位用户部署均为全新独立环境。
- **零服务器通道隔离远程更新检测**：新增 `src/server/updater.ts`、`scripts/updater.mjs` 与「关于」页更新面板，支持 Stable / Beta 双通道计划校验与 GitHub API 限流回退 `git ls-remote --tags`。
- **开源合规（`MITNC-1.0`）**：采用标准 `MIT + NO CLAUDE License (MITNC-1.0)`，移除排除供应商预设与适配器，保留通用 OpenAI 兼容协议（OpenCode Go / OpenAI / DeepSeek / Ollama / vLLM 等）。
- **合成脱敏测试夹具与隐私卫生门禁**：全部回归测试改用临时目录合成数据，新增 `scripts/hygiene-check.mjs` 与双平台 GitHub Actions 验证工作流。
- **通用空白模板与校验和重建**：重写 `resources/brain_template/` 通用骨架并重算 `root-manifest.json` SHA-256。
