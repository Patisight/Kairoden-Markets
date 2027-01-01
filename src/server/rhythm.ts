import { AgentService } from './agent'
import { AgendaService, AgentTaskRow } from './agenda'
import { BrainService } from './brain'
import { CognitiveRepository } from './cognitiveRepo'
import { Store } from './db'
import { EvolutionService } from './evolution'
import { RateLimitError } from './llm'
import { MarketService } from './market'
import { ProviderService } from './providers'
import { TradingService } from './trading'
import { bjDate, bjDateTime, nowIso, safeJsonParse, today } from './util'

export type RhythmPhase =
  | 'pre_market'
  | 'intraday_check'
  | 'post_close'
  | 'evening_research'
  | 'weekly_monthly'
  | 'research_pulse'

export interface IntelRadarPort {
  scanUniverse(
    userId: number,
    opts?: { totalTimeoutMs?: number; concurrency?: number; signal?: AbortSignal }
  ): Promise<{
    scannedCodes: string[]
    ingestedA: number
    filteredNoise: number
    errors: unknown[]
    duplicates?: number
  }>
  lastStats?(): { lastScanAt: string | null }
}

export type FailureKind = 'rate_limit' | 'billing' | 'timeout' | 'network' | 'other'

export function classifyFailure(
  errText: string,
  errObj?: unknown
): { failureKind: FailureKind; retryAfterMs?: number } {
  if (errObj instanceof RateLimitError) {
    return { failureKind: 'rate_limit', retryAfterMs: errObj.retryAfterMs }
  }
  const extra = errObj instanceof Error ? errObj.message : typeof errObj === 'string' ? errObj : ''
  const text = [String(errText || ''), extra].filter(Boolean).join(' ')
  if (/\b401\b|\b403\b|permission_error|subscription ended|payment method|invalid api key|unauthorized|鉴权失败|余额不足|欠费/i.test(text)) {
    return { failureKind: 'billing', retryAfterMs: 12 * 3600_000 }
  }
  if (/GoUsageLimitError|usage limit|rate limit|限流|(?:status|http|返回|失败|error|code)[^\d\n]{0,12}\b429\b|\b429\b[^\n]{0,24}(?:too many|rate|limit|usage)/i.test(text)) {
    let retryAfterMs = 15 * 60_000
    const resetMatch = text.match(
      /\bresets?\s+in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\s*)+)/i
    )
    if (resetMatch) {
      let durationMs = 0
      const tokens = [...resetMatch[1].matchAll(/(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi)]
      for (const token of tokens) {
        const value = Number(token[1])
        const unit = token[2].toLowerCase()
        if (!Number.isFinite(value)) continue
        if (unit === 'd' || unit.startsWith('day')) durationMs += value * 24 * 3600_000
        else if (unit === 'h' || unit.startsWith('hour') || unit === 'hr' || unit === 'hrs') durationMs += value * 3600_000
        else if (unit === 'm' || unit.startsWith('min')) durationMs += value * 60_000
        else durationMs += value * 1000
      }
      if (durationMs > 0) retryAfterMs = Math.min(24 * 3600_000, Math.max(60_000, durationMs))
    }
    return { failureKind: 'rate_limit', retryAfterMs }
  }
  if (/已停止|已手动停止/.test(text) && !/超时|timeout|timed out/i.test(text)) {
    return { failureKind: 'other' }
  }
  if (/超时|timeout|timed out|abort/i.test(text)) return { failureKind: 'timeout' }
  if (/fetch failed|econn|enotfound|eai_again|etimedout|err_internet_disconnected|err_connection|err_name_not_resolved|err_network|socket|network|terminated|premature/i.test(text)) {
    return { failureKind: 'network' }
  }
  return { failureKind: 'other' }
}

export interface RhythmPhaseMeta {
  id: RhythmPhase
  label: string
  windowLabel: string
  description: string
}

export const RHYTHM_PHASES: RhythmPhaseMeta[] = [
  { id: 'pre_market', label: '盘前雷达', windowLabel: '交易日 08:30–09:15', description: '核对隔夜A级信号、到期预判与持仓边界' },
  { id: 'intraday_check', label: '盘中风控', windowLabel: '交易日 13:30–14:35', description: '仅在异动(≥4%)或突发A级公告时唤醒深查' },
  { id: 'post_close', label: '收盘复盘', windowLabel: '交易日 15:10–16:00', description: '收益对账、信号入库、预判结算与交易复盘日记' },
  { id: 'evening_research', label: '晚间深研', windowLabel: '交易日 20:00–21:30', description: '多专家子代理并行深挖赛道Beta、企业Alpha与红队反方' },
  { id: 'weekly_monthly', label: '周末/月度进化', windowLabel: '周末 10:00+', description: '实盘风格计分卡、30日漂移审计与规则候选晋升' }
]

const RESEARCH_PULSE_LABEL = '深度投研脉冲'

export interface HeartbeatPlanSlot {
  at: string
  label: string
  phase?: RhythmPhase
  focus?: string
}

export interface ScheduleBand {
  startPct: number
  endPct: number
  label?: string
  startLabel?: string
  endLabel?: string
}

export interface ScheduleNode {
  id?: number
  at: string
  bjTime: string
  dayLabel?: string
  pct: number | null
  phase: string
  status?: string
  summary?: string
  label?: string
  focus?: string
  source?: 'ai_plan' | 'agenda_pulse' | 'market_anchor'
  targetCode?: string | null
  targetName?: string | null
}

export interface ScheduleTimeline {
  windowStart: string
  windowEnd: string
  nowIso: string
  bjDate: string
  quietStart: string
  quietEnd: string
  enabled: boolean
  isQuietNow: boolean
  intervalMin: number
  dailyLimit: number
  unlimited: boolean
  sleepBands: { startPct: number; endPct: number; startLabel: string; endLabel: string }[]
  marketBands: { startPct: number; endPct: number; label: string }[]
  nowPct: number
  pastRuns: { id: number; at: string; bjTime: string; pct: number; phase: string; status: string; summary: string }[]
  upcoming: {
    at: string
    bjTime: string
    dayLabel: string
    pct: number | null
    phase: string
    label: string
    focus: string
    source: 'ai_plan' | 'agenda_pulse' | 'market_anchor'
    targetCode?: string | null
    targetName?: string | null
  }[]
}

