# Kairoden Markets · 问题与版本日志

> 结构化版本与问题统计见 [ISSUES_AND_VERSIONS.json](../ISSUES_AND_VERSIONS.json)，发布说明见 [RELEASE_NOTES.md](../RELEASE_NOTES.md)。

| ID | 版本 | 严重度 | 主题 | 状态 / 说明 |
|---|---|---|---|---|
| KM-01 | `v0.1.0-beta.1` | 高 | 开源独立仓库与干净历史 | **已解决**：新建 `Kairoden-Markets` 仓库，剥离全部个人数据库、私人记忆归档与内部测试记录 |
| KM-02 | `v0.1.0-beta.1` | 高 | 模板、文档、图标与测试全面脱敏 | **已解决**：重绘 Kairoden Markets 品牌图标（PNG/ICO/ICNS），重写通用空白记忆库模板与文档，测试改用临时合成数据 |
| KM-03 | `v0.1.0-beta.1` | 高 | 程序与个人数据严格分离 | **已解决**：实现 `KAIRODEN_MARKETS_HOME` → `data-location.json` 指针 → 系统标准用户目录三级分离，数据库统一为 `kairoden-markets.db` |
| KM-04 | `v0.1.0-beta.1` | 高 | MITNC-1.0 许可与模型接口合规 | **已解决**：切换 `MITNC-1.0`，移除排除供应商预设与适配器，保留通用 OpenAI 兼容协议 |
| KM-05 | `v0.1.0-beta.1` | 中 | 零服务器通道隔离远程更新检测 | **已解决**：新增 `src/server/updater.ts`、`scripts/updater.mjs` 与关于页更新检测面板（Stable / Beta 双通道） |
| KM-06 | `v0.1.0-beta.1` | 中 | CI 门禁与双语文档 | **已解决**：补齐中英双语 README/CHANGELOG/CONTRIBUTING、COMPATIBILITY、RELEASE_NOTES、隐私卫生扫描与 GitHub Actions |
| KM-07 | `v0.1.0-beta.1` | 高 | 全链路品牌统一为 Kairoden | **已解决**：全面清理遗留旧品牌文案、环境变量、用户代理头、内部文件契约与旧名称测试数据 |
| KM-08 | `v0.1.0-beta.2` | 致命 | `.gitignore` 未锚定 `brain/` 误忽略 UI 组件 | **已解决**：根目录忽略项改为 `/brain/` 等锚定路径，补齐 `src/renderer/src/components/brain/` 6 个 Vue 组件 |
| KM-09 | `v0.1.0-beta.2` | 高 | 全新克隆缺少 Electron 运行时且默认走开发服务 | **已解决**：新增 `scripts/ensure-electron.mjs`（含 `npmmirror` 回退），`start.bat` / `start.sh` 直接启动原生桌面窗口 |
| KM-10 | `v0.1.0-beta.2` | 高 | Windows 下 `better-sqlite3` 预编译包下载 `ECONNRESET` | **已解决**：`scripts/sqlite-abi.mjs` 增加重试与 `npmmirror` 镜像回退 |
| KM-11 | `v0.1.0-beta.2` | 高 | Windows 桌面端自动发版与一键应用内升级 | **已解决**：CI 推送 `v*` 标签自动构建 `.exe` + `SHA256SUMS.txt` 发布 Release；桌面端支持进度下载、SHA-256 校验、静默 `/S` 升级并重启 |
| KM-12 | `v0.1.0-beta.2` | 中 | 跨平台纯网页模式与更新后自动重建 | **已解决**：新增 `npm run web`、`start-web.bat` / `start-web.sh`（`cli.ts` 支持 `--open`）；`update.bat` / `update.sh` 切换标签后自动 `npm ci && npm run build` |
| KM-13 | 规划中 | 低 | 代码签名证书、macOS `.dmg` 与法定节假日日历 | **待后续迭代**：开源暂不购买签名证书，macOS 用户优先使用纯网页模式 |
