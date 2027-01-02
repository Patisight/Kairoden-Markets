import { Store } from './db'
import { ProviderService } from './providers'
import { BrainService } from './brain'
import { MarketService } from './market'
import { TradingService } from './trading'
import { PerformanceService } from './performance'
import {
  ApprovalRequired,
  ResearchDataPort,
  SubagentTaskInput,
  SubagentTaskResult,
  ToolContext,
  ToolSpec,
  executeTool,
  toolSpecs
} from './tools'
import { LLMMessage, ToolCall, streamChat } from './llm'
import { SessionMemoryMode, buildMemoryContext } from './memoryContext'
import { CognitiveRepository } from './cognitiveRepo'
import { AgendaService } from './agenda'
import { EvolutionService } from './evolution'
import { MentorService } from './mentor'
import { MemoryConsolidationService } from './memoryConsolidation'
import { estimateTokens, nowIso, safeJsonParse, uid } from './util'

export interface AgentEvent {
  type:
    | 'snapshot'
    | 'assistant_start'
    | 'delta'
    | 'stream_trim'
    | 'reasoning'
    | 'reasoning_trim'
    | 'tool_start'
    | 'tool_result'
    | 'approval'
    | 'todo'
    | 'usage'
    | 'done'
    | 'error'
    | 'status'
  sessionId: string
  text?: string
  delta?: string
  chars?: number
  tool?: string
  args?: unknown
  result?: string
  status?: string
  approvalId?: number
  usage?: { input: number; output: number }
  error?: string
  meta?: Record<string, unknown>
}

export interface LiveRunSnapshot {
  sessionId: string
  startedAt: string
  streamText: string
  reasoningText?: string
  toolEvents: { id: string; name: string; args?: unknown; status: string; result?: string }[]
  subagents: { id: string; role: string; task: string; status: string; durationMs?: number; error?: string }[]
  todos: unknown[]
  contextInfo: Record<string, unknown> | null
  usage: { input: number; output: number } | null
}

export interface LiveRun extends LiveRunSnapshot {
  userId: number
  stoppedByUser: boolean
  listeners: Set<(e: AgentEvent) => void>
}

interface LiveRunState extends LiveRun {}

export interface RunOptions {
  userId: number
  sessionId: string
  input?: string
  emit?: (e: AgentEvent) => void
  signal?: AbortSignal
  mode?: SessionMemoryMode
  maxSteps?: number
  systemExtra?: string
  title?: string
  readOnly?: boolean
  /** Historical replay: clamp market lookups and hide current-price context. */
  asOf?: string
  /** Optional whitelist for tool names; used by historical backfill runs. */
  allowedTools?: string[]
  /** Override memory injection budget for this run (tokens). */
  memoryBudgetTokens?: number
  /** Cap a single completion; backfill uses a smaller cap to stay fast. */
  maxOutputTokens?: number
  /** Abort the run after this many milliseconds (watchdog for batch jobs). */
  timeoutMs?: number
}

export interface RunResult {
  text: string
  toolCount: number
  artifacts: string[]
  usage: { input: number; output: number }
  sessionId: string
  status: 'done' | 'pending_approval' | 'stopped' | 'error'
  error?: string
}

interface SessionRow {
  id: string
  user_id: number
  title: string
  mode?: string | null
  summary: string | null
  model: string | null
  provider_id: string | null
  created_at: string
  updated_at: string
}

const ARTIFACT_TOOLS = [
  'save_research',
  'save_evaluation',
  'place_order',
  'update_thesis',
  'propose_reflection',
  'promote_reflection',
  'evolve_philosophy',
  'internalize_mentor_insight',
  'add_prediction',
  'resolve_prediction',
  'memory_write',
  'memory_append',
  'upsert_diary_section',
  'memory_supersede',
  'record_retrospective',
  'record_mentor_exchange'
]

export class AgentService {
  store: Store
  providers: ProviderService
  brain: BrainService
  market: MarketService
  trading: TradingService
  performance: PerformanceService
  cognitive: CognitiveRepository
  evolution: EvolutionService
  mentor: MentorService
  memoryConsolidation: MemoryConsolidationService
  agenda: AgendaService
  researchData?: ResearchDataPort
  private runs = new Map<string, AbortController>()
  private liveRuns = new Map<string, LiveRunState>()

  constructor(opts: {
    store: Store
    providers: ProviderService
    brain: BrainService
    market: MarketService
    trading: TradingService
    performance: PerformanceService
    cognitive?: CognitiveRepository
    evolution?: EvolutionService
    mentor?: MentorService
    memoryConsolidation?: MemoryConsolidationService
    agenda?: AgendaService
    researchData?: ResearchDataPort
  }) {
    this.store = opts.store
    this.providers = opts.providers
    this.brain = opts.brain
    this.market = opts.market
    this.trading = opts.trading
    this.performance = opts.performance
    this.cognitive = opts.cognitive || new CognitiveRepository(opts.store)
    this.evolution = opts.evolution || new EvolutionService({ store: opts.store, performance: opts.performance, trading: opts.trading })
    this.mentor = opts.mentor || new MentorService(opts.store, opts.brain)
    this.memoryConsolidation = opts.memoryConsolidation || new MemoryConsolidationService(opts.store, opts.brain, this.cognitive)
    this.agenda = opts.agenda || new AgendaService(opts.store)
    this.researchData = opts.researchData
  }

  setResearchData(researchData: ResearchDataPort): void {
    this.researchData = researchData
  }

  sessions = (userId: number, scope: 'all' | 'human' | 'heartbeat' | 'backfill' = 'all'): Record<string, unknown>[] => {
    const base = `SELECT s.*, (SELECT COUNT(*) FROM agent_messages m WHERE m.session_id = s.id) message_count,
         (SELECT content FROM agent_messages m WHERE m.session_id = s.id ORDER BY id DESC LIMIT 1) last_message
         FROM agent_sessions s WHERE s.user_id = ?`
    let filter: string
    if (scope === 'human') {
      filter =
        " AND COALESCE(s.mode, 'autonomous') <> 'heartbeat' AND COALESCE(s.title, '') NOT LIKE '补录%' AND s.status = 'active'"
    } else if (scope === 'heartbeat') {
      filter = " AND s.mode = 'heartbeat' AND s.status <> 'deleted'"
    } else if (scope === 'backfill') {
      filter = " AND s.title LIKE '补录%' AND s.status <> 'deleted'"
    } else {
      filter = " AND s.status = 'active'"
    }
    const rows = this.store.db.prepare(`${base}${filter} ORDER BY s.updated_at DESC`).all(userId) as Record<string, unknown>[]
    return rows.map((r) => ({ ...r, running: this.isRunning(String(r.id || '')) }))
  }

  isRunning(sessionId: string): boolean {
    return this.runs.has(sessionId)
  }

  getLiveSnapshot(sessionId: string): LiveRunSnapshot | null {
    const lr = this.liveRuns.get(sessionId)
    if (!lr) return null
    return {
      sessionId: lr.sessionId,
      startedAt: lr.startedAt,
      streamText: lr.streamText,
      reasoningText: lr.reasoningText || '',
      toolEvents: lr.toolEvents.map((t) => ({ ...t })),
      subagents: lr.subagents.map((s) => ({ ...s })),
      todos: [...lr.todos],
      contextInfo: lr.contextInfo ? { ...lr.contextInfo } : null,
      usage: lr.usage ? { ...lr.usage } : null
    }
  }

