import { Store } from './db'
import { normalizeCode } from './market'
import { bjDate, nowIso, safeJsonParse } from './util'

export type AgentTaskType =
  | 'macro_news'
  | 'discover_targets'
  | 'deep_stock_eval'
  | 'kline_technical'
  | 'thesis_refresh'
  | 'prediction_audit'
  | 'sector_chain'
  | 'follow_up'

export type AgentTaskStatus = 'pending' | 'in_progress' | 'done' | 'skipped'

export interface AgentTaskRow {
  id: number
  user_id: number
  task_type: AgentTaskType
  title: string
  target_code: string | null
  target_name: string | null
  sector: string | null
  priority: number
  status: AgentTaskStatus
  rationale: string | null
  source: string
  due_at: string | null
  outcome_summary: string | null
  artifact_paths: string | null
  session_id: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
}

export interface AddTaskInput {
  taskType?: AgentTaskType
  title: string
  targetCode?: string | null
  targetName?: string | null
  sector?: string | null
  priority?: number
  rationale?: string | null
  source?: 'agent' | 'user' | 'auto_radar' | 'auto_stale' | 'auto_screen'
  dueAt?: string | null
}

const VALID_TYPES = new Set<AgentTaskType>([
  'macro_news',
  'discover_targets',
  'deep_stock_eval',
  'kline_technical',
  'thesis_refresh',
  'prediction_audit',
  'sector_chain',
  'follow_up'
])

export function cleanTaskType(raw?: string): AgentTaskType {
  const s = String(raw || '').trim() as AgentTaskType
  return VALID_TYPES.has(s) ? s : 'deep_stock_eval'
}

/**
 * Persistent prioritized research & investment work backlog for Kairoden Markets.
 * Bridges isolated heartbeat ticks into coherent multi-day autonomous research.
 */
export class AgendaService {
  store: Store

  constructor(store: Store) {
    this.store = store
  }

  list(userId: number, opts: { status?: string; limit?: number } = {}): AgentTaskRow[] {
    const status = String(opts.status || '').trim()
    const limit = Math.max(1, Math.min(200, Number(opts.limit || 60)))
    return this.store.db
      .prepare(
        `SELECT * FROM agent_tasks
         WHERE user_id = ? AND (? = '' OR status = ?)
         ORDER BY
           CASE status WHEN 'in_progress' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
           priority DESC,
           id ASC
         LIMIT ?`
      )
      .all(userId, status, status, limit) as AgentTaskRow[]
  }

