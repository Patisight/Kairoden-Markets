# 第三方许可证清单（主要依赖）

> 本清单覆盖运行时主要依赖；完整传递依赖以其各自 LICENSE 文件为准。发布前应以 `npm ls --all` 生成完整清单并归档。

| 组件 | 版本（package.json） | 许可证 | 用途 |
|---|---|---|---|
| Electron | ^45.6.0 | MIT | 桌面运行时 |
| Vue | ^3.5.13 | MIT | 渲染层 |
| Vue Router | ^4.5.1 | MIT | 路由 |
| Vite | ^7.0.0 | MIT | 构建（开发） |
| electron-vite | ^4.0.0 | MIT | 构建（开发） |
| TypeScript | ^5.8.3 | Apache-2.0 | 开发 |
| ECharts | ^5.6.0 | Apache-2.0 | K 线/收益/图谱 |
| better-sqlite3 | ^13.2.0 | MIT | SQLite 驱动 |
| Express | ^5.1.0 | MIT | 本地 HTTP 服务 |
| marked | ^15.0.12 | MIT | Markdown 渲染 |
| DOMPurify | ^3.2.6 | Apache-2.0 OR MPL-2.0 | Markdown XSS 清洗 |
| js-yaml | ^4.1.0 | MIT | YAML frontmatter |
| iconv-lite | ^0.6.3 | MIT | GBK 文件名/行情解码 |
| yauzl | ^3.2.0 | MIT | zip 读取 |
| yazl | ^3.3.1 | MIT | zip 写入 |
| chokidar | ^4.0.3 | MIT | Brain 文件监听 |
| lucide-vue-next | ^0.468.0 | ISC | 图标 |
| electron-builder | ^26.0.12 | MIT | 打包（开发） |
| Vitest | ^3.2.0 | MIT | 测试（开发） |

## 字体与图标

- 界面使用 macOS 系统字体（PingFang SC / 系统 UI），不打包第三方字体。
- 图标为项目自绘（SVG/PNG），无第三方图标集商标。
- Lucide 图标为 ISC 许可证。

## 数据来源

- 行情：腾讯、新浪、东方财富公开接口；仅用于个人本地行情展示，使用前请确认数据源条款。
- 随附历史数据：由需求方提供，含个人投资记录；仅限本项目本地使用（见 NDA/隐私提示）。

## 合规提示

- 本产品不提供投资建议，不承诺收益；模拟盘不等于真实收益。
- 发布到第三方前，应完成完整的依赖许可证扫描（含传递依赖）、Apple 签名/公证与数据合规审查。
