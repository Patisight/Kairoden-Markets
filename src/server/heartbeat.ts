import { Store } from './db'
import { AgentService } from './agent'
import { AgendaService } from './agenda'
import { BrainService } from './brain'
import { MarketService } from './market'
import { ProviderService } from './providers'
import { HeartbeatRepository, HeartbeatStateRow } from './heartbeatRepo'
import { classifyFailure, FailureKind, HeartbeatPlanSlot, IntelRadarPort, RHYTHM_PHASES, RhythmPhase, RhythmService, SummaryTarget } from './rhythm'
import { TradingService } from './trading'
import { bjDate, bjDateTime, nowIso, safeJsonParse, today } from './util'

export interface HeartbeatConfig {
  enabled: boolean
  intervalMin: number
  quietStart: string
  quietEnd: string
  dailyLimit: number
  maxSteps: number
}

const DEFAULTS: HeartbeatConfig = {
  enabled: false,
  intervalMin: 30,
  quietStart: '23:00',
  quietEnd: '07:30',
  // 0 = unlimited autonomous runs (only intervalMin cooldown + quiet hours apply).
  dailyLimit: 0,
  maxSteps: 24
}

function isProviderReady(p: { apiKey?: string; baseUrl?: string } | null | undefined): boolean {
  if (!p) return false
  if (p.apiKey) return true
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(String(p.baseUrl || ''))
}

function isValidHhmm(s: unknown): s is string {
  if (typeof s !== 'string') return false
  const m = s.match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return false
  const h = Number(m[1])
  const min = Number(m[2])
  return h >= 0 && h <= 23 && min >= 0 && min <= 59
}

function hhmmToMinutes(s: string): number {
  const m = s.match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return 0
  return Number(m[1]) * 60 + Number(m[2])
}

function inQuiet(s: string, quietStart: string, quietEnd: string): boolean {
  const t = new Date(s)
  if (!Number.isFinite(t.getTime())) return false
  const bj = new Date(t.getTime() + 8 * 3600_000)
  const mins = bj.getUTCHours() * 60 + bj.getUTCMinutes()
  const start = hhmmToMinutes(quietStart)
  const end = hhmmToMinutes(quietEnd)
  if (start === end) return false
  if (start < end) return mins >= start && mins < end
  return mins >= start || mins < end
}

export class HeartbeatService {
  store: Store
  agent: AgentService
  brain: BrainService
  providers: ProviderService
  repo: HeartbeatRepository
  rhythm: RhythmService
  agenda: AgendaService
  private timer: NodeJS.Timeout | null = null
  private bootTimer: NodeJS.Timeout | null = null
  private suspended = false
  private resumeTimer: NodeJS.Timeout | null = null
  private running = new Set<number>()
  private activeSessions = new Map<number, string>()

  constructor(opts: {
    store: Store
    agent: AgentService
    brain: BrainService
    providers: ProviderService
    market?: MarketService
    trading?: TradingService
    intelRadar?: IntelRadarPort
    agenda?: AgendaService
  }) {
    this.store = opts.store
    this.agent = opts.agent
    this.brain = opts.brain
    this.providers = opts.providers
    this.repo = new HeartbeatRepository(opts.store)
    this.agenda = opts.agenda || opts.agent.agenda || new AgendaService(opts.store)
    this.rhythm = new RhythmService({
      store: opts.store,
      agent: opts.agent,
      brain: opts.brain,
      providers: opts.providers,
      market: opts.market || opts.agent.market,
      trading: opts.trading || opts.agent.trading,
      cognitive: opts.agent.cognitive,
      evolution: opts.agent.evolution,
      agenda: this.agenda,
      intelRadar: opts.intelRadar
    })
  }

  setIntelRadar(radar: IntelRadarPort): void {
    this.rhythm.setIntelRadar(radar)
  }