  stats(userId: number): { pending: number; inProgress: number; doneToday: number; totalDone: number } {
    const todayPrefix = bjDate()
    const row = this.store.db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS inProgress,
           SUM(CASE WHEN status = 'done' AND substr(COALESCE(completed_at,''), 1, 10) = ? THEN 1 ELSE 0 END) AS doneToday,
           SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS totalDone
         FROM agent_tasks WHERE user_id = ?`
      )
      .get(todayPrefix, userId) as {
      pending: number | null
      inProgress: number | null
      doneToday: number | null
      totalDone: number | null
    }
    return {
      pending: Number(row?.pending || 0),
      inProgress: Number(row?.inProgress || 0),
      doneToday: Number(row?.doneToday || 0),
      totalDone: Number(row?.totalDone || 0)
    }
  }

  add(userId: number, input: AddTaskInput): { task: AgentTaskRow; deduplicated: boolean } {
    const taskType = cleanTaskType(input.taskType)
    const title = String(input.title || '').trim().slice(0, 180)
    if (!title) throw new Error('任务标题不能为空')
    const targetCode = input.targetCode ? normalizeCode(String(input.targetCode)) : null
    const targetName = input.targetName ? String(input.targetName).trim().slice(0, 60) : null
    const sector = input.sector ? String(input.sector).trim().slice(0, 60) : null
    const priority = Math.max(1, Math.min(100, Math.round(Number(input.priority ?? 60))))
    const rationale = input.rationale ? String(input.rationale).trim().slice(0, 1000) : null
    const source = String(input.source || 'agent').slice(0, 40)
    const dueAt = input.dueAt ? String(input.dueAt).trim() : null
    const now = nowIso()

    // Deduplicate against open tasks for the same code+type or exact title
    const existing = (
      targetCode
        ? this.store.db
            .prepare(
              "SELECT * FROM agent_tasks WHERE user_id = ? AND status IN ('pending', 'in_progress') AND target_code = ? AND task_type = ? LIMIT 1"
            )
            .get(userId, targetCode, taskType)
        : this.store.db
            .prepare(
              "SELECT * FROM agent_tasks WHERE user_id = ? AND status IN ('pending', 'in_progress') AND title = ? LIMIT 1"
            )
            .get(userId, title)
    ) as AgentTaskRow | undefined

    if (existing) {
      if (priority > existing.priority || (rationale && !existing.rationale)) {
        this.store.db
          .prepare('UPDATE agent_tasks SET priority = MAX(priority, ?), rationale = COALESCE(?, rationale), updated_at = ? WHERE id = ?')
          .run(priority, rationale, now, existing.id)
      }
      return {
        task: this.store.db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(existing.id) as AgentTaskRow,
        deduplicated: true
      }
    }

    const res = this.store.db
      .prepare(
        `INSERT INTO agent_tasks
          (user_id, task_type, title, target_code, target_name, sector, priority, status, rationale, source, due_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`
      )
      .run(userId, taskType, title, targetCode, targetName, sector, priority, rationale, source, dueAt, now, now)
    return {
      task: this.store.db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(Number(res.lastInsertRowid)) as AgentTaskRow,
      deduplicated: false
    }
  }

  pickNext(userId: number): AgentTaskRow | null {
    const nowMs = Date.now()
    const rows = this.store.db
      .prepare(
        `SELECT * FROM agent_tasks
         WHERE user_id = ? AND status = 'pending'
         ORDER BY priority DESC, id ASC`
      )
      .all(userId) as AgentTaskRow[]
    return (
      rows.find((row) => {
        if (!row.due_at) return true
        const dueMs = Date.parse(row.due_at)
        return !Number.isFinite(dueMs) || dueMs <= nowMs
      }) || null
    )
  }

  markInProgress(id: number, sessionId?: string): void {
    this.store.db
      .prepare("UPDATE agent_tasks SET status = 'in_progress', session_id = COALESCE(?, session_id), updated_at = ? WHERE id = ?")
      .run(sessionId || null, nowIso(), id)
  }

  complete(id: number, outcomeSummary: string, artifactPaths: string[] = []): AgentTaskRow | null {
    const now = nowIso()
    const cleanPaths = artifactPaths.map((s) => String(s).trim()).filter(Boolean)
    this.store.db
      .prepare(
        "UPDATE agent_tasks SET status = 'done', outcome_summary = ?, artifact_paths = ?, updated_at = ?, completed_at = ? WHERE id = ?"
      )
      .run(String(outcomeSummary || '').slice(0, 1200), JSON.stringify(cleanPaths), now, now, id)
    return (this.store.db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(id) as AgentTaskRow | undefined) || null
  }

  requeueOrSkip(id: number, action: 'pending' | 'skipped', note?: string): AgentTaskRow | null {
    const now = nowIso()
    this.store.db
      .prepare('UPDATE agent_tasks SET status = ?, outcome_summary = COALESCE(?, outcome_summary), updated_at = ? WHERE id = ?')
      .run(action, note ? String(note).slice(0, 500) : null, now, id)
    return (this.store.db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(id) as AgentTaskRow | undefined) || null
  }

  remove(userId: number, id: number): boolean {
    const res = this.store.db.prepare('DELETE FROM agent_tasks WHERE id = ? AND user_id = ?').run(id, userId)
    return res.changes > 0
  }

  /**
   * Deterministic self-replenishment: when open research queue gets low, inspects
   * un-analyzed A-grade signals, stale theses/holdings, un-evaluated watchlist
   * candidates, and macro/market screening opportunities without flooding spam.
   */
  replenishAutoBacklog(userId: number): number {
    // Recover stalled in_progress items left by interrupted runs (> 30 min old)
    const staleBeforeMs = Date.now() - 30 * 60_000
    const inProgressRows = this.store.db
      .prepare("SELECT id, updated_at FROM agent_tasks WHERE user_id = ? AND status = 'in_progress'")
      .all(userId) as { id: number; updated_at: string }[]
    const resetStmt = this.store.db.prepare("UPDATE agent_tasks SET status = 'pending', updated_at = ? WHERE id = ?")
    const now = nowIso()
    for (const row of inProgressRows) {
      const ts = Date.parse(row.updated_at || '')
      if (Number.isFinite(ts) && ts < staleBeforeMs) resetStmt.run(now, row.id)
    }

    const currentOpen = Number(
      (
        this.store.db
          .prepare("SELECT COUNT(*) c FROM agent_tasks WHERE user_id = ? AND status IN ('pending', 'in_progress')")
          .get(userId) as { c: number }
      )?.c || 0
    )
    if (currentOpen >= 6) return 0

    let added = 0
    const recent7d = bjDate(Date.now() - 7 * 86400_000)
    const stale10dMs = Date.now() - 10 * 86400_000
    const todayStr = bjDate()

    // 1. High-priority Grade-A signals lacking a recent evaluation
    const aSignals = this.store.db
      .prepare(
        `SELECT i.stock_code, MAX(i.stock_name) AS stock_name, MAX(i.title) AS title, MAX(i.published_at) AS pub
         FROM intel_items i
         WHERE i.deleted_at IS NULL AND COALESCE(i.signal_grade,'A') = 'A'
           AND i.stock_code IS NOT NULL AND i.stock_code != ''
           AND substr(i.published_at, 1, 10) >= ?
         GROUP BY i.stock_code
         ORDER BY pub DESC LIMIT 4`
      )
      .all(recent7d) as { stock_code: string; stock_name: string | null; title: string; pub: string }[]

    for (const sig of aSignals) {
      if (currentOpen + added >= 6) break
      const hasFreshEval = this.store.db
        .prepare('SELECT 1 FROM stock_evaluations WHERE stock_code = ? AND eval_date >= ? LIMIT 1')
        .get(sig.stock_code, recent7d)
      if (hasFreshEval) continue
      const r = this.add(userId, {
        taskType: 'deep_stock_eval',
        title: `信号深研：${sig.stock_name || sig.stock_code}（A级事件复核）`,
        targetCode: sig.stock_code,
        targetName: sig.stock_name,
        priority: 86,
        rationale: `近期 A 级信号触发：${sig.title.slice(0, 120)}`,
        source: 'auto_radar'
      })
      if (!r.deduplicated) added++
    }

    // 2. Daily Macro Wire & Market Opportunity Screening before portfolio chores saturate capacity
    if (currentOpen + added < 6) {
      const didMacroToday = this.store.db
        .prepare(
          "SELECT 1 FROM agent_tasks WHERE user_id = ? AND task_type = 'macro_news' AND substr(created_at, 1, 10) = ? LIMIT 1"
        )
        .get(userId, todayStr)
      if (!didMacroToday) {
        const r = this.add(userId, {
          taskType: 'macro_news',
          title: `全市场宏观要闻与产业主线梳理 (${todayStr})`,
          priority: 74,
          rationale: '追踪当日权威宏观电报、政策与行业催化，过滤垃圾喧嚣，沉淀高置信度投资方向',
          source: 'auto_screen'
        })
        if (!r.deduplicated) added++
      }
    }

    if (currentOpen + added < 6) {
      const didScreenRecent = this.store.db
        .prepare(
          "SELECT 1 FROM agent_tasks WHERE user_id = ? AND task_type = 'discover_targets' AND substr(created_at, 1, 10) >= ? LIMIT 1"
        )
        .get(userId, bjDate(Date.now() - 2 * 86400_000))
      if (!didScreenRecent) {
        const r = this.add(userId, {
          taskType: 'discover_targets',
          title: '全市场潜力标的发掘（行业景气×估值×技术位置筛选）',
          priority: 70,
          rationale: '跳出既有自选舒适圈，用 screen_stocks + get_sector_ranking + analyze_technicals 筛选 2-3 只低估高质量候选并排入研究',
          source: 'auto_screen'
        })
        if (!r.deduplicated) added++
      }
    }

    // 3. Active holdings or L2 theses needing K-line + thesis refresh (>10d stale)
    const holdings = this.store.db
      .prepare('SELECT code, name FROM positions WHERE user_id = ? AND quantity > 0')
      .all(userId) as { code: string; name: string | null }[]
    for (const pos of holdings) {
      if (currentOpen + added >= 6) break
      const recentDone = this.store.db
        .prepare(
          "SELECT 1 FROM agent_tasks WHERE user_id = ? AND target_code = ? AND status = 'done' AND substr(COALESCE(completed_at,''),1,10) >= ? LIMIT 1"
        )
        .get(userId, pos.code, recent7d)
      if (recentDone) continue
      const thesis = this.store.db
        .prepare('SELECT updated_at FROM theses_meta WHERE code = ?')
        .get(pos.code) as { updated_at?: string } | undefined
      const thesisUpdatedMs = thesis?.updated_at ? Date.parse(thesis.updated_at) : NaN
      if (!thesis || !Number.isFinite(thesisUpdatedMs) || thesisUpdatedMs < stale10dMs) {
        const r = this.add(userId, {
          taskType: 'kline_technical',
          title: `持仓多周期K线与边界体检：${pos.name || pos.code}`,
          targetCode: pos.code,
          targetName: pos.name,
          priority: 80,
          rationale: thesis ? '持仓台账超过 10 天未重检，结合日/周 K 线结构与证伪线复核' : '当前持仓尚未建立 L2 台账，需补齐深度评价与技术位边界',
          source: 'auto_stale'
        })
        if (!r.deduplicated) added++
      }
    }

    // 4. Un-evaluated watchlist candidates
    if (currentOpen + added < 5) {
      const watchRows = this.store.db
        .prepare(
          `SELECT w.code, COALESCE(s.name, w.code) AS name
           FROM watchlist w LEFT JOIN stock_meta s ON s.code = w.code
           WHERE w.user_id = ?
             AND NOT EXISTS (SELECT 1 FROM stock_evaluations e WHERE e.stock_code = w.code AND e.eval_date >= ?)
           ORDER BY w.sort ASC, w.id DESC LIMIT 3`
        )
        .all(userId, bjDate(Date.now() - 21 * 86400_000)) as { code: string; name: string }[]
      for (const w of watchRows) {
        if (currentOpen + added >= 5) break
        const r = this.add(userId, {
          taskType: 'deep_stock_eval',
          title: `自选标的初筛深研：${w.name}`,
          targetCode: w.code,
          targetName: w.name,
          priority: 68,
          rationale: '自选池长期跟踪标的尚缺近期五步法与多周期 K 线评估',
          source: 'auto_stale'
        })
        if (!r.deduplicated) added++
      }
    }

    return added
  }

  formatForPrompt(userId: number, limit = 6): string {
    const tasks = this.list(userId, { limit }).filter((t) => t.status === 'pending' || t.status === 'in_progress')
    if (!tasks.length) return '（当前研究议程队列为空，可自主筛选新标的或复盘组合）'
    return tasks
      .map(
        (t) =>
          `- [#${t.id} · P${t.priority} · ${t.task_type}${t.status === 'in_progress' ? ' · 进行中' : ''}] ${t.title}${
            t.target_code ? ` (${t.target_code})` : ''
          }${t.rationale ? `｜原因：${t.rationale.slice(0, 120)}` : ''}`
      )
      .join('\n')
  }

  parseArtifacts(row: AgentTaskRow): string[] {
    return safeJsonParse<string[]>(row.artifact_paths || '[]', [])
  }
}
