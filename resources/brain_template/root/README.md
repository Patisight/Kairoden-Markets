# 根部层（Root）· 只读

本目录是Kairoden Markets记忆网络的开发端/服务器控制层。

- 普通 Agent 与用户调教 **不能修改** 这里的任何文件。
- 应用启动时会校验安装包内的根部层；发现差异会备份旧根部并用安装包版本恢复。
- 根部层只定义：基本准则、Agent 权限、架构、记忆治理、核心权威表。
- 用户层的记忆、研究、交易、日记在其余目录，由 Agent 在根部规则内管理。

入口：

- [[root/00-constitution]] — 记忆宪法
- [[root/10-memory-governance]] — 记忆治理协议
- [[root/20-authority-map]] — 核心权威表
- [[root/30-agent-permissions]] — Agent 权限与边界
- [[root/40-architecture]] — 记忆与 Agent 架构
- [[root/50-work-contract]] — 心跳工作契约（三档心跳 / intel 分级 / 深工验收）
- [[root/60-diary-standard]] — 日记标准（8 节骨架 / 日内迭代 / 审批与交易记录）
- [[root/70-research-anchor]] — 个股深研交付锚（唯一给人读的交付 / 6500 字 / 2 表 / 3 条为什么不买）
- [[root/80-platform-manual]] — 平台操作手册（研究/资讯/日记/交易/自选/搜索/浏览器）

版本：见 `VERSION`。
