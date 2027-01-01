import { Store } from './db'
import { nowIso } from './util'

export interface HeartbeatBackoffState {
  consecutiveErrors: number
  lastFailureKind?: string
  lastError?: string
  cooldownUntil?: string | null
}

export interface HeartbeatStateRow {
  user_id: number
  enabled: number
  interval_min: number
  quiet_start: string
  quiet_end: string
  daily_limit: number
  max_steps: number
  next_wake_at: string | null
  next_reason: string | null
  next_plan: string | null
  last_run_at: string | null
  last_status: string | null
  runs_today: number
  runs_date: string | null
}

/**
 * Repository for heartbeat persistence. Every statement is a constant with bound
 * parameters; values are never interpolated into SQL text.
 */
export class HeartbeatRepository {
  store: Store

  constructor(store: Store) {
    this.store = store
  }

  state(userId: number): HeartbeatStateRow | undefined {
    return this.store.db
      .prepare('SELECT * FROM heartbeat_state WHERE user_id = ?')
      .get(userId) as HeartbeatStateRow | undefined
  }

  insertState(
    userId: number,
    intervalMin: number,
    quietStart: string,
    quietEnd: string,
    dailyLimit: number,
    maxSteps: number,
    date: string
  ): void {
    this.store.db
      .prepare(
        'INSERT INTO heartbeat_state (user_id, enabled, interval_min, quiet_start, quiet_end, daily_limit, max_steps, runs_today, runs_date) VALUES (?, 0, ?, ?, ?, ?, ?, 0, ?)'
      )
      .run(userId, intervalMin, quietStart, quietEnd, dailyLimit, maxSteps, date)
  }

  updateConfig(
    userId: number,
    enabled: boolean,
    intervalMin: number,
    dailyLimit: number,
    maxSteps: number,
    quietStart: string,
    quietEnd: string
  ): void {
    this.store.db
      .prepare(
        'UPDATE heartbeat_state SET enabled = ?, interval_min = ?, daily_limit = ?, max_steps = ?, quiet_start = ?, quiet_end = ? WHERE user_id = ?'
      )
      .run(enabled ? 1 : 0, intervalMin, dailyLimit, maxSteps, quietStart, quietEnd, userId)
  }

  setNext(userId: number, at: string | null, reason: string | null, plan?: string | null): void {
    this.store.db
      .prepare('UPDATE heartbeat_state SET next_wake_at = ?, next_reason = ?, next_plan = ? WHERE user_id = ?')
      .run(at, reason, plan ?? null, userId)
  }

  clearNext(userId: number): void {
    this.store.db
      .prepare('UPDATE heartbeat_state SET next_wake_at = NULL, next_reason = NULL, next_plan = NULL WHERE user_id = ?')
      .run(userId)
  }

  history(userId: number, limit: number): Record<string, unknown>[] {
    return this.store.db
      .prepare('SELECT * FROM heartbeat_runs WHERE user_id = ? ORDER BY id DESC LIMIT ?')
      .all(userId, limit) as Record<string, unknown>[]
  }

  insertRun(userId: number, startedAt: string, trigger: string, plan: string): number {
    const res = this.store.db
      .prepare('INSERT INTO heartbeat_runs (user_id, started_at, status, trigger, plan) VALUES (?, ?, ?, ?, ?)')
      .run(userId, startedAt, 'running', trigger, plan)
    return Number(res.lastInsertRowid)
  }

  finishRun(
    runId: number,
    finishedAt: string,
    status: string,
    actions: string,
    artifacts: string,
    toolCount: number,
    qualityScore: number,
    qualityNotes: string,
    nextWakeAt: string | null,
    error: string | null
  ): void {
    this.store.db
      .prepare(
        'UPDATE heartbeat_runs SET finished_at = ?, status = ?, actions = ?, artifacts = ?, tool_count = ?, quality_score = ?, quality_notes = ?, next_wake_at = ?, error = ? WHERE id = ?'
      )
      .run(
        finishedAt,
        status,
        actions,
        artifacts,
        toolCount,
        qualityScore,
        qualityNotes,
        nextWakeAt,
        error,
        runId
      )
  }

  run(runId: number): Record<string, unknown> {
    return this.store.db.prepare('SELECT * FROM heartbeat_runs WHERE id = ?').get(runId) as Record<string, unknown>
  }

