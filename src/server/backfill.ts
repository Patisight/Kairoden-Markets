import { Store } from './db'
import { AgentService, RunResult } from './agent'
import { BrainService } from './brain'
import { MarketService } from './market'
import { TradingService } from './trading'
import { ProviderService } from './providers'
import { bjDate, nowIso, today } from './util'

export type BackfillPhase = 'pre' | 'post' | 'weekend'
export type BackfillJobStatus = 'running' | 'paused' | 'done' | 'cancelled' | 'error'
export type BackfillItemStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped'

interface PositionRow {
  code: string
  name: string | null
  quantity: number
  avg_cost: number
}

interface DayBar {
  date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
}

interface SnapshotRow {
  label: string
  code: string
  close: number
  prevClose: number | null
  pct: number | null
  ma5: number | null
  ma10: number | null
  ma20: number | null
  ma60: number | null
  volRatio: number | null
  high: number
  low: number
}

export interface BackfillItemPlan {
  date: string
  phase: BackfillPhase
  weekday: number
  label: string
  heartbeatPath: string
  diaryPath: string
  runnable: boolean
  reason?: string
}

export interface BackfillPlan {
  today: string
  lastDiary: string | null
  lastHeartbeat: string | null
  primary: string[]
  internalGaps: { from: string; to: string; days: number }[]
  items: BackfillItemPlan[]
  tradingDays: number
  weekendDays: number
  agentRuns: number
  providerReady: boolean
  maxTradeDate: string | null
  latestResearchDate: string | null
  latestIntelDate: string | null
}

const ALLOWED_TOOLS = [
  'memory_search',
  'memory_read',
  'memory_catalog',
  'memory_write',
  'memory_append',
  'memory_replace',
  'get_klines',
  'get_financials',
  'get_announcements',
  'get_announcement_detail',
  'search_historical_news',
  'list_trades',
  'search_intel',
  'get_intel',
  'search_research',
  'get_research',
  'save_research',
  'update_thesis',
  'add_prediction',
  'resolve_prediction',
  'search_case_memories',
  'todo_write'
]

const INDEXES: { code: string; label: string }[] = [
  { code: 'sh000001', label: '上证指数' },
  { code: 'sz399001', label: '深证成指' },
  { code: 'sz399006', label: '创业板指' },
  { code: 'sh000300', label: '沪深300' }
]

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

function isWeekend(date: string): boolean {
  const w = weekdayOf(date)
  return w === 0 || w === 6
}

function prevTradingDay(date: string): string {
  let d = addDays(date, -1)
  while (isWeekend(d)) d = addDays(d, -1)
  return d
}

function parseDocDate(path: string): string | null {
  const m = path.match(/(\d{4}-\d{2}-\d{2})\.md$/)
  return m ? m[1] : null
}

function mean(nums: number[]): number | null {
  if (!nums.length) return null
  return nums.reduce((a, b) => a + b, 0) / nums.length
}

function pct(a: number, b: number | null): number | null {
  if (b == null || !b) return null
  return ((a / b) - 1) * 100
}

function fmt(n: number | null, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return '—'
  return n.toFixed(digits)
}

function weekdayLabel(w: number): string {
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][w] || ''
}

function phaseLabel(phase: BackfillPhase): string {
  return phase === 'pre' ? '盘前' : phase === 'post' ? '收盘' : '周末'
}

export class BackfillService {
  private store: Store
  private agent: AgentService
  private brain: BrainService
  private market: MarketService
  private trading: TradingService
  private providers: ProviderService
  private activeJobs = new Set<number>()
  private activeSessions = new Map<number, { userId: number; sessionId: string }>()

  constructor(opts: {
    store: Store
    agent: AgentService
    brain: BrainService
    market: MarketService
    trading: TradingService
    providers: ProviderService
  }) {
    this.store = opts.store
    this.agent = opts.agent
    this.brain = opts.brain
    this.market = opts.market
    this.trading = opts.trading
    this.providers = opts.providers
    this.recover()
  }

  private recover(): void {
    try {
      this.store.db
        .prepare("UPDATE backfill_jobs SET status = 'paused', error = ?, updated_at = ? WHERE status = 'running'")
        .run('应用重启，补录已自动暂停', nowIso())
      this.store.db
        .prepare("UPDATE backfill_items SET status = 'pending', error = ? WHERE status = 'running'")
        .run('应用重启，等待重试')
    } catch {
      /* migration may not have run yet */
    }
  }