export function phaseLabel(phase: RhythmPhase): string {
  if (phase === 'research_pulse') return RESEARCH_PULSE_LABEL
  return RHYTHM_PHASES.find((p) => p.id === phase)?.label || phase
}

function phaseTimeoutMs(phase: RhythmPhase): number {
  if (phase === 'evening_research' || phase === 'research_pulse') return 900_000
  if (phase === 'pre_market' || phase === 'post_close' || phase === 'weekly_monthly') return 600_000
  return 480_000
}

function hhmmToMinutes(s: string): number {
  const m = s.match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return 0
  return Number(m[1]) * 60 + Number(m[2])
}

function withinQuiet(s: string, quietStart: string, quietEnd: string): boolean {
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

function bjClock(d = new Date()): { date: string; dayOfWeek: number; hhmm: number; isoWeek: string } {
  const bj = new Date(d.getTime() + 8 * 3600_000)
  const date = bj.toISOString().slice(0, 10)
  const dayOfWeek = bj.getUTCDay()
  const hhmm = bj.getUTCHours() * 60 + bj.getUTCMinutes()
  // ISO-8601 week numbering: shift to Thursday of the same ISO week.
  const thu = new Date(Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate()))
  const isoDay = thu.getUTCDay() || 7
  thu.setUTCDate(thu.getUTCDate() + 4 - isoDay)
  const isoYear = thu.getUTCFullYear()
  const yearStart = Date.UTC(isoYear, 0, 1)
  const week = Math.ceil(((thu.getTime() - yearStart) / 86400_000 + 1) / 7)
  const isoWeek = `${isoYear}-W${String(week).padStart(2, '0')}`
  return { date, dayOfWeek, hhmm, isoWeek }
}

function bjStartOfDayMs(ms: number): number {
  const bj = new Date(ms + 8 * 3600_000)
  return Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate()) - 8 * 3600_000
}

function bjDayOfWeek(ms: number): number {
  return new Date(ms + 8 * 3600_000).getUTCDay()
}

