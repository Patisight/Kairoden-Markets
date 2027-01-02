# 版本兼容矩阵

**简体中文** | [English](COMPATIBILITY.en.md)

| 运行形态 | 平台 | 分发与安装方式 | 更新方式 | 官方支持状态 |
| :--- | :--- | :--- | :--- | :--- |
| **Windows 桌面软件端** | Windows 10/11 x64 | GitHub Release 下载 `Kairoden-Markets-Setup-*.exe` | 软件内「关于 → 检查远程更新 → 一键下载并安装」（自动 SHA-256 校验与静默重启） | **主力官方支持** |
| **纯网页模式** | Windows / macOS / Linux | 克隆源码后运行 `start-web.bat` / `./start-web.sh` / `npm run web` | `update.bat` / `./update.sh`（按通道切换标签并自动重建） | **官方支持（免 Electron）** |
| **源码桌面模式** | Windows / macOS / Linux | 克隆源码后运行 `start.bat` / `./start.sh` | `update.bat` / `./update.sh`（按通道切换标签并自动重建） | 开发者 / 进阶推荐 |
| **macOS 桌面安装包（`.dmg`）** | macOS | 暂未发布 | — | 暂不支持（请使用纯网页模式） |

## 历史版本兼容记录

| 版本 | Node.js | Electron | 数据库 / 认知基座 | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| `v0.1.0` | `22+` | `42.11.x` | `kairoden-markets.db` · 基座 `v6` | **当前正式版（Stable）**：开机自启优化、黑屏修复与启动提速、宽屏研报目录、全周期总结与质检 |
| `v0.1.0-beta.3` | `22+` | `42.11.x` | `kairoden-markets.db` · 基座 `v6` | 已被 `v0.1.0` 替代 |
| `v0.1.0-beta.2` | `22+` | `42.11.x` | `kairoden-markets.db` · 基座 `v6` | 已被 `v0.1.0-beta.3` 替代 |
| `v0.1.0-beta.1` | `22+` | `42.11.x` | `kairoden-markets.db` · 基座 `v6` | 已被 `v0.1.0-beta.2` 替代 |

## 接口与升级契约
- **数据目录优先级**：`KAIRODEN_MARKETS_HOME` → `data-location.json` 指针 → 系统标准用户目录（`%APPDATA%\KairodenMarkets`、`~/Library/Application Support/KairodenMarkets`、`~/.local/share/kairoden-markets`）。
- **更新通道隔离**：`stable` 严格忽略 `-alpha` / `-beta` / `-preview` / `-rc` 预发布标签；`beta` 包含预发布版本。
- **记忆包格式**：支持导出与导入 `kairoden-markets-brain-package`（`.zip` 或 AES-256-GCM 加密 `.km-brain.enc`，头标识 `KDMKT-BRAIN-ENC-1`）。
- **模型协议**：仅支持 OpenAI 兼容 Chat Completions 网关（MITNC-1.0）。
