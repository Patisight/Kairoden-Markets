# 泊见投研 · 本地优先的自主 AI 投资与认知终端

**简体中文** | [English](README.en.md)

**版本**：`v0.1.0-beta.3`（抢先体验版） · **英文名**：Kairoden Markets · **协议**：[MITNC-1.0](LICENSE) · **所属系列**：泊见科技（Patisight）Kairoden AI 应用系列（姊妹项目：[Kairoden Lab](https://github.com/Patisight/Kairoden-Lab)）

**泊见投研**（英文：**Kairoden Markets**）是一款开源、本地优先（Local-First）的 AI 自主投资研究与模拟交易工作台。它将**真实行情与严谨账本、分层 Markdown 认知档案（AI Brain）、自主节律调度、多维深度调研与可验证反思进化**融为一体，并内置**中英文独立切换开关**，让 AI 投资者作为一个独立个体长期运行、持续进化，并与人类保持辩证共成长。

> **风险提示与交易边界**：本软件仅用于研究、教育与模拟盘演练，**不构成投资建议，不承诺收益**。真实账户仅支持只读记录，永不自动下单。

---

## 核心特性

1. **程序与个人数据严格分离（支持远程 Git 更新）**：
   - 遵循与 [Kairoden Lab](https://github.com/Patisight/Kairoden-Lab) 一致的三级数据目录解析：`KAIRODEN_MARKETS_HOME` → `data-location.json` 指针 → 系统标准用户目录（Windows `%APPDATA%\KairodenMarkets\`、macOS `~/Library/Application Support/KairodenMarkets/`、Linux `~/.local/share/kairoden-markets/`）；
   - 重装安装包或通过 Git 更新程序源码**绝不覆盖**个人数据库、记忆库与加密密钥；
   - 自动只读探测本机旧版数据目录并支持手动关联（不移动、不删除原文件）。
2. **自主投资认知闭环**：
   - 唯一事实源账本（SQLite WAL）：持仓、现金与 TWR 收益全部由成交流水与行情实时计算，拒绝手写臆测；
   - 分层 Markdown 认知档案（`root/` 只读宪法 + `theses/`、`facts/`、`insights/`、`journal/`、`knowledge/`、`world/` 用户层），支持双链图谱、全文检索、软删除与加密归档包导入导出；
   - 自主节律调度（盘前/盘中/收盘/夜间/周末巡检与失败退避）、认知反刍压缩、防膨胀存储治理与多空辩证调研。
3. **通用 OpenAI 兼容模型接入**：
   - 内置 **OpenCode Go、OpenAI、DeepSeek 官方** 及 **自定义 OpenAI 兼容**（Ollama、vLLM、自建网关等）配置预设；
   - 密钥使用 AES-256-GCM 结合本机 `secret.key` 加密保存，导出记忆包默认排除密钥与登录凭证。
   - 按 [MITNC-1.0](LICENSE) 协议，仓库不包含 Anthropic/Claude 内置预设与适配器。
4. **零服务器通道隔离更新（Windows 桌面端一键升级）**：
   - 支持 **正式版（Stable）** 与 **抢先体验版（Beta）** 双通道隔离；
   - 推送 `v*` 标签后由 GitHub Actions 自动打包发布 `Kairoden-Markets-Setup-<版本>.exe`、源码归档与 `SHA256SUMS.txt`；
   - Windows 桌面端在「关于 → 检查远程更新」中支持**一键下载、校验 SHA-256、静默覆盖安装并自动重启**（不触碰个人数据目录）；网页/源码模式通过 `update.bat` / `./update.sh` 精准切换标签并自动重建。
5. **开箱即用的跨平台开源仓库**：
   - 仓库内零个人数据库、零私人记忆快照、零硬编码路径；全部测试使用临时目录内合成的脱敏数据，开箱即可通过 `npm run hygiene && npm run typecheck && npm test && npm run build`。

---

## 三种使用方式（按端选择）

| 方式 | 适用系统 | 启动入口 | 更新方式 |
|---|---|---|---|
| **① Windows 桌面安装包（推荐）** | Windows 10/11 x64 | 从 [GitHub Releases](https://github.com/Patisight/Kairoden-Markets/releases) 下载 `Kairoden-Markets-Setup-*.exe` 安装（未签名包如遇 SmartScreen 提示请选择“仍要运行”，可对照 `SHA256SUMS.txt` 校验） | 软件内「关于 → 检查远程更新 → 一键下载并安装」 |
| **② 纯网页模式（免下 Electron）** | Windows / macOS / Linux | 克隆源码后运行 `start-web.bat`（Win）或 `./start-web.sh`（Mac/Linux），自动在浏览器打开 `http://127.0.0.1:8010` | `update.bat` / `./update.sh` |
| **③ 源码桌面模式（进阶/开发）** | Windows / macOS / Linux | 克隆源码后运行 `start.bat`（Win）或 `./start.sh`（Mac/Linux），自动安装 Electron 并打开原生桌面窗口 | `update.bat` / `./update.sh` |

> 说明：目前官方桌面安装包仅发布 **Windows x64**（macOS `.dmg` 暂未打包，Mac 用户推荐使用纯网页模式）。

### 环境要求（仅方式 ② / ③ 需要）
- Node.js `22+` 与 npm
- 任一 OpenAI 兼容模型 API Key，或本机运行的 Ollama / vLLM 等免密兼容服务

### 从源码启动

```bash
git clone https://github.com/Patisight/Kairoden-Markets.git
cd Kairoden-Markets
npm install

# 方式 ②：纯网页模式（免下载 Electron，Win / Mac / Linux 通用）
./start-web.sh   # Windows 双击 start-web.bat（或 npm run web）

# 方式 ③：原生桌面窗口模式（自动补齐 Electron 运行时与 SQLite ABI）
./start.sh       # Windows 双击 start.bat

# 开发热重载模式（仅开发者使用，会先启动本地 Vite 服务再拉起 Electron 窗口）
npm run dev
```

### 常用命令

```bash
# 仓库卫生与隐私扫描
npm run hygiene

# 类型检查
npm run typecheck

# 单元测试与集成测试（零个人数据依赖）
npm test

# 生产构建 / 打包桌面安装包
npm run build
npm run dist:win   # Windows x64 NSIS 安装包
npm run dist:mac   # macOS arm64 DMG

# 检查 / 应用通道隔离远程更新（源码模式）
npm run update:check
npm run update:apply
```

也可复制 [.env.example](.env.example) 中的环境变量按需覆盖 `KAIRODEN_MARKETS_HOME`、`KAIRODEN_MARKETS_PORT` 或 `KAIRODEN_MARKETS_UPDATE_REPO`。

---

## 模块结构

| 路径 | 职责说明 |
|---|---|
| `src/main/` | Electron 主进程、单实例锁、安全恢复钩子、系统托盘与 IPC |
| `src/preload/` | `window.kairoden` 安全桥接层 |
| `src/server/` | 仅监听 `127.0.0.1` 的 Express 数据服务、SQLite 存储、行情、模拟交易、认知库、自主节律与更新器 |
| `src/renderer/` | Vue 3 + Vite + ECharts 桌面界面 |
| `resources/brain_template/` | 脱敏通用记忆库模板与 `root-manifest.json` 校验和 |
| `scripts/` | 隐私卫生扫描 `hygiene-check.mjs`、远程更新器 `updater.mjs`、SQLite ABI 与旧包清理脚本 |
| `tests/` | 离线回归测试套件（全部基于临时目录合成数据） |

---

## 相关文档与协议

- [更新日志（中文）](CHANGELOG.md) | [Changelog (English)](CHANGELOG.en.md)
- [参与贡献（中文）](CONTRIBUTING.md) | [Contributing (English)](CONTRIBUTING.en.md)
- [兼容矩阵](COMPATIBILITY.md) | [Release 说明](RELEASE_NOTES.md) | [结构化问题与版本台账](ISSUES_AND_VERSIONS.json)
- 许可证：本项目采用 [MITNC-1.0](LICENSE)（`LicenseRef-MITNC-1.0`）。
