# Kairoden Markets · 能力对照清单（v0.1.0-beta.1）

> 状态说明：**已实现** = 具备界面/API 与自动化测试验证；**规划中** = 留待后续版本迭代。

## A. 安装、部署与数据分离
| 项 | 状态 | 说明 |
|---|---|---|
| A1 源码一键启动 | 已实现 | `npm install && npm run dev`（或 `start.bat` / `./start.sh`） |
| A2 桌面安装包构建 | 已实现 | `npm run dist:win`（NSIS x64） / `npm run dist:mac`（DMG arm64），未做代码签名 |
| A3 程序/数据严格分离 | 已实现 | `KAIRODEN_MARKETS_HOME` → `data-location.json` → 系统标准用户目录 |
| A4 通道隔离远程更新 | 已实现 | GitHub Releases + `git ls-remote --tags` 兜底，支持 `Stable` / `Beta` |
| A5 全新初始化无个人数据 | 已实现 | 仓库内零个人数据库、零私人记忆快照、零硬编码路径 |

## B. 认知档案（AI Brain）
| 项 | 状态 | 说明 |
|---|---|---|
| B1 通用空白模板骨架 | 已实现 | `resources/brain_template/`，附 `root-manifest.json` SHA-256 校验 |
| B2 导出/导入与加密归档 | 已实现 | `.zip` 与 AES-256-GCM 加密 `.km-brain.enc`，自动排除密钥与凭证 |
| B3 治理与体检 | 已实现 | 断链/孤立/重复/超体量检测、软删除、热尾无损冷档轮转 |

## C. 账本、行情与模拟交易
| 项 | 状态 | 说明 |
|---|---|---|
| C1 唯一事实源账本 | 已实现 | SQLite WAL 存储，持仓、现金与 TWR 收益由成交流水实时计算 |
| C2 模拟盘护栏 | 已实现 | 费率/滑点/T+1/涨跌停校验；真实账户严格只读 |
| C3 投研与五步评估 | 已实现 | 资讯分级雷达、深度研报、个股五步评估与自选池 |

## D. AI 助手与自主节律
| 项 | 状态 | 说明 |
|---|---|---|
| D1 通用 OpenAI 兼容接入 | 已实现 | OpenCode Go / OpenAI / DeepSeek / Ollama / vLLM 等；密钥 AES-256-GCM 加密 |
| D2 三模式协作 | 已实现 | `autonomous`（自主）/ `mentor`（切磋）/ `aide`（隔离协查） |
| D3 自主节律调度 | 已实现 | 盘前/盘中/收盘/夜间/周末节律、失败分类退避与超时看门狗 |

## E. 安全与合规
| 项 | 状态 | 说明 |
|---|---|---|
| E1 仅绑定本地回环 | 已实现 | `127.0.0.1` 随机/指定端口，无公网监听，无遥测上报 |
| E2 认证与 XSS 防护 | 已实现 | 加盐 scrypt 密码、会话 Token、DOMPurify 渲染过滤 |
| E3 开源卫生门禁 | 已实现 | `npm run hygiene` 与 GitHub Actions Windows/Ubuntu 双平台验证 |

## 规划中
- Windows / macOS 代码签名与公证
- 内置 A 股法定节假日日历
- 跨供应商自动故障转移