function fmtMinutes(min: number): string {
  if (min >= 1440) return '24:00'
  const h = Math.floor(min / 60)
  const m = Math.round(min % 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function bjClockLabel(ms: number): string {
  return bjDateTime(ms).slice(11, 16)
}

export class RhythmService {
  store: Store
  agent: AgentService
  brain: BrainService
  providers: ProviderService
  market: MarketService
  trading: TradingService
  evolution: EvolutionService
  cognitive: CognitiveRepository
  agenda: AgendaService
  intelRadar?: IntelRadarPort

  constructor(opts: {
    store: Store
    agent: AgentService
    brain: BrainService
    providers: ProviderService
    market: MarketService
    trading: TradingService
    evolution?: EvolutionService
    cognitive?: CognitiveRepository
    agenda?: AgendaService
    intelRadar?: IntelRadarPort
  }) {
    this.store = opts.store
    this.agent = opts.agent
    this.brain = opts.brain
    this.providers = opts.providers
    this.market = opts.market
    this.trading = opts.trading
    this.cognitive = opts.cognitive || new CognitiveRepository(opts.store)
    this.evolution = opts.evolution || new EvolutionService({ store: opts.store, performance: opts.agent.performance, trading: opts.trading })
    this.agenda = opts.agenda || new AgendaService(opts.store)
    this.intelRadar = opts.intelRadar
  }

  setIntelRadar(radar: IntelRadarPort): void {
    this.intelRadar = radar
  }

  private readPlanSlots(userId: number): HeartbeatPlanSlot[] {
    let raw: unknown = []
    try {
      raw = this.store.getSetting<unknown>(`heartbeat.plan.${userId}`, [])
    } catch {
      return []
    }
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

  buildScheduleTimeline(
    userId: number,
    row: { enabled?: number | boolean; interval_min: number; quiet_start: string; quiet_end: string; daily_limit: number; next_wake_at: string | null; next_reason: string | null; next_plan: string | null },
    upcomingPlan: HeartbeatPlanSlot[] = []
  ): ScheduleTimeline {
    const now = new Date()
    const nowMs = now.getTime()
    const dayStart = bjStartOfDayMs(nowMs)
    const dayMs = 86400_000
    const dayEnd = dayStart + dayMs
    const bjToday = bjDate(now)
    const quietStart = row.quiet_start
    const quietEnd = row.quiet_end
    const pctOf = (ms: number): number => Math.min(100, Math.max(0, ((ms - dayStart) / dayMs) * 100))
    const dayInfo = (ms: number): { dayLabel: string; pct: number | null; bjTime: string } => {
      const offset = Math.round((bjStartOfDayMs(ms) - dayStart) / dayMs)
      return {
        dayLabel: offset <= 0 ? '今日' : offset === 1 ? '明日' : '后日',
        pct: offset === 0 ? pctOf(ms) : null,
        bjTime: bjClockLabel(ms)
      }
    }

    const sMin = hhmmToMinutes(quietStart)
    const eMin = hhmmToMinutes(quietEnd)
    const sleepBands: ScheduleTimeline['sleepBands'] = []
    if (sMin !== eMin) {
      if (sMin < eMin) {
        sleepBands.push({ startPct: (sMin / 1440) * 100, endPct: (eMin / 1440) * 100, startLabel: fmtMinutes(sMin), endLabel: fmtMinutes(eMin) })
      } else {
        sleepBands.push({ startPct: 0, endPct: (eMin / 1440) * 100, startLabel: '00:00', endLabel: fmtMinutes(eMin) })
        sleepBands.push({ startPct: (sMin / 1440) * 100, endPct: 100, startLabel: fmtMinutes(sMin), endLabel: '24:00' })
      }
    }

    const marketBands: ScheduleTimeline['marketBands'] = []
    const todayDow = bjDayOfWeek(nowMs)
    if (todayDow >= 1 && todayDow <= 5) {
      marketBands.push({ startPct: (570 / 1440) * 100, endPct: (690 / 1440) * 100, label: '上午盘 09:30–11:30' })
      marketBands.push({ startPct: (780 / 1440) * 100, endPct: (900 / 1440) * 100, label: '下午盘 13:00–15:00' })
    }

    const pastRuns: ScheduleTimeline['pastRuns'] = []
    const rhythmTimestamps: number[] = []
    try {
      const rhythmRows = this.store.db
        .prepare(
          'SELECT id, phase, status, summary, started_at FROM rhythm_runs WHERE user_id = ? AND (run_date = ? OR substr(started_at,1,10) = ?) ORDER BY started_at ASC'
        )
        .all(userId, bjToday, bjToday) as { id: number; phase: string; status: string; summary: string | null; started_at: string }[]
      for (const run of rhythmRows) {
        const t = Date.parse(run.started_at)
        if (!Number.isFinite(t)) continue
        rhythmTimestamps.push(t)
        pastRuns.push({
          id: run.id,
          at: run.started_at,
          bjTime: bjClockLabel(t),
          pct: pctOf(t),
          phase: run.phase,
          status: run.status,
          summary: String(run.summary || '').slice(0, 160)
        })
      }
      const hbRows = this.store.db
        .prepare(
          'SELECT id, status, plan, quality_notes, started_at FROM heartbeat_runs WHERE user_id = ? AND substr(started_at,1,10) = ? ORDER BY started_at ASC'
        )
        .all(userId, bjToday) as { id: number; status: string; plan: string | null; quality_notes: string | null; started_at: string }[]
      for (const run of hbRows) {
        const t = Date.parse(run.started_at)
        if (!Number.isFinite(t)) continue
        if (rhythmTimestamps.some((rt) => Math.abs(rt - t) <= 30_000)) continue
        pastRuns.push({
          id: run.id,
          at: run.started_at,
          bjTime: bjClockLabel(t),
          pct: pctOf(t),
          phase: 'heartbeat',
          status: run.status,
          summary: String(run.quality_notes || run.plan || '').slice(0, 160)
        })
      }
    } catch {
      /* timeline history is best-effort */
    }
    pastRuns.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))

    const horizon = nowMs + 36 * 3600_000
    const candidates: ScheduleTimeline['upcoming'] = []
    const scheduledMs: number[] = []
    const within12 = (ms: number): boolean => scheduledMs.some((x) => Math.abs(x - ms) < 12 * 60_000)
    const pushNode = (ms: number, node: Omit<ScheduleTimeline['upcoming'][number], 'at' | 'bjTime' | 'dayLabel' | 'pct'>): void => {
      if (!Number.isFinite(ms) || ms <= nowMs || ms > horizon) return
      if (within12(ms)) return
      scheduledMs.push(ms)
      const info = dayInfo(ms)
      candidates.push({ at: new Date(ms).toISOString(), bjTime: info.bjTime, dayLabel: info.dayLabel, pct: info.pct, ...node })
    }

    for (const slot of upcomingPlan) {
      const t = Date.parse(slot.at)
      if (!Number.isFinite(t)) continue
      pushNode(t, {
        phase: slot.phase || 'research_pulse',
        label: slot.label || 'AI 计划唤醒',
        focus: slot.focus || '',
        source: 'ai_plan',
        targetCode: null,
        targetName: null
      })
    }
    if (row.next_wake_at) {
      const t = Date.parse(row.next_wake_at)
      if (Number.isFinite(t)) {
        pushNode(t, {
          phase: 'scheduled',
          label: row.next_reason || '已排定唤醒',
          focus: row.next_plan || '',
          source: 'ai_plan',
          targetCode: null,
          targetName: null
        })
      }
    }

    const anchorsByDay = (
      dow: number
    ): { hh: number; mm: number; phase: RhythmPhase; label?: string }[] =>
      dow === 0 || dow === 6
        ? [
            { hh: 10, mm: 0, phase: 'weekly_monthly', label: '周末复盘与进化审计' },
            { hh: 15, mm: 30, phase: 'research_pulse', label: '周末专题深研' },
            { hh: 20, mm: 0, phase: 'research_pulse', label: '周末总结与下周预案' }
          ]
        : [
            { hh: 8, mm: 45, phase: 'pre_market' },
            { hh: 13, mm: 45, phase: 'intraday_check' },
            { hh: 15, mm: 15, phase: 'post_close' },
            { hh: 20, mm: 15, phase: 'evening_research' }
          ]
    for (let offsetDay = 0; offsetDay <= 2; offsetDay++) {
      const base = dayStart + offsetDay * dayMs
      for (const anchor of anchorsByDay(bjDayOfWeek(base + 12 * 3600_000))) {
        const t = base + anchor.hh * 3600_000 + anchor.mm * 60_000
        if (t <= nowMs || t > horizon) continue
        if (withinQuiet(new Date(t).toISOString(), quietStart, quietEnd)) continue
        const meta = RHYTHM_PHASES.find((p) => p.id === anchor.phase)
        pushNode(t, {
          phase: anchor.phase,
          label: anchor.label || meta?.label || phaseLabel(anchor.phase),
          focus: meta?.description || anchor.label || '',
          source: 'market_anchor',
          targetCode: null,
          targetName: null
        })
      }
    }

    let openTasks: AgentTaskRow[] = []
    try {
      openTasks = this.agenda.list(userId, { status: 'pending', limit: 12 })
      if (!openTasks.length) openTasks = this.agenda.list(userId, { status: 'in_progress', limit: 12 })
    } catch {
      openTasks = []
    }
    if (openTasks.length) {
      const step = Math.max(20, Number(row.interval_min) || 30) * 60_000
      let idx = 0
      for (let t = nowMs + step; t <= horizon && candidates.length < 10; t += step) {
        if (withinQuiet(new Date(t).toISOString(), quietStart, quietEnd)) continue
        if (within12(t)) continue
        const task = openTasks[idx % openTasks.length]
        idx += 1
        pushNode(t, {
          phase: 'research_pulse',
          label: RESEARCH_PULSE_LABEL,
          focus: task?.title || '自主研究脉冲',
          source: 'agenda_pulse',
          targetCode: task?.target_code ?? null,
          targetName: task?.target_name ?? null
        })
      }
    }

    candidates.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))

    return {
      windowStart: new Date(dayStart).toISOString(),
      windowEnd: new Date(dayEnd).toISOString(),
      nowIso: now.toISOString(),
      bjDate: bjToday,
      quietStart,
      quietEnd,
      enabled: !!row.enabled,
      isQuietNow: withinQuiet(now.toISOString(), quietStart, quietEnd),
      intervalMin: row.interval_min,
      dailyLimit: row.daily_limit,
      unlimited: row.daily_limit <= 0,
      sleepBands,
      marketBands,
      nowPct: pctOf(nowMs),
      pastRuns,
      upcoming: candidates.slice(0, 10)
    }
  }

  determineDuePhase(userId: number, now = new Date()): RhythmPhase | null {
    const { date, dayOfWeek, hhmm, isoWeek } = bjClock(now)
    const row = this.store.db.prepare('SELECT last_phase_dates FROM heartbeat_state WHERE user_id = ?').get(userId) as
      | { last_phase_dates?: string | null }
      | undefined
    const done = safeJsonParse<Record<string, string>>(row?.last_phase_dates || '{}', {})

    // Weekend review (Sat/Sun 10:00+)
    if (dayOfWeek === 0 || dayOfWeek === 6) {
      if (hhmm >= 10 * 60 && done.weekly_monthly !== isoWeek) return 'weekly_monthly'
      return null
    }

    if (hhmm >= 8 * 60 + 30 && hhmm <= 9 * 60 + 20 && done.pre_market !== date) return 'pre_market'
    if (hhmm >= 13 * 60 + 30 && hhmm <= 14 * 60 + 40 && done.intraday_check !== date) return 'intraday_check'
    if (hhmm >= 15 * 60 + 10 && hhmm <= 16 * 60 + 30 && done.post_close !== date) return 'post_close'
    if (hhmm >= 20 * 60 && hhmm <= 22 * 60 && done.evening_research !== date) return 'evening_research'
    return null
  }

  currentContextualPhase(now = new Date()): RhythmPhase {
    const { dayOfWeek, hhmm } = bjClock(now)
    if (dayOfWeek === 0 || dayOfWeek === 6) return 'weekly_monthly'
    if (hhmm < 11 * 60 + 30) return 'pre_market'
    if (hhmm < 15 * 60) return 'intraday_check'
    if (hhmm < 18 * 60 + 30) return 'post_close'
    return 'evening_research'
  }

  markPhaseDone(userId: number, phase: RhythmPhase, now = new Date()): void {
    const { date, isoWeek } = bjClock(now)
    const row = this.store.db.prepare('SELECT last_phase_dates FROM heartbeat_state WHERE user_id = ?').get(userId) as
      | { last_phase_dates?: string | null }
      | undefined
    const map = safeJsonParse<Record<string, string>>(row?.last_phase_dates || '{}', {})
    map[phase] = phase === 'weekly_monthly' ? isoWeek : date
    this.store.db
      .prepare('UPDATE heartbeat_state SET last_phase_dates = ? WHERE user_id = ?')
      .run(JSON.stringify(map), userId)
  }

  computeNextPhaseWakeAt(now = new Date()): { atMs: number; reason: string } {
    const bjMs = now.getTime() + 8 * 3600_000
    const weekdaySlots = [
      { hh: 8, mm: 45, label: '盘前雷达 (08:45)' },
      { hh: 13, mm: 45, label: '盘中风控巡检 (13:45)' },
      { hh: 15, mm: 15, label: '收盘复盘与对账 (15:15)' },
      { hh: 20, mm: 15, label: '晚间多视角深度投研 (20:15)' }
    ]
    const weekendSlots = [
      { hh: 10, mm: 0, label: '周末复盘与进化审计 (10:00)' },
      { hh: 15, mm: 30, label: '周末专题深研 (15:30)' },
      { hh: 20, mm: 0, label: '周末总结与下周预案 (20:00)' }
    ]
    for (let offsetDay = 0; offsetDay <= 3; offsetDay++) {
      const targetBj = new Date(bjMs + offsetDay * 86400_000)
      const dow = targetBj.getUTCDay()
      const slots = dow === 6 || dow === 0 ? weekendSlots : weekdaySlots
      for (const s of slots) {
        const utcMs =
          Date.UTC(targetBj.getUTCFullYear(), targetBj.getUTCMonth(), targetBj.getUTCDate(), s.hh, s.mm, 0) - 8 * 3600_000
        if (utcMs > now.getTime() + 60_000) {
          return { atMs: utcMs, reason: s.label }
        }
      }
    }
    return { atMs: now.getTime() + 4 * 3600_000, reason: '按节律唤醒巡检' }
  }

  /**
   * Choose the next wake for the heartbeat. When an open agenda task exists we
   * keep the pulse cadence (at most `intervalMin` away) instead of idling until
   * the next ritual window; otherwise we fall back to the next ritual slot.
   */
  pickNextWakePlan(
    userId: number,
    intervalMin: number,
    quietStart: string,
    quietEnd: string,
    now = new Date()
  ): { atMs: number; reason: string; plan?: string | null } {
    try {
      this.agenda.replenishAutoBacklog(userId)
    } catch {
      /* replenishment is best-effort */
    }
    const nextPhase = this.computeNextPhaseWakeAt(now)
    let task: AgentTaskRow | null = null
    try {
      task = this.agenda.pickNext(userId)
    } catch {
      task = null
    }
    let fallback: { atMs: number; reason: string; plan?: string | null }
    if (!task || withinQuiet(now.toISOString(), quietStart, quietEnd)) {
      fallback = nextPhase
    } else {
      const intervalAt = now.getTime() + Math.max(1, Number(intervalMin) || 30) * 60_000
      let atMs = Math.min(nextPhase.atMs, intervalAt)
      if (withinQuiet(new Date(atMs).toISOString(), quietStart, quietEnd)) atMs = nextPhase.atMs
      fallback = {
        atMs,
        reason: '议程续研：' + task.title,
        plan: task.rationale || nextPhase.reason
      }
    }

    // Respect the AI's own multi-slot plan when it wants to wake earlier than
    // (or exactly at) the deterministic default, as long as it is not in quiet hours.
    const planned = this.readPlanSlots(userId).find((slot) => Date.parse(slot.at) > now.getTime())
    if (planned) {
      const plannedMs = Date.parse(planned.at)
      if (
        Number.isFinite(plannedMs) &&
        plannedMs <= fallback.atMs &&
        !withinQuiet(new Date(plannedMs).toISOString(), quietStart, quietEnd)
      ) {
        return {
          atMs: plannedMs,
          reason: `AI 预排：${planned.label}`,
          plan: planned.focus || fallback.plan || planned.label
        }
      }
    }
    return fallback
  }

  listRuns(limit = 30, userId?: number): Record<string, unknown>[] {
    if (userId != null && Number.isFinite(userId)) {
      return this.store.db
        .prepare('SELECT * FROM rhythm_runs WHERE user_id = ? ORDER BY id DESC LIMIT ?')
        .all(userId, limit) as Record<string, unknown>[]
    }
    return this.store.db.prepare('SELECT * FROM rhythm_runs ORDER BY id DESC LIMIT ?').all(limit) as Record<
      string,
      unknown
    >[]
  }

  /**
   * Executes one full bionic phase cycle:
   * 1. Deterministic pre-steps (snapshot, signal radar, due predictions, anomaly detection)
   * 2. Fast quiet-skip during intraday if no material trigger occurred
   * 3. Focused AI execution + rhythm_runs audit trail
   */
  async executePhase(opts: {
    userId: number
    phase?: RhythmPhase
    trigger?: 'manual' | 'schedule'
    maxSteps?: number
    wakeReason?: string | null
    wakePlan?: string | null
    onHeartbeatProgress?: {
      onSession?: (sessionId: string) => void
    }
  }): Promise<{
    rhythmRunId: number
    phase: RhythmPhase
    sessionId: string
    status: string
    toolCount: number
    artifacts: string[]
    finalText: string
    quietOk: boolean
    error?: string
    failureKind?: FailureKind
    retryAfterMs?: number
  }> {
    const trigger = opts.trigger || 'manual'
    const phase = opts.phase || this.currentContextualPhase()
    const started = nowIso()
    const rr = this.store.db
      .prepare(
        'INSERT INTO rhythm_runs (user_id, phase, run_date, trigger, trigger_type, status, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(opts.userId, phase, bjDate(), trigger, trigger, 'running', started)
    const rhythmRunId = Number(rr.lastInsertRowid)

    let radarSummary = '未扫描'
    let anomalyCodes: { code: string; name: string; changePct: number }[] = []
    let newA = 0
    let preStepDegraded = false
    try {
      // Deterministic Step A: sync snapshots on post_close & weekly
      if (phase === 'post_close' || phase === 'weekly_monthly') {
        await this.trading.snapshotAll().catch(() => undefined)
      }
      // Deterministic Step B: scan A-grade signal radar
      const lastScanMs = ((): number => {
        try {
          const fromStats = this.intelRadar?.lastStats?.()?.lastScanAt
          if (fromStats) {
            const t = Date.parse(fromStats)
            if (Number.isFinite(t)) return t
          }
        } catch {
          /* fall through to app_meta */
        }
        try {
          const row = this.store.db
            .prepare("SELECT value FROM app_meta WHERE key = 'intel_radar_last_stats'")
            .get() as { value?: string | null } | undefined
          if (row?.value) {
            const parsed = JSON.parse(row.value) as { lastScanAt?: string | null }
            const t = parsed?.lastScanAt ? Date.parse(parsed.lastScanAt) : NaN
            if (Number.isFinite(t)) return t
          }
        } catch {
          /* telemetry fallback is best-effort */
        }
        return 0
      })()
      let shouldScan = phase === 'pre_market' || phase === 'intraday_check' || phase === 'post_close'
      if (shouldScan) {
        // Skip a fresh scan within 15 minutes to avoid repeated full-universe sweeps.
        if (lastScanMs && Date.now() - lastScanMs < 15 * 60_000) shouldScan = false
      } else if (phase === 'research_pulse') {
        shouldScan = !lastScanMs || Date.now() - lastScanMs > 2 * 3600_000
      }
      if (this.intelRadar && shouldScan) {
        const scan = await this.intelRadar
          .scanUniverse(opts.userId, { totalTimeoutMs: 60_000, concurrency: 4 })
          .catch((e) => {
            preStepDegraded = true
            return {
              scannedCodes: [],
              ingestedA: 0,
              filteredNoise: 0,
              errors: [(e as Error).message]
            }
          })
        newA = scan.ingestedA
        if (scan.scannedCodes.length === 0 && scan.errors.length > 0) preStepDegraded = true
        radarSummary = `扫描 ${scan.scannedCodes.length} 只核心/自选股，新入库 A级事件 ${scan.ingestedA} 条，过滤噪声 ${scan.filteredNoise} 条`
      }
      // Deterministic Step C: check intraday price anomalies on held stocks
      if (phase === 'intraday_check') {
        const sim = this.trading.accounts(opts.userId).find((a) => a.type === 'simulated') || this.trading.accounts(opts.userId)[0]
        if (sim && sim.positions.length) {
          const qs = await this.market.getQuotes(sim.positions.map((p) => p.code)).catch(() => {
            preStepDegraded = true
            return []
          })
          if (!qs.length) preStepDegraded = true
          anomalyCodes = qs
            .filter((q) => Math.abs(q.changePct) >= 4)
            .map((q) => ({ code: q.code, name: q.name, changePct: q.changePct }))
        }
      }
    } catch {
      preStepDegraded = true
      /* pre-steps degrade cleanly */
    }

    // Research pulse: pop the top queued task (replenishing an empty backlog).
    let activeTask: AgentTaskRow | null = null
    if (phase === 'research_pulse') {
      try {
        activeTask = this.agenda.pickNext(opts.userId)
        if (!activeTask) {
          this.agenda.replenishAutoBacklog(opts.userId)
          activeTask = this.agenda.pickNext(opts.userId)
        }
      } catch {
        activeTask = null
      }
    }

    let agendaText = ''
    try {
      agendaText = this.agenda.formatForPrompt(opts.userId, 6)
    } catch {
      agendaText = ''
    }

    // Quiet skip on intraday check when scheduled & nothing urgent moved
    if (phase === 'intraday_check' && trigger === 'schedule' && !preStepDegraded && anomalyCodes.length === 0 && newA === 0) {
      const msg = `盘中冷静巡检：无持仓异动（±4%以内），无新 A 级公告，保持持有不动。（${radarSummary}）`
      const now = nowIso()
      this.store.db
        .prepare("UPDATE rhythm_runs SET status = 'done', summary = ?, quiet_ok = 1, finished_at = ?, ended_at = ? WHERE id = ?")
        .run(msg, now, now, rhythmRunId)
      this.markPhaseDone(opts.userId, phase)
      return {
        rhythmRunId,
        phase,
        sessionId: '',
        status: 'done',
        toolCount: 0,
        artifacts: [],
        finalText: msg,
        quietOk: true
      }
    }

    // Research pulse with an empty queue and no fresh signal: quiet stand-down.
    if (phase === 'research_pulse' && !activeTask && newA === 0) {
      const msg = `深度投研脉冲：当前议程队列为空，雷达无新增 A 级信号，本轮保持观察。（${radarSummary}）`
      const now = nowIso()
      this.store.db
        .prepare("UPDATE rhythm_runs SET status = 'done', summary = ?, quiet_ok = 1, finished_at = ?, ended_at = ? WHERE id = ?")
        .run(msg, now, now, rhythmRunId)
      return {
        rhythmRunId,
        phase,
        sessionId: '',
        status: 'done',
        toolCount: 0,
        artifacts: [],
        finalText: msg,
        quietOk: true
      }
    }

    let duePreds: ReturnType<CognitiveRepository['listDuePredictions']> = []
    let recentSignals: { id: number; stock_code: string | null; stock_name: string | null; title: string; published_at: string }[] = []
    let scorecardText = ''
    let phaseBrief: { systemExtra: string; userPrompt: string }
    let session: ReturnType<AgentService['createSession']>
    try {
      duePreds = this.cognitive.listDuePredictions(today())
      recentSignals = this.store.db
        .prepare(
          "SELECT id, stock_code, stock_name, title, published_at FROM intel_items WHERE deleted_at IS NULL AND signal_grade = 'A' ORDER BY published_at DESC LIMIT 8"
        )
        .all() as { id: number; stock_code: string | null; stock_name: string | null; title: string; published_at: string }[]
      if (phase === 'weekly_monthly') {
        try {
          const sc = this.evolution.computeMonthlyScorecard(opts.userId)
          scorecardText = `\n## 本月实盘风格计分卡（系统实时审计）\n${JSON.stringify(sc, null, 2)}`
        } catch {
          scorecardText = ''
        }
      }
      phaseBrief = this.buildPhasePrompt(phase, {
        radarSummary,
        anomalyCodes,
        duePredsCount: duePreds.length,
        duePreds: duePreds.slice(0, 6),
        recentSignals,
        scorecardText,
        wakeReason: opts.wakeReason || null,
        wakePlan: opts.wakePlan || null,
        agendaText,
        activeTask
      })
      session = this.agent.createSession(
        opts.userId,
        `${phaseLabel(phase)} · ${bjDate(new Date())} ${bjDateTime(Date.now()).slice(11, 16)}`,
        'heartbeat'
      )
      opts.onHeartbeatProgress?.onSession?.(session.id)
    } catch (e) {
      const errMsg = (e as Error).message || '阶段初始化失败'
      const endedAt = nowIso()
      const info = classifyFailure(errMsg, e)
      try {
        this.store.db
          .prepare('UPDATE rhythm_runs SET status = ?, summary = ?, finished_at = ?, ended_at = ?, error = ? WHERE id = ?')
          .run('error', errMsg.slice(0, 600), endedAt, endedAt, errMsg.slice(0, 1000), rhythmRunId)
      } catch {
        /* best-effort error recording */
      }
      return {
        rhythmRunId,
        phase,
        sessionId: '',
        status: 'error',
        toolCount: 0,
        artifacts: [],
        finalText: '',
        quietOk: false,
        error: errMsg,
        failureKind: info.failureKind,
        ...(info.retryAfterMs != null ? { retryAfterMs: info.retryAfterMs } : {})
      }
    }
    if (activeTask) {
      try {
        this.agenda.markInProgress(activeTask.id, session.id)
      } catch {
        /* task bookkeeping is best-effort */
      }
    }

    let toolCount = 0
    const artifacts: string[] = []
    let finalText = ''
    let status = 'done'
    let error = ''
    let caughtErr: unknown = null

    try {
      const budgetSteps =
        phase === 'evening_research' || phase === 'research_pulse'
          ? Math.max(12, Math.min(22, opts.maxSteps || 18))
          : Math.max(10, Math.min(14, opts.maxSteps || 12))
      const first = await this.agent.run({
        userId: opts.userId,
        sessionId: session.id,
        input: phaseBrief.userPrompt,
        mode: 'heartbeat',
        maxSteps: budgetSteps,
        timeoutMs: phaseTimeoutMs(phase),
        systemExtra: phaseBrief.systemExtra,
        title: session.title
      })
      toolCount += first.toolCount
      artifacts.push(...first.artifacts)
      finalText = first.text
      if (first.status === 'error') {
        status = 'error'
        error = first.error || ''
      } else if (first.status === 'stopped') {
        status = 'stopped'
      }

      // If no tools called and failed early, retry gently once
      if (toolCount < 2 && first.status === 'done' && phase !== 'intraday_check') {
        const retry = await this.agent.run({
          userId: opts.userId,
          sessionId: session.id,
          input: '请至少调用 inspect_stock 或记忆检索核验实事，并落地今日对应节律阶段的结论（日记 / 台账 / 预判结算 / 保持不动理由）。',
          mode: 'heartbeat',
          maxSteps: 8,
          timeoutMs: Math.min(phaseTimeoutMs(phase), 600_000),
          systemExtra: phaseBrief.systemExtra
        })
        toolCount += retry.toolCount
        artifacts.push(...retry.artifacts)
        finalText = retry.text || finalText
        if (retry.status === 'error') {
          status = 'error'
          error = retry.error || error
        } else if (retry.status === 'stopped') {
          status = 'stopped'
        }
      }

      if (phase !== 'research_pulse' && status === 'done') this.markPhaseDone(opts.userId, phase)
    } catch (e) {
      status = 'error'
      error = (e as Error).message
      caughtErr = e
    }

    const failureInfo = status === 'error' || error ? classifyFailure(error, caughtErr) : undefined
    const failureKind = failureInfo?.failureKind
    const retryAfterMs = failureInfo?.retryAfterMs

    if (status === 'error' && toolCount === 0) {
      try {
        this.store.db.prepare("UPDATE agent_sessions SET status = 'archived_empty' WHERE id = ?").run(session.id)
      } catch {
        /* archiving empty failed shells is best-effort */
      }
    }

    // Never leave a task stuck in_progress: auto-close on real output, or
    // requeue on error / insufficient output so the next pulse can retry.
    if (activeTask) {
      try {
        const fresh = this.store.db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(activeTask.id) as
          | AgentTaskRow
          | undefined
        if (fresh && fresh.status === 'in_progress') {
          if (status === 'error' || status === 'stopped') {
            this.agenda.requeueOrSkip(
              activeTask.id,
              'pending',
              status === 'stopped'
                ? `研究脉冲被中止，已回收待续：${finalText.replace(/\s+/g, ' ').slice(0, 200)}`
                : `研究脉冲执行异常，待续：${(error || finalText).slice(0, 300)}`
            )
          } else if (status === 'done' && toolCount >= 2 && artifacts.length >= 1) {
            this.agenda.complete(
              activeTask.id,
              `[自动收口] ${finalText.replace(/\s+/g, ' ').slice(0, 300) || '研究脉冲完成'}`,
              artifacts
            )
          } else {
            this.agenda.requeueOrSkip(
              activeTask.id,
              'pending',
              `研究脉冲产出不足，已回收待续：${finalText.replace(/\s+/g, ' ').slice(0, 200)}`
            )
          }
        }
      } catch {
        /* task finalization is best-effort */
      }
    }

    const quietOk =
      !activeTask &&
      !(phase === 'research_pulse' && newA > 0) &&
      !error &&
      toolCount >= 2 &&
      artifacts.length === 0 &&
      /不动|等待|维持|无新增交易/i.test(finalText)
    const endedAt = nowIso()
    this.store.db
      .prepare(
        'UPDATE rhythm_runs SET status = ?, session_id = ?, summary = ?, artifacts = ?, tool_count = ?, decisions_json = ?, quiet_ok = ?, finished_at = ?, ended_at = ?, error = ? WHERE id = ?'
      )
      .run(
        status,
        session.id,
        (finalText || error || '').replace(/\s+/g, ' ').slice(0, 600),
        JSON.stringify(artifacts),
        toolCount,
        JSON.stringify({
          sessionId: session.id,
          toolCount,
          artifacts,
          radarSummary,
          failureKind: failureKind ?? null,
          retryAfterMs: retryAfterMs ?? null
        }),
        quietOk ? 1 : 0,
        endedAt,
        endedAt,
        error || null,
        rhythmRunId
      )

    return {
      rhythmRunId,
      phase,
      sessionId: session.id,
      status,
      toolCount,
      artifacts,
      finalText,
      quietOk,
      error: error || undefined,
      ...(failureKind ? { failureKind } : {}),
      ...(retryAfterMs != null ? { retryAfterMs } : {})
    }
  }

  private buildPhasePrompt(
    phase: RhythmPhase,
    ctx: {
      radarSummary: string
      anomalyCodes: { code: string; name: string; changePct: number }[]
      duePredsCount: number
      duePreds: { id: number; target_name: string | null; claim: string; verify_by: string | null }[]
      recentSignals: { id: number; stock_code: string | null; stock_name: string | null; title: string; published_at: string }[]
      scorecardText: string
      wakeReason: string | null
      wakePlan: string | null
      agendaText: string
      activeTask: AgentTaskRow | null
    }
  ): { systemExtra: string; userPrompt: string } {
    const signalsBlock = ctx.recentSignals.length
      ? ctx.recentSignals.map((s) => `- [${s.published_at.slice(0, 10)}] ${s.stock_name || s.stock_code || ''}：${s.title} (#${s.id})`).join('\n')
      : '（近期暂无新 A 级事件信号）'
    const dueBlock = ctx.duePreds.length
      ? ctx.duePreds.map((p) => `- #${p.id} [${p.target_name || '通用'} 到期 ${p.verify_by}] ${p.claim}`).join('\n')
      : '（暂无到期未结算预判）'

    const wakeBlock = ctx.wakeReason || ctx.wakePlan
      ? `\n## 本次自主唤醒计划\n- 触发原因：${ctx.wakeReason || '按节律巡检'}\n- 自计划议程：${ctx.wakePlan || '（未单独记录，按当前阶段任务执行）'}`
      : ''
    const agendaBlock = `\n## 自主研究议程队列（跨心跳持续任务）\n${ctx.agendaText || '（队列为空）'}`
    const commonExtra = `# 当前仿生节律简报
- 阶段：${phaseLabel(phase)}
- 雷达扫描：${ctx.radarSummary}
- 近期待注意 A 级信号：\n${signalsBlock}
- 到期需结算预判（${ctx.duePredsCount} 条）：\n${dueBlock}${ctx.scorecardText}${wakeBlock}${agendaBlock}`

    if (phase === 'research_pulse') {
      const task = ctx.activeTask
      if (!task) {
        return {
          systemExtra: commonExtra,
          userPrompt: `现在是「${RESEARCH_PULSE_LABEL} (${today()})」。当前没有排队中的研究任务，请快速巡检组合与雷达，若发现值得深挖的线索用 add_research_task 登记，然后结束本轮。`
        }
      }
      const taskLine = `#${task.id} · P${task.priority} · ${task.task_type}${
        task.target_code ? ` · 标的 ${task.target_code}${task.target_name ? `（${task.target_name}）` : ''}` : ''
      }${task.sector ? ` · 板块 ${task.sector}` : ''}`
      return {
        systemExtra: commonExtra,
        userPrompt: `现在是「${RESEARCH_PULSE_LABEL} (${today()})」。本轮聚焦下面这一条持续研究任务，把它真正做完：
## 当前活动任务 ${taskLine}
- 标题：${task.title}
- 研究理由：${task.rationale || '（未记录）'}
请充分利用工具手脚，禁止只做表面元操作：
1. 若涉及个股，先调 inspect_stock 看主营纯度/第0步排雷/同行对比，并按需调 analyze_technicals 做多周期 K 线量化分析（MA/MACD/RSI/KDJ/BOLL/ATR/支撑压力位）；
2. 若需要发现新机会，调 screen_stocks，并配合 get_sector_ranking / get_stock_news / get_announcements 交叉验证；
3. 需要多视角时调 delegate_parallel_research 并发派出 industry_beta / company_alpha / catalyst_notice / redteam；
4. 必须落地真实产出：save_evaluation / save_research / update_thesis / add_prediction（至少一项，禁止空谈）；
5. 若发现新线索，用 add_research_task 登记后续任务；
6. 完成任务后用 complete_research_task 将 #${task.id} 标记 done，并写清 outcome_summary 与 artifact_paths。`
      }
    }

    if (phase === 'pre_market') {
      return {
        systemExtra: commonExtra,
        userPrompt: `现在是「盘前雷达 (${today()})」。请完成：
1. 对到期预测调用 resolve_prediction 或确认尚在观测中；
2. 核对上面列出的隔夜/近期 A 级公告（必要时调 get_announcement_detail 读全文/PDF）；
3. 检查当前持仓各自的证伪边界与今日观察价位，若无触发则写清“盘前维持不动原则”，并将核心要点简记至今日 journal/heartbeat/。`
      }
    }
    if (phase === 'intraday_check') {
      return {
        systemExtra: commonExtra,
        userPrompt: `现在是「盘中风控巡检 (${today()})」。关注异动股：${JSON.stringify(ctx.anomalyCodes)}。
请用 inspect_stock / get_announcements 判断异动是否触发基本面证伪或高赔率低吸机会。无确定信号则不交易并说明原因。`
      }
    }
    if (phase === 'post_close') {
      return {
        systemExtra: commonExtra,
        userPrompt: `现在是「收盘复盘 (${today()})」。收益快照与信号雷达已自动跑完：
1. 对照收盘价、持仓盈亏与证伪边界，若达到严格条件用 place_order 执行，否则严守纪律不乱动；
2. 对任何核心认知变动调 update_thesis；结算到期预判（resolve_prediction）；
3. 写今日投资日记 journal/diary/${today().slice(0, 4)}/${today().slice(5, 7)}/${today()}.md（事实→持仓决策→3条反方→认知增量→明日验证）。`
      }
    }
    if (phase === 'evening_research') {
      return {
        systemExtra: commonExtra,
        userPrompt: `现在是「晚间多视角深度投研 (${today()})」。安静深研，不做短线噪音频繁下单：
请挑选 1–2 个自选/持仓或A级信号标的，先调 inspect_stock 看主营纯度/第0步排雷/同行对比，再调 delegate_parallel_research 并发派出 industry_beta、company_alpha、catalyst_notice、redteam 子代理并行取证，最终形成结构化研究写入 save_research / save_evaluation / update_thesis，并挂 1–2 条可验证预判 add_prediction。`
      }
    }
      return {
        systemExtra: commonExtra,
        userPrompt: `现在是「周末 / 月度进化审计 (${today()})」。请控制取证轮数（最多 5–7 轮核心查询），快速把精力留给总结与落盘：
1. 对比历史相似实盘病例（search_case_memories）与预测命中率；
2. 执行一次 \`consolidate_memory(action="audit")\` 检查记忆新陈代谢：若有相似待合并反思簇则 merge，若有已达标(≥3 实证)且确认合理的反思则 promote_reflection，若有超体积活文档则 rotate 无损冷档；
3. 若本周经辩证对话或跨案例综合已形成长期有效的思想/哲学/导师共识，请调用 \`evolve_philosophy\` 或 \`internalize_mentor_insight\`（写清 before/after 信念、辩证推演与反方质询；自动留存快照可回滚）；若仅需新增或修正规则候选，调用 \`propose_reflection\`；
4. 务必调用 record_retrospective 写一篇本周期深度复盘与下周核心作战观察名单。`
      }
  }
}
