# 泊见投研 v0.1.0-beta.3（抢先体验版）

**简体中文** | [English](RELEASE_NOTES.en.md)

> **抢先体验版（Pre-release）**：完成 **UI 防挤占布局重构**、**经典黑金 K 图标升级**、**软件内置中英文彻底分离与实时切换**（中文：**泊见投研** / 英文：**Kairoden Markets**），以及**文档双语分离与 CI 一致性门禁**。

## 本版发布附件
- **`Kairoden-Markets-Setup-0.1.0-beta.3.exe`**：Windows x64 桌面安装包（未签名包如遇 SmartScreen 提示请选择“仍要运行”，可对照 `SHA256SUMS.txt` 校验）。
- **`kairoden-markets-v0.1.0-beta.3.zip`**：干净源码归档（用于纯网页模式或源码桌面模式）。
- **`SHA256SUMS.txt`**：安装包与源码包 SHA-256 校验值。

## 相对 `v0.1.0-beta.2` 的核心更新
- **软件内中英文彻底分离与切换（`KM-13`）**：
  - 新增独立的 `src/renderer/src/i18n/zh-CN.ts`（品牌：**泊见投研** · **泊见科技**）与 `src/renderer/src/i18n/en-US.ts`（品牌：**Kairoden Markets** · **Patisight**）。
  - 在登录页右上角、侧栏底部及「设置 → 通用偏好 → 界面语言」提供一键切换，并同步更新 Electron 原生菜单、系统托盘提示/菜单、窗口标题与 `<html lang>`。
  - 日记、研报、对话记录与 A 股标的名称保持原样不被翻译。
- **经典 K 图标升级与防挤占 UI 优化（`KM-14`）**：
  - 重绘 `KairodenLogo.vue` 与桌面应用图标统一风格（黑曜石圆角底 + 实心鎏金几何 K + 上升折线圆点），以图标为主导避免长文字挤压。
  - 修复侧栏顶部品牌名换行裁切问题（侧栏宽度调整为 `218px`、顶栏高度 `48px` 并同步 Windows `titleBarOverlay` 高度，单行展示当前语言品牌名）。
  - 精简顶栏胶囊与驾驶舱按钮文案，增加响应式折叠断点，确保 `1180px`–`1440px` 窗口下不挤占、不遮挡右上角窗口按钮。
  - 优化冷启动过渡与 Electron `show` 兜底（4.5s 自动显现 + 4s 慢启动提示），避免首次索引记忆库期间看起来像纯黑窗。
- **根目录双语文档分离与 CI 校验（`KM-15`）**：
  - 拆分独立的 `COMPATIBILITY.md` / `COMPATIBILITY.en.md` 与 `RELEASE_NOTES.md` / `RELEASE_NOTES.en.md`。
  - 在 `scripts/hygiene-check.mjs` 与单元测试中新增双语文件配对及 `i18n` 键值一致性门禁，防止后续发版遗漏。