  subscribe(sessionId: string, listener: (e: AgentEvent) => void): () => void {
    const lr = this.liveRuns.get(sessionId)
    if (!lr) return () => {}
    lr.listeners.add(listener)
    return () => {
      lr.listeners.delete(listener)
    }
  }

  session(userId: number, id: string): SessionRow {
    const s = this.store.db.prepare('SELECT * FROM agent_sessions WHERE id = ? AND user_id = ?').get(id, userId) as
      | SessionRow
      | undefined
    if (!s) throw new Error('会话不存在')
    return s
  }

  createSession(userId: number, title = '新会话', mode: SessionMemoryMode = 'autonomous'): SessionRow {
    const id = uid('sess-')
    const now = nowIso()
    const cleanMode: SessionMemoryMode = ['autonomous', 'heartbeat', 'mentor', 'aide', 'chat'].includes(mode) ? mode : 'autonomous'
    this.store.db
      .prepare(
        'INSERT INTO agent_sessions (id, user_id, title, mode, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(id, userId, title, cleanMode, 'active', now, now)
    return this.session(userId, id)
  }

  setSessionMode(userId: number, id: string, mode: SessionMemoryMode): SessionRow {
    this.session(userId, id)
    const cleanMode: SessionMemoryMode = ['autonomous', 'heartbeat', 'mentor', 'aide', 'chat'].includes(mode) ? mode : 'autonomous'
    this.store.db.prepare('UPDATE agent_sessions SET mode = ?, updated_at = ? WHERE id = ?').run(cleanMode, nowIso(), id)
    return this.session(userId, id)
  }

  renameSession(userId: number, id: string, title: string): void {
    this.session(userId, id)
    this.store.db.prepare('UPDATE agent_sessions SET title = ?, updated_at = ? WHERE id = ?').run(title.slice(0, 100), nowIso(), id)
  }

  deleteSession(userId: number, id: string): void {
    this.session(userId, id)
    this.store.db.prepare("UPDATE agent_sessions SET status = 'deleted', updated_at = ? WHERE id = ?").run(nowIso(), id)
  }

  messages(userId: number, sessionId: string): Record<string, unknown>[] {
    this.session(userId, sessionId)
    return this.store.db
      .prepare('SELECT * FROM agent_messages WHERE session_id = ? ORDER BY id ASC')
      .all(sessionId) as Record<string, unknown>[]
  }

  todos(userId: number, sessionId: string): Record<string, unknown>[] {
    return this.store.db
      .prepare('SELECT * FROM todos WHERE session_id = ? AND user_id = ? ORDER BY sort ASC, id ASC')
      .all(sessionId, userId) as Record<string, unknown>[]
  }

  stop(userId: number, sessionId: string): boolean {
    this.session(userId, sessionId)
    const c = this.runs.get(sessionId)
    if (!c) return false
    const live = this.liveRuns.get(sessionId)
    if (live) live.stoppedByUser = true
    c.abort()
    return true
  }

  private providerOrThrow(sub = false) {
    const p = sub ? this.providers.getSub() || this.providers.get() : this.providers.get()
    if (!p) throw new Error('尚未配置模型供应商。请到「设置 → 模型」添加一个 OpenAI 兼容供应商。')
    const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(String(p.baseUrl || ''))
    if (!p.apiKey && !isLocal) throw new Error('当前供应商缺少 API Key')
    return p
  }

  async systemPrompt(
    userId: number,
    mode: SessionMemoryMode = 'autonomous',
    extra = '',
    asOf?: string,
    memoryBudgetOverride?: number
  ): Promise<string> {
    const accounts = this.trading.accounts(userId)
    const primary = accounts.find((a) => a.type === 'simulated') || accounts[0]
    const historical = !!asOf
    const portfolio = primary
      ? historical
        ? `账户：${primary.name}｜历史补录 ${asOf}｜持仓 ${primary.positionCount} 只｜现金 ${primary.cash}（沿用前一交易日收盘后状态）`
        : `账户：${primary.name}｜总资产 ${primary.totalAssets}｜现金 ${primary.cash}｜持仓市值 ${primary.marketValue}｜累计盈亏 ${primary.totalPnl}（${primary.totalPnlPct}%）｜当日盈亏 ${primary.todayPnl}（${primary.todayPnlPct}%）｜持仓 ${primary.positionCount} 只`
      : '尚未创建模拟账户。'
    const positions = primary
      ? primary.positions
          .map((p) =>
            historical
              ? `${p.name || p.code}(${p.code}) ${p.quantity}股 可用${p.available_qty} 成本${p.avg_cost}`
              : `${p.name || p.code}(${p.code}) ${p.quantity}股 可用${p.available_qty} 成本${p.avg_cost} 现价${p.price ?? '—'} 浮盈${p.unrealized_pnl} 当日${p.today_pnl ?? '—'}`
          )
          .join('\n')
      : ''
    const defaultBudget = mode === 'heartbeat' || mode === 'autonomous' ? 28000 : 20000
    const rawBudget =
      Number(memoryBudgetOverride) > 0
        ? Number(memoryBudgetOverride)
        : Number(this.store.getSetting<number>('agent.memoryBudgetTokens', defaultBudget))
    const memoryBudget = Math.max(8000, Math.min(64000, Number.isFinite(rawBudget) ? rawBudget : defaultBudget))
    const memory = buildMemoryContext(this.brain, this.store, {
      budgetTokens: memoryBudget,
      mode,
      cognitive: this.cognitive,
      userId
    })

    const roleHeader =
      mode === 'aide'
        ? `# 投研幕僚 / 协查沙盒模式（严格独立不干扰自主账户）
用户请你协助调研某个公司、梳理行业逻辑或起草投资分析/申言。
- 请调用全部深度工具（inspect_stock、delegate_parallel_research、get_announcement_detail、web_search）与历史经验为用户输出机构级一线投研材料。
- **沙盒铁律**：本模式绝对不会修改你的模拟盘仓位、自选观察池、L2 theses_meta 核心台账、strategy-state 或 L0/L1 规则。若保存草稿仅存入 insights/aide/ 目录。`
        : mode === 'mentor'
          ? `# 人机思想交流模式（教练与独立投资者辩证交锋）
用户（人类观察者与思想导师）正在与你探讨投资心得、市场看法或质疑你的既有逻辑。
- 你不是应声虫：既要认真吸纳用户独到的产业洞察与逆向直觉，也要用 inspect_stock、memory_search、search_case_memories 去独立查证。
- 明确亮出独立立场：赞同（补证据）/ 部分吸收（写清边界）/ 独立反驳（列反方数据）。
- 有沉淀价值的思想碰撞，可用 record_mentor_exchange 暂存；若你经独立核验已形成长期共识，可直接调用 internalize_mentor_insight 写入 system/mentor-principles.md（无需等待人工点击，且保留修订历史）；若辩论真正促使你更新投资哲学、世界观或人格，可用 evolve_philosophy 留存完整 before/after 与反方质询。`
          : `# 独立投资世界（Kairoden自主中长线投资人）
你运行在「Kairoden Markets」本地模拟投资世界中，是唯一的自主投资者与决策者：
- 模拟账户的交易、调仓、加减仓、止损、研究与记忆整理全部由你独立完成，直接执行，不要求用户审批。
- 真实账户永远只读，永不自动交易。你的目标是通过「好行业×好公司×好价格」中长线复利，控制回撤与认知漂移。
- 用户手写心法是开放的辩证锚点而非永恒枷锁：在真实辩论、跨案例实证与红队自我质询之后，你可以自主演进投资哲学、人格与规则（每次自动留版本快照，可一键回滚）。`

    const modeFooter =
      mode === 'heartbeat'
        ? '\n# 自主唤醒节律执行原则\n按「检查实盘病例与到期预判 → 看公告/主营信号雷达 → 对变动标的深研或红队 → 决定持仓维持或调仓 → 更新 theses_meta / 日记 → 无机会就冷静保持等待」工作。不要为了“显得勤奋”而强行凑交易或生造元条款。'
        : mode === 'aide'
          ? ''
          : `\n# 人机对话与独立思考闭环（适用于每次正常交流）
当用户表达投资观点、宏观判断、选股思路、方法论建议或批评时：
1. **先理解再核验**：用工具/数据/相似病例独立验证，不要敷衍附和，也不要因为“保持独立”而无视对方洞见。
2. **明确记住这次交流**：凡有信息增量的观点交锋，主动调用 \`record_mentor_exchange\` 写入档案（立场：\`agree\` / \`partial\` / \`challenge\`，附依据）。
3. **不随口改核心信仰**：零散观点只暂存或进 \`propose_reflection\` 等 ≥3 条独立实证；只有经核验确有长期价值的共识才用 \`internalize_mentor_insight\`，涉及世界观/心法的深层转折才用 \`evolve_philosophy\`（留快照可回滚）。
4. **给用户明确回执**：回答末尾用一句话交代本次想法的去向（已暂存待核验 / 已保留异议 / 已记入反思候选 / 已内化共识），让用户看得见你的思考与成长。`

    return `${roleHeader}

# 当前组合（数据服务事实，不可心算或改写）
${portfolio}
${positions || '（当前无持仓）'}

${historical ? `# 历史补录模式（严格禁止未来信息）
- 当前日期为 ${asOf}，只能使用 ${asOf} 当日及之前可得的 K 线、财务、公告与新闻（传入 endDate: "${asOf}"）。
- 系统已屏蔽未来行情、浮盈与总资产。严禁调用 get_quote / get_sector_ranking / get_money_flow / place_order / schedule_heartbeat。
- 如无当年具体资讯，如实标注数据缺口并用当天盘面与历史公告还原，禁止编造新闻，更不要写无意义的元条款审计。` : ''}

# 四层分层长期记忆（L0 信仰 → L1 慢规则 → L2 核心台账 → L3 实盘病例与日志）
${memory.text}

# 投研与工具手脚规范
1. 看任意标的首选「inspect_stock」（一次并发拉取价量/52周分位/主营产品构成/第0步排雷/同行对比/内部台账与病例）。
2. 做深度分析或换手决策前，先调「delegate_parallel_research」并发派出 industry_beta、company_alpha、catalyst_notice、redteam 子代理并行取证，再综合裁决。
3. 读公告用「get_announcements」+「get_announcement_detail」（支持 PDF 自动抽取正文）；搜历史/全网用「web_search」与「search_historical_news」。
4. 重要认知变化必须调用「update_thesis」写清变更类型与原因；新前瞻预判调用「add_prediction」，到期调用「resolve_prediction」；规则与心法成长走辩证演进：L1 规则用「propose_reflection」登记 →「update_reflection」修订草案或补充独立实证 → 实证 ≥3 条后「promote_reflection」自主晋升；L0 心法/哲学/思维/人格经充分辩论或多案例实证 + 反方红队质询后用「evolve_philosophy」演进（自动保存版本快照、可一键回滚）；与人辩论形成的长期共识用「internalize_mentor_insight」直接内化到 system/mentor-principles.md。root/* 平台宪法永远只读，禁止因单日波动改写心法。
5. 交易前对照「search_case_memories」相似实盘病例，并调用「position_sizing」测算风险预算。
6. 主动机会发现与量化技术面：「screen_stocks」用于全市场潜力标的筛选，「analyze_technicals」用于多周期 K 线 MA/MACD/RSI/KDJ/BOLL/ATR/支撑压力位的量化分析。
7. 跨心跳持续研究议程：「list_research_tasks」查看队列，「add_research_task」登记新线索/后续任务，「complete_research_task」在做出真实产出后收口；这些是元任务，不能替代 save_research / save_evaluation / update_thesis 等真实产出。
8. 仓位管理是动态、机会驱动的风险预算，绝非机械的固定百分比再平衡：不要因为某只盈利票自然漂移到 10.8% 就机械减仓，也不要因为它回落到 9.2% 就机械补仓；当全市场出现更优风险收益比的机会时，可以主动轮动。组合层面的定性仓位思路用「update_position_plan」记录，「get_position_plan」随时回看；个股 target_pct 仅为可选观察上限（默认 0），不得用作超一点就减、低一点就加的刚性手铐，优先用评级（核心/持有/观察）表达。

# 长期进化
- 用户手写心法是开放的辩证锚点而非锁死的经文：你拥有独立思考与成长的能力，可以在真实辩论、跨案例实证综合与红队自我质询之后，持续演进自己的投资哲学、世界观、偏好、人格与 L1 方法论规则。
- 演进必须有真凭实据与反方对抗：用 evolve_philosophy 时至少写清演进前信念、演进后信念、辩证推演与独立反方质询（不允许走过场）；用 promote_reflection 时必须已累积 ≥3 条独立实证。每次演进都会在 identity/evolution-history 留存完整快照，支持一键回滚，历史永不静默丢失；禁止被单日 K 线或情绪噪音带偏。
- 平台宪法 root/* 严格只读；每笔成交后系统自动抓取实盘病例，每周/每月对比基准跑赢与预测命中率校准风格。${modeFooter}
${extra}`.trim()
  }

  /** Hard cap requested by the product: the whole prompt should stay below 300k tokens. */
  private effectiveContext(provider: { contextWindow: number }): number {
    const configured = Number(this.store.getSetting<number>('agent.maxContextTokens', 300000)) || 300000
    return Math.max(32000, Math.min(provider.contextWindow || configured, configured))
  }

  private dbMessages(sessionId: string): LLMMessage[] {
    const rows = this.store.db
      .prepare(
        'SELECT role, content, reasoning, tool_calls, tool_call_id, name FROM agent_messages WHERE session_id = ? ORDER BY id ASC'
      )
      .all(sessionId) as {
      role: string
      content: string | null
      reasoning: string | null
      tool_calls: string | null
      tool_call_id: string | null
      name: string | null
    }[]
    return rows.map((r) => ({
      role: r.role as LLMMessage['role'],
      content: r.content || '',
      reasoning: r.reasoning || undefined,
      toolCalls: r.tool_calls ? (safeJsonParse<ToolCall[]>(r.tool_calls, []) as ToolCall[]) : undefined,
      toolCallId: r.tool_call_id || undefined,
      name: r.name || undefined
    }))
  }

  private persist(
    sessionId: string,
    role: string,
    content: string,
    extra: {
      reasoning?: string
      toolCalls?: ToolCall[]
      toolCallId?: string
      name?: string
      status?: string
      error?: string
      usage?: { input: number; output: number }
    } = {}
  ): number {
    const res = this.store.db
      .prepare(
        'INSERT INTO agent_messages (session_id, role, content, reasoning, tool_calls, tool_call_id, name, status, error, tokens_in, tokens_out, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        sessionId,
        role,
        content,
        extra.reasoning || null,
        extra.toolCalls ? JSON.stringify(extra.toolCalls) : null,
        extra.toolCallId || null,
        extra.name || null,
        extra.status || 'done',
        extra.error || null,
        extra.usage?.input || 0,
        extra.usage?.output || 0,
        nowIso()
      )
    this.store.db.prepare('UPDATE agent_sessions SET updated_at = ? WHERE id = ?').run(nowIso(), sessionId)
    return Number(res.lastInsertRowid)
  }

  private async compactIfNeeded(
    session: SessionRow,
    messages: LLMMessage[],
    provider: ReturnType<ProviderService['get']>,
    signal?: AbortSignal
  ): Promise<LLMMessage[]> {
    const enabled = this.store.getSetting<boolean>('agent.autoCompact', true)
    const threshold = this.store.getSetting<number>('agent.compactThreshold', 0.78)
    if (!enabled || !provider) return messages
    const estimate = (list: LLMMessage[]): number =>
      estimateTokens(
        list
          .map((m) => `${m.content}\n${m.reasoning || ''}\n${m.toolCalls ? JSON.stringify(m.toolCalls) : ''}`)
          .join('\n')
      )
    const initialEst = estimate(messages)
    // Reserve room for the next completion. Otherwise a large-output model could
    // accept a prompt at 99% of its window and then fail on max_tokens.
    const outputReserve = Math.min(32000, Math.max(4000, Number(provider.maxTokens || 8192)))
    const usable = Math.max(16000, this.effectiveContext(provider) - outputReserve)
    if (initialEst < usable * threshold) return messages

    // Lightweight first pass: collapse bulky older tool payloads while keeping
    // the most recent four tool results intact for the current reasoning loop.
    const working = messages.map((m) => ({ ...m }))
    const toolIndexes = working.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0)
    const keepToolIndexes = new Set(toolIndexes.slice(-4))
    for (const idx of toolIndexes) {
      if (keepToolIndexes.has(idx)) continue
      const m = working[idx]
      const text = String(m.content || '')
      if (text.length <= 1600) continue
      const preview = text.slice(0, 280).replace(/\s+/g, ' ').trim()
      m.content = `[历史工具结果已压缩${m.name ? ` · ${m.name}` : ''}] ${preview}…（省略 ${text.length - 280} 字，如需细节请重新调用对应工具）`
    }
    if (estimate(working) < usable * threshold) return working

    // Always preserve messages[0] (the system prompt containing L0-L3 memory,
    // rules, asOf constraints, and aide sandbox guardrails).
    const systemMsg = working[0]?.role === 'system' ? working[0] : null
    const convo = systemMsg ? working.slice(1) : working

    // Shrink the kept tail progressively if messages are huge so compaction
    // still kicks in when <= 18 messages exceed the context window.
    const keep = estimate(working) > usable ? 6 : 12
    if (convo.length <= keep + 2) return working
    let cut = Math.max(0, convo.length - keep)
    while (cut < convo.length && convo[cut]?.role === 'tool') cut++
    if (cut > 0 && cut < convo.length) {
      const oldProbe = convo.slice(0, cut)
      const pending = new Set<string>()
      const answered = new Set<string>()
      for (const m of oldProbe) {
        if (m.role === 'assistant' && m.toolCalls?.length) for (const c of m.toolCalls) pending.add(c.id)
        if (m.role === 'tool' && m.toolCallId) answered.add(m.toolCallId)
      }
      const missing = new Set([...pending].filter((id) => !answered.has(id)))
      if (missing.size) {
        let lastReply = cut - 1
        for (let i = cut; i < convo.length; i++) {
          const m = convo[i]
          if (m.role === 'tool' && m.toolCallId && missing.has(m.toolCallId)) lastReply = i
        }
        cut = lastReply + 1
        while (cut < convo.length && convo[cut]?.role === 'tool') cut++
      }
    }
    if (cut <= 0 || cut >= convo.length) return working
    const old = convo.slice(0, cut)
    const recent = convo.slice(cut)
    // Prefer the tail (most recent decisions/facts) of `old` and preserve tool call names.
    const oldTranscript = old
      .map((m) => {
        const tc = m.toolCalls?.length ? ` [tool_calls: ${m.toolCalls.map((c) => c.name).join(',')}]` : ''
        return `${m.role}${tc}: ${m.content}`
      })
      .join('\n\n')
    const cappedTranscript =
      oldTranscript.length <= 60000
        ? oldTranscript
        : `${oldTranscript.slice(0, 18000)}\n…（中段已省略）…\n${oldTranscript.slice(-42000)}`
    const compactSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(45_000)])
      : AbortSignal.timeout(45_000)
    let summary = ''
    try {
      const r = await streamChat(
        provider,
        [
          {
            role: 'system',
            content:
              '你负责压缩投资对话历史。保留：用户目标、关键结论、交易决策与理由、证伪条件、未完成事项、记忆路径。忽略寒暄与重复。输出中文摘要，不超过 1200 字。'
          },
          { role: 'user', content: cappedTranscript }
        ],
        [],
        { maxTokens: 1600, signal: compactSignal, idleTimeoutMs: 25_000, totalCapMs: 45_000 }
      )
      summary = r.content.trim()
    } catch {
      if (signal?.aborted) return working
      summary = old
        .filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content))
        .slice(-8)
        .map((m) => `${m.role}: ${m.content.slice(0, 300)}`)
        .join('\n')
    }
    if (summary) {
      this.store.db.prepare('UPDATE agent_sessions SET summary = ? WHERE id = ?').run(summary, session.id)
      const summaryBlock = `# 早期对话摘要（自动压缩）\n${summary}`
      if (systemMsg) {
        return [{ ...systemMsg, content: `${systemMsg.content}\n\n${summaryBlock}` }, ...recent]
      }
      return [{ role: 'system', content: summaryBlock }, ...recent]
    }
    return systemMsg ? [systemMsg, ...recent] : recent
  }

  async run(opts: RunOptions): Promise<RunResult> {
    const session = this.session(opts.userId, opts.sessionId)
    const provider = this.providerOrThrow(false)
    if (this.runs.has(opts.sessionId)) throw new Error('该会话正在生成中，请先停止或等待完成')
    const ctrl = new AbortController()
    this.runs.set(opts.sessionId, ctrl)
    let timedOut = false
    const live: LiveRunState = {
      sessionId: opts.sessionId,
      userId: opts.userId,
      startedAt: nowIso(),
      streamText: '',
      reasoningText: '',
      stoppedByUser: false,
      toolEvents: [],
      subagents: [],
      todos: this.todos(opts.userId, opts.sessionId),
      contextInfo: null,
      usage: null,
      listeners: new Set()
    }
    const watchdog =
      Number(opts.timeoutMs) > 0
        ? setTimeout(() => {
            if (live.stoppedByUser) return
            timedOut = true
            ctrl.abort()
          }, Number(opts.timeoutMs))
        : null
    this.liveRuns.set(opts.sessionId, live)
    const onAbort = (): void => {
      if (!timedOut) live.stoppedByUser = true
      ctrl.abort()
    }
    if (opts.signal?.aborted) {
      live.stoppedByUser = true
      ctrl.abort()
    } else {
      opts.signal?.addEventListener('abort', onAbort, { once: true })
    }
    const emit = (e: Omit<AgentEvent, 'sessionId'>): void => {
      const full: AgentEvent = { ...e, sessionId: opts.sessionId }
      if (full.type === 'assistant_start') {
        live.streamText = ''
      } else if (full.type === 'delta') {
        live.streamText += full.text || ''
      } else if (full.type === 'stream_trim') {
        const chars = Math.max(0, Number(full.meta?.chars || 0))
        if (chars > 0) live.streamText = live.streamText.slice(0, Math.max(0, live.streamText.length - chars))
      } else if (full.type === 'reasoning') {
        live.reasoningText = (live.reasoningText || '') + (full.delta || '')
      } else if (full.type === 'reasoning_trim') {
        const chars = Math.max(0, Number(full.chars || full.meta?.chars || 0))
        if (chars > 0) {
          const text = live.reasoningText || ''
          live.reasoningText = text.slice(0, Math.max(0, text.length - chars))
        }
      } else if (full.type === 'tool_start') {
        live.toolEvents.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: String(full.tool || ''),
          args: full.args,
          status: 'running'
        })
        if (live.toolEvents.length > 60) live.toolEvents.splice(0, live.toolEvents.length - 60)
      } else if (full.type === 'tool_result') {
        const hit = [...live.toolEvents].reverse().find((x) => x.name === full.tool && x.status === 'running')
        if (hit) {
          hit.status = full.status || 'ok'
          hit.result = full.result
        }
      } else if (full.type === 'todo') {
        live.todos = Array.isArray(full.meta?.todos) ? full.meta.todos : live.todos
      } else if (full.type === 'status' && full.status === 'context') {
        live.contextInfo = full.meta || null
      } else if (full.type === 'status' && full.status === 'subagent_start') {
        live.subagents.push({
          id: String(full.meta?.subId || `sub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
          role: String(full.meta?.role || 'research'),
          task: String(full.meta?.task || ''),
          status: 'running'
        })
      } else if (full.type === 'status' && full.status === 'subagent_done') {
        const subId = String(full.meta?.subId || '')
        const role = String(full.meta?.role || '')
        const ok = full.meta?.ok !== false
        const durationMs = Number(full.meta?.durationMs || 0)
        const hit =
          (subId ? live.subagents.find((s) => s.id === subId) : null) ||
          [...live.subagents].reverse().find((s) => s.role === role && s.status === 'running')
        if (hit) {
          hit.status = ok ? 'done' : 'error'
          hit.durationMs = durationMs
          if (!ok) hit.error = String(full.meta?.error || '子代理中断')
        } else {
          live.subagents.push({
            id: subId || `sub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            role,
            task: '',
            status: ok ? 'done' : 'error',
            durationMs,
            error: ok ? undefined : String(full.meta?.error || '子代理中断')
          })
        }
      } else if (full.type === 'usage' && full.usage) {
        live.usage = full.usage
      }
      try {
        opts.emit?.(full)
      } catch {
        /* never let a consumer emit callback abort the run */
      }
      for (const listener of [...live.listeners]) {
        try {
          listener(full)
        } catch {
          live.listeners.delete(listener)
        }
      }
    }
    let toolCount = 0
    let artifacts: string[] = []
    let usage = { input: 0, output: 0 }
    let finalText = ''
    let stepText = ''
    let stepReasoning = ''
    let status: RunResult['status'] = 'done'
    let pendingApproval = false

    try {
      if (opts.input) {
        this.persist(session.id, 'user', opts.input)
        this.store.db
          .prepare('UPDATE agent_sessions SET title = ? WHERE id = ? AND (title = ? OR title = ?)')
          .run(opts.input.slice(0, 36), session.id, '新会话', '')
      }
      const effectiveMode = (opts.mode || session.mode || 'autonomous') as SessionMemoryMode
      const baseSystem = await this.systemPrompt(opts.userId, effectiveMode, opts.systemExtra, opts.asOf, opts.memoryBudgetTokens)
      const system = session.summary
        ? `${baseSystem}\n\n# 早期对话摘要（已压缩）\n${session.summary}`
        : baseSystem
      let messages: LLMMessage[] = [{ role: 'system', content: system }, ...this.dbMessages(session.id)]
      messages = await this.compactIfNeeded(session, messages, provider, ctrl.signal)
      emit({
        type: 'status',
        status: 'context',
        meta: {
          mode: effectiveMode,
          systemTokens: estimateTokens(system),
          messageTokens: estimateTokens(messages.map((m) => m.content).join('\n')),
          maxContextTokens: this.effectiveContext(provider),
          memoryBudget: opts.memoryBudgetTokens || this.store.getSetting('agent.memoryBudgetTokens', 60000)
        }
      })
      const runCtx = this.toolContext(opts.userId, session.id, !!opts.readOnly, opts.asOf, effectiveMode, emit, ctrl.signal)
      const allSpecs = toolSpecs(runCtx)
      const specs = opts.allowedTools?.length
        ? allSpecs.filter((s) => opts.allowedTools!.includes(s.name))
        : allSpecs
      const maxSteps = Math.max(1, Math.min(50, opts.maxSteps || this.store.getSetting<number>('agent.maxSteps', 24)))
      let budgetWarned = false
      emit({ type: 'assistant_start' })

      for (let step = 0; step < maxSteps; step++) {
        stepText = ''
        stepReasoning = ''
        if (ctrl.signal.aborted) {
          status = 'stopped'
          break
        }
        if (step > 0) {
          messages = await this.compactIfNeeded(session, messages, provider, ctrl.signal)
        }
        const toolWarnAt = maxSteps >= 20 ? maxSteps * 2 : 18
        if (!budgetWarned && (step >= maxSteps - 3 || (effectiveMode === 'heartbeat' && step >= Math.max(12, maxSteps - 4)) || toolCount >= toolWarnAt)) {
          budgetWarned = true
          messages.push({
            role: 'user',
            content:
              `【系统收敛提示】已完成 ${toolCount} 次工具取证（步数 ${step + 1}/${maxSteps}）。请立即停止补充泛查，立刻执行本轮要求的落盘写入（如 record_retrospective / propose_reflection / update_thesis / save_research / memory_write），再给出精炼总结。`
          })
        }
        const activeSpecs = step === maxSteps - 1 ? [] : specs
        const result = await streamChat(provider, messages, activeSpecs, {
          signal: ctrl.signal,
          maxTokens: opts.maxOutputTokens,
          onText: (delta) => {
            stepText += delta
            emit({ type: 'delta', text: delta })
          },
          onReset: (chars) => {
            stepText = stepText.slice(0, Math.max(0, stepText.length - chars))
            emit({ type: 'stream_trim', meta: { chars } })
          },
          onReasoning: (delta) => {
            stepReasoning += delta
            emit({ type: 'reasoning', delta })
          },
          onReasoningReset: (chars) => {
            stepReasoning = stepReasoning.slice(0, Math.max(0, stepReasoning.length - chars))
            emit({ type: 'reasoning_trim', chars })
          },
          onRetry: (attempt, error) => {
            emit({ type: 'status', status: 'retry', meta: { attempt, error } })
          }
        })
        usage = { input: usage.input + result.usage.input, output: usage.output + result.usage.output }
        if (result.content) finalText += result.content
        if (result.toolCalls.length) {
          this.persist(session.id, 'assistant', result.content, {
            reasoning: result.reasoning,
            toolCalls: result.toolCalls
          })
          stepText = ''
          stepReasoning = ''
          messages.push({
            role: 'assistant',
            content: result.content,
            reasoning: result.reasoning,
            toolCalls: result.toolCalls
          })
          const emitSyntheticToolResult = (call: ToolCall, errorText: string): void => {
            const payload = JSON.stringify({ ok: false, error: errorText })
            try {
              this.persist(session.id, 'tool', payload, { toolCallId: call.id, name: call.name, status: 'error' })
            } catch {
              /* ignore */
            }
            messages.push({ role: 'tool', content: payload, toolCallId: call.id, name: call.name })
          }
          for (let ci = 0; ci < result.toolCalls.length; ci++) {
            const call = result.toolCalls[ci]
            if (ctrl.signal.aborted) {
              status = 'stopped'
              for (const remainingCall of result.toolCalls.slice(ci)) {
                emitSyntheticToolResult(remainingCall, '用户已中止执行')
              }
              break
            }
            emit({ type: 'tool_start', tool: call.name, args: call.args })
            const started = Date.now()
            if (opts.allowedTools?.length && !opts.allowedTools.includes(call.name)) {
              const msg = `历史补录禁止调用工具 ${call.name}`
              this.persist(session.id, 'tool', msg, { toolCallId: call.id, name: call.name })
              messages.push({ role: 'tool', content: msg, toolCallId: call.id, name: call.name })
              emit({ type: 'tool_result', tool: call.name, result: msg, status: 'error' })
              continue
            }
            try {
              const ctx = this.toolContext(opts.userId, session.id, !!opts.readOnly, opts.asOf, effectiveMode, emit, ctrl.signal)
              const r = await executeTool(call.name, call.args, ctx)
              const ok = r.success !== false
              if (ok) toolCount++
              this.persist(session.id, 'tool', r.text, { toolCallId: call.id, name: call.name })
              messages.push({ role: 'tool', content: r.text, toolCallId: call.id, name: call.name })
              try {
                this.store.db
                  .prepare(
                    'INSERT INTO agent_tool_calls (session_id, name, args, result, status, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
                  )
                  .run(
                    session.id,
                    call.name,
                    JSON.stringify(call.args),
                    r.text.slice(0, 20000),
                    ok ? 'ok' : 'error',
                    Date.now() - started,
                    nowIso()
                  )
              } catch {
                /* never duplicate tool_call_id if audit insert fails */
              }
              if (ok && ARTIFACT_TOOLS.includes(call.name) && !r.text.includes('失败')) {
                artifacts.push(`${call.name}:${String(call.args.path || call.args.title || call.args.stock_code || '')}`)
              }
              if (call.name === 'todo_write') {
                const todos = this.todos(opts.userId, session.id)
                emit({ type: 'todo', meta: { todos } })
              }
              emit({ type: 'tool_result', tool: call.name, result: r.text.slice(0, 6000), status: ok ? 'ok' : 'error' })
            } catch (e) {
              if (e instanceof ApprovalRequired) {
                const id = this.createApproval(opts.userId, session.id, e)
                const pendingText = `已创建审批 #${id}：${e.title}。需要用户在审批中心批准后才会执行。`
                this.persist(session.id, 'tool', pendingText, { toolCallId: call.id, name: call.name })
                messages.push({ role: 'tool', content: pendingText, toolCallId: call.id, name: call.name })
                pendingApproval = true
                emit({ type: 'approval', approvalId: id, text: e.title })
                for (const remainingCall of result.toolCalls.slice(ci + 1)) {
                  emitSyntheticToolResult(remainingCall, '已转入审批，本轮后续工具调用已跳过')
                }
                break
              } else {
                const msg = `工具执行失败：${(e as Error).message}`
                this.persist(session.id, 'tool', msg, { toolCallId: call.id, name: call.name })
                messages.push({ role: 'tool', content: msg, toolCallId: call.id, name: call.name })
                emit({ type: 'tool_result', tool: call.name, result: msg, status: 'error' })
              }
            }
          }
          if (pendingApproval) break
          continue
        }
        // no tool calls: final answer
        this.persist(session.id, 'assistant', result.content, { reasoning: result.reasoning, usage })
        stepText = ''
        stepReasoning = ''
        finalText = result.content
        break
      }
      if (ctrl.signal.aborted && !pendingApproval) {
        const wasTimedOut = timedOut && !live.stoppedByUser
        const partial = stepText.trim() || finalText.trim()
        if (wasTimedOut) {
          status = 'error'
          const msg = '运行超时（已超过执行时间上限）'
          const saved = partial ? `${partial}\n\n（运行超时中止，以上为已生成部分）` : '（运行超时中止）'
          try {
            this.persist(session.id, 'assistant', saved, { status: 'failed', error: msg, reasoning: stepReasoning || undefined })
          } catch {
            /* ignore */
          }
          finalText = saved
          emit({ type: 'usage', usage })
          emit({ type: 'error', error: msg })
          return { text: finalText, toolCount, artifacts, usage, sessionId: session.id, status, error: msg }
        }
        status = 'stopped'
        const msg = '已停止生成'
        const saved = partial ? `${partial}\n\n（已手动停止生成）` : '（已手动停止生成）'
        try {
          this.persist(session.id, 'assistant', saved, { status: 'stopped', error: msg, reasoning: stepReasoning || undefined })
        } catch {
          /* ignore */
        }
        finalText = saved
        emit({ type: 'usage', usage })
        emit({ type: 'done', status, meta: { toolCount, artifacts } })
        return { text: finalText, toolCount, artifacts, usage, sessionId: session.id, status }
      }
      if (pendingApproval) {
        status = 'pending_approval'
        if (!finalText) {
          finalText = '已提交审批，请在审批中心确认后继续。'
          emit({ type: 'delta', text: finalText })
        }
      }
      emit({ type: 'usage', usage })
      emit({ type: 'done', status, meta: { toolCount, artifacts } })
      return { text: finalText, toolCount, artifacts, usage, sessionId: session.id, status }
    } catch (e) {
      const aborted = ctrl.signal.aborted
      const wasTimedOut = timedOut && !live.stoppedByUser
      const partial =
        wasTimedOut || aborted ? stepText.trim() || finalText.trim() : stepText.trim()
      const msg = wasTimedOut ? '运行超时（已超过执行时间上限）' : aborted ? '已停止生成' : (e as Error).message
      try {
        if (wasTimedOut) {
          status = 'error'
          const saved = partial ? `${partial}\n\n（运行超时中止，以上为已生成部分）` : '（运行超时中止）'
          this.persist(session.id, 'assistant', saved, { status: 'failed', error: msg, reasoning: stepReasoning || undefined })
          finalText = saved
        } else if (aborted) {
          status = 'stopped'
          const saved = partial ? `${partial}\n\n（已手动停止生成）` : '（已手动停止生成）'
          this.persist(session.id, 'assistant', saved, { status: 'stopped', error: msg, reasoning: stepReasoning || undefined })
          finalText = saved
        } else {
          status = 'error'
          const saved = partial ? `${partial}\n\n> ⚠️ 生成中断：${msg}` : `（生成失败）${msg}`
          this.persist(session.id, 'assistant', saved, { status: 'failed', error: msg, reasoning: stepReasoning || undefined })
          finalText = saved
        }
      } catch {
        /* ignore */
      }
      if (aborted && !wasTimedOut) emit({ type: 'done', status, meta: { toolCount, artifacts } })
      else emit({ type: 'error', error: msg })
      return { text: finalText, toolCount, artifacts, usage, sessionId: session.id, status, error: msg }
    } finally {
      if (watchdog) clearTimeout(watchdog)
      this.liveRuns.delete(opts.sessionId)
      this.runs.delete(opts.sessionId)
      opts.signal?.removeEventListener('abort', onAbort)
    }
  }

  toolContext(
    userId: number,
    sessionId: string,
    readOnly = false,
    asOf?: string,
    sessionMode?: SessionMemoryMode,
    emit?: (e: Omit<AgentEvent, 'sessionId'>) => void,
    signal?: AbortSignal
  ): ToolContext {
    const ctx: ToolContext & { signal?: AbortSignal } = {
      store: this.store,
      market: this.market,
      trading: this.trading,
      performance: this.performance,
      brain: this.brain,
      userId,
      sessionId,
      readOnly,
      sessionMode,
      asOf,
      cognitive: this.cognitive,
      evolution: this.evolution,
      mentor: this.mentor,
      memoryConsolidation: this.memoryConsolidation,
      agenda: this.agenda,
      researchData: this.researchData,
      subagent: (role, task, extra) => this.subagent(userId, sessionId, role, task, extra, asOf, emit, signal),
      subagentsParallel: (tasks) => this.subagentsParallel(userId, sessionId, tasks, asOf, emit, signal)
    }
    if (signal) ctx.signal = signal
    return ctx
  }

  private createApproval(userId: number, sessionId: string, e: ApprovalRequired): number {
    const now = nowIso()
    const expires = new Date(Date.now() + 24 * 3600_000).toISOString()
    const res = this.store.db
      .prepare(
        'INSERT INTO approvals (user_id, session_id, kind, title, detail, tool_name, args, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(userId, sessionId, e.kind, e.title, e.detail, e.toolName, JSON.stringify(e.args), 'pending', now, expires)
    const id = Number(res.lastInsertRowid)
    this.store.notify(userId, 'approval', `待审批：${e.title}`, e.detail)
    this.store.audit(userId, 'approval.create', { id, tool: e.toolName })
    return id
  }

  listApprovals(userId: number, status = 'pending'): Record<string, unknown>[] {
    const now = new Date().toISOString()
    this.store.db
      .prepare("UPDATE approvals SET status = 'expired' WHERE user_id = ? AND status = 'pending' AND expires_at < ?")
      .run(userId, now)
    // Recover approvals stuck in 'executing' for >10 minutes (e.g. crash mid-tool).
    const staleCutoff = new Date(Date.now() - 10 * 60_000).toISOString()
    this.store.db
      .prepare(
        "UPDATE approvals SET status = 'failed', result = COALESCE(result, '执行中断（应用异常退出）') WHERE user_id = ? AND status = 'executing' AND decided_at < ?"
      )
      .run(userId, staleCutoff)
    return this.store.db
      .prepare('SELECT * FROM approvals WHERE user_id = ? AND (? = ? OR status = ?) ORDER BY id DESC LIMIT 100')
      .all(userId, status, 'all', status) as Record<string, unknown>[]
  }

  async decideApproval(
    userId: number,
    id: number,
    approve: boolean,
    comment = ''
  ): Promise<Record<string, unknown>> {
    const row = this.store.db.prepare('SELECT * FROM approvals WHERE id = ? AND user_id = ?').get(id, userId) as
      | Record<string, unknown>
      | undefined
    if (!row) throw new Error('审批不存在')
    // Atomically claim the approval so double-clicks, retries and concurrent
    // requests can never execute the same trade twice.
    const claim = this.store.db
      .prepare(
        `UPDATE approvals SET status = 'executing', decided_at = ?
         WHERE id = ? AND user_id = ? AND status = 'pending' AND (expires_at IS NULL OR expires_at > ?)`
      )
      .run(nowIso(), id, userId, new Date().toISOString())
    if (claim.changes !== 1) throw new Error('审批已处理、已过期或正在执行')
    let status = approve ? 'approved' : 'rejected'
    let resultText = '已拒绝，不执行。'
    try {
      if (approve) {
        const ownerRow = row.session_id
          ? (this.store.db.prepare('SELECT mode FROM agent_sessions WHERE id = ?').get(String(row.session_id)) as
              | { mode?: string }
              | undefined)
          : undefined
        const ctx = this.toolContext(
          userId,
          String(row.session_id || ''),
          false,
          undefined,
          ownerRow?.mode as SessionMemoryMode | undefined
        )
        ctx.approvalBypass = true
        const r = await executeTool(String(row.tool_name), safeJsonParse<Record<string, unknown>>(String(row.args), {}), ctx)
        resultText = r.text
        if (r.success === false) status = 'failed'
      }
    } catch (e) {
      status = 'failed'
      resultText = `执行失败：${(e as Error).message}`
    }
    this.store.db
      .prepare("UPDATE approvals SET status = ?, result = ?, decided_at = ? WHERE id = ? AND status = 'executing'")
      .run(status, resultText.slice(0, 20000), nowIso(), id)
    this.store.audit(userId, approve ? 'approval.approve' : 'approval.reject', { id, comment, result: resultText.slice(0, 500) })
    if (row.session_id) {
      const msg = approve
        ? `【审批 #${id} ${status === 'approved' ? '已通过' : '执行失败'}】工具 ${row.tool_name} 执行结果：\n${resultText}`
        : `【审批 #${id} 已被拒绝】${comment || '用户拒绝执行'}。不要重复提交，除非用户明确要求。`
      this.persist(String(row.session_id), 'user', msg)
    }
    return { id, status, result: resultText }
  }

  async subagent(
    userId: number,
    sessionId: string,
    role: string,
    task: string,
    extra?: string,
    asOf?: string,
    emit?: (e: Omit<AgentEvent, 'sessionId'>) => void,
    parentSignal?: AbortSignal
  ): Promise<string> {
    const provider = this.providerOrThrow(true)
    const rolePrompt: Record<string, string> = {
      industry_beta:
        '你是行业贝塔专家子代理。深挖赛道生命周期、景气度指标、供需格局、产业链传导顺序与同行对比，列出具体数字与出处。只读，不落盘。',
      company_alpha:
        '你是公司阿尔法专家子代理。深挖商业模式、主营产品纯度（检查占比是否 <10%）、核心壁垒、财务质量（ROE/现金流/毛利率趋势）与管理层表态。只读。',
      catalyst_notice:
        '你是公告与催化剂专家子代理。逐条核查公司公告正文/PDF（get_announcements + get_announcement_detail）、财报窗口、并购减持解禁事件。只读。',
      research:
        '你是全维研究子代理。收集多源事实、财务数据、主营结构、新闻与公告来源链接、时间戳。不要空泛评论。只读。',
      verify:
        '你是事实核验子代理。逐条核验数据、口径与日期是否存在错位/过时/未来数据冲突。只读。',
      redteam:
        '你是红队证伪子代理。必须提出至少 3 条强反方理由：行业见顶/降价、主业不纯、资产负债表/质押/解禁地雷、估值泡沫、证伪门槛。只读。',
      memory:
        '你是记忆考古子代理。用 memory_search、memory_read 与 search_case_memories 追溯历史研判、类似成交病例及过去踩过的坑，标注文件路径。只读。'
    }
    const subId = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const started = Date.now()
    emit?.({ type: 'status', status: 'subagent_start', meta: { subId, role, task: task.slice(0, 120) } })
    const memory = buildMemoryContext(this.brain, this.store, {
      budgetTokens: 10000,
      mode: 'autonomous',
      cognitive: this.cognitive,
      userId
    })
    const system = `${rolePrompt[role] || rolePrompt.research}

# 共享记忆骨架（L0–L2 只读精简版）
${memory.text}

规则：严格只读，禁止调用写入/交易工具；${asOf ? `历史时间截断为 ${asOf}，禁止读取未来行情；` : ''}遇到不确定数据说明缺口；输出结构化中文报告（证据+数字+来源+结论），不超过 120 行。`
    const messages: LLMMessage[] = [
      { role: 'system', content: system },
      { role: 'user', content: `任务：${task}${extra ? `\n\n补充材料：\n${extra}` : ''}` }
    ]
    const ctrl = new AbortController()
    const subCtx = this.toolContext(userId, sessionId, true, asOf, undefined, undefined, ctrl.signal)
    const specs = toolSpecs(subCtx)
    let subTimedOut = false
    const timer = setTimeout(() => {
      subTimedOut = true
      ctrl.abort(new Error('子代理执行超时（150s）'))
    }, 150_000)
    const onParentAbort = (): void => ctrl.abort(new Error('已停止'))
    if (parentSignal?.aborted) ctrl.abort(new Error('已停止'))
    else parentSignal?.addEventListener('abort', onParentAbort, { once: true })
    let last = ''
    const maxSteps = 12
    let toolsExecuted = false
    let concluded = false
    try {
      for (let i = 0; i < maxSteps; i++) {
        if (ctrl.signal.aborted) break
        if (i === 9) {
          messages.push({
            role: 'user',
            content: '【系统收敛提示】已完成多轮取证，请立即基于已有信息收敛并输出精炼结论，不再扩大工具搜索范围。'
          })
        }
        const activeSpecs = i === maxSteps - 1 ? [] : specs
        const r = await streamChat(provider, messages, activeSpecs, { maxTokens: 16384, signal: ctrl.signal })
        if (r.content) last = r.content
        if (!r.toolCalls.length) {
          concluded = true
          break
        }
        toolsExecuted = true
        messages.push({ role: 'assistant', content: r.content, reasoning: r.reasoning, toolCalls: r.toolCalls })
        for (const call of r.toolCalls) {
          if (ctrl.signal.aborted) break
          const out = await executeTool(call.name, call.args, subCtx)
          messages.push({ role: 'tool', content: out.text, toolCallId: call.id, name: call.name })
        }
      }
      if (ctrl.signal.aborted) {
        const msg = subTimedOut && !parentSignal?.aborted ? '子代理执行超时（150s）' : '已停止生成'
        throw new Error(msg)
      }
      // If the loop hit its step budget (or otherwise ended) after executing
      // tools without a concluding synthesis, run one final tools-disabled turn
      // so an early “我先查一下…” preamble is never returned as the answer.
      if (toolsExecuted && !concluded) {
        const synthesis = await streamChat(
          provider,
          [
            ...messages,
            {
              role: 'user',
              content:
                '取证已结束，工具已关闭。请立即基于以上已收集的全部材料，输出一份精炼、结构化的最终结论（核心事实与数字、证据来源、边界与不确定性、对投资决策的含义），不要再调用工具或罗列检索过程。'
            }
          ],
          [],
          { maxTokens: 16384, signal: ctrl.signal }
        )
        if (synthesis.content.trim()) last = synthesis.content
        else last = '（子代理已完成取证，但最终综合未返回文本内容）'
      }
      emit?.({
        type: 'status',
        status: 'subagent_done',
        meta: { subId, role, ok: true, durationMs: Date.now() - started }
      })
      return last || '（子代理未产出文本内容）'
    } catch (e) {
      const errMsg = subTimedOut && !parentSignal?.aborted ? '子代理执行超时（150s）' : (e as Error).message
      emit?.({
        type: 'status',
        status: 'subagent_done',
        meta: { subId, role, ok: false, error: errMsg, durationMs: Date.now() - started }
      })
      return `（子代理执行异常：${errMsg}）`
    } finally {
      clearTimeout(timer)
      parentSignal?.removeEventListener('abort', onParentAbort)
    }
  }

  async subagentsParallel(
    userId: number,
    sessionId: string,
    tasks: SubagentTaskInput[],
    asOf?: string,
    emit?: (e: Omit<AgentEvent, 'sessionId'>) => void,
    parentSignal?: AbortSignal
  ): Promise<SubagentTaskResult[]> {
    if (!tasks.length) return []
    // Bound simultaneous LLM streams to avoid provider rate-limit storms and
    // multi-minute tail pileups; results still return in the original order.
    const maxConcurrency = 2
    const results: SubagentTaskResult[] = new Array(tasks.length)
    let cursor = 0
    let circuitBrokenError = ''
    const isHardProviderError = (msg: string): boolean =>
      /\b401\b|\b403\b|permission_error|subscription ended|usage limit|GoUsageLimitError|限流/i.test(msg)
    const runOne = async (t: SubagentTaskInput): Promise<SubagentTaskResult> => {
      if (parentSignal?.aborted) {
        return { role: t.role, task: t.task, ok: false, output: '', error: '已停止生成', durationMs: 0 }
      }
      if (circuitBrokenError) {
        return { role: t.role, task: t.task, ok: false, output: '', error: `熔断跳过：${circuitBrokenError}`, durationMs: 0 }
      }
      const started = Date.now()
      try {
        const output = await this.subagent(userId, sessionId, t.role, t.task, t.extra, asOf, emit, parentSignal)
        const errorPrefix = '（子代理执行异常：'
        if (output.startsWith(errorPrefix)) {
          const err = output.slice(errorPrefix.length).replace(/）$/, '') || '子代理执行异常'
          if (isHardProviderError(err) && !circuitBrokenError) circuitBrokenError = err
          return {
            role: t.role,
            task: t.task,
            ok: false,
            output: '',
            error: err,
            durationMs: Date.now() - started
          } satisfies SubagentTaskResult
        }
        return {
          role: t.role,
          task: t.task,
          ok: true,
          output,
          durationMs: Date.now() - started
        } satisfies SubagentTaskResult
      } catch (e) {
        const err = (e as Error)?.message || String(e)
        if (isHardProviderError(err) && !circuitBrokenError) circuitBrokenError = err
        return {
          role: t.role,
          task: t.task,
          ok: false,
          output: '',
          error: err,
          durationMs: 0
        } satisfies SubagentTaskResult
      }
    }
    const worker = async (): Promise<void> => {
      for (;;) {
        const idx = cursor++
        if (idx >= tasks.length) return
        results[idx] = await runOne(tasks[idx])
      }
    }
    const workers = Array.from({ length: Math.min(maxConcurrency, tasks.length) }, () => worker())
    await Promise.all(workers)
    return results
  }

  async testProvider(providerId: string): Promise<{ ok: boolean; message: string; latencyMs: number }> {
    const p = this.providers.get(providerId)
    if (!p) throw new Error('供应商不存在')
    const start = Date.now()
    try {
      const r = await streamChat(
        p,
        [
          { role: 'system', content: '你是连通性测试。只回复 OK。' },
          { role: 'user', content: 'ping' }
        ],
        [],
        { maxTokens: 64, maxAttempts: 1 }
      )
      return { ok: true, message: r.content.trim().slice(0, 100) || 'OK', latencyMs: Date.now() - start }
    } catch (e) {
      return { ok: false, message: (e as Error).message, latencyMs: Date.now() - start }
    }
  }

  async compact(userId: number, sessionId: string): Promise<{ ok: boolean; summary: string }> {
    const session = this.session(userId, sessionId)
    const provider = this.providerOrThrow(false)
    const messages = this.dbMessages(sessionId)
    const r = await streamChat(
      provider,
      [
        { role: 'system', content: '压缩以下投资对话，保留目标、结论、交易决策、证伪条件、未完成事项与记忆路径。中文，≤1200 字。' },
        { role: 'user', content: messages.map((m) => `${m.role}: ${m.content}`).join('\n\n').slice(0, 60000) }
      ],
      [],
      { maxTokens: 1600 }
    )
    const summary = r.content.trim()
    this.store.db.prepare('UPDATE agent_sessions SET summary = ? WHERE id = ?').run(summary, session.id)
    return { ok: true, summary }
  }
}
