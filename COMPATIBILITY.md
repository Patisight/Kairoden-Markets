# Compatibility Matrix / 版本兼容矩阵

**简体中文** | **English**

| 运行形态 | 平台 | 分发与安装方式 | 更新方式 | 官方支持状态 |
| :--- | :--- | :--- | :--- | :--- |
| **Windows 桌面软件端** | Windows 10/11 x64 | GitHub Release 下载 `Kairoden-Markets-Setup-*.exe` | 软件内「关于 → 检查远程更新 → 一键下载并安装」（自动 SHA-256 校验与静默重启） | **主力官方支持** |
| **纯网页模式** | Windows / macOS / Linux | 克隆源码后运行 `start-web.bat` / `./start-web.sh` / `npm run web` | `update.bat` / `./update.sh`（按通道切换标签并自动重建） | **官方支持（免 Electron）** |
| **源码桌面模式** | Windows / macOS / Linux | 克隆源码后运行 `start.bat` / `./start.sh` | `update.bat` / `./update.sh`（按通道切换标签并自动重建） | 开发者 / 进阶推荐 |
| **macOS 桌面安装包（`.dmg`）** | macOS | 暂未发布 | — | 暂不支持（请使用纯网页模式） |

## Version History / 版本兼容记录

| Kairoden Markets | Node.js | Electron | Data Schema / Brain Root | Status |
| :--- | :--- | :--- | :--- | :--- |
| `v0.1.0-beta.2` | `22+` | `42.11.x` | `kairoden-markets.db` · Root `v6` | Current Early Access (Win `.exe` CI + Web mode) |
| `v0.1.0-beta.1` | `22+` | `42.11.x` | `kairoden-markets.db` · Root `v6` | Superseded by `v0.1.0-beta.2` |

## Interface & Upgrade Contract / 接口与更新契约
- **Data Root Precedence**: `KAIRODEN_MARKETS_HOME` → `data-location.json` pointer → OS standard user directory (`%APPDATA%\KairodenMarkets`, `~/Library/Application Support/KairodenMarkets`, `~/.local/share/kairoden-markets`).
- **Update Channels**: `stable` strictly ignores prerelease tags (`-alpha`, `-beta`, `-preview`, `-rc`); `beta` includes prereleases.
- **Brain Archive Format**: Exports and imports `kairoden-markets-brain-package` (`.zip` or AES-256-GCM encrypted `.km-brain.enc`, header `KDMKT-BRAIN-ENC-1`).
- **Model Protocol**: OpenAI-compatible Chat Completions gateways only (MITNC-1.0).
