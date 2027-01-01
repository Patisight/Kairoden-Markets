import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema'
import { ensureDir, bjDate, nowIso, safeJsonParse } from './util'

export type DB = Database.Database

function applySchema(db: DB): void {
  // Execute DDL statements individually. The schema is a bundled constant, not user input.
  const statements = SCHEMA_SQL.split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  for (const statement of statements) {
    db.prepare(statement).run()
  }
}

export class Store {
  db: DB
  path: string

  constructor(dbPath: string) {
    this.path = dbPath
    ensureDir(path.dirname(dbPath))
    this.db = new Database(dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('journal_size_limit = 67108864')
    this.db.pragma('foreign_keys = ON')
    this.db.pragma('busy_timeout = 5000')
    this.db.pragma('synchronous = NORMAL')
    this.migrate()
  }

  private addColumnIfMissing(table: string, col: string, ddl: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
    if (!cols.some((c) => c.name === col)) {
      this.db.prepare(`ALTER TABLE ${table} ADD COLUMN ${ddl}`).run()
    }
  }

  migrate(): void {
    applySchema(this.db)
    // Older databases predate the opaque document id used by the Brain HTTP API
    // as well as v2/v3 cognitive tables and session/rhythm columns.
    this.addColumnIfMissing('brain_docs', 'doc_id', 'doc_id TEXT')
    this.addColumnIfMissing('intel_items', 'signal_grade', "signal_grade TEXT DEFAULT 'A'")
    this.addColumnIfMissing('agent_sessions', 'mode', "mode TEXT NOT NULL DEFAULT 'autonomous'")
    this.addColumnIfMissing('agent_messages', 'reasoning', 'reasoning TEXT')
    this.addColumnIfMissing('accounts', 'manual_cash', 'manual_cash REAL')
    this.addColumnIfMissing('heartbeat_state', 'rhythm_config', 'rhythm_config TEXT')
    this.addColumnIfMissing('heartbeat_state', 'last_phase_dates', 'last_phase_dates TEXT')
    this.addColumnIfMissing('heartbeat_state', 'next_plan', 'next_plan TEXT')
    this.addColumnIfMissing('rhythm_runs', 'trigger_type', "trigger_type TEXT DEFAULT 'schedule'")
    this.addColumnIfMissing('rhythm_runs', 'ended_at', 'ended_at TEXT')
    this.addColumnIfMissing('rhythm_runs', 'decisions_json', 'decisions_json TEXT')
    this.addColumnIfMissing('rhythm_runs', 'quiet_ok', 'quiet_ok INTEGER DEFAULT 0')
    this.db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_brain_docs_doc_id ON brain_docs(doc_id)').run()
    this.db.prepare('CREATE INDEX IF NOT EXISTS idx_agent_tool_calls_session ON agent_tool_calls(session_id)').run()
    this.db.prepare('CREATE INDEX IF NOT EXISTS idx_brain_links_source ON brain_links(source_path)').run()
    this.db.prepare('CREATE INDEX IF NOT EXISTS idx_heartbeat_runs_user_started ON heartbeat_runs(user_id, started_at)').run()
    this.db.prepare('CREATE INDEX IF NOT EXISTS idx_rhythm_runs_user_started ON rhythm_runs(user_id, started_at)').run()
    this.db.prepare('UPDATE heartbeat_state SET max_steps = 24 WHERE max_steps IS NULL OR max_steps <= 0').run()
    if (!this.db.prepare("SELECT value FROM app_meta WHERE key = 'heartbeat_cadence_v26'").get()) {
      this.db
        .prepare(
          "UPDATE heartbeat_state SET daily_limit = 24, interval_min = MIN(interval_min, 30) WHERE daily_limit <= 8"
        )
        .run()
      this.db
        .prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('heartbeat_cadence_v26', ?)")
        .run(nowIso())
    }
    const row = this.db.prepare('SELECT value FROM app_meta WHERE key = ?').get('schema_version') as
      | { value: string }
      | undefined
    if (!row) {
      this.db
        .prepare('INSERT INTO app_meta (key, value) VALUES (?, ?)')
        .run('schema_version', String(SCHEMA_VERSION))
      this.db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)').run(
        'installed_at',
        nowIso()
      )
    } else if (Number(row.value) < SCHEMA_VERSION) {
      this.db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION))
    }
    this.normalizeDailyKlines()
  }

  /**
   * Older builds keyed daily bars at UTC midnight as well as Beijing midnight,
   * so the same trading day could exist twice (00:00 and 08:00 Beijing) and the
   * chart drew duplicate candles. Collapse each (code, period, day) to a single
   * Beijing-midnight row; keep the midnight row when both exist because it is
   * the newer forward-adjusted feed.
   */
  private normalizeDailyKlines(): void {
    const key = 'klines_daily_ts_v231'
    const done = this.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key)
    if (done) return
    const rows = this.db
      .prepare("SELECT code, period, ts FROM klines WHERE period = 'day' OR period LIKE 'day:%'")
      .all() as { code: string; period: string; ts: number }[]
    if (rows.length) {
      const groups = new Map<string, { code: string; period: string; day: string; stamps: number[] }>()
      for (const row of rows) {
        const day = bjDate(row.ts)
        const groupKey = `${row.code}\u0000${row.period}\u0000${day}`
        const group = groups.get(groupKey) || { code: row.code, period: row.period, day, stamps: [] }
        group.stamps.push(row.ts)
        groups.set(groupKey, group)
      }
      const del = this.db.prepare('DELETE FROM klines WHERE code = ? AND period = ? AND ts = ?')
      const move = this.db.prepare('UPDATE klines SET ts = ? WHERE code = ? AND period = ? AND ts = ?')
      this.db.transaction(() => {
        for (const group of groups.values()) {
          const midnight = Date.parse(`${group.day}T00:00:00+08:00`)
          const keep = group.stamps.includes(midnight)
            ? midnight
            : Math.max(...group.stamps)
          for (const ts of group.stamps) {
            if (ts !== keep) del.run(group.code, group.period, ts)
          }
          if (keep !== midnight) move.run(midnight, group.code, group.period, keep)
        }
        this.db
          .prepare(
            `UPDATE kline_sync SET
               first_ts = (SELECT MIN(ts) FROM klines k WHERE k.code = kline_sync.code AND k.period = kline_sync.period),
               last_ts = (SELECT MAX(ts) FROM klines k WHERE k.code = kline_sync.code AND k.period = kline_sync.period),
               count = (SELECT COUNT(*) FROM klines k WHERE k.code = kline_sync.code AND k.period = kline_sync.period)`
          )
          .run()
      })()
    }
    this.db
      .prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)')
      .run(key, nowIso())
  }

  tx<T>(fn: () => T): T {
    const wrapped = this.db.transaction(fn)
    return wrapped()
  }

  getSetting<T>(key: string, fallback: T): T {
    // Quit ordering can close SQLite before the last window event fires. A
    // closed connection must degrade to the fallback, not throw a main-process
    // uncaught exception.
    try {
      if (!this.db.open) return fallback
      const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
        | { value: string }
        | undefined
      return row ? safeJsonParse(row.value, fallback) : fallback
    } catch {
      return fallback
    }
  }

  setSetting(key: string, value: unknown): void {
    this.db
      .prepare(
        'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      )
      .run(key, JSON.stringify(value), nowIso())
  }

  getUserSetting<T>(userId: number, key: string, fallback: T): T {
    try {
      if (!this.db.open) return fallback
      const row = this.db
        .prepare('SELECT value FROM user_settings WHERE user_id = ? AND key = ?')
        .get(userId, key) as { value: string } | undefined
      return row ? safeJsonParse(row.value, fallback) : fallback
    } catch {
      return fallback
    }
  }

  setUserSetting(userId: number, key: string, value: unknown): void {
    this.db
      .prepare(
        'INSERT INTO user_settings (user_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      )
      .run(userId, key, JSON.stringify(value), nowIso())
  }

  audit(userId: number | null, action: string, detail: unknown, entity?: string, entityId?: string): void {
    this.db
      .prepare(
        'INSERT INTO audit_log (user_id, action, entity, entity_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        userId,
        action,
        entity || null,
        entityId || null,
        typeof detail === 'string' ? detail : JSON.stringify(detail ?? null),
        nowIso()
      )
  }

  notify(userId: number, kind: string, title: string, body?: string): void {
    this.db
      .prepare('INSERT INTO notifications (user_id, kind, title, body, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(userId, kind, title, body || null, nowIso())
  }

  backupTo(destPath: string): string {
    ensureDir(path.dirname(destPath))
    if (fs.existsSync(destPath)) fs.unlinkSync(destPath)
    this.db.prepare('VACUUM INTO ?').run(destPath)
    return destPath
  }

  close(): void {
    try {
      this.db.close()
    } catch {
      /* ignore */
    }
    for (const [key, store] of contexts.entries()) {
      if (store === this) contexts.delete(key)
    }
  }
}

const contexts = new Map<string, Store>()

export function openStore(dbPath: string): Store {
  const existing = contexts.get(dbPath)
  if (existing && existing.db.open) return existing
  if (existing) contexts.delete(dbPath)
  const store = new Store(dbPath)
  contexts.set(dbPath, store)
  return store
}

export function closeAllStores(): void {
  for (const s of contexts.values()) s.close()
  contexts.clear()
}
