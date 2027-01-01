import { Store } from './db'
import { normalizeCode } from './market'
import { nowIso, today } from './util'

export type ThesisChangeType = 'init' | 'fact' | 'earnings' | 'peer' | 'omission' | 'mentor' | 'cleanse'

export interface ThesisRecord {
  code: string
  name: string
  track_beta: string
  moat_alpha: string
  valuation_ruler: string
  rating: string
  status: string
  key_catalysts: string
  falsifiers: string
  target_pct: number
  brain_path: string
  version: number
  created_at: string
  updated_at: string
}

export interface UpsertThesisInput {
  code: string
  name?: string
  trackBeta?: string
  moatAlpha?: string
  valuationRuler?: string
  rating?: string
  status?: string
  keyCatalysts?: string
  falsifiers?: string
  targetPct?: number
  brainPath?: string
  changeType: ThesisChangeType
  reason: string
  evidencePaths?: string[]
  sessionId?: string
}

export interface PredictionItem {
  id: number
  legacy_num: number | null
  created_date: string
  target_code: string | null
  target_name: string | null
  claim: string
  verify_metric: string | null
  falsify_condition: string | null
  verify_by: string | null
  status: 'pending' | 'hit' | 'miss' | 'expired' | 'void'
  outcome_note: string | null
  evidence_path: string | null
  resolved_at: string | null
  created_at: string
}

export interface CaseMemory {
  id: number
  trade_id: number | null
  code: string
  name: string | null
  direction: string | null
  context_summary: string
  thesis_at_entry: string
  outcome_summary: string | null
  pnl_pct: number | null
  attribution_type: string | null
  lesson: string
  tags: string | null
  created_at: string
}

export interface PhilosophyEvolution {
  id: number
  target_doc: string
  trigger_type: string
  title: string
  before_belief: string
  after_belief: string
  dialectical_reasoning: string
  counterargument: string
  personality_shift: string | null
  evidence_refs: string
  archive_path: string | null
  status: string
  session_id: string | null
  created_at: string
  rolled_back_at: string | null
}

export interface RecordPhilosophyEvolutionInput {
  targetDoc: string
  triggerType: string
  title: string
  beforeBelief: string
  afterBelief: string
  dialecticalReasoning: string
  counterargument: string
  personalityShift?: string | null
  evidenceRefs?: string[]
  archivePath?: string | null
  status?: string
  sessionId?: string | null
}

export class CognitiveRepository {
  store: Store

  constructor(store: Store) {
    this.store = store
    this.ensureSchema()
  }