  setSuspended(v: boolean): void {
    if (v) {
      this.suspended = true
      if (this.resumeTimer) {
        clearTimeout(this.resumeTimer)
        this.resumeTimer = null
      }
      this.abortAllActive()
      return
    }
    this.suspended = false
    if (this.resumeTimer) clearTimeout(this.resumeTimer)
    // Give macOS/Windows system network and proxy 25s to stabilize after wake.
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null
      void this.tick()
    }, 25_000)
    this.resumeTimer.unref?.()
  }

  clearBackoff(userId: number): void {
    try {
      const prev = this.repo.getBackoff(userId)
      if (!prev.cooldownUntil && !prev.consecutiveErrors) return
      this.repo.setBackoff(userId, {
        consecutiveErrors: 0,
        cooldownUntil: null,
        ...(prev.lastFailureKind ? { lastFailureKind: prev.lastFailureKind } : {}),
        ...(prev.lastError ? { lastError: prev.lastError } : {})
      })
    } catch {
      /* best-effort backoff reset */
    }
  }

  clearAllBackoffs(): void {
    try {
      const users = this.store.db.prepare('SELECT user_id FROM heartbeat_state').all() as { user_id: number }[]
      for (const u of users) this.clearBackoff(Number(u.user_id))
    } catch {
      /* best-effort */
    }
  }

  recoverStaleRuns(): void {
    if (!this.store.db.open) return
    const now = nowIso()
    const msg = '上次运行因应用异常退出中断'
    try {
      this.store.db
        .prepare("UPDATE heartbeat_runs SET status = 'error', finished_at = ?, error = COALESCE(error, ?) WHERE status = 'running'")
        .run(now, msg)
      this.store.db
        .prepare("UPDATE rhythm_runs SET status = 'error', finished_at = ?, ended_at = ?, error = COALESCE(error, ?) WHERE status = 'running'")
        .run(now, now, msg)
      this.store.db
        .prepare("UPDATE agent_tasks SET status = 'pending', outcome_summary = COALESCE(outcome_summary, ?) WHERE status = 'in_progress'")
        .run(msg)
    } catch {
      /* best-effort crash recovery */
    }
  }

  isSuspended(): boolean {
    return this.suspended
  }

  healthDiagnostics(userId: number): {
    total7d: number
    done7d: number
    error7d: number
    stopped7d: number
    successRatePct: number
    byReason: { rate_limit: number; billing: number; timeout: number; network: number; other: number }
    consecutiveErrors: number
    suspended: boolean
    lastError: string | null
    lastFailureKind: string | null
  } {
    const sinceIso = new Date(Date.now() - 7 * 86400_000 + 8 * 3600_000).toISOString().replace('Z', '+08:00')
    const rows = this.repo.runsSince(userId, sinceIso)
    let done7d = 0
    let error7d = 0
    let stopped7d = 0
    const byReason = { rate_limit: 0, billing: 0, timeout: 0, network: 0, other: 0 }
    for (const run of rows) {
      if (run.status === 'done') {
        done7d += 1
      } else if (run.status === 'stopped') {
        stopped7d += 1
      } else if (run.status === 'error') {
        error7d += 1
        let kind: FailureKind | undefined
        const decisions = safeJsonParse<Record<string, unknown>>(run.decisions_json || '{}', {})
        const recorded = decisions.failureKind
        if (recorded === 'rate_limit' || recorded === 'billing' || recorded === 'timeout' || recorded === 'network' || recorded === 'other') {
          kind = recorded
        }
        if (!kind) kind = classifyFailure(run.error || '').failureKind
        byReason[kind] += 1
      }
    }
    const total7d = rows.length
    const successRatePct = total7d > 0 ? Math.round((done7d / total7d) * 100) : 0
    const backoff = this.repo.getBackoff(userId)
    let lastError = backoff.lastError ?? null
    let lastFailureKind = backoff.lastFailureKind ?? null
    if (!lastError) {
      try {
        const latest = this.store.db
          .prepare(
            "SELECT error, decisions_json FROM rhythm_runs WHERE user_id = ? AND status = 'error' ORDER BY started_at DESC LIMIT 1"
          )
          .get(userId) as { error: string | null; decisions_json: string | null } | undefined
        if (latest) {
          lastError = latest.error || null
          const decisions = safeJsonParse<Record<string, unknown>>(latest.decisions_json || '{}', {})
          const recorded = decisions.failureKind
          if (recorded === 'rate_limit' || recorded === 'billing' || recorded === 'timeout' || recorded === 'network' || recorded === 'other') {
            lastFailureKind = recorded
          } else if (lastError) {
            lastFailureKind = classifyFailure(lastError).failureKind
          }
        }
      } catch {
        /* diagnostics fallback is best-effort */
      }
    }
    return {
      total7d,
      done7d,
      error7d,
      stopped7d,
      successRatePct,
      byReason,
      consecutiveErrors: backoff.consecutiveErrors,
      suspended: this.suspended,
      lastError,
      lastFailureKind
    }
  }

  state(userId: number): Record<string, unknown> {
    let row = this.repo.state(userId)
    if (!row) {
      this.repo.insertState(
        userId,
        DEFAULTS.intervalMin,
        DEFAULTS.quietStart,
        DEFAULTS.quietEnd,
        DEFAULTS.dailyLimit,
        DEFAULTS.maxSteps,
        today()
      )
      row = this.repo.state(userId)
    }
    if (!row) throw new Error('心跳状态初始化失败')
    const next = row.next_wake_at ? Date.parse(row.next_wake_at) : null
    const provider = this.providers.get()
    const lastPhaseRow = this.store.db.prepare('SELECT last_phase_dates FROM heartbeat_state WHERE user_id = ?').get(userId) as
      | { last_phase_dates?: string | null }
      | undefined
    const upcomingPlan = this.getUpcomingPlan(userId)
    return {
      userId,
      enabled: !!row.enabled,
      intervalMin: row.interval_min,
      quietStart: row.quiet_start,
      quietEnd: row.quiet_end,
      dailyLimit: row.daily_limit,
      unlimited: row.daily_limit <= 0,
      maxSteps: row.max_steps,
      nextWakeAt: row.next_wake_at,
      nextReason: row.next_reason,
      nextPlan: row.next_plan,
      nextInSeconds: next ? Math.round((next - Date.now()) / 1000) : null,
      lastRunAt: row.last_run_at,
      lastStatus: row.last_status,
      runsToday: row.runs_date === today() ? row.runs_today : 0,
      runsDate: row.runs_date,
      quiet: this.isQuiet(row),
      providerReady: isProviderReady(provider),
      providerName: provider?.name || null,
      running: this.running.has(userId),
      currentPhase: this.rhythm.currentContextualPhase(),
      lastPhaseDates: safeJsonParse<Record<string, string>>(lastPhaseRow?.last_phase_dates || '{}', {}),
      summaryStatus: this.rhythm.getSummaryStatus(userId),
      phases: RHYTHM_PHASES,
      agendaStats: this.rhythm.agenda.stats(userId),
      upcomingPlan,
      scheduleTimeline: this.rhythm.buildScheduleTimeline(userId, row, upcomingPlan),
      health: this.healthDiagnostics(userId),
      suspended: this.suspended
    }
  }

  private normalizePlan(raw: unknown): HeartbeatPlanSlot[] {
    if (!Array.isArray(raw)) return []
    const cutoff = Date.now() - 5 * 60_000
    const out: HeartbeatPlanSlot[] = []
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const t = Date.parse(String(rec.at || ''))
      if (!Number.isFinite(t) || t <= cutoff) continue
      out.push({
        at: new Date(t).toISOString(),
        label: String(rec.label || '计划唤醒').slice(0, 200),
        ...(rec.phase ? { phase: String(rec.phase) as RhythmPhase } : {}),
        ...(rec.focus ? { focus: String(rec.focus).slice(0, 4000) } : {})
      })
    }
    return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(0, 12)
  }

  setUpcomingPlan(userId: number, slots: HeartbeatPlanSlot[]): HeartbeatPlanSlot[] {
    const cleaned = this.normalizePlan(slots)
    try {
      this.store.setSetting(`heartbeat.plan.${userId}`, cleaned)
    } catch {
      /* plan persistence is best-effort; heartbeat state stays usable */
    }
    return cleaned
  }

  getUpcomingPlan(userId: number): HeartbeatPlanSlot[] {
    try {
      return this.normalizePlan(this.store.getSetting<unknown>(`heartbeat.plan.${userId}`, []))
    } catch {
      return []
    }
  }

  private row(userId: number): HeartbeatStateRow {
    this.state(userId)
    const row = this.repo.state(userId)
    if (!row) throw new Error('心跳状态不存在')
    return row
  }

  updateConfig(userId: number, patch: Partial<HeartbeatConfig>): Record<string, unknown> {
    const cur = this.row(userId)
    const enabled = patch.enabled != null ? !!patch.enabled : !!cur.enabled
    const rawInterval = Number(patch.intervalMin ?? cur.interval_min)
    const intervalMin = Number.isFinite(rawInterval)
      ? Math.max(5, Math.min(24 * 60, Math.round(rawInterval)))
      : cur.interval_min
    const rawLimit = Number(patch.dailyLimit ?? cur.daily_limit)
    // 0 means unlimited; otherwise cap at 96 autonomous runs per day.
    const dailyLimit = Number.isFinite(rawLimit) ? Math.max(0, Math.min(96, Math.round(rawLimit))) : cur.daily_limit
    const rawMaxSteps = Number(patch.maxSteps ?? cur.max_steps)
    const maxSteps = Number.isFinite(rawMaxSteps)
      ? Math.max(3, Math.min(30, Math.round(rawMaxSteps)))
      : cur.max_steps
    const quietStart = isValidHhmm(patch.quietStart) ? patch.quietStart : cur.quiet_start
    const quietEnd = isValidHhmm(patch.quietEnd) ? patch.quietEnd : cur.quiet_end
    this.repo.updateConfig(userId, enabled, intervalMin, dailyLimit, maxSteps, quietStart, quietEnd)
    if (!enabled) {
      this.repo.clearNext(userId)
    } else if (!cur.enabled || !cur.next_wake_at) {
      this.clearBackoff(userId)
      if (!cur.next_wake_at) this.scheduleNext(userId, Date.now() + intervalMin * 60000, '启用后的首次心跳')
    }
    this.repo.audit(
      userId,
      'heartbeat.config',
      JSON.stringify({ enabled, intervalMin, dailyLimit, maxSteps, quietStart, quietEnd })
    )
    return this.state(userId)
  }

  scheduleNext(userId: number, atMs: number, reason: string, plan?: string | null, opts?: { clearBackoff?: boolean }): void {
    this.state(userId)
    this.repo.setNext(userId, new Date(atMs).toISOString(), reason, plan)
    if (opts?.clearBackoff) this.clearBackoff(userId)
  }

  cancelNext(userId: number): Record<string, unknown> {
    this.repo.clearNext(userId)
    this.repo.setLast(userId, nowIso(), 'stopped')
    return this.state(userId)
  }

  private isQuiet(row: HeartbeatStateRow, now = new Date()): boolean {
    return inQuiet(now.toISOString(), row.quiet_start, row.quiet_end)
  }

  preview(userId: number): Record<string, unknown> {
    const s = this.state(userId)
    const row = this.row(userId)
    const due = row.next_wake_at ? Date.parse(row.next_wake_at) <= Date.now() : false
    const limitReached = row.daily_limit > 0 && row.runs_date === today() && row.runs_today >= row.daily_limit
    return {
      ...s,
      due,
      wouldRun: !!row.enabled && due && !this.isQuiet(row) && !limitReached,
      plan:
        [row.next_plan, row.next_reason].filter(Boolean).join('｜') ||
        '盘点组合与记忆，检查证伪条件；有机会就研究并自主交易，否则写研究/日记，并安排下一次。',
      steps: [
        '找回记忆：memory_search + 心跳简报',
        '盘点：组合、行情、待办、预测记分卡',
        '选题：写清验收标准',
        '执行：研究/评价/自主交易/记忆写入',
        '质检：redteam 至少 3 个薄弱点',
        '收尾：复盘教训 + 心跳日记 + 下一次安排'
      ]
    }
  }

  history(userId: number, limit = 30): Record<string, unknown>[] {
    return this.repo.history(userId, limit)
  }

  stop(userId: number): boolean {
    const sid = this.activeSessions.get(userId)
    if (!this.running.has(userId) || !sid) return false
    return this.agent.stop(userId, sid)
  }

  abortAllActive(): void {
    for (const [uid, sid] of [...this.activeSessions.entries()]) {
      try {
        this.agent.stop(uid, sid)
      } catch {
        /* ignore during shutdown */
      }
    }
  }

  async runNow(userId: number, trigger = 'manual', explicitPhase?: RhythmPhase): Promise<Record<string, unknown>> {
    const current = this.row(userId)
    if (this.running.has(userId)) throw new Error('心跳正在运行')
    if (!isProviderReady(this.providers.get())) throw new Error('尚未配置模型供应商，无法运行心跳')
    if (
      current.daily_limit > 0 &&
      current.runs_date === today() &&
      current.runs_today >= current.daily_limit &&
      trigger !== 'manual'
    ) {
      throw new Error('已达到今日心跳上限')
    }
    return this.execute(userId, trigger === 'manual' ? 'manual' : 'schedule', explicitPhase)
  }

  private async execute(
    userId: number,
    trigger: 'manual' | 'schedule',
    explicitPhase?: RhythmPhase,
    summaryTarget?: SummaryTarget | null,
    now?: Date
  ): Promise<Record<string, unknown>> {
    const row = this.row(userId)
    const beforeWakeAt = row.next_wake_at
    const started = nowIso()
    const planText = [row.next_plan, row.next_reason].filter(Boolean).join('｜')
    const runId = this.repo.insertRun(userId, started, trigger, planText)
    this.running.add(userId)
    try {
      let sessionId = ''
      let toolCount = 0
      const artifacts: string[] = []
      let status = 'done'
      let error = ''
      let qualityScore = 0
      let qualityNotes = ''
      let finalText = ''
      let failureKind: FailureKind | undefined
      let retryAfterMs: number | undefined
      let caughtErr: unknown = null
      try {
        const res = await this.rhythm.executePhase({
          userId,
          phase: explicitPhase,
          trigger,
          maxSteps: row.max_steps,
          wakeReason: row.next_reason,
          wakePlan: row.next_plan,
          summaryTarget,
          now,
          onHeartbeatProgress: {
            onSession: (sid) => {
              sessionId = sid
              this.activeSessions.set(userId, sid)
            }
          }
        })
        sessionId = res.sessionId
        toolCount = res.toolCount
        artifacts.push(...res.artifacts)
        finalText = res.finalText
        status = res.status
        error = res.error || ''
        failureKind = res.failureKind
        retryAfterMs = res.retryAfterMs
        if (status === 'error' || status === 'stopped') {
          qualityScore = res.qualityScore != null ? Math.min(45, res.qualityScore) : Math.min(35, toolCount * 2)
          qualityNotes = res.qualityNotes || `运行${status === 'stopped' ? '已中止' : '失败'}：${error || '未完成'}`
        } else if (res.qualityScore != null) {
          qualityScore = res.qualityScore
          const pass = res.qualityScore >= 70
          qualityNotes = res.qualityNotes || `交付质检（${res.phase}）：${qualityScore}/100`
          if (!pass && status === 'done') status = 'low_quality'
        } else {
          qualityScore = res.quietOk ? 85 : Math.min(100, toolCount * 6 + artifacts.length * 20 + (finalText.length > 120 ? 15 : 0))
          const pass = res.quietOk || (toolCount >= 2 && (artifacts.length >= 1 || finalText.length > 60))
          qualityNotes = res.quietOk
            ? `冷静巡检通过（${res.phase}）：${res.finalText.slice(0, 120)}`
            : pass
              ? `通过（${res.phase}）：${toolCount} 次工具调用，${artifacts.length} 个产出`
              : `待关注（${res.phase}）：${toolCount} 次工具调用，${artifacts.length} 个产出`
          if (!pass && status === 'done') status = 'low_quality'
        }
        if (!res.quietOk && (status === 'done' || status === 'low_quality')) {
          if (row.runs_date === today()) this.repo.incrementToday(userId)
          else this.repo.resetToday(userId, today())
        }
      } catch (e) {
        status = 'error'
        error = (e as Error).message
        caughtErr = e
        qualityNotes = `运行失败：${error}`
      }

      let nextAt: string | null = null
      let backoffHandled = false
      if (status === 'stopped') {
        const prev = this.repo.getBackoff(userId)
        // Push next_wake_at forward by at least intervalMin after manual stop so
        // a still-open duePhase window cannot immediately restart in 30 seconds.
        const deferMs = Date.now() + Math.max(15, Number(row.interval_min) || 30) * 60_000
        const deferIso = new Date(deferMs).toISOString()
        this.scheduleNext(userId, deferMs, '上次运行已手动停止（延后自动恢复）', row.next_plan ?? null)
        nextAt = deferIso
        this.repo.setBackoff(userId, {
          consecutiveErrors: prev.consecutiveErrors,
          cooldownUntil: deferIso,
          ...(prev.lastFailureKind ? { lastFailureKind: prev.lastFailureKind } : {}),
          ...(prev.lastError ? { lastError: prev.lastError } : {})
        })
        backoffHandled = true
      } else if (status === 'done') {
        const prev = this.repo.getBackoff(userId)
        this.repo.setBackoff(userId, {
          consecutiveErrors: 0,
          cooldownUntil: null,
          ...(prev.lastFailureKind ? { lastFailureKind: prev.lastFailureKind } : {}),
          ...(prev.lastError ? { lastError: prev.lastError } : {})
        })
      } else if (status === 'error') {
        const classified = classifyFailure(error, caughtErr)
        const kind: FailureKind = failureKind || classified.failureKind
        const effectiveRetryAfterMs = retryAfterMs ?? classified.retryAfterMs
        const prev = this.repo.getBackoff(userId)
        if (kind === 'billing') {
          const waitMs = Math.max(3600_000, effectiveRetryAfterMs || 12 * 3600_000)
          const wakeAt = new Date(Date.now() + waitMs)
          this.scheduleNext(
            userId,
            wakeAt.getTime(),
            '模型鉴权或订阅异常（已暂停自动重试，请在设置检查 API Key / 账单）',
            row.next_plan ?? null
          )
          nextAt = wakeAt.toISOString()
          this.repo.setBackoff(userId, {
            consecutiveErrors: prev.consecutiveErrors + 1,
            lastFailureKind: 'billing',
            lastError: error.slice(0, 1000),
            cooldownUntil: nextAt
          })
          qualityNotes = `模型鉴权/订阅异常（请到「设置 → 模型」检查 API Key 或账单，已暂停重试 ${Math.round(waitMs / 3600_000)} 小时）`
          backoffHandled = true
        } else if (kind === 'rate_limit') {
          const waitMs = Math.max(60_000, (effectiveRetryAfterMs || 15 * 60_000) + 120_000)
          const wakeAt = new Date(Date.now() + waitMs)
          this.scheduleNext(
            userId,
            wakeAt.getTime(),
            '模型额度限流退避（重置后自动恢复）',
            row.next_plan ?? null
          )
          nextAt = wakeAt.toISOString()
          this.repo.setBackoff(userId, {
            consecutiveErrors: prev.consecutiveErrors,
            lastFailureKind: 'rate_limit',
            lastError: error.slice(0, 1000),
            cooldownUntil: nextAt
          })
          qualityNotes = `额度限流退避（${Math.round(waitMs / 60000)} 分钟后自动恢复）`
          backoffHandled = true
        } else {
          const consecutiveErrors = prev.consecutiveErrors + 1
          const baseInterval = Math.max(Number(row.interval_min) || 30, 30)
          const backoffMin = Math.min(
            180,
            baseInterval * Math.pow(2, Math.min(3, consecutiveErrors - 1))
          )
          let wakeMs = Date.now() + backoffMin * 60_000
          let wakeReason = `连续失败退避（${backoffMin} 分钟后自动重试）`
          let wakePlan: string | null = row.next_plan ?? null
          if (inQuiet(new Date(wakeMs).toISOString(), row.quiet_start, row.quiet_end)) {
            const nextPhase = this.rhythm.computeNextPhaseWakeAt()
            wakeMs = nextPhase.atMs
            wakeReason = nextPhase.reason
            wakePlan = null
          }
          const wakeIso = new Date(wakeMs).toISOString()
          this.scheduleNext(userId, wakeMs, wakeReason, wakePlan)
          nextAt = wakeIso
          this.repo.setBackoff(userId, {
            consecutiveErrors,
            lastFailureKind: kind,
            lastError: error.slice(0, 1000),
            cooldownUntil: wakeIso
          })
          if (!qualityNotes.includes('失败')) {
            qualityNotes = `运行失败（${kind}）：${error.slice(0, 200)}`
          }
          backoffHandled = true
        }
      }

      if (!backoffHandled) {
        const afterWakeAt = this.row(userId).next_wake_at
        nextAt = afterWakeAt
        const rescheduledDuringRun = afterWakeAt !== beforeWakeAt
        // Only consume/replace the wake we started with. If the agent called
        // schedule_heartbeat during the run, keep its newly planned next wake.
        if (!rescheduledDuringRun && (!nextAt || Date.parse(nextAt) <= Date.now())) {
          const plan = this.rhythm.pickNextWakePlan(userId, row.interval_min, row.quiet_start, row.quiet_end)
          this.scheduleNext(userId, plan.atMs, plan.reason, plan.plan ?? null)
          nextAt = this.row(userId).next_wake_at
        }
      }
      try {
        this.appendJournal(userId, runId, status, toolCount, artifacts, finalText, nextAt)
      } catch {
        /* journal is best-effort */
      }
      this.repo.finishRun(
        runId,
        nowIso(),
        status,
        JSON.stringify({ trigger, sessionId }),
        JSON.stringify(artifacts),
        toolCount,
        qualityScore,
        qualityNotes,
        nextAt,
        error || null
      )
      this.repo.setLast(userId, nowIso(), status)
      this.repo.notify(
        userId,
        'heartbeat',
        status === 'done' ? '节律巡检完成' : status === 'low_quality' ? '节律运行待完善' : '节律异常',
        qualityNotes
      )
      return this.repo.run(runId)
    } finally {
      this.running.delete(userId)
      this.activeSessions.delete(userId)
    }
  }

  private appendJournal(
    userId: number,
    runId: number,
    status: string,
    toolCount: number,
    artifacts: string[],
    text: string,
    nextAt: string | null
  ): void {
    const d = new Date()
    const day = bjDate(d)
    const y = day.slice(0, 4)
    const m = day.slice(5, 7)
    const rel = `journal/heartbeat/${y}/${m}/${day}.md`
    let exists = true
    try {
      this.brain.read(rel)
    } catch {
      exists = false
    }
    const body = `## ${bjDateTime(Date.now()).slice(11, 16)} · 心跳 #${runId}
- 状态：${status}
- 工具调用：${toolCount}
- 产出：${artifacts.length ? artifacts.join('、') : '无'}
- 摘要：${(text || '').replace(/\s+/g, ' ').slice(0, 300)}
- 下一次：${nextAt ? bjDateTime(Date.parse(nextAt)) : '未安排'}
`
    if (!exists) {
      this.brain.write(
        rel,
        `---\ntype: heartbeat\ntitle: 心跳日记 ${day}\ndate: ${day}\nupdated: ${day}\n---\n\n# 心跳日记 ${day}\n\n${body}`,
        userId,
        { mode: 'create', checkDuplicate: false }
      )
    } else {
      this.brain.append(rel, body, userId)
    }
  }

  startScheduler(): void {
    if (this.timer) return
    this.recoverStaleRuns()
    this.timer = setInterval(() => {
      void this.tick()
    }, 30_000)
    this.timer.unref?.()
    this.bootTimer = setTimeout(() => {
      this.bootTimer = null
      void this.tick()
    }, 8000)
    this.bootTimer.unref?.()
  }

  stopScheduler(): void {
    if (this.bootTimer) clearTimeout(this.bootTimer)
    this.bootTimer = null
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.resumeTimer) clearTimeout(this.resumeTimer)
    this.resumeTimer = null
    this.abortAllActive()
  }

  async stopSchedulerAndWait(timeoutMs = 5000): Promise<void> {
    this.stopScheduler()
    const deadline = Date.now() + timeoutMs
    while (this.running.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80))
    }
  }

  async tick(now = new Date()): Promise<void> {
    if (this.suspended) return
    if (!this.store.db.open) return
    const nowMs = now.getTime()
    const rows = this.repo.dueStates()
    for (const row of rows) {
      if (this.suspended || !this.store.db.open) break
      const userId = Number(row.user_id)
      if (this.running.has(userId)) continue
      const backoff = this.repo.getBackoff(userId)
      if (backoff.cooldownUntil && Date.parse(backoff.cooldownUntil) > nowMs) continue
      if (row.last_status === 'stopped' && !row.next_wake_at) continue
      if (this.isQuiet(row, now)) {
        if (row.next_wake_at && Date.parse(row.next_wake_at) <= nowMs) {
          const end = row.quiet_end.split(':').map(Number)
          const bjNow = new Date(nowMs + 8 * 3600_000)
          const target = new Date(bjNow)
          target.setUTCHours(end[0], end[1] || 0, 0, 0)
          if (target.getTime() <= bjNow.getTime()) target.setUTCDate(target.getUTCDate() + 1)
          this.scheduleNext(userId, target.getTime() - 8 * 3600_000, '安静时段顺延到结束后')
        }
        continue
      }
      if (row.daily_limit > 0 && row.runs_date === bjDate(now) && row.runs_today >= row.daily_limit) continue
      if (!isProviderReady(this.providers.get())) continue
      const dueSummary = this.rhythm.resolveDueSummary(userId, now)
      // Overdue missed weekly/monthly summaries catch up even if next_wake_at points further out,
      // as long as backoff cooldown, quiet hours, enabled state, and provider readiness all pass.
      const isOverdueSummary = !!dueSummary?.catchUp
      if (!isOverdueSummary && row.next_wake_at && Date.parse(row.next_wake_at) > nowMs) continue
      const duePhase: RhythmPhase | null = dueSummary ? 'weekly_monthly' : this.rhythm.determineDuePhase(userId, now)
      const timeDue = !!(row.next_wake_at && Date.parse(row.next_wake_at) <= nowMs)
      let phase: RhythmPhase | undefined = duePhase || undefined
      if (!duePhase && timeDue) {
        try {
          const replenished = this.rhythm.agenda.replenishAutoBacklog(userId)
          const stats = this.rhythm.agenda.stats(userId)
          if (replenished > 0 || stats.pending > 0 || stats.inProgress > 0) phase = 'research_pulse'
        } catch {
          /* agenda lookup is best-effort */
        }
      }
      if (duePhase || timeDue) {
        try {
          await this.execute(userId, 'schedule', phase, dueSummary, now)
        } catch {
          /* next tick retries */
        }
      }
    }
  }
}