  plan(userId: number, now = today()): BackfillPlan {
    const diaryRows = this.store.db
      .prepare("SELECT path FROM brain_docs WHERE path LIKE 'journal/diary/%'")
      .all() as { path: string }[]
    const heartbeatRows = this.store.db
      .prepare("SELECT path FROM brain_docs WHERE path LIKE 'journal/heartbeat/%'")
      .all() as { path: string }[]
    const diaryDates = diaryRows.map((r) => parseDocDate(r.path)).filter((d): d is string => !!d).sort()
    const heartbeatDates = heartbeatRows.map((r) => parseDocDate(r.path)).filter((d): d is string => !!d).sort()
    const lastDiary = diaryDates.length ? diaryDates[diaryDates.length - 1] : null
    const lastHeartbeat = heartbeatDates.length ? heartbeatDates[heartbeatDates.length - 1] : null

    const primary: string[] = []
    let cursor = lastDiary ? addDays(lastDiary, 1) : addDays(now, -7)
    let guard = 0
    while (cursor <= now && guard < 120) {
      primary.push(cursor)
      cursor = addDays(cursor, 1)
      guard++
    }
    if (!primary.length && lastDiary && lastDiary < now) primary.push(now)

    const internalGaps: { from: string; to: string; days: number }[] = []
    if (diaryDates.length > 1) {
      for (let i = 1; i < diaryDates.length; i++) {
        const gap = this.daysBetween(diaryDates[i - 1], diaryDates[i])
        if (gap > 1) internalGaps.push({ from: addDays(diaryDates[i - 1], 1), to: addDays(diaryDates[i], -1), days: gap - 1 })
      }
    }

    const maxTrade = this.store.db
      .prepare('SELECT MAX(trade_date) d FROM trades WHERE user_id = ? AND account_id IN (SELECT id FROM accounts WHERE user_id = ? AND type = ?)')
      .get(userId, userId, 'simulated') as { d: string | null } | undefined
    const maxTradeDate = maxTrade?.d || null
    const latestResearch = this.store.db
      .prepare('SELECT MAX(substr(created_at,1,10)) d FROM research_items WHERE deleted_at IS NULL')
      .get() as { d: string | null } | undefined
    const latestIntel = this.store.db
      .prepare('SELECT MAX(substr(published_at,1,10)) d FROM intel_items WHERE deleted_at IS NULL')
      .get() as { d: string | null } | undefined

    const items = primary.flatMap((date) => {
      const base = this.itemPlan(date, maxTradeDate)
      if (isWeekend(date)) return [base]
      return [base, { ...base, phase: 'post' as BackfillPhase, label: `${date} ${weekdayLabel(weekdayOf(date))} · 收盘` }]
    })
    return {
      today: now,
      lastDiary,
      lastHeartbeat,
      primary,
      internalGaps,
      items,
      tradingDays: primary.filter((d) => !isWeekend(d)).length,
      weekendDays: primary.filter((d) => isWeekend(d)).length,
      agentRuns: items.filter((i) => i.runnable).length,
      providerReady: (() => {
        const p = this.providers.get()
        if (!p) return false
        if (p.apiKey) return true
        return /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(String(p.baseUrl || ''))
      })(),
      maxTradeDate,
      latestResearchDate: latestResearch?.d || null,
      latestIntelDate: latestIntel?.d || null
    }
  }

