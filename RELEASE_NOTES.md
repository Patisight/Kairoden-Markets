# Kairoden Markets v0.1.0-beta.2 (Early Access)

> **Early Access / Pre-release**: Introduces **in-app one-click Windows desktop updates** backed by automated GitHub Release installer builds (`SHA256SUMS.txt` verified), **cross-platform pure Web mode**, and fresh-clone reliability fixes.

## Release Assets
- **`Kairoden-Markets-Setup-0.1.0-beta.2.exe`** — Official Windows x64 desktop installer (unsigned; Windows SmartScreen may prompt "Unknown publisher" — verify via `SHA256SUMS.txt`).
- **`kairoden-markets-v0.1.0-beta.2.zip`** — Clean source archive for Web mode or source desktop runs.
- **`SHA256SUMS.txt`** — SHA-256 checksums for installer and source archive.
- **macOS `.dmg`**: Not published yet; macOS / Linux users can run pure Web mode via `./start-web.sh` or `npm run web`.

## What's Changed Since `v0.1.0-beta.1`
- **In-App Windows Auto-Update (`KM-11`)**: Check updates under *About → Channel-Isolated Remote Update*, download the release `.exe` over system proxy, verify SHA-256 automatically, apply silently (`/S`), and relaunch without touching `%APPDATA%\KairodenMarkets\`.
- **Automated Release Pipeline (`KM-11`)**: Every `v*` tag push now triggers Windows installer packaging + `SHA256SUMS.txt` generation in GitHub Actions.
- **Pure Web Mode (`KM-12`)**: Run Kairoden Markets in any browser on Windows, macOS, or Linux with zero Electron download via `start-web.bat` / `./start-web.sh` / `npm run web`.
- **Fresh-Clone Fixes (`KM-08`–`KM-10`)**: Fixed `.gitignore` root anchoring for `src/renderer/src/components/brain/`, added `scripts/ensure-electron.mjs` + `npmmirror` fallback, launched native desktop mode from `start.bat` / `./start.sh`, and added retry + `npmmirror` fallback to `scripts/sqlite-abi.mjs`.
- **Automatic Rebuild on Source Updates (`KM-12`)**: `update.bat` / `./update.sh` automatically run `npm ci && npm run build` when switching to a newer tag.

---

## 中文说明（抢先体验版）

> **抢先体验版（Pre-release）**：正式上线 **Windows 桌面端应用内一键检测/下载/校验/静默升级**、GitHub Actions 自动打包发布流，以及免下载 Electron 的 **跨平台纯网页模式**。

### 本版发布附件
- **`Kairoden-Markets-Setup-0.1.0-beta.2.exe`**：Windows x64 桌面安装包（开源版暂未购买代码签名证书，首次运行如遇 SmartScreen 提示请选择“仍要运行”，可对照 `SHA256SUMS.txt` 校验完整性）。
- **`kairoden-markets-v0.1.0-beta.2.zip`**：干净源码归档（用于纯网页模式或源码桌面模式）。
- **`SHA256SUMS.txt`**：安装包与源码包 SHA-256 校验文件。
- **macOS `.dmg`**：暂未发布；macOS / Linux 用户可使用纯网页模式（`./start-web.sh` 或 `npm run web`）。

### 相对 `v0.1.0-beta.1` 的核心更新
- **Windows 桌面端一键升级（`KM-11`）**：在「关于 → 通道隔离远程更新」点击「检查远程更新」→「一键下载并安装」，自动走系统代理下载、核验 SHA-256、静默覆盖安装并自动重启，**绝不影响 `%APPDATA%\KairodenMarkets\` 个人数据**。
- **CI 自动发版（`KM-11`）**：推送 `v*` 标签后由 GitHub Actions 自动构建 `.exe`、`.blockmap`、`latest.yml`、源码 `.zip` 与 `SHA256SUMS.txt` 并挂到 Release。
- **跨平台纯网页模式（`KM-12`）**：新增 `start-web.bat` / `./start-web.sh` / `npm run web`（`cli.ts` 支持 `--open`），Win/Mac/Linux 通用，免下 Electron。
- **全新克隆启动修复（`KM-08`–`KM-10`）**：锚定 `.gitignore` 修复 6 个脑图 UI 组件遗漏、新增 `scripts/ensure-electron.mjs` 自动安装与镜像回退、`start.bat/.sh` 直接启动原生桌面窗口、`sqlite-abi.mjs` 增加重试与 `npmmirror` 回退。
- **源码/网页模式更新闭环（`KM-12`）**：`update.bat` / `./update.sh` 切换到新标签后自动执行 `npm ci && npm run build`。
