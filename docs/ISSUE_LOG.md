# Kairoden Markets · 问题与版本日志

> 结构化版本与问题统计见 [ISSUES_AND_VERSIONS.json](../ISSUES_AND_VERSIONS.json)。

| ID | 版本 | 严重度 | 主题 | 状态 / 说明 |
|---|---|---|---|---|
| KM-01 | `v0.1.0-beta.1` | 高 | 开源独立仓库与干净历史 | **已解决**：新建 `Kairoden-Markets` 仓库，剥离全部个人数据库、私人记忆归档与内部测试记录 |
| KM-02 | `v0.1.0-beta.1` | 高 | 模板、文档、图标与测试全面脱敏 | **已解决**：重绘 Kairoden Markets 品牌图标（PNG/ICO/ICNS），重写通用空白记忆库模板与文档，测试改用临时合成数据 |
| KM-03 | `v0.1.0-beta.1` | 高 | 程序与个人数据严格分离 | **已解决**：实现 `KAIRODEN_MARKETS_HOME` → `data-location.json` 指针 → 系统标准用户目录三级分离，数据库统一为 `kairoden-markets.db` |
| KM-04 | `v0.1.0-beta.1` | 高 | MITNC-1.0 许可与模型接口合规 | **已解决**：切换 `MITNC-1.0`，移除内置排除供应商预设与适配器，保留通用 OpenAI 兼容协议 |
| KM-05 | `v0.1.0-beta.1` | 中 | 零服务器通道隔离远程更新 | **已解决**：新增 `src/server/updater.ts`、`scripts/updater.mjs`、`update.bat/.sh` 及关于页更新面板（Stable / Beta 双通道） |
| KM-06 | `v0.1.0-beta.1` | 中 | CI 门禁与双语文档 | **已解决**：补齐中英双语 README/CHANGELOG/CONTRIBUTING、COMPATIBILITY、RELEASE_NOTES、隐私卫生扫描与 GitHub Actions CI/Release |
| KM-07 | `v0.1.0-beta.1` | 高 | 全链路品牌统一为 Kairoden | **已解决**：全面清理遗留旧品牌文案、环境变量、用户代理头、内部文件契约与旧名称测试数据 |
| KM-08 | `v0.1.0-beta.1` | 中 | 原生桌面签发与法定节假日日历 | **规划中**：待后续迭代补齐代码签名/公证与内置法定节假日数据源 |
