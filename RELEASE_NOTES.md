# 泊见投研 v0.1.0（正式版）

**简体中文** | [English](RELEASE_NOTES.en.md)

> **首个正式版（Stable Release）**：在 `v0.1.0-beta.3` 基础上完成 **Windows/macOS 登录自启动优化与静默托盘驻留**、**桌面端黑屏根因修复与启动加速**、**深度研报宽屏阅读区与目录导航**，以及 **周/月/季/年全周期自动总结与硬性交付质检机制**。

## 本版发布附件
- **`Kairoden-Markets-Setup-0.1.0.exe`**：Windows x64 桌面安装包（未签名包如遇 SmartScreen 提示请选择“仍要运行”，可对照 `SHA256SUMS.txt` 校验）。
- **`kairoden-markets-v0.1.0.zip`**：干净源码归档（用于纯网页模式或源码桌面模式）。
- **`SHA256SUMS.txt`**：安装包与源码包 SHA-256 校验值。

## 核心更新（相对 `v0.1.0-beta.3`）
- **开机自启与静默托盘驻留（`KM-19`）**：
  - Windows 上显式绑定 `process.execPath` 与 `--autostart` 参数并清理旧的无参启动项，每次启动自动校验与修复路径；
  - 开机自启（或启用“启动时最小化到托盘”）时跳过启动窗与主窗弹窗，静默驻留系统托盘并在后台按节律运行；
  - 设置页新增实时系统登记状态徽章（`系统已登记` / `未登记` / `待同步` / `开发模式跳过` / `仅桌面端支持`），失败时给出明确告警，并即时同步 `boot-prefs.json`。
- **周/月/季/年全周期总结与严格交付质检（`KM-18`）**：
  - 新增 `src/server/journalPolicy.ts`，自动调度与补做覆盖 **年度 / 季度 / 月度 / 周度**（优先级：年 > 季 > 月 > 周补做 > 本周末周）；
  - 总结前由程序确定性预计算硬事实数据包（收益、现金、回撤、交易、预判核销、反思积压、缺失日记与重复日，以及系统快照基准 vs 沪深 300 K 线自算双口径对比）；
  - 重做 `quality_score` 与 7 大模块/篇幅/量化读数/无重复 H2 验收门禁（不达标退回重修，禁止标完成，不再对超时/异常打 100 分）；
  - `memory_write` / `memory_append` 自动规范化 `journal/` 路径并新增 `upsert_diary_section` 原位更新工具；
  - 修复 `/api/diary/tree` 过滤隐藏周/月/年总结的问题，接入 `journal/retrospectives/`，并在日记页顶部新增周期审计告警条与左侧全周期分类筛选。
- **桌面端黑屏根因修复与启动提速（`KM-16`）**：
  - 新增即时启动窗（`splashWindow`）、`index.html` 内联启动过渡画面、旋转诊断日志 `%APPDATA%\KairodenMarkets\logs\desktop.log`；
  - 增加 `did-fail-load` / 8 秒看门狗 / `render-process-gone` / `NetworkService` 崩溃自动重试与内嵌错误页，以及 GPU 崩溃自动降级软件渲染；
  - `BrainService.reindexIncremental()` 启动时按 `mtime` + `bytes` 跳过未变更文档，二次启动显著提速。
- **深度研报宽屏阅读区与目录导航（`KM-17`）**：
  - 新增 `ReportToc.vue`（`h1–h3` 滚动高亮与跳转）；
  - 优化 `ResearchView.vue` 右侧阅读区对可用宽度的利用（宽屏左侧固定目录 / 窄屏顶部折叠目录）并放宽 `DeepReportModal.vue` 专注阅读弹窗。

## 升级说明
- 程序与个人数据严格隔离（`%APPDATA%\KairodenMarkets\` 独立保存数据库、记忆库与密钥），从 `v0.1.0-beta.x` 覆盖升级不会影响已有数据。
- 若使用应用内更新检查，切换至 **正式版 (Stable)** 通道即可检测到 `v0.1.0`。
