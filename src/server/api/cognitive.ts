import { Router } from 'express'
import { AuthedRequest, makeAuthMiddleware } from '../auth'
import { ThesisChangeType } from '../cognitiveRepo'
import { AppContext } from '../context'
import { AgentTaskType } from '../agenda'
import { normalizeCode } from '../market'
import { PortfolioPlan, readPortfolioPlan } from '../memoryContext'
import { RHYTHM_PHASES, RhythmPhase } from '../rhythm'
import { nowIso, today } from '../util'
import { listDeepReports } from './content'

function ok(res: import('express').Response, data: unknown): void {
  res.json({ ok: true, data })
}

/**
 * Snapshot a Brain document before a promoted reflection is appended so the
 * change can be rolled back one click later.
 */
function saveReflectionArchive(ctx: AppContext, targetDoc: string, userId: number): string | null {
  try {
    let current = ''
    try {
      current = ctx.brain.read(targetDoc).raw
    } catch {
      const baseName = targetDoc.split('/').pop()?.replace(/\.md$/i, '') || 'identity'
      current = `---\ntype: identity\ntitle: ${baseName}\nupdated: ${today()}\n---\n`
    }
    const base = (targetDoc.split('/').pop() || 'doc').replace(/\.md$/i, '').replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, '-') || 'doc'
    let stamp = Date.now()
    for (let attempt = 0; attempt < 20; attempt++) {
      const archivePath = `identity/evolution-history/${today()}-${stamp}-${base}.md`
      try {
        ctx.brain.write(archivePath, current, userId, { mode: 'create', checkDuplicate: false })
        return archivePath
      } catch (e) {
        if (!/已存在|不允许覆盖/.test((e as Error).message || '')) throw e
        stamp += 1
      }
    }
  } catch {
    return null
  }
  return null
}