  incrementToday(userId: number): void {
    this.store.db.prepare('UPDATE heartbeat_state SET runs_today = runs_today + 1 WHERE user_id = ?').run(userId)
  }

  resetToday(userId: number, date: string): void {
    this.store.db
      .prepare('UPDATE heartbeat_state SET runs_today = 1, runs_date = ? WHERE user_id = ?')
      .run(date, userId)
  }

  setLast(userId: number, at: string, status: string): void {
    this.store.db
      .prepare('UPDATE heartbeat_state SET last_run_at = ?, last_status = ? WHERE user_id = ?')
      .run(at, status, userId)
  }

  dueStates(): HeartbeatStateRow[] {
    return this.store.db
      .prepare(
        "SELECT h.* FROM heartbeat_state h JOIN users u ON u.id = h.user_id WHERE h.enabled = 1 AND u.status = 'active'"
      )
      .all() as HeartbeatStateRow[]
  }

  notify(userId: number, kind: string, title: string, body: string): void {
    const now = nowIso()
    try {
      const latest = this.store.db
        .prepare(
          'SELECT id, title, body, created_at FROM notifications WHERE user_id = ? AND kind = ? AND read_at IS NULL ORDER BY id DESC LIMIT 1'
        )
        .get(userId, kind) as { id: number; title: string; body: string | null; created_at: string } | undefined
      if (
        latest &&
        latest.title === title &&
        String(latest.body || '') === String(body || '') &&
        (() => {
          const ts = Date.parse(latest.created_at)
          return Number.isFinite(ts) && Date.now() - ts <= 60 * 60_000
        })()
      ) {
        this.store.db.prepare('UPDATE notifications SET created_at = ? WHERE id = ?').run(now, latest.id)
        return
      }
    } catch {
      /* fall through to insert */
    }
    this.store.db
      .prepare('INSERT INTO notifications (user_id, kind, title, body, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(userId, kind, title, body, now)
  }

  audit(userId: number, action: string, detail: string): void {
    this.store.db
      .prepare(
        'INSERT INTO audit_log (user_id, action, entity, entity_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(userId, action, 'heartbeat', null, detail, nowIso())
  }

  getBackoff(userId: number): HeartbeatBackoffState {
    const fallback: HeartbeatBackoffState = { consecutiveErrors: 0, cooldownUntil: null }
    try {
      if (!this.store.db.open) return fallback
      const row = this.store.db
        .prepare('SELECT value FROM app_meta WHERE key = ?')
        .get(`heartbeat_backoff_${userId}`) as { value?: string } | undefined
      if (!row?.value) return fallback
      const parsed = JSON.parse(row.value) as Partial<HeartbeatBackoffState>
      const out: HeartbeatBackoffState = {
        consecutiveErrors: Math.max(0, Number(parsed.consecutiveErrors) || 0),
        cooldownUntil: parsed.cooldownUntil ?? null
      }
      if (parsed.lastFailureKind) out.lastFailureKind = String(parsed.lastFailureKind)
      if (parsed.lastError) out.lastError = String(parsed.lastError)
      return out
    } catch {
      return fallback
    }
  }

  setBackoff(userId: number, state: HeartbeatBackoffState): void {
    try {
      if (!this.store.db.open) return
      const payload: HeartbeatBackoffState = {
        consecutiveErrors: Math.max(0, Number(state.consecutiveErrors) || 0),
        cooldownUntil: state.cooldownUntil ?? null
      }
      if (state.lastFailureKind) payload.lastFailureKind = String(state.lastFailureKind)
      if (state.lastError) payload.lastError = String(state.lastError)
      this.store.db
        .prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)')
        .run(`heartbeat_backoff_${userId}`, JSON.stringify(payload))
    } catch {
      /* backoff persistence is best-effort */
    }
  }

  runsSince(
    userId: number,
    sinceIso: string
  ): { status: string; error: string | null; decisions_json: string | null }[] {
    try {
      return this.store.db
        .prepare(
          'SELECT status, error, decisions_json FROM rhythm_runs WHERE user_id = ? AND started_at >= ?'
        )
        .all(userId, sinceIso) as { status: string; error: string | null; decisions_json: string | null }[]
    } catch {
      return []
    }
  }
}