  private ensureSchema(): void {
    this.store.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS philosophy_evolutions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          target_doc TEXT NOT NULL,
          trigger_type TEXT NOT NULL,
          title TEXT NOT NULL,
          before_belief TEXT NOT NULL,
          after_belief TEXT NOT NULL,
          dialectical_reasoning TEXT NOT NULL,
          counterargument TEXT NOT NULL,
          personality_shift TEXT,
          evidence_refs TEXT DEFAULT '[]',
          archive_path TEXT,
          status TEXT DEFAULT 'active',
          session_id TEXT,
          created_at TEXT NOT NULL,
          rolled_back_at TEXT
        )`
      )
      .run()
    this.store.db.prepare('CREATE INDEX IF NOT EXISTS idx_phil_evo_status ON philosophy_evolutions(status, created_at)').run()
    try {
      const cols = this.store.db.prepare('PRAGMA table_info(reflection_candidates)').all() as { name: string }[]
      if (cols.length && !cols.some((c) => c.name === 'archive_path')) {
        this.store.db.prepare('ALTER TABLE reflection_candidates ADD COLUMN archive_path TEXT').run()
      }
    } catch {
      /* legacy database without reflection table: schema DDL will create it on next boot */
    }
  }

  // ---------- Theses & Revision Trail ----------
  listTheses(status = ''): ThesisRecord[] {
    return this.store.db
      .prepare(
        'SELECT * FROM theses_meta WHERE (? = \'\' OR status = ?) ORDER BY CASE rating WHEN \'核心\' THEN 0 WHEN \'持有\' THEN 1 WHEN \'观察\' THEN 2 WHEN \'警惕\' THEN 3 ELSE 4 END, updated_at DESC'
      )
      .all(status, status) as ThesisRecord[]
  }

  getThesis(rawCode: string): ThesisRecord | null {
    const code = normalizeCode(rawCode)
    const row = this.store.db.prepare('SELECT * FROM theses_meta WHERE code = ?').get(code) as ThesisRecord | undefined
    return row || null
  }

  upsertThesis(input: UpsertThesisInput): { thesis: ThesisRecord; revised: boolean } {
    const code = normalizeCode(input.code)
    if (!code) throw new Error('标的代码不能为空')
    if (!input.reason || input.reason.trim().length < 4) {
      throw new Error('更新核心认知必须写清变更原因（reason）')
    }
    const now = nowIso()
    const existing = this.getThesis(code)
    if (!existing) {
      const next: ThesisRecord = {
        code,
        name: input.name?.trim() || code,
        track_beta: input.trackBeta?.trim() || '',
        moat_alpha: input.moatAlpha?.trim() || '',
        valuation_ruler: input.valuationRuler?.trim() || '',
        rating: input.rating || '观察',
        status: input.status || 'active',
        key_catalysts: input.keyCatalysts?.trim() || '',
        falsifiers: input.falsifiers?.trim() || '',
        target_pct: Number(input.targetPct ?? 0),
        brain_path: input.brainPath?.trim() || `theses/${input.name?.trim() || code}.md`,
        version: 1,
        created_at: now,
        updated_at: now
      }
      this.store.tx(() => {
        this.store.db
          .prepare(
            'INSERT INTO theses_meta (code, name, track_beta, moat_alpha, valuation_ruler, rating, status, key_catalysts, falsifiers, target_pct, brain_path, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .run(
            next.code,
            next.name,
            next.track_beta,
            next.moat_alpha,
            next.valuation_ruler,
            next.rating,
            next.status,
            next.key_catalysts,
            next.falsifiers,
            next.target_pct,
            next.brain_path,
            next.version,
            next.created_at,
            next.updated_at
          )
        this.store.db
          .prepare(
            'INSERT INTO thesis_revisions (code, change_type, prev_rating, next_rating, prev_summary, next_summary, reason, evidence_paths, session_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .run(
            code,
            input.changeType || 'init',
            null,
            next.rating,
            null,
            `${next.track_beta}｜${next.moat_alpha}｜证伪:${next.falsifiers}`.slice(0, 600),
            input.reason.trim(),
            JSON.stringify(input.evidencePaths || []),
            input.sessionId || null,
            now
          )
      })
      return { thesis: this.getThesis(code)!, revised: true }
    }

    const nextRating = input.rating || existing.rating
    const nextBeta = input.trackBeta !== undefined ? input.trackBeta.trim() : existing.track_beta
    const nextAlpha = input.moatAlpha !== undefined ? input.moatAlpha.trim() : existing.moat_alpha
    const nextRuler = input.valuationRuler !== undefined ? input.valuationRuler.trim() : existing.valuation_ruler
    const nextStatus = input.status !== undefined ? input.status : existing.status
    const nextCatalysts = input.keyCatalysts !== undefined ? input.keyCatalysts.trim() : existing.key_catalysts
    const nextFalsifiers = input.falsifiers !== undefined ? input.falsifiers.trim() : existing.falsifiers
    const nextTarget = input.targetPct !== undefined ? Number(input.targetPct) : existing.target_pct

    const coreChanged =
      nextRating !== existing.rating ||
      nextBeta !== existing.track_beta ||
      nextAlpha !== existing.moat_alpha ||
      nextFalsifiers !== existing.falsifiers ||
      nextStatus !== existing.status

    const nextVersion = coreChanged ? existing.version + 1 : existing.version
    this.store.tx(() => {
      this.store.db
        .prepare(
          'UPDATE theses_meta SET name = ?, track_beta = ?, moat_alpha = ?, valuation_ruler = ?, rating = ?, status = ?, key_catalysts = ?, falsifiers = ?, target_pct = ?, brain_path = ?, version = ?, updated_at = ? WHERE code = ?'
        )
        .run(
          input.name?.trim() || existing.name,
          nextBeta,
          nextAlpha,
          nextRuler,
          nextRating,
          nextStatus,
          nextCatalysts,
          nextFalsifiers,
          nextTarget,
          input.brainPath?.trim() || existing.brain_path,
          nextVersion,
          now,
          code
        )
      if (coreChanged) {
        this.store.db
          .prepare(
            'INSERT INTO thesis_revisions (code, change_type, prev_rating, next_rating, prev_summary, next_summary, reason, evidence_paths, session_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .run(
            code,
            input.changeType,
            existing.rating,
            nextRating,
            `${existing.track_beta}｜${existing.moat_alpha}｜证伪:${existing.falsifiers}`.slice(0, 600),
            `${nextBeta}｜${nextAlpha}｜证伪:${nextFalsifiers}`.slice(0, 600),
            input.reason.trim(),
            JSON.stringify(input.evidencePaths || []),
            input.sessionId || null,
            now
          )
      }
    })
    return { thesis: this.getThesis(code)!, revised: coreChanged }
  }

  listThesisRevisions(code = '', limit = 50): Record<string, unknown>[] {
    const clean = code ? normalizeCode(code) : ''
    return this.store.db
      .prepare('SELECT * FROM thesis_revisions WHERE (? = \'\' OR code = ?) ORDER BY id DESC LIMIT ?')
      .all(clean, clean, limit) as Record<string, unknown>[]
  }

  // ---------- Predictions ----------
  addPrediction(input: {
    legacyNum?: number | null
    createdDate?: string
    targetCode?: string
    targetName?: string
    claim: string
    verifyMetric?: string
    falsifyCondition?: string
    verifyBy?: string
    status?: PredictionItem['status']
    outcomeNote?: string
    evidencePath?: string
  }): PredictionItem {
    const res = this.store.db
      .prepare(
        'INSERT INTO prediction_items (legacy_num, created_date, target_code, target_name, claim, verify_metric, falsify_condition, verify_by, status, outcome_note, evidence_path, resolved_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        input.legacyNum ?? null,
        input.createdDate || today(),
        input.targetCode ? normalizeCode(input.targetCode) : null,
        input.targetName || null,
        input.claim.trim(),
        input.verifyMetric || null,
        input.falsifyCondition || null,
        input.verifyBy || null,
        input.status || 'pending',
        input.outcomeNote || null,
        input.evidencePath || null,
        input.status && input.status !== 'pending' ? nowIso() : null,
        nowIso()
      )
    return this.store.db.prepare('SELECT * FROM prediction_items WHERE id = ?').get(Number(res.lastInsertRowid)) as PredictionItem
  }

  listPredictions(status = '', limit = 100): PredictionItem[] {
    return this.store.db
      .prepare(
        "SELECT * FROM prediction_items WHERE (? = '' OR status = ?) ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, COALESCE(verify_by, '9999-12-31') ASC, id DESC LIMIT ?"
      )
      .all(status, status, limit) as PredictionItem[]
  }

  listDuePredictions(asOfDate = today()): PredictionItem[] {
    return this.store.db
      .prepare(
        "SELECT * FROM prediction_items WHERE status = 'pending' AND verify_by IS NOT NULL AND verify_by GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' AND substr(verify_by, 1, 10) <= ? ORDER BY verify_by ASC"
      )
      .all(asOfDate) as PredictionItem[]
  }

  resolvePrediction(
    id: number,
    status: 'hit' | 'miss' | 'expired' | 'void',
    outcomeNote: string,
    evidencePath?: string
  ): PredictionItem {
    const row = this.store.db.prepare('SELECT * FROM prediction_items WHERE id = ?').get(id) as PredictionItem | undefined
    if (!row) throw new Error('预测记录不存在')
    const now = nowIso()
    this.store.db
      .prepare(
        'UPDATE prediction_items SET status = ?, outcome_note = ?, evidence_path = COALESCE(?, evidence_path), resolved_at = ? WHERE id = ?'
      )
      .run(status, outcomeNote.trim(), evidencePath || null, now, id)
    return this.store.db.prepare('SELECT * FROM prediction_items WHERE id = ?').get(id) as PredictionItem
  }

  predictionStats(): { total: number; pending: number; hit: number; miss: number; expired: number; hitRatePct: number | null } {
    const rows = this.store.db.prepare('SELECT status, COUNT(*) c FROM prediction_items GROUP BY status').all() as {
      status: string
      c: number
    }[]
    const map = new Map(rows.map((r) => [r.status, r.c]))
    const hit = map.get('hit') || 0
    const miss = map.get('miss') || 0
    const decided = hit + miss
    const total = rows.reduce((s, r) => s + r.c, 0)
    return {
      total,
      pending: map.get('pending') || 0,
      hit,
      miss,
      expired: map.get('expired') || 0,
      hitRatePct: decided > 0 ? Math.round((hit / decided) * 1000) / 10 : null
    }
  }

  // ---------- Reflection Candidates (Evidence-Gated Slow Policy) ----------
  proposeReflection(input: {
    sourceType: string
    targetDoc?: string
    proposedChange: string
    rationale: string
    evidenceRefs?: string[]
    evidenceCount?: number
    sessionId?: string
  }): Record<string, unknown> {
    const monthBucket = today().slice(0, 7)
    const dedupRefs = [...new Set((input.evidenceRefs || []).map((r) => String(r || '').trim()).filter(Boolean))]
    const effectiveCount = dedupRefs.length > 0 ? dedupRefs.length : Math.max(1, Number(input.evidenceCount || 1))
    const res = this.store.db
      .prepare(
        'INSERT INTO reflection_candidates (source_type, target_doc, proposed_change, rationale, evidence_refs, evidence_count, status, month_bucket, session_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        input.sourceType,
        input.targetDoc || 'identity/rules.md',
        input.proposedChange.trim(),
        input.rationale.trim(),
        JSON.stringify(dedupRefs),
        effectiveCount,
        'draft',
        monthBucket,
        input.sessionId || null,
        nowIso()
      )
    return this.store.db
      .prepare('SELECT * FROM reflection_candidates WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as Record<string, unknown>
  }

  listReflections(status = '', limit = 50): Record<string, unknown>[] {
    return this.store.db
      .prepare('SELECT * FROM reflection_candidates WHERE (? = \'\' OR status = ?) ORDER BY id DESC LIMIT ?')
      .all(status, status, limit) as Record<string, unknown>[]
  }

  reviewReflection(
    id: number,
    action: 'validate' | 'promote' | 'reject',
    opts: { mentorOverride?: boolean; addEvidenceRef?: string; archivePath?: string } = {}
  ): Record<string, unknown> {
    const row = this.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(id) as
      | { id: number; status: string; evidence_count: number; evidence_refs: string }
      | undefined
    if (!row) throw new Error('反思候选不存在')
    let count = Number(row.evidence_count || 1)
    let refs: string[] = []
    try {
      refs = JSON.parse(row.evidence_refs || '[]') as string[]
    } catch {
      refs = []
    }
    if (opts.addEvidenceRef) {
      const ref = String(opts.addEvidenceRef).trim()
      if (ref) refs = [...new Set([...refs, ref])]
    }
    count = refs.length
    if (action === 'promote' && count < 3 && !opts.mentorOverride) {
      throw new Error(`规则晋升闸门拦截：当前仅有 ${count} 条实证（需 ≥3 条独立交易/记分卡证据，或由导师明确批准）`)
    }
    const nextStatus = action === 'validate' ? 'validated' : action === 'promote' ? 'promoted' : 'rejected'
    this.store.db
      .prepare(
        'UPDATE reflection_candidates SET status = ?, evidence_refs = ?, evidence_count = ?, reviewed_at = ?, archive_path = COALESCE(?, archive_path) WHERE id = ?'
      )
      .run(nextStatus, JSON.stringify(refs), count, nowIso(), opts.archivePath || null, id)
    return this.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(id) as Record<string, unknown>
  }

  /**
   * Revise an over-corrected draft reflection or attach new independent evidence.
   * Evidence refs are de-duplicated and the evidence count is recomputed upward.
   */
  updateReflection(
    id: number,
    patch: {
      proposedChange?: string
      rationale?: string
      addEvidenceRefs?: string[]
      status?: 'draft' | 'validated' | 'superseded' | 'rejected'
    }
  ): Record<string, unknown> {
    const row = this.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(id) as
      | {
          id: number
          proposed_change: string
          rationale: string
          evidence_refs: string
          evidence_count: number
          status: string
        }
      | undefined
    if (!row) throw new Error('反思候选不存在')
    let proposedChange = row.proposed_change
    let rationale = row.rationale
    let refs: string[] = []
    try {
      const parsed = JSON.parse(row.evidence_refs || '[]')
      if (Array.isArray(parsed)) refs = parsed.map((item) => String(item)).filter(Boolean)
    } catch {
      refs = []
    }
    let count = Math.max(1, Number(row.evidence_count || 1))
    let status = row.status
    let reviewedAt: string | null = null

    if (patch.proposedChange !== undefined) {
      const next = String(patch.proposedChange).trim()
      if (!next) throw new Error('proposed_change 不能为空')
      proposedChange = next
    }
    if (patch.rationale !== undefined) {
      const next = String(patch.rationale).trim()
      if (!next) throw new Error('rationale 不能为空')
      rationale = next
    }
    if (patch.addEvidenceRefs !== undefined) {
      if (!Array.isArray(patch.addEvidenceRefs)) throw new Error('add_evidence_refs 必须是字符串数组')
      const incoming = patch.addEvidenceRefs.map((item) => String(item ?? '').trim()).filter(Boolean)
      refs = [...new Set([...refs, ...incoming])]
      count = Math.max(count, refs.length)
    }
    if (patch.status !== undefined) {
      if (!['draft', 'validated', 'superseded', 'rejected'].includes(patch.status)) {
        throw new Error('反思状态无效：仅支持 draft / validated / superseded / rejected')
      }
      status = patch.status
      reviewedAt = nowIso()
    }
    this.store.db
      .prepare(
        'UPDATE reflection_candidates SET proposed_change = ?, rationale = ?, evidence_refs = ?, evidence_count = ?, status = ?, reviewed_at = COALESCE(?, reviewed_at) WHERE id = ?'
      )
      .run(proposedChange, rationale, JSON.stringify(refs), count, status, reviewedAt, id)
    return this.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(id) as Record<string, unknown>
  }

  /**
   * Autonomous promotion path used by the AI after independent evidence >= 3.
   * Human mentor override is the only way to bypass the evidence gate.
   */
  promoteReflectionAutonomous(
    id: number,
    opts: { archivePath?: string; auditNote?: string; allowBelowThreshold?: boolean } = {}
  ): Record<string, unknown> {
    const row = this.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(id) as
      | { id: number; evidence_count: number; archive_path: string | null }
      | undefined
    if (!row) throw new Error('反思候选不存在')
    const count = Math.max(1, Number(row.evidence_count || 1))
    if (count < 3 && !opts.allowBelowThreshold) {
      throw new Error(
        `规则晋升闸门拦截：当前仅有 ${count} 条实证（需 ≥3 条独立交易/记分卡/病例证据）。请先调用 update_reflection 补充独立 evidence_refs 后再试`
      )
    }
    this.store.db
      .prepare(
        "UPDATE reflection_candidates SET status = 'promoted', archive_path = COALESCE(?, archive_path), reviewed_at = ? WHERE id = ?"
      )
      .run(opts.archivePath || null, nowIso(), id)
    if (opts.auditNote) {
      this.store.audit(null, 'reflection.promote.note', {
        id,
        note: opts.auditNote.slice(0, 500),
        archivePath: opts.archivePath || row.archive_path || null
      })
    }
    return this.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(id) as Record<string, unknown>
  }

  /**
   * Revert a promoted reflection back to validated status and return the row
   * (including archive_path so the caller can restore the Brain document).
   */
  rollbackReflection(id: number): Record<string, unknown> {
    const row = this.store.db.prepare('SELECT id FROM reflection_candidates WHERE id = ?').get(id) as
      | { id: number }
      | undefined
    if (!row) throw new Error('反思候选不存在')
    this.store.db
      .prepare("UPDATE reflection_candidates SET status = 'validated', reviewed_at = ? WHERE id = ?")
      .run(nowIso(), id)
    return this.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(id) as Record<string, unknown>
  }

  // ---------- Philosophy & Personality Evolutions ----------
  recordPhilosophyEvolution(input: RecordPhilosophyEvolutionInput): PhilosophyEvolution {
    const targetDoc = String(input.targetDoc || '').trim()
    if (!targetDoc) throw new Error('target_doc 不能为空')
    const normTarget = targetDoc.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
    if (normTarget === 'root' || normTarget.startsWith('root/')) throw new Error('root 根部层只读，禁止演进')
    const triggerType = String(input.triggerType || '').trim()
    if (!triggerType) throw new Error('trigger_type 不能为空')
    const title = String(input.title || '').trim()
    if (!title) throw new Error('title 不能为空')
    const beforeBelief = String(input.beforeBelief || '').trim()
    const afterBelief = String(input.afterBelief || '').trim()
    const dialecticalReasoning = String(input.dialecticalReasoning || '').trim()
    const counterargument = String(input.counterargument || '').trim()
    if (!beforeBelief || !afterBelief) throw new Error('演进前后信念不能为空')
    if (!dialecticalReasoning || !counterargument) throw new Error('辩证推演与反方质询不能为空')
    const res = this.store.db
      .prepare(
        `INSERT INTO philosophy_evolutions (target_doc, trigger_type, title, before_belief, after_belief, dialectical_reasoning, counterargument, personality_shift, evidence_refs, archive_path, status, session_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        targetDoc,
        triggerType,
        title,
        beforeBelief,
        afterBelief,
        dialecticalReasoning,
        counterargument,
        input.personalityShift ? String(input.personalityShift).trim() : null,
        JSON.stringify(input.evidenceRefs || []),
        input.archivePath || null,
        input.status || 'active',
        input.sessionId || null,
        nowIso()
      )
    return this.getPhilosophyEvolution(Number(res.lastInsertRowid))!
  }

  listPhilosophyEvolutions(status = '', limit = 40): PhilosophyEvolution[] {
    return this.store.db
      .prepare("SELECT * FROM philosophy_evolutions WHERE (? = '' OR status = ?) ORDER BY id DESC LIMIT ?")
      .all(status, status, limit) as PhilosophyEvolution[]
  }

  getPhilosophyEvolution(id: number): PhilosophyEvolution | null {
    const row = this.store.db.prepare('SELECT * FROM philosophy_evolutions WHERE id = ?').get(id) as
      | PhilosophyEvolution
      | undefined
    return row || null
  }

  markPhilosophyRolledBack(id: number): PhilosophyEvolution {
    const row = this.getPhilosophyEvolution(id)
    if (!row) throw new Error('思想演进记录不存在')
    this.store.db
      .prepare("UPDATE philosophy_evolutions SET status = 'rolled_back', rolled_back_at = ? WHERE id = ?")
      .run(nowIso(), id)
    return this.getPhilosophyEvolution(id)!
  }

  // ---------- Case Memories (Real Combat Experience) ----------
  addCaseMemory(input: {
    tradeId?: number | null
    code: string
    name?: string
    direction?: string
    contextSummary: string
    thesisAtEntry: string
    outcomeSummary?: string
    pnlPct?: number | null
    attributionType?: string
    lesson: string
    tags?: string[]
  }): CaseMemory {
    const code = normalizeCode(input.code)
    const res = this.store.db
      .prepare(
        'INSERT INTO case_memories (trade_id, code, name, direction, context_summary, thesis_at_entry, outcome_summary, pnl_pct, attribution_type, lesson, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        input.tradeId ?? null,
        code,
        input.name || null,
        input.direction || null,
        input.contextSummary.trim(),
        input.thesisAtEntry.trim(),
        input.outcomeSummary || null,
        input.pnlPct ?? null,
        input.attributionType || 'execution',
        input.lesson.trim(),
        JSON.stringify(input.tags || []),
        nowIso()
      )
    return this.store.db.prepare('SELECT * FROM case_memories WHERE id = ?').get(Number(res.lastInsertRowid)) as CaseMemory
  }

  searchCaseMemories(query = '', limit = 10): CaseMemory[] {
    const q = query.trim()
    if (!q) {
      return this.store.db.prepare('SELECT * FROM case_memories ORDER BY id DESC LIMIT ?').all(limit) as CaseMemory[]
    }
    const code = normalizeCode(q)
    const like = `%${q}%`
    return this.store.db
      .prepare(
        'SELECT * FROM case_memories WHERE code = ? OR name LIKE ? OR context_summary LIKE ? OR thesis_at_entry LIKE ? OR lesson LIKE ? OR tags LIKE ? ORDER BY id DESC LIMIT ?'
      )
      .all(code, like, like, like, like, like, limit) as CaseMemory[]
  }

  // ---------- Mentor Dialogues ----------
  recordMentorDialogue(input: {
    sessionId?: string
    userInsight: string
    aiStance: 'agree' | 'challenge' | 'partial'
    aiResponse: string
    evidenceUsed?: string[]
    status?: 'staged' | 'adopted' | 'rejected'
    principlePath?: string
  }): Record<string, unknown> {
    const res = this.store.db
      .prepare(
        'INSERT INTO mentor_dialogues (session_id, user_insight, ai_stance, ai_response, evidence_used, status, principle_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        input.sessionId || null,
        input.userInsight.trim(),
        input.aiStance,
        input.aiResponse.trim(),
        JSON.stringify(input.evidenceUsed || []),
        input.status || 'staged',
        input.principlePath || null,
        nowIso()
      )
    return this.store.db
      .prepare('SELECT * FROM mentor_dialogues WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as Record<string, unknown>
  }

  listMentorDialogues(limit = 30): Record<string, unknown>[] {
    return this.store.db.prepare('SELECT * FROM mentor_dialogues ORDER BY id DESC LIMIT ?').all(limit) as Record<
      string,
      unknown
    >[]
  }

  // ---------- Cognitive Drift Audit ----------
  driftAudit(days = 30): Record<string, unknown> {
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10)
    const revisions = this.store.db
      .prepare('SELECT * FROM thesis_revisions WHERE substr(created_at, 1, 10) >= ? ORDER BY id DESC')
      .all(cutoff) as { code: string; change_type: string; prev_rating: string | null; next_rating: string | null; created_at: string }[]
    const flipCodes = new Map<string, number>()
    const byType = new Map<string, number>()
    for (const r of revisions) {
      flipCodes.set(r.code, (flipCodes.get(r.code) || 0) + 1)
      byType.set(r.change_type, (byType.get(r.change_type) || 0) + 1)
    }
    const frequentFlippers = [...flipCodes.entries()]
      .filter(([, cnt]) => cnt >= 3)
      .map(([code, count]) => ({ code, count }))
    const predStats = this.predictionStats()
    const pendingReflections = this.listReflections('draft', 100).length
    const validatedReflections = this.listReflections('validated', 100).length
    return {
      windowDays: days,
      totalThesisRevisions: revisions.length,
      byChangeType: Object.fromEntries(byType),
      frequentFlippers,
      driftRisk: frequentFlippers.length > 0 ? 'elevated' : 'stable',
      predictionStats: predStats,
      pendingReflections,
      validatedReflections
    }
  }
}