export function createCognitiveRouter(ctx: AppContext): Router {
  const r = Router()
  const auth = makeAuthMiddleware(ctx.store, ctx.secret)
  r.use(auth)

  r.get('/cockpit', (req: AuthedRequest, res) => {
    const uid = req.user!.id
    const accounts = ctx.trading.accounts(uid)
    const primary = accounts.find((a) => a.type === 'simulated') || accounts[0] || null
    const pendingFeedback = ctx.store.db
      .prepare("SELECT COUNT(*) c FROM stock_feedback WHERE status = 'open'")
      .get() as { c: number }
    const pendingEvaluations = ctx.store.db
      .prepare(
        "SELECT id, stock_code, stock_name, eval_date, rating, approval_status, substr(overall_eval,1,200) overall_eval, updated_at FROM stock_evaluations WHERE approval_status = 'pending' ORDER BY id DESC LIMIT 12"
      )
      .all()
    const aSignals = ctx.store.db
      .prepare(
        "SELECT id, category, stock_code, stock_name, title, summary, source_name, published_at FROM intel_items WHERE deleted_at IS NULL AND COALESCE(signal_grade,'A') = 'A' ORDER BY published_at DESC, id DESC LIMIT 10"
      )
      .all()

    const rhythmState = ctx.heartbeat.state(uid)
    ok(res, {
      account: primary,
      rhythm: rhythmState,
      scheduleTimeline: rhythmState.scheduleTimeline,
      latestReports: listDeepReports(ctx, { scope: 'all', limit: 12 }).items,
      rhythmRuns: ctx.rhythm.listRuns(12, uid),
      phases: RHYTHM_PHASES,
      theses: ctx.cognitive.listTheses(),
      duePredictions: ctx.cognitive.listDuePredictions(today()),
      predictionStats: ctx.cognitive.predictionStats(),
      reflections: ctx.cognitive.listReflections('', 20),
      philosophyEvolutions: ctx.cognitive.listPhilosophyEvolutions('', 20),
      recentCases: ctx.cognitive.searchCaseMemories('', 8),
      mentorDialogues: ctx.cognitive.listMentorDialogues(8),
      driftAudit: ctx.cognitive.driftAudit(30),
      pendingEvaluations,
      pendingFeedbackCount: pendingFeedback.c,
      aSignals,
      agenda: ctx.agenda.list(uid, { limit: 40 }),
      agendaStats: ctx.agenda.stats(uid)
    })
  })

  // ---------- Theses & Revision Trail ----------
  r.get('/cognitive/theses', (req: AuthedRequest, res) => {
    const status = String(req.query.status || '')
    ok(res, ctx.cognitive.listTheses(status))
  })

  r.post('/cognitive/theses', (req: AuthedRequest, res) => {
    const b = req.body as Record<string, unknown>
    const result = ctx.cognitive.upsertThesis({
      code: String(b.code || ''),
      name: b.name ? String(b.name) : undefined,
      trackBeta: b.track_beta != null ? String(b.track_beta) : b.trackBeta != null ? String(b.trackBeta) : undefined,
      moatAlpha: b.moat_alpha != null ? String(b.moat_alpha) : b.moatAlpha != null ? String(b.moatAlpha) : undefined,
      valuationRuler:
        b.valuation_ruler != null ? String(b.valuation_ruler) : b.valuationRuler != null ? String(b.valuationRuler) : undefined,
      rating: b.rating ? String(b.rating) : undefined,
      status: b.status ? String(b.status) : undefined,
      keyCatalysts: b.key_catalysts != null ? String(b.key_catalysts) : undefined,
      falsifiers: b.falsifiers != null ? String(b.falsifiers) : undefined,
      targetPct: b.target_pct != null ? Number(b.target_pct) : undefined,
      changeType: (String(b.change_type || 'fact') as ThesisChangeType),
      reason: String(b.reason || '人工更新台账')
    })
    try {
      const t = result.thesis
      const md = `---\ntype: thesis\ncode: ${t.code}\nname: ${t.name}\nrating: ${t.rating}\nversion: ${t.version}\nupdated: ${today()}\ntags: [标的台账, ${t.name}, ${t.rating}]\n---\n\n# ${t.name}（${t.code}）｜评级：${t.rating}（v${t.version}）\n\n- **行业贝塔**：${t.track_beta || '待补'}\n- **公司阿尔法**：${t.moat_alpha || '待补'}\n- **估值标尺**：${t.valuation_ruler || '待补'}\n- **关键催化**：${t.key_catalysts || '待补'}\n- **核心证伪线**：${t.falsifiers || '待补'}\n- **目标仓位上限**：${t.target_pct || 0}%\n- **最近变更（${String(b.change_type || 'fact')}）**：${String(b.reason || '人工更新台账')}\n`
      ctx.brain.write(t.brain_path, md, req.user!.id, { mode: 'replace', checkDuplicate: false })
    } catch {
      /* sqlite row stays authoritative */
    }
    ok(res, result)
  })

  r.get('/cognitive/revisions', (req: AuthedRequest, res) => {
    ok(res, ctx.cognitive.listThesisRevisions(String(req.query.code || ''), Math.min(200, Number(req.query.limit || 50))))
  })

  // ---------- Predictions ----------
  r.get('/cognitive/predictions', (req: AuthedRequest, res) => {
    const status = String(req.query.status || '')
    ok(res, {
      items: ctx.cognitive.listPredictions(status, Math.min(200, Number(req.query.limit || 80))),
      stats: ctx.cognitive.predictionStats()
    })
  })

  r.post('/cognitive/predictions', (req: AuthedRequest, res) => {
    const b = req.body as Record<string, unknown>
    const item = ctx.cognitive.addPrediction({
      targetCode: b.target_code ? String(b.target_code) : undefined,
      targetName: b.target_name ? String(b.target_name) : undefined,
      claim: String(b.claim || ''),
      verifyMetric: b.verify_metric ? String(b.verify_metric) : undefined,
      falsifyCondition: String(b.falsify_condition || ''),
      verifyBy: b.verify_by ? String(b.verify_by) : undefined
    })
    ok(res, item)
  })

  r.post('/cognitive/predictions/:id/resolve', (req: AuthedRequest, res) => {
    const b = req.body as { status?: 'hit' | 'miss' | 'expired' | 'void'; outcomeNote?: string; evidencePath?: string }
    if (!b.status || !['hit', 'miss', 'expired', 'void'].includes(b.status)) throw new Error('结算状态无效')
    const updated = ctx.cognitive.resolvePrediction(
      Number(req.params.id),
      b.status,
      String(b.outcomeNote || '人工复核结算'),
      b.evidencePath
    )
    ok(res, updated)
  })

  // ---------- Reflections (Evidence-Gated L1 Evolution) ----------
  r.get('/cognitive/reflections', (req: AuthedRequest, res) => {
    ok(res, ctx.cognitive.listReflections(String(req.query.status || ''), Math.min(100, Number(req.query.limit || 50))))
  })

  r.post('/cognitive/reflections/:id/review', (req: AuthedRequest, res) => {
    const b = req.body as { action?: 'validate' | 'promote' | 'reject'; mentorOverride?: boolean; addEvidenceRef?: string }
    const action = b.action || 'validate'
    const id = Number(req.params.id)
    const before = ctx.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(id) as
      | { id: number; target_doc: string | null; evidence_count: number; status: string }
      | undefined
    if (!before) throw new Error('反思候选不存在')
    const targetDocBefore = String(before.target_doc || 'identity/rules.md').replace(/\\/g, '/').replace(/^\/+/, '')
    const targetDocBeforeLower = targetDocBefore.toLowerCase()
    let archivePath: string | null = null
    if (action === 'promote' && targetDocBeforeLower !== 'root' && !targetDocBeforeLower.startsWith('root/')) {
      archivePath = saveReflectionArchive(ctx, targetDocBefore, req.user!.id)
    }
    const updated = ctx.cognitive.reviewReflection(id, action, {
      mentorOverride: !!b.mentorOverride,
      addEvidenceRef: b.addEvidenceRef,
      archivePath: archivePath || undefined
    })
    if (action === 'promote') {
      const targetDoc = String(updated.target_doc || 'identity/rules.md').replace(/\\/g, '/').replace(/^\/+/, '')
      const targetDocLower = targetDoc.toLowerCase()
      if (targetDocLower !== 'root' && !targetDocLower.startsWith('root/')) {
        const entry = `## ${today()} · 经实证晋升规则 (#${updated.id})\n- **规则内容**：${String(updated.proposed_change || '')}\n- **依据与来源**：${String(updated.rationale || '')}（累计实证 ${String(updated.evidence_count || 1)} 条）\n${archivePath ? `- **晋升前快照**：${archivePath}（可一键回滚）\n` : ''}`
        try {
          let baseRaw = ''
          try {
            baseRaw = ctx.brain.read(targetDoc).raw
          } catch {
            baseRaw = archivePath ? ctx.brain.read(archivePath).raw : ''
          }
          if (baseRaw) {
            ctx.brain.write(
              targetDoc,
              `${baseRaw.replace(/\s*$/, '')}\n\n${entry}`.replace(/\s*$/, '') + '\n',
              req.user!.id,
              { mode: 'replace', checkDuplicate: false }
            )
          } else {
            ctx.brain.append(targetDoc, `\n\n${entry}`, req.user!.id)
          }
        } catch {
          /* database promotion record still persisted */
        }
      }
    }
    ok(res, updated)
  })

  r.post('/cognitive/reflections/:id/rollback', (req: AuthedRequest, res) => {
    const id = Number(req.params.id)
    if (!Number.isFinite(id) || id <= 0) throw new Error('反思候选 ID 无效')
    const row = ctx.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(id) as
      | { id: number; target_doc: string | null; archive_path: string | null; status: string }
      | undefined
    if (!row) throw new Error('反思候选不存在')
    if (row.status !== 'promoted') {
      throw new Error(`只有已晋升（promoted）的反思才能回滚，当前状态：${row.status}`)
    }
    const archivePath = String(row.archive_path || '').trim()
    const targetDoc = String(row.target_doc || 'identity/rules.md').replace(/\\/g, '/').replace(/^\/+/, '')
    if (archivePath) {
      const targetLower = targetDoc.toLowerCase()
      if (targetLower === 'root' || targetLower.startsWith('root/')) {
        throw new Error('root 根部层只读，禁止回滚写入')
      }
      const archive = ctx.brain.read(archivePath)
      ctx.brain.write(targetDoc, archive.raw, req.user!.id, { mode: 'replace', checkDuplicate: false })
    }
    const updated = ctx.cognitive.rollbackReflection(id)
    ctx.store.audit(req.user!.id, 'reflection.rollback', {
      id,
      targetDoc,
      archivePath: archivePath || null
    })
    ok(res, updated)
  })

  // ---------- Philosophy & Personality Evolutions ----------
  r.get('/cognitive/philosophy-evolutions', (req: AuthedRequest, res) => {
    const status = String(req.query.status || '')
    const limit = Math.max(1, Math.min(100, Number(req.query.limit || 40)))
    ok(res, ctx.cognitive.listPhilosophyEvolutions(status, limit))
  })

  r.post('/cognitive/philosophy-evolutions/:id/rollback', (req: AuthedRequest, res) => {
    const id = Number(req.params.id)
    if (!Number.isFinite(id) || id <= 0) throw new Error('思想演进 ID 无效')
    const row = ctx.cognitive.getPhilosophyEvolution(id)
    if (!row) throw new Error('思想演进记录不存在')
    if (row.status !== 'active') {
      throw new Error(`只有生效中（active）的思想演进才能回滚，当前状态：${row.status}`)
    }
    const targetDoc = String(row.target_doc || '').replace(/\\/g, '/').replace(/^\/+/, '')
    if (!targetDoc) throw new Error('演进记录缺少目标文档')
    const targetLower = targetDoc.toLowerCase()
    if (targetLower === 'root' || targetLower.startsWith('root/')) {
      throw new Error('root 根部层只读，禁止回滚写入')
    }
    const archivePath = String(row.archive_path || '').trim()
    if (!archivePath) throw new Error('该演进记录缺少历史快照，无法回滚')
    const archive = ctx.brain.read(archivePath)
    ctx.brain.write(targetDoc, archive.raw, req.user!.id, { mode: 'replace', checkDuplicate: false })
    const updated = ctx.cognitive.markPhilosophyRolledBack(id)
    ctx.store.audit(req.user!.id, 'philosophy.rollback', { id, targetDoc, archivePath })
    ok(res, updated)
  })

  // ---------- Memory Metabolism (Anti-Bloat × Continuous Evolution) ----------
  r.get('/cognitive/memory-health', (_req: AuthedRequest, res) => {
    ok(res, ctx.memoryConsolidation.audit())
  })

  r.post('/cognitive/memory-rotate', (req: AuthedRequest, res) => {
    const b = (req.body || {}) as { path?: string; keepKb?: number }
    const keepBytes = b.keepKb != null ? Math.max(8, Math.min(32, Number(b.keepKb))) * 1024 : undefined
    const target = String(b.path || '').trim()
    const results = target
      ? [ctx.memoryConsolidation.rotateLivingDoc(target, req.user!.id, { keepBytes })]
      : ctx.memoryConsolidation.rotateAllOversized(req.user!.id, { keepBytes })
    ok(res, { results, health: ctx.memoryConsolidation.audit() })
  })

  r.post('/cognitive/reflections/merge', (req: AuthedRequest, res) => {
    const b = (req.body || {}) as { primaryId?: number; duplicateIds?: number[] }
    const primaryId = Number(b.primaryId)
    const duplicateIds = Array.isArray(b.duplicateIds) ? b.duplicateIds.map(Number) : []
    if (!Number.isFinite(primaryId) || primaryId <= 0) throw new Error('primaryId 无效')
    const merged = ctx.memoryConsolidation.mergeDuplicateReflections(primaryId, duplicateIds, req.user!.id)
    ok(res, { merged, health: ctx.memoryConsolidation.audit() })
  })

  // ---------- Case Memories, Drift Audit & Monthly Scorecard ----------
  r.get('/cognitive/cases', (req: AuthedRequest, res) => {
    ok(res, ctx.cognitive.searchCaseMemories(String(req.query.q || ''), Math.min(100, Number(req.query.limit || 30))))
  })

  r.get('/cognitive/drift-audit', (req: AuthedRequest, res) => {
    ok(res, ctx.cognitive.driftAudit(Math.max(7, Math.min(180, Number(req.query.days || 30)))))
  })

  r.get('/cognitive/scorecard', (req: AuthedRequest, res) => {
    ok(res, ctx.evolution.computeMonthlyScorecard(req.user!.id, String(req.query.month || today().slice(0, 7))))
  })

  // ---------- Mentor Dialogues ----------
  r.get('/mentor/dialogues', (req: AuthedRequest, res) => {
    ok(res, ctx.cognitive.listMentorDialogues(Math.min(100, Number(req.query.limit || 40))))
  })

  r.post('/mentor/exchange', (req: AuthedRequest, res) => {
    const b = req.body as {
      sessionId?: string
      userInsight?: string
      aiStance?: 'agree' | 'challenge' | 'partial'
      aiResponse?: string
      evidenceUsed?: string[]
      adoptAsPrinciple?: boolean
    }
    const userInsight = String(b.userInsight || '').trim()
    const aiResponse = String(b.aiResponse || '').trim()
    if (!userInsight || !aiResponse) throw new Error('交锋观点与回应均不能为空')
    const stance = b.aiStance && ['agree', 'challenge', 'partial'].includes(b.aiStance) ? b.aiStance : 'partial'
    const rec = ctx.mentor.recordExchange({
      sessionId: b.sessionId,
      userInsight,
      aiStance: stance,
      aiResponse,
      evidenceUsed: Array.isArray(b.evidenceUsed) ? b.evidenceUsed : [],
      adoptAsPrinciple: !!b.adoptAsPrinciple,
      userId: req.user!.id
    })
    ok(res, rec)
  })

  r.post('/mentor/dialogues/:id/adopt', (req: AuthedRequest, res) => {
    ok(res, ctx.mentor.adoptDialogue(Number(req.params.id), req.user!.id))
  })

  r.post('/mentor/dialogues/:id/reject', (_req: AuthedRequest, res) => {
    ok(res, ctx.mentor.rejectDialogue(Number(_req.params.id)))
  })

  // ---------- Aide Sandbox Deliverables ----------
  r.get('/aide/drafts', (_req: AuthedRequest, res) => {
    const rows = ctx.store.db
      .prepare(
        "SELECT doc_id, path, title, tags, mtime, bytes, excerpt FROM brain_docs WHERE path LIKE 'insights/aide/%' ORDER BY mtime DESC LIMIT 60"
      )
      .all()
    ok(res, rows)
  })

  // ---------- Stock Cognitive Hub & Live Inspect (for Chart & Positions Views) ----------
  r.get('/stock/:code/cognitive', (req: AuthedRequest, res) => {
    const code = normalizeCode(String(req.params.code || ''))
    if (!code) throw new Error('标的代码无效')
    const thesis = ctx.cognitive.getThesis(code)
    const revisions = ctx.cognitive.listThesisRevisions(code, 20)
    const cases = ctx.cognitive.searchCaseMemories(code, 15)
    const predictions = ctx.store.db
      .prepare('SELECT * FROM prediction_items WHERE target_code = ? ORDER BY id DESC LIMIT 20')
      .all(code)
    const aSignals = ctx.store.db
      .prepare(
        "SELECT id, category, title, summary, source_name, published_at, signal_grade FROM intel_items WHERE deleted_at IS NULL AND stock_code = ? AND COALESCE(signal_grade,'A') = 'A' ORDER BY published_at DESC LIMIT 12"
      )
      .all(code)
    ok(res, { code, thesis, revisions, cases, predictions, aSignals })
  })

  r.post('/stock/:code/inspect', async (req: AuthedRequest, res) => {
    const code = normalizeCode(String(req.params.code || ''))
    if (!code) throw new Error('标的代码无效')
    const [revRes, flagRes, peerRes, annRes] = await Promise.allSettled([
      ctx.researchData.getRevenueBreakdown(code),
      ctx.researchData.getStepZeroRedFlags(code),
      ctx.researchData.getValuationAndPeers(code),
      ctx.researchData.listAnnouncements(code, { limit: 8 })
    ])
    ok(res, {
      code,
      revenueBreakdown: revRes.status === 'fulfilled' ? revRes.value : { error: (revRes.reason as Error)?.message || '获取失败' },
      stepZeroRedFlags: flagRes.status === 'fulfilled' ? flagRes.value : { error: (flagRes.reason as Error)?.message || '获取失败' },
      valuationAndPeers: peerRes.status === 'fulfilled' ? peerRes.value : { error: (peerRes.reason as Error)?.message || '获取失败' },
      announcements: annRes.status === 'fulfilled' ? annRes.value : []
    })
  })

  r.get('/positions/cognitive', (req: AuthedRequest, res) => {
    const uid = req.user!.id
    const accounts = ctx.trading.accounts(uid)
    const sim = accounts.find((a) => a.type === 'simulated') || accounts[0]
    const theses = ctx.cognitive.listTheses()
    const thesisByCode = new Map(theses.map((t) => [t.code, t]))
    const dueList = ctx.cognitive.listDuePredictions(today())
    const byCode: Record<string, unknown> = {}
    const totalAssets = Number(sim?.totalAssets || 0)
    const codes = new Set<string>([...(sim?.positions || []).map((p) => p.code), ...theses.map((t) => t.code)])
    for (const code of codes) {
      const pos = sim?.positions.find((p) => p.code === code)
      const actualPct = totalAssets > 0 && pos ? Math.round((Number(pos.market_value || 0) / totalAssets) * 1000) / 10 : 0
      const latestSignal = ctx.store.db
        .prepare(
          "SELECT id, title, published_at, source_name FROM intel_items WHERE deleted_at IS NULL AND stock_code = ? AND COALESCE(signal_grade,'A') = 'A' ORDER BY published_at DESC LIMIT 1"
        )
        .get(code)
      byCode[code] = {
        thesis: thesisByCode.get(code) || null,
        actualPct,
        latestSignal: latestSignal || null,
        duePredictionsCount: dueList.filter((p) => p.target_code === code).length
      }
    }
    ok(res, { totalAssets, byCode, positionPlan: readPortfolioPlan(ctx.store, uid) })
  })

  // ---------- Qualitative Portfolio Position Plan ----------
  r.get('/portfolio/plan', (req: AuthedRequest, res) => {
    ok(res, readPortfolioPlan(ctx.store, req.user!.id))
  })

  r.put('/portfolio/plan', (req: AuthedRequest, res) => {
    const b = (req.body || {}) as Record<string, unknown>
    const prev = readPortfolioPlan(ctx.store, req.user!.id)
    const pick = (keys: string[], fallback: string): string => {
      for (const key of keys) {
        if (b[key] !== undefined) return String(b[key] ?? '').slice(0, 4000)
      }
      return fallback
    }
    const plan: PortfolioPlan = {
      stance: pick(['stance'], prev?.stance || ''),
      cashGuidance: pick(['cashGuidance', 'cash_guidance'], prev?.cashGuidance || ''),
      sectorFocus: pick(['sectorFocus', 'sector_focus'], prev?.sectorFocus || ''),
      sizingPhilosophy: pick(['sizingPhilosophy', 'sizing_philosophy'], prev?.sizingPhilosophy || ''),
      notes: pick(['notes'], prev?.notes || ''),
      updatedAt: nowIso(),
      updatedBy: 'user'
    }
    ctx.store.setSetting(`portfolio.plan.${req.user!.id}`, plan)
    ctx.store.audit(req.user!.id, 'portfolio.plan.update', { source: 'user' })
    ok(res, plan)
  })

  // ---------- Bionic Rhythm & Signal Radar & Cleanse ----------
  r.get('/rhythm/state', (req: AuthedRequest, res) => {
    const uid = req.user!.id
    const rhythmState = ctx.heartbeat.state(uid)
    ok(res, {
      state: rhythmState,
      scheduleTimeline: rhythmState.scheduleTimeline,
      latestReports: listDeepReports(ctx, { scope: 'all', limit: 12 }).items,
      phases: RHYTHM_PHASES,
      runs: ctx.rhythm.listRuns(30, uid),
      agenda: ctx.agenda.list(uid, { limit: 40 }),
      agendaStats: ctx.agenda.stats(uid)
    })
  })

  r.post('/rhythm/toggle', (req: AuthedRequest, res) => {
    const enabled = !!req.body?.enabled
    const state = ctx.heartbeat.updateConfig(req.user!.id, { enabled })
    if (enabled) {
      const next = ctx.rhythm.computeNextPhaseWakeAt()
      const existingWakeMs = state.nextWakeAt ? Date.parse(String(state.nextWakeAt)) : NaN
      if (!Number.isFinite(existingWakeMs) || existingWakeMs <= Date.now() || next.atMs < existingWakeMs) {
        ctx.heartbeat.scheduleNext(req.user!.id, next.atMs, next.reason)
      }
    }
    ok(res, ctx.heartbeat.state(req.user!.id) || state)
  })

  r.post('/rhythm/run', async (req: AuthedRequest, res) => {
    const phase = req.body?.phase as RhythmPhase | undefined
    if (req.query.async === '1') {
      const state = ctx.heartbeat.state(req.user!.id)
      if (state.running) throw new Error('正在执行巡检中')
      void ctx.heartbeat.runNow(req.user!.id, 'manual', phase).catch((e: Error) => {
        ctx.store.notify(req.user!.id, 'heartbeat', '节律执行失败', e.message)
      })
      ok(res, { started: true, phase: phase || state.currentPhase })
      return
    }
    const result = await ctx.heartbeat.runNow(req.user!.id, 'manual', phase)
    ok(res, result)
  })

  // ---------- Autonomous Research Agenda ----------
  r.get('/agenda', (req: AuthedRequest, res) => {
    const uid = req.user!.id
    const status = String(req.query.status || '')
    const limit = Math.max(1, Math.min(200, Number(req.query.limit || 60)))
    ok(res, { items: ctx.agenda.list(uid, { status, limit }), stats: ctx.agenda.stats(uid) })
  })

  r.post('/agenda', (req: AuthedRequest, res) => {
    const b = req.body as Record<string, unknown>
    const rawType = b.task_type ?? b.taskType
    const rawCode = b.target_code ?? b.targetCode
    const rawName = b.target_name ?? b.targetName
    const rawDue = b.due_at ?? b.dueAt
    const result = ctx.agenda.add(req.user!.id, {
      title: String(b.title || ''),
      taskType: rawType ? (String(rawType) as AgentTaskType) : undefined,
      targetCode: rawCode ? String(rawCode) : undefined,
      targetName: rawName ? String(rawName) : undefined,
      sector: b.sector ? String(b.sector) : undefined,
      priority: b.priority != null ? Number(b.priority) : undefined,
      rationale: b.rationale ? String(b.rationale) : undefined,
      dueAt: rawDue ? String(rawDue) : undefined,
      source: 'user'
    })
    ok(res, result)
  })

  r.patch('/agenda/:id', (req: AuthedRequest, res) => {
    const uid = req.user!.id
    const id = Number(req.params.id)
    if (!Number.isFinite(id)) throw new Error('任务 ID 无效')
    const existing = ctx.store.db.prepare('SELECT id FROM agent_tasks WHERE id = ? AND user_id = ?').get(id, uid)
    if (!existing) throw new Error('研究任务不存在')
    const b = req.body as {
      status?: string
      priority?: number
      outcome_summary?: string
      outcomeSummary?: string
    }
    const outcome = b.outcome_summary ?? b.outcomeSummary
    if (b.status === 'done') {
      ok(res, ctx.agenda.complete(id, String(outcome || '用户手动标记完成')))
      return
    }
    if (b.status === 'pending' || b.status === 'skipped') {
      ok(res, ctx.agenda.requeueOrSkip(id, b.status, outcome ? String(outcome) : undefined))
      return
    }
    if (b.priority != null) {
      const priority = Math.max(1, Math.min(100, Math.round(Number(b.priority))))
      ctx.store.db
        .prepare('UPDATE agent_tasks SET priority = ?, updated_at = ? WHERE id = ? AND user_id = ?')
        .run(priority, nowIso(), id, uid)
      ok(res, ctx.store.db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(id))
      return
    }
    throw new Error('没有可更新的字段')
  })

  r.delete('/agenda/:id', (req: AuthedRequest, res) => {
    ok(res, { removed: ctx.agenda.remove(req.user!.id, Number(req.params.id)) })
  })

  r.post('/agenda/replenish', (req: AuthedRequest, res) => {
    const uid = req.user!.id
    const added = ctx.agenda.replenishAutoBacklog(uid)
    ok(res, { added, items: ctx.agenda.list(uid, { limit: 60 }), stats: ctx.agenda.stats(uid) })
  })

  r.post('/intel/scan', async (req: AuthedRequest, res) => {
    const code = req.body?.code ? normalizeCode(String(req.body.code)) : ''
    if (code) {
      ok(res, await ctx.intelRadar.scanTarget(code, req.body?.name ? String(req.body.name) : undefined))
      return
    }
    ok(res, await ctx.intelRadar.scanUniverse(req.user!.id))
  })

  return r
}