  private daysBetween(a: string, b: string): number {
    return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)
  }

  private itemPlan(date: string, maxTradeDate: string | null): BackfillItemPlan {
    const weekend = isWeekend(date)
    const phase: BackfillPhase = weekend ? 'weekend' : 'pre'
    const y = date.slice(0, 4)
    const m = date.slice(5, 7)
    const item = {
      date,
      phase,
      weekday: weekdayOf(date),
      label: `${date} ${weekdayLabel(weekdayOf(date))} · ${phaseLabel(phase)}`,
      heartbeatPath: `journal/heartbeat/${y}/${m}/${date}.md`,
      diaryPath: `journal/diary/${y}/${m}/${date}.md`,
      runnable: true,
      reason: ''
    }
    if (maxTradeDate && maxTradeDate > date) {
      item.runnable = false
      item.reason = `该日之后仍有成交（最后 ${maxTradeDate}），当前持仓无法还原当日状态`
    }
    return item
  }

  private expandItems(date: string): BackfillItemPlan[] {
    if (isWeekend(date)) return [{ ...this.itemPlan(date, null), phase: 'weekend' }]
    const pre = this.itemPlan(date, null)
    const post = { ...pre, phase: 'post' as BackfillPhase, label: `${date} ${weekdayLabel(weekdayOf(date))} · 收盘` }
    return [pre, post]
  }

  status(userId: number): Record<string, unknown> {
    const job = this.store.db
      .prepare('SELECT * FROM backfill_jobs WHERE user_id = ? ORDER BY id DESC LIMIT 1')
      .get(userId) as Record<string, unknown> | undefined
    const items = job
      ? (this.store.db.prepare('SELECT * FROM backfill_items WHERE job_id = ? ORDER BY id ASC').all(Number(job.id)) as Record<
          string,
          unknown
        >[])
      : []
    return { job: job || null, items, plan: this.plan(userId) }
  }

  start(userId: number, opts: { dates?: string[]; research?: string } = {}): Record<string, unknown> {
    const p = this.plan(userId)
    if (!p.providerReady) throw new Error('尚未配置模型供应商，无法补录')
    const active = this.store.db
      .prepare("SELECT * FROM backfill_jobs WHERE user_id = ? AND status IN ('running','paused') ORDER BY id DESC LIMIT 1")
      .get(userId) as Record<string, unknown> | undefined
    if (active) throw new Error('已有补录任务，请先完成或取消')
    let dates = (opts.dates?.length ? opts.dates : p.primary).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    dates = [...new Set(dates)].sort()
    if (!dates.length) throw new Error('没有需要补录的日期')
    const items: BackfillItemPlan[] = []
    for (const date of dates) {
      const plan = this.itemPlan(date, p.maxTradeDate)
      if (!plan.runnable) continue
      if (isWeekend(date)) items.push(plan)
      else items.push(...this.expandItems(date))
    }
    if (!items.length) throw new Error('这些日期都有成交之后的数据，暂无法用当前持仓还原')
    const now = nowIso()
    const res = this.store.db
      .prepare(
        'INSERT INTO backfill_jobs (user_id, status, mode, dates, cursor, total, done, failed, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, 0, 0, ?, ?)'
      )
      .run(userId, 'running', 'history', JSON.stringify(dates), items.length, now, now)
    const jobId = Number(res.lastInsertRowid)
    const ins = this.store.db.prepare(
      'INSERT INTO backfill_items (job_id, user_id, date, phase, status) VALUES (?, ?, ?, ?, ?)'
    )
    for (const item of items) ins.run(jobId, userId, item.date, item.phase, 'pending')
    this.store.audit(userId, 'backfill.start', { jobId, dates, items: items.length })
    void this.runJob(jobId)
    return this.status(userId)
  }

  pause(userId: number): Record<string, unknown> {
    const job = this.currentJob(userId, 'running')
    if (!job) throw new Error('没有运行中的补录任务')
    this.store.db
      .prepare("UPDATE backfill_jobs SET status = 'paused', updated_at = ? WHERE id = ?")
      .run(nowIso(), Number(job.id))
    const active = this.activeSessions.get(Number(job.id))
    if (active) {
      try {
        this.agent.stop(active.userId, active.sessionId)
      } catch {
        /* ignore */
      }
    }
    return this.status(userId)
  }

  resume(userId: number): Record<string, unknown> {
    const job = this.currentJob(userId, 'paused')
    if (!job) throw new Error('没有已暂停的补录任务')
    this.store.db
      .prepare("UPDATE backfill_jobs SET status = 'running', error = NULL, updated_at = ? WHERE id = ?")
      .run(nowIso(), Number(job.id))
    void this.runJob(Number(job.id))
    return this.status(userId)
  }

  cancel(userId: number): Record<string, unknown> {
    const job = this.store.db
      .prepare("SELECT * FROM backfill_jobs WHERE user_id = ? AND status IN ('running','paused') ORDER BY id DESC LIMIT 1")
      .get(userId) as Record<string, unknown> | undefined
    if (!job) throw new Error('没有可取消的补录任务')
    const id = Number(job.id)
    this.store.db
      .prepare("UPDATE backfill_jobs SET status = 'cancelled', updated_at = ? WHERE id = ?")
      .run(nowIso(), id)
    this.store.db
      .prepare("UPDATE backfill_items SET status = 'skipped' WHERE job_id = ? AND status = 'pending'")
      .run(id)
    const active = this.activeSessions.get(id)
    if (active) {
      try {
        this.agent.stop(active.userId, active.sessionId)
      } catch {
        /* ignore */
      }
    }
    return this.status(userId)
  }

  private currentJob(userId: number, status: string): Record<string, unknown> | undefined {
    return this.store.db
      .prepare('SELECT * FROM backfill_jobs WHERE user_id = ? AND status = ? ORDER BY id DESC LIMIT 1')
      .get(userId, status) as Record<string, unknown> | undefined
  }

  stop(): void {
    for (const [, s] of this.activeSessions) {
      try {
        this.agent.stop(s.userId, s.sessionId)
      } catch {
        /* ignore */
      }
    }
    this.activeSessions.clear()
    try {
      this.store.db
        .prepare("UPDATE backfill_items SET status = 'pending', error = ? WHERE status = 'running'")
        .run('应用退出，待恢复')
      this.store.db
        .prepare("UPDATE backfill_jobs SET status = 'paused', error = ?, updated_at = ? WHERE status = 'running'")
        .run('应用退出，补录已暂停', nowIso())
    } catch {
      /* ignore */
    }
  }

  private async runJob(jobId: number): Promise<void> {
    if (this.activeJobs.has(jobId)) return
    this.activeJobs.add(jobId)
    try {
      for (;;) {
        if (!this.store.db.open) break
        const job = this.store.db.prepare('SELECT * FROM backfill_jobs WHERE id = ?').get(jobId) as
          | Record<string, unknown>
          | undefined
        if (!job) break
        if (String(job.status) !== 'running') break
        const item = this.store.db
          .prepare("SELECT * FROM backfill_items WHERE job_id = ? AND status = 'pending' ORDER BY id ASC LIMIT 1")
          .get(jobId) as Record<string, unknown> | undefined
        if (!item) {
          this.finishJob(jobId)
          break
        }
        const itemId = Number(item.id)
        const userId = Number(item.user_id)
        const date = String(item.date)
        const phase = String(item.phase) as BackfillPhase
        this.store.db
          .prepare("UPDATE backfill_items SET status = 'running', started_at = ?, error = NULL WHERE id = ?")
          .run(nowIso(), itemId)
        try {
          const r = await this.runItem(userId, date, phase, itemId, jobId)
          if (!this.store.db.open) break
          const latestJob = this.store.db.prepare('SELECT status FROM backfill_jobs WHERE id = ?').get(jobId) as
            | { status?: string }
            | undefined
          if (!latestJob || latestJob.status !== 'running') {
            this.store.db
              .prepare("UPDATE backfill_items SET status = ?, error = ?, finished_at = ? WHERE id = ? AND status = 'running'")
              .run(latestJob?.status === 'cancelled' ? 'skipped' : 'pending', '任务已暂停或取消', nowIso(), itemId)
            break
          }
          this.store.db
            .prepare(
              "UPDATE backfill_items SET status = 'done', session_id = ?, tool_count = ?, artifacts = ?, error = ?, finished_at = ? WHERE id = ?"
            )
            .run(r.sessionId, r.toolCount, JSON.stringify(r.artifacts), r.error || null, nowIso(), itemId)
          this.store.db
            .prepare('UPDATE backfill_jobs SET done = done + 1, cursor = cursor + 1, updated_at = ? WHERE id = ?')
            .run(nowIso(), jobId)
        } catch (e) {
          if (!this.store.db.open) break
          const latestJob = this.store.db.prepare('SELECT status FROM backfill_jobs WHERE id = ?').get(jobId) as
            | { status?: string }
            | undefined
          if (!latestJob || latestJob.status !== 'running') {
            this.store.db
              .prepare("UPDATE backfill_items SET status = ?, error = ?, finished_at = ? WHERE id = ? AND status = 'running'")
              .run(latestJob?.status === 'cancelled' ? 'skipped' : 'pending', '任务已暂停或取消', nowIso(), itemId)
            break
          }
          this.store.db
            .prepare("UPDATE backfill_items SET status = 'error', error = ?, finished_at = ? WHERE id = ?")
            .run((e as Error).message.slice(0, 1000), nowIso(), itemId)
          this.store.db
            .prepare('UPDATE backfill_jobs SET failed = failed + 1, cursor = cursor + 1, updated_at = ? WHERE id = ?')
            .run(nowIso(), jobId)
        }
        await new Promise((r) => setTimeout(r, 1200))
      }
    } finally {
      this.activeJobs.delete(jobId)
      this.activeSessions.delete(jobId)
    }
  }

  private finishJob(jobId: number): void {
    const job = this.store.db.prepare('SELECT * FROM backfill_jobs WHERE id = ?').get(jobId) as
      | Record<string, unknown>
      | undefined
    if (!job) return
    const failed = Number(job.failed || 0)
    const done = Number(job.done || 0)
    const status: BackfillJobStatus = failed > 0 && done === 0 ? 'error' : 'done'
    this.store.db
      .prepare('UPDATE backfill_jobs SET status = ?, updated_at = ?, error = ? WHERE id = ?')
      .run(status, nowIso(), failed ? `${failed} 个补录步骤失败，可查看明细后重试` : null, jobId)
    this.store.notify(
      Number(job.user_id),
      'backfill',
      status === 'done' ? '历史补录完成' : '历史补录失败',
      `完成 ${done} 步，失败 ${failed} 步`
    )
    this.store.audit(Number(job.user_id), 'backfill.finish', { jobId, done, failed })
  }

  private async runItem(
    userId: number,
    date: string,
    phase: BackfillPhase,
    itemId: number,
    jobId: number
  ): Promise<{ sessionId: string; toolCount: number; artifacts: string[]; error?: string }> {
    const ctx = await this.buildContext(userId, date, phase)
    const session = this.agent.createSession(userId, `补录 · ${date} ${phaseLabel(phase)}`)
    this.activeSessions.set(jobId, { userId, sessionId: session.id })
    const task = this.taskPrompt(date, phase, ctx.heartbeatPath, ctx.diaryPath)
    const run = await this.agent.run({
      userId,
      sessionId: session.id,
      input: task,
      mode: 'autonomous',
      maxSteps: 10,
      systemExtra: ctx.text,
      asOf: date,
      allowedTools: ALLOWED_TOOLS,
      memoryBudgetTokens: 12000,
      maxOutputTokens: 16384,
      timeoutMs: 600000
    })
    let toolCount = run.toolCount
    let artifacts = [...run.artifacts]
    let error = run.status === 'error' ? run.error || '生成失败' : ''
    let hb = this.readSafe(ctx.heartbeatPath)
    const needHeading = phase === 'pre' ? '盘前雷达' : phase === 'post' ? '收盘复盘' : '周末复盘'
    if (hb && !hb.raw.includes(needHeading)) hb = null
    let diary = phase === 'pre' ? null : this.readSafe(ctx.diaryPath)
    const needsDiary = phase !== 'pre'
    if ((!hb || (needsDiary && !diary)) && run.status === 'stopped') {
      throw new Error(run.error || '补录超时/被停止')
    }
    if (!hb || (needsDiary && !diary)) {
      const missing = [!hb ? ctx.heartbeatPath : '', needsDiary && !diary ? ctx.diaryPath : ''].filter(Boolean)
      const fix = await this.agent.run({
        userId,
        sessionId: session.id,
        input: `补录质检未通过：缺少 ${missing.join('、')}。请现在只做一件事：用 memory_write 写出缺失文件（已存在则 mode: replace）。心跳文件至少包含「## 08:50 · 盘前雷达（历史补录）」或「## 15:10 · 收盘复盘（历史补录）」；投资日记 2,000–4,000 字节（不得超过 4,000 字节，必须完整闭合），包含当日事实、持仓与纪律、至少 3 条反方、认知增量/数据缺口、明日验证、一句话。不要重复研究，不要调用交易工具。`,
        mode: 'chat',
        maxSteps: 4,
        systemExtra: ctx.text,
        asOf: date,
        allowedTools: ALLOWED_TOOLS,
        memoryBudgetTokens: 8000,
        maxOutputTokens: 8192,
        timeoutMs: 120000
      })
      toolCount += fix.toolCount
      artifacts.push(...fix.artifacts)
      if (fix.status === 'error') error = fix.error || error
      hb = this.readSafe(ctx.heartbeatPath)
      if (hb && !hb.raw.includes(needHeading)) hb = null
      diary = phase === 'pre' ? null : this.readSafe(ctx.diaryPath)
    }
    if (!hb) throw new Error(`未写出心跳日记 ${ctx.heartbeatPath}${error ? `：${error}` : ''}`)
    if (needsDiary && !diary) throw new Error(`未写出投资日记 ${ctx.diaryPath}${error ? `：${error}` : ''}`)
    if (needsDiary && diary && diary.bytes < 2000) throw new Error(`投资日记过短（${diary.bytes} 字节），未达到 2,000 字节门槛`)
    artifacts.push(ctx.heartbeatPath)
    if (needsDiary) artifacts.push(ctx.diaryPath)
    return { sessionId: session.id, toolCount, artifacts: [...new Set(artifacts)], error: error || undefined }
  }

  private readSafe(path: string): { bytes: number; raw: string } | null {
    try {
      const d = this.brain.read(path)
      return { bytes: d.bytes, raw: d.raw }
    } catch {
      return null
    }
  }

  private taskPrompt(date: string, phase: BackfillPhase, heartbeatPath: string, diaryPath: string): string {
    const w = weekdayLabel(weekdayOf(date))
    if (phase === 'pre') {
      return `开始补录 ${date}（${w}）盘前。这是历史回放，不是实时心跳。
只能用补录上下文里 ${date} 开盘前可得的数据；不得使用当日收盘或之后的价格、新闻。
上下文已经给出前收、均线、量比和持仓纪律所需数字；不要逐只读 thesis，最多做 1 次 memory_search + 读 1 篇原文。
然后写心跳盘前档：
- 用 memory_write 创建或替换 ${heartbeatPath}（已存在则 mode: replace；frontmatter: type: heartbeat, title: 心跳日记 ${date}, date: ${date}, updated: ${date}）。
- 正文写入「## 08:50 · 盘前雷达（历史补录）」：①前一交易日收盘与隔夜变量（有数据才写，没有就写数据缺口）；②五只持仓逐一写当日纪律/触发价/证伪条件（用前收计算）；③今日 2-3 个验证点；④明确写「本轮不交易，收盘轮再判定」。
- 全文控制在 1,500–3,000 字节，超过 4,000 字节视为不合格；不要复述整篇日记。
- 标注「历史补录」，不要假装这是实时盘前。
- 你可以使用 get_announcements(endDate: "${date}")、get_financials 与 search_historical_news(endDate: "${date}") 检索截至当时真实发生过的公告和财报事件；如无结果则标注「数据缺口」，禁止讨论软件元条款或生造规则编号。
不需要写投资日记（收盘轮会写）。不要调用实时行情、交易或 schedule_heartbeat。`
    }
    if (phase === 'post') {
      return `开始补录 ${date}（${w}）收盘。这是历史回放，不是实时心跳。
只能使用 ${date} 收盘及之前的数据。你可以调用 get_announcements(endDate: "${date}")、get_announcement_detail 与 search_historical_news(endDate: "${date}") 补全当天历史事件；禁止编造、禁止空谈元条款。
不要逐只读 thesis；最多做 1 次 memory_search + 读 1 篇原文，结合历史事件直接写作。
必须产出：
1. 用 memory_append 把「## 15:10 · 收盘复盘（历史补录）」追加到 ${heartbeatPath}；如果文件不存在，用 memory_write 创建并同时写入盘前摘要与收盘复盘（本节 1,000–2,000 字节）。
2. 用 memory_write 写 ${diaryPath}（已存在则 mode: replace；frontmatter: type: diary, date: ${date}, tags: [diary, v3拟真补录, ${w}]），开头标注「> v3拟真补录（含时间截断真实历史公告与财报回放）」，全文 2,200–4,500 字节，超过 6,000 字节视为不合格，包含：
   - 一、当日事实：指数与五只持仓的收盘、涨跌幅、量能；只写补录快照里的数字。
   - 二、持仓与纪律：逐只写成本、收盘、浮盈、触发条件是否触发；明确「本轮不交易」及理由。
   - 三、判断与反方：至少 3 条反方，指出哪些结论是推断、哪些是数据缺口。
   - 四、认知增量：今天真正改变了什么；没有就写「无新增」。
   - 五、明日验证：2-4 条可验证的触发条件。
   - 六、一句话。
3. 如果出现值得沉淀的新事实/新判断，用 save_research 写一篇研究（date 参数填 ${date}），并用 memory_write 在 insights/research/ 写同主题笔记；没有就跳过，并在日记里写「今日无新增研究」。
不要交易，不要 place_order，不要 schedule_heartbeat，不要编造新闻/公告。`
    }
    return `开始补录 ${date}（${w}）周末档。这是历史回放。
只能使用 ${date} 之前最近一个交易日收盘及之前的数据。
必须产出：
1. 用 memory_write 创建或替换 ${heartbeatPath}（已存在则 mode: replace），写入「## 周末复盘（历史补录）」：本周指数/持仓表现、纪律执行、预测记分卡中最值得复核的 3 条、下周 3 个验证点。
2. 用 memory_write 写 ${diaryPath}（frontmatter: type: diary, date: ${date}, tags: [diary, v3拟真补录, 周末]），开头标注「> v3拟真补录（周末复盘）」，全文 2,000–4,000 字节（超过 5,000 字节视为不合格）：本周复盘（事实/判断/反方/认知增量）、下周作战计划（触发条件与仓位纪律）、数据缺口。明确「本轮不交易」。
不要编造新闻/公告，不要交易，不要 schedule_heartbeat。`
  }

  private async buildContext(
    userId: number,
    date: string,
    phase: BackfillPhase
  ): Promise<{ text: string; heartbeatPath: string; diaryPath: string }> {
    const weekend = phase === 'weekend'
    const cutoff = phase === 'pre' || weekend ? prevTradingDay(date) : date
    const y = date.slice(0, 4)
    const m = date.slice(5, 7)
    const heartbeatPath = `journal/heartbeat/${y}/${m}/${date}.md`
    const diaryPath = `journal/diary/${y}/${m}/${date}.md`
    const accountInfo = this.trading.accounts(userId).find((a) => a.type === 'simulated')
    if (!accountInfo) throw new Error('没有模拟账户，无法补录')
    const accountId = accountInfo.id
    const positions: PositionRow[] = accountInfo.positions.map((p) => ({
      code: p.code,
      name: p.name,
      quantity: p.quantity,
      avg_cost: p.avg_cost
    }))
    const trades = this.store.db
      .prepare('SELECT trade_date, code, direction, quantity, price FROM trades WHERE account_id = ? AND trade_date <= ? ORDER BY trade_date ASC')
      .all(accountId, cutoff) as { trade_date: string; code: string; direction: string; quantity: number; price: number }[]
    const maxTrade = this.store.db
      .prepare('SELECT MAX(trade_date) d FROM trades WHERE account_id = ?')
      .get(accountId) as { d: string | null } | undefined
    if (maxTrade?.d && maxTrade.d > cutoff) {
      throw new Error(`该日期之后仍有成交（最后 ${maxTrade.d}），当前持仓不能还原 ${cutoff} 的状态`)
    }

    const stockCodes = positions.map((p) => p.code)
    const allCodes = [...stockCodes, ...INDEXES.map((i) => i.code)]
    const snaps = new Map<string, SnapshotRow>()
    for (const code of allCodes) {
      try {
        const k = await this.market.getKline(code, 'day', 1, 320)
        const byDate = new Map<string, DayBar>()
        for (const c of k.candles) {
          const d = bjDate(c.ts)
          if (d <= cutoff) byDate.set(d, { date: d, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume })
        }
        const bars = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
        const last = bars[bars.length - 1]
        if (!last) continue
        const prev = bars[bars.length - 2] || null
        const closes = bars.map((b) => b.close)
        const vols = bars.map((b) => b.volume)
        const label = positions.find((p) => p.code === code)?.name || INDEXES.find((i) => i.code === code)?.label || code
        snaps.set(code, {
          label,
          code,
          close: last.close,
          prevClose: prev?.close ?? null,
          pct: prev ? pct(last.close, prev.close) : null,
          ma5: mean(closes.slice(-5)),
          ma10: mean(closes.slice(-10)),
          ma20: mean(closes.slice(-20)),
          ma60: mean(closes.slice(-60)),
          volRatio: vols.length >= 6 ? last.volume / (mean(vols.slice(-6, -1)) || 1) : null,
          high: last.high,
          low: last.low
        })
      } catch {
        /* one missing code should not fail the whole backfill */
      }
    }

    const cash = Number(accountInfo.cash || 0)
    const rows: string[] = []
    let marketValue = 0
    for (const p of positions) {
      const s = snaps.get(p.code)
      const close = s?.close ?? p.avg_cost
      const mv = close * p.quantity
      marketValue += mv
      rows.push(
        `| ${p.name || p.code} | ${p.code} | ${p.quantity} | ${fmt(p.avg_cost)} | ${fmt(close)} | ${s?.pct == null ? '—' : fmt(s.pct) + '%'} | ${fmt(mv, 0)} | ${fmt(mv - p.avg_cost * p.quantity, 0)} | ${s?.volRatio == null ? '—' : fmt(s.volRatio) + '×'} |`
      )
    }
    const total = cash + marketValue
    const indexRows = INDEXES.map((i) => {
      const s = snaps.get(i.code)
      if (!s) return `| ${i.label} | — | — | — | — | — | — | — |`
      return `| ${i.label} | ${fmt(s.close)} | ${s.pct == null ? '—' : fmt(s.pct) + '%'} | ${fmt(s.ma5)} | ${fmt(s.ma20)} | ${fmt(s.ma60)} | ${fmt(s.high)} / ${fmt(s.low)} | ${s.volRatio == null ? '—' : fmt(s.volRatio) + '×'} |`
    })

    const priorDiary = this.latestDoc('journal/diary/', date)
    const priorHeartbeat = this.latestDoc('journal/heartbeat/', date)
    const priorDiaryText = priorDiary ? this.excerpt(priorDiary.raw, 5200, 5000) : '（无前一交易日日记）'
    const priorHeartbeatText = priorHeartbeat ? this.excerpt(priorHeartbeat.raw, 800, 3200) : '（无上一份心跳）'
    const events = this.eventLines(date)
    const intelCount = this.countBefore('intel_items', 'published_at', cutoff)
    const researchCount = this.countBefore('research_items', 'created_at', cutoff)
    const latestIntel = this.maxDate('intel_items', 'published_at')
    const latestResearch = this.maxDate('research_items', 'created_at')
    const recentResearch = this.store.db
      .prepare(
        "SELECT title, substr(created_at,1,10) d FROM research_items WHERE deleted_at IS NULL AND substr(created_at,1,10) <= ? ORDER BY created_at DESC LIMIT 6"
      )
      .all(cutoff) as { title: string; d: string }[]
    const tradeRows = trades
      .slice(-6)
      .map((t) => `| ${t.trade_date} | ${t.code} | ${t.direction} | ${t.quantity} | ${fmt(t.price)} |`)
      .join('\n')

    const text = `# 历史补录上下文（系统生成，数字不可改写）

- 补录日期：${date}（${weekdayLabel(weekdayOf(date))}）
- 阶段：${phaseLabel(phase)}${weekend ? '（周末档）' : ''}
- 数据截止：${cutoff} 收盘（${phase === 'pre' ? '开盘前可见' : '当日收盘'}）
- 说明：这是历史回放，不是实时心跳。实时行情/资金流/板块/下单已被物理屏蔽；历史公告（get_announcements / get_announcement_detail）、财报（get_financials）与历史财经搜索（search_historical_news）已自动按 ${cutoff} 做时间截断，可按需取证。缺数据时如实标注「数据缺口」，禁止编造，也不要写空泛元条款反思。

## 账户与持仓（截至 ${cutoff} 收盘）
- 现金：${fmt(cash)}
- 持仓市值：${fmt(marketValue, 0)}
- 总资产：${fmt(total, 0)}
- 持仓 ${positions.length} 只；该区间无新增成交（最后一笔成交 ${maxTrade?.d || '—'}）。

| 标的 | 代码 | 数量 | 成本 | ${cutoff} 收盘 | 当日% | 市值 | 浮盈 | 量比 |
|---|---|---|---|---|---|---|---|---|
${rows.join('\n') || '| 无持仓 | — | — | — | — | — | — | — | — |'}

## 指数
| 指数 | 收盘 | 当日% | MA5 | MA20 | MA60 | 当日高/低 | 量比 |
|---|---|---|---|---|---|---|---|
${indexRows.join('\n')}

## 最近成交（截至 ${cutoff}）
| 日期 | 代码 | 方向 | 数量 | 价格 |
|---|---|---|---|---|
${tradeRows || '| — | — | — | — | — |'}

## 截至 ${cutoff} 的研究与资讯
- 资讯库存量：${intelCount} 条；最后一条日期：${latestIntel || '—'}
- 研究库存量：${researchCount} 条；最后一篇日期：${latestResearch || '—'}
${latestIntel && latestIntel < date ? `- **数据缺口：${addDays(latestIntel, 1)} 之后资讯库没有新增条目。** 当日新闻/公告无法核实，禁止编造。` : ''}
${recentResearch.length ? `- 近期研究：\n${recentResearch.map((r) => `  - ${r.d} ${r.title}`).join('\n')}` : '- 近期研究：无'}

## 前一交易日日记（首尾摘录）
${priorDiaryText}

## 上一份心跳（尾部摘录）
${priorHeartbeatText}

## 事件日历（未来 14 天，历史视角）
${events || '（无事件日历条目）'}
`

    return { text, heartbeatPath, diaryPath }
  }

  private latestDoc(prefix: string, before: string): { path: string; raw: string } | null {
    const rows = this.store.db.prepare('SELECT path FROM brain_docs WHERE path LIKE ?').all(`${prefix}%`) as { path: string }[]
    const best = rows
      .map((r) => ({ path: r.path, date: parseDocDate(r.path) }))
      .filter((r): r is { path: string; date: string } => !!r.date && r.date < before)
      .sort((a, b) => b.date.localeCompare(a.date))[0]
    if (!best) return null
    try {
      const d = this.brain.read(best.path)
      return { path: d.path, raw: d.raw }
    } catch {
      return null
    }
  }

  private excerpt(raw: string, head: number, tail: number): string {
    if (raw.length <= head + tail) return raw
    return `${raw.slice(0, head)}\n\n…（中间省略）…\n\n${raw.slice(-tail)}`
  }

  private eventLines(date: string): string {
    try {
      const doc = this.brain.read('system/event-calendar.md')
      const tokens = new Set<string>()
      for (let i = 0; i < 14; i++) {
        const d = addDays(date, i)
        const [y, m, day] = d.split('-')
        tokens.add(`${Number(m)}/${Number(day)}`)
        tokens.add(`${m}/${day}`)
        tokens.add(d)
        tokens.add(`${y}-${m}-${day}`)
      }
      const lines = doc.raw
        .split('\n')
        .filter((l) => l.trim() && [...tokens].some((t) => l.includes(t)))
        .slice(0, 36)
      return lines.join('\n')
    } catch {
      return ''
    }
  }

  private countBefore(table: string, col: string, date: string): number {
    try {
      const row = this.store.db
        .prepare(`SELECT COUNT(*) c FROM ${table} WHERE deleted_at IS NULL AND substr(${col},1,10) <= ?`)
        .get(date) as { c: number }
      return Number(row?.c || 0)
    } catch {
      return 0
    }
  }

  private maxDate(table: string, col: string): string | null {
    try {
      const row = this.store.db
        .prepare(`SELECT MAX(substr(${col},1,10)) d FROM ${table} WHERE deleted_at IS NULL`)
        .get() as { d: string | null }
      return row?.d || null
    } catch {
      return null
    }
  }
}
