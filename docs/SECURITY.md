# Kairoden Markets · 安全说明（v2.3.1）

## 1. 安全边界

- 单机本地优先。本地数据服务只监听 `127.0.0.1`，端口随机分配，无公网暴露。
- 桌面 UI 与 API 同源；开发模式仅允许 `http://localhost:<port>` / `127.0.0.1:<port>` 跨域。
- 无厂商遥测、无云端账号、无远程数据库。

## 2. 认证与凭据

- 密码：scrypt（N=16384, r=8, p=1，16 字节随机盐，64 字节输出），不存明文。
- Token：HMAC-SHA256 自签 JWT，7 天过期；用户 `token_version` 服务端校验，改密/停用后旧 Token 立即失效。
- 桌面端会话 Token 持久化在数据目录 `session-token.json`（0600），用于端口变化/重启后保持登录；不进入 Brain 导出包。浏览器开发模式使用 localStorage。
- JWT/加密根密钥：数据目录 `secret.key`，权限 `0600`，不进入 Brain 导出包。
- 模型 API Key：AES-256-GCM 加密后存入 SQLite；密钥由本地 secret 派生；UI 只显示「密钥已配置」或掩码。
- 日志/审计不写密钥、密码、Token。

## 3. 交易边界

- 只有 `type=simulated` 且 `readonly=0` 的账户允许下单。
- 真实记录账户只读：下单 API 直接拒绝；UI 不显示交易按钮。
- 不接券商下单接口，不自动交易真实资金。

## 4. Brain 与导入导出

- root 只读：写入路径以 `root/` 开头直接拒绝；启动时按 `root-manifest.json` 校验，异常备份并恢复。
- 路径安全：导入/读取/写入统一 `safeRelativePath` + 解析后 `startsWith(root + sep)`，拒绝 `../`、绝对路径、符号链接逃逸。
- 导入包：拒绝 `.exe/.dll/.sh/.command/.js/.mjs/.cjs/.bat/.cmd/.ps1/.app/.pkg/.dmg/.zip` 等可执行/脚本扩展名；不执行包内任何内容。
- 导出默认排除：`.backups`、`.trash`、`sessions`、`config.json`、`heartbeat.json`、API Key、密码、Token、服务器配置。
- 加密导出：AES-256-GCM + scrypt 密码派生，密码不落盘、不写入包。
- 写入前自动备份；软删除进 `.trash`；审计日志记录路径与备份位置。

## 5. Web 内容

- Markdown 使用 marked 渲染，DOMPurify 清洗（禁止脚本/事件属性/危险 URL）。
- Agent 的 `web_fetch`：仅 http/https；拒绝 localhost、回环、私有 IPv4/IPv6、`.local`、`.internal`；DNS 解析后再次校验；限制大小与超时。
- 外部链接通过系统浏览器打开，不在应用内加载任意网站。

## 6. 本地服务

- Express 关闭 `x-powered-by`；加 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、CSP（生产）。
- Body 限制 20MB；登录/初始化限速。
- SQL 全部参数化；无动态拼接 SQL 标识符。
- 审计日志 `audit_log` 记录登录、交易、导入导出、审批、设置、备份等。

## 7. 多用户

- 账户/持仓/委托/成交/快照/自选/画线/Agent 会话按 `user_id` 隔离。
- 研究/资讯/评价共享；Brain 单工作区共享。
- 管理员可创建/停用/重置用户；停用即递增 token_version。
- 越权访问返回 403/404，不泄露他人数据。

## 8. 备份与恢复

- 手动与每日自动备份：SQLite `VACUUM INTO` 一致性快照 + Brain 完整副本；保留策略可配。
- 数据库恢复：重启时在打开数据库前替换，当前库先保存到 `backups/pre-restore/`。
- Brain 恢复：独立回滚，回滚前再备份当前 Brain。

## 9. 已知限制

- 当前安装包未做 Apple Developer 签名与公证；首次打开需要用户手动允许。发布到第三方前应配置签名/公证。
- 未实现附件上传；若后续接入，需要单独的文件类型/大小/防病毒策略。
- 局域网/多客户端模式未启用；不要将本地端口暴露到公网。
- 数据库恢复只恢复 SQLite，不自动恢复 Brain；两者请分别恢复。

## 10. 报告安全问题

本产品为本地单机应用。若发现路径穿越、XSS、越权、密钥泄露等问题，请提供复现步骤、版本与数据目录状态；不要在公开渠道附带个人投资数据或真实 API Key。
