import { Router } from 'express'
import fs from 'node:fs'
import path from 'node:path'
import { AppContext } from '../context'
import { AuthedRequest, makeAuthMiddleware } from '../auth'
import { normalizeCode } from '../market'
import { findMissingPeriods, parseJournalEntry } from '../journalPolicy'
import { nowIso, safeJsonParse, sha256, today } from '../util'

function ok(res: import('express').Response, data: unknown): void {
  res.json({ ok: true, data })
}

function finiteInt(v: unknown, fallback: number, min: number, max: number): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.floor(n)))
}

function assertOwnerOrAdmin(req: AuthedRequest, ownerId: unknown, msg = '无权修改他人记录'): void {
  if (req.user?.role === 'admin') return
  if (ownerId == null || Number(ownerId) === req.user?.id) return
  const err = new Error(msg) as Error & { status?: number }
  err.status = 403
  throw err
}

const RATINGS = ['核心', '持有', '观察', '警惕', '回避']

export type DeepReportScope = 'all' | 'stock' | 'industry'
export type DeepReportSourceType = 'stock_eval' | 'research'

export interface DeepReportItem {
  uid: string
  id: number
  sourceType: DeepReportSourceType
  scope: 'stock' | 'industry'
  subCategory?: string | null
  title: string
  date: string
  summary: string
  rating?: string | null
  stockCode?: string | null
  stockName?: string | null
  relatedCodes?: string | null
  conclusions?: string | null
  risks?: string | null
  charCount: number
  hasFiveSteps?: boolean
  fiveSteps?: { fundamental: boolean; sector: boolean; supplyChain: boolean; chainPosition: boolean; overall: boolean }
  category?: string | null
}

export function extractReportTitle(md: string | null | undefined, fallback: string): string {
  const m = String(md || '').match(/^#\s+(.+)$/m)
  const title = m?.[1]?.trim()
  return title ? title.slice(0, 300) : fallback
}

export function extractReportSummary(preferred: unknown, md: unknown, maxLen = 180): string {
  const cleanPref = String(preferred || '').trim()
  if (cleanPref.length >= 12) return cleanPref.slice(0, maxLen)
  const lines = String(md || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !/^[-|:\s]+$/.test(l) && !l.startsWith('---'))
    .map((l) =>
      l
        .replace(/^>\s*/, '')
        .replace(/^[-*]\s+/, '')
        .replace(/\|/g, ' ')
        .replace(/\*\*|__|`/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter((l) => l.length >= 8)
  const joined = lines.slice(0, 3).join(' · ')
  return joined ? joined.slice(0, maxLen) : cleanPref
}

function splitRelatedCodes(raw: unknown): string[] {
  return String(raw || '')
    .split(/[,，;；\s]+/)
    .map((c) => normalizeCode(c.trim()))
    .filter(Boolean)
}

export function listDeepReports(
  ctx: AppContext,
  opts: { scope?: string; code?: string; q?: string; limit?: number } = {}
): { items: DeepReportItem[]; counts: { all: number; stock: number; industry: number } } {
  const scope: DeepReportScope = opts.scope === 'stock' || opts.scope === 'industry' ? opts.scope : 'all'
  const code = normalizeCode(String(opts.code || ''))
  const q = String(opts.q || '').trim().toLowerCase()
  const limit = Math.max(1, Math.min(300, Number(opts.limit || 120)))

  const evalRows = ctx.store.db
    .prepare(
      `SELECT id, stock_code, stock_name, eval_date, overall_eval, rating,
              fundamental_eval, sector_eval, supply_chain_eval, chain_position_eval,
              substr(deep_analysis,1,2000) deep_preview,
              length(COALESCE(deep_analysis,'')) char_count, created_at
       FROM stock_evaluations
       WHERE (? = '' OR stock_code = ?)
       ORDER BY eval_date DESC, id DESC`
    )
    .all(code, code) as {
    id: number
    stock_code: string | null
    stock_name: string | null
    eval_date: string | null
    overall_eval: string | null
    rating: string | null
    fundamental_eval: string | null
    sector_eval: string | null
    supply_chain_eval: string | null
    chain_position_eval: string | null
    deep_preview: string | null
    char_count: number
    created_at: string | null
  }[]

  const researchRows = ctx.store.db
    .prepare(
      `SELECT id, category, title, summary, conclusions, risks, related_codes, tags,
              source_name, source_url, length(COALESCE(content,'')) char_count, created_at
       FROM research_items
       WHERE deleted_at IS NULL
       ORDER BY created_at DESC, id DESC`
    )
    .all() as {
    id: number
    category: string | null
    title: string
    summary: string | null
    conclusions: string | null
    risks: string | null
    related_codes: string | null
    tags: string | null
    source_name: string | null
    source_url: string | null
    char_count: number
    created_at: string | null
  }[]

  const items: DeepReportItem[] = []
  for (const row of evalRows) {
    const title = extractReportTitle(row.deep_preview, `${row.stock_name || row.stock_code || ''} · 五步法深度研报`)
    items.push({
      uid: `eval:${row.id}`,
      id: row.id,
      sourceType: 'stock_eval',
      scope: 'stock',
      title,
      date: String(row.eval_date || String(row.created_at || '').slice(0, 10)),
      summary: extractReportSummary(row.overall_eval, row.deep_preview),
      rating: row.rating || null,
      stockCode: row.stock_code || null,
      stockName: row.stock_name || null,
      charCount: Number(row.char_count || 0),
      hasFiveSteps: Boolean(row.fundamental_eval || row.sector_eval),
      fiveSteps: {
        fundamental: Boolean(row.fundamental_eval),
        sector: Boolean(row.sector_eval),
        supplyChain: Boolean(row.supply_chain_eval),
        chainPosition: Boolean(row.chain_position_eval),
        overall: Boolean(row.overall_eval)
      }
    })
  }
  for (const row of researchRows) {
    const codes = splitRelatedCodes(row.related_codes)
    items.push({
      uid: `research:${row.id}`,
      id: row.id,
      sourceType: 'research',
      scope: row.category === 'stock' ? 'stock' : 'industry',
      subCategory: row.category || null,
      title: String(row.title || ''),
      date: String(row.created_at || '').slice(0, 10),
      summary: String(row.summary || row.conclusions || ''),
      conclusions: row.conclusions || null,
      risks: row.risks || null,
      stockCode: codes.length === 1 ? codes[0] : null,
      relatedCodes: row.related_codes || null,
      charCount: Number(row.char_count || 0),
      category: row.category || null
    })
  }

  let filtered = items
  if (code) filtered = filtered.filter((item) => normalizeCode(String(item.stockCode || '')) === code)
  if (q) {
    filtered = filtered.filter((item) =>
      [item.title, item.stockName, item.stockCode, item.summary].some((value) =>
        String(value || '').toLowerCase().includes(q)
      )
    )
  }

  const counts = {
    all: filtered.length,
    stock: filtered.filter((item) => item.scope === 'stock').length,
    industry: filtered.filter((item) => item.scope === 'industry').length
  }
  const scoped = scope === 'all' ? filtered : filtered.filter((item) => item.scope === scope)
  scoped.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id - a.id)
  return { items: scoped.slice(0, limit), counts }
}


function validateEvaluation(b: Record<string, unknown>): void {
  const fields = ['fundamental_eval', 'sector_eval', 'supply_chain_eval', 'chain_position_eval', 'overall_eval']
  for (const f of fields) {
    if (String(b[f] || '').trim().length < 10) throw new Error(`五步法字段 ${f} 过短或为空`)
  }
  const deep = String(b.deep_analysis || '')
  if (deep.trim().length < 50) throw new Error('深度分析过短')
  if (!/来源|资料来源|出处|source/i.test(deep)) throw new Error('深度分析必须包含来源清单')
  if (!RATINGS.includes(String(b.rating))) throw new Error('评级不合法')
}

export function createContentRouter(ctx: AppContext): Router {
  const r = Router()
  const auth = makeAuthMiddleware(ctx.store, ctx.secret)
  r.use(auth)

  // ---------- intel ----------
  r.get('/intel', (req: AuthedRequest, res) => {
    const category = String(req.query.category || '')
    const macro = category === 'macro'
    const catClause = macro ? "category IN ('overall', 'sector', 'macro')" : "(? = '' OR category = ?)"
    const catParams: string[] = macro ? [] : [category, category]
    const grade = String(req.query.grade || '').toUpperCase()
    const q = String(req.query.q || '').trim()
    const importanceMin = finiteInt(req.query.importanceMin, 0, 0, 5)
    const limit = finiteInt(req.query.limit, 50, 1, 200)
    const offset = finiteInt(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER)
    const deleted = String(req.query.deleted || '') === '1'
    const deletedClause = deleted ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'
    const like = `%${q}%`
    const rows = ctx.store.db
      .prepare(
        `SELECT id, category, signal_grade, stock_code, stock_name, sector, title, summary, source_name, importance, tags, published_at, deleted_at
         FROM intel_items
         WHERE ${deletedClause}
           AND ${catClause}
           AND (? = '' OR COALESCE(signal_grade,'A') = ?)
           AND COALESCE(importance, 0) >= ?
           AND (? = '' OR title LIKE ? OR summary LIKE ? OR content LIKE ? OR stock_code LIKE ? OR stock_name LIKE ? OR tags LIKE ?)
         ORDER BY published_at DESC, id DESC LIMIT ? OFFSET ?`
      )
      .all(
        ...catParams,
        grade,
        grade,
        importanceMin,
        q,
        like,
        like,
        like,
        like,
        like,
        like,
        limit,
        offset
      )
    const total = ctx.store.db
      .prepare(
        `SELECT COUNT(*) c FROM intel_items
         WHERE ${deletedClause}
           AND ${catClause}
           AND (? = '' OR COALESCE(signal_grade,'A') = ?)
           AND COALESCE(importance, 0) >= ?
           AND (? = '' OR title LIKE ? OR summary LIKE ? OR content LIKE ? OR stock_code LIKE ? OR stock_name LIKE ? OR tags LIKE ?)`
      )
      .get(
        ...catParams,
        grade,
        grade,
        importanceMin,
        q,
        like,
        like,
        like,
        like,
        like,
        like
      ) as { c: number }
    ok(res, { items: rows, total: total.c, stats: ctx.intelRadar.lastStats() })
  })

  r.get('/intel/stats', (req: AuthedRequest, res) => {
    const rows = ctx.store.db
      .prepare(
        `SELECT COALESCE(signal_grade, 'A') AS grade, COUNT(*) AS c
         FROM intel_items WHERE deleted_at IS NULL GROUP BY COALESCE(signal_grade, 'A')`
      )
      .all() as { grade: string; c: number }[]
    const counts = { A: 0, B: 0, C: 0 }
    for (const row of rows) {
      if (row.grade === 'A' || row.grade === 'B' || row.grade === 'C') counts[row.grade] = row.c
    }
    const deletedNoise = (
      ctx.store.db
        .prepare(
          "SELECT COUNT(*) AS c FROM intel_items WHERE deleted_at IS NOT NULL AND (deleted_reason LIKE '%noise%' OR deleted_reason LIKE '%噪音%' OR deleted_reason LIKE '%噪声%')"
        )
        .get() as { c: number }
    ).c
    ok(res, { ...counts, deletedNoise, lastScan: ctx.intelRadar.lastStats() })
  })

  r.get('/intel/:id', (req: AuthedRequest, res) => {
    const row = ctx.store.db.prepare('SELECT * FROM intel_items WHERE id = ?').get(Number(req.params.id)) as
      | Record<string, unknown>
      | undefined
    if (!row) throw new Error('资讯不存在')
    ctx.store.db
      .prepare(
        'INSERT INTO intel_reads (user_id, intel_id, read_at) VALUES (?, ?, ?) ON CONFLICT(user_id, intel_id) DO UPDATE SET read_at = excluded.read_at'
      )
      .run(req.user!.id, Number(req.params.id), nowIso())
    ok(res, row)
  })

  r.delete('/intel/:id', (req: AuthedRequest, res) => {
    const id = finiteInt(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER)
    if (!id) throw new Error('资讯 ID 无效')
    assertOwnerOrAdmin(req, -1, '需要管理员权限才能删除系统资讯')
    const reason = String(req.body?.reason || '用户删除')
    ctx.store.db.prepare('UPDATE intel_items SET deleted_at = ?, deleted_reason = ? WHERE id = ?').run(nowIso(), reason, id)
    ctx.store.audit(req.user!.id, 'intel.delete', { id, reason })
    ok(res, { deleted: true })
  })

  r.post('/intel/:id/restore', (req: AuthedRequest, res) => {
    const id = finiteInt(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER)
    if (!id) throw new Error('资讯 ID 无效')
    assertOwnerOrAdmin(req, -1, '需要管理员权限才能恢复系统资讯')
    ctx.store.db.prepare('UPDATE intel_items SET deleted_at = NULL, deleted_reason = NULL WHERE id = ?').run(id)
    ctx.store.audit(req.user!.id, 'intel.restore', { id })
    ok(res, { restored: true })
  })

  // ---------- research ----------
  r.get('/research', (req: AuthedRequest, res) => {
    const category = String(req.query.category || '')
    const q = String(req.query.q || '').trim()
    const status = String(req.query.status || '')
    const deleted = String(req.query.deleted || '') === '1'
    const limit = finiteInt(req.query.limit, 50, 1, 200)
    const like = `%${q}%`
    const rows = ctx.store.db
      .prepare(
        `SELECT id, category, title, summary, conclusions, risks, related_codes, tags, importance, status, created_at, updated_at, deleted_at
         FROM research_items
         WHERE (deleted_at IS NULL OR ? = 1)
           AND (? = '' OR category = ?)
           AND (? = '' OR status = ?)
           AND (? = '' OR title LIKE ? OR summary LIKE ? OR conclusions LIKE ? OR related_codes LIKE ?)
         ORDER BY created_at DESC LIMIT ?`
      )
      .all(deleted ? 1 : 0, category, category, status, status, q, like, like, like, like, limit)
    ok(res, rows)
  })

  r.get('/research/:id', (req: AuthedRequest, res) => {
    const row = ctx.store.db.prepare('SELECT * FROM research_items WHERE id = ?').get(Number(req.params.id))
    if (!row) throw new Error('研究不存在')
    ok(res, row)
  })

  r.post('/research', (req: AuthedRequest, res) => {
    const b = req.body as Record<string, unknown>
    const title = String(b.title || '').trim()
    const content = String(b.content || '').trim()
    const conclusions = String(b.conclusions || '').trim()
    const risks = String(b.risks || '').trim()
    if (!title || title.length > 300) throw new Error('标题无效')
    if (content.length < 50) throw new Error('正文过短')
    if (conclusions.length < 10) throw new Error('必须写结论')
    if (risks.length < 5) throw new Error('必须写风险')
    const now = nowIso()
    const hash = sha256(title + content)
    const resIns = ctx.store.db
      .prepare(
        'INSERT INTO research_items (category, title, summary, content, conclusions, risks, related_codes, tags, importance, source_name, source_url, status, content_hash, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        String(b.category || 'macro'),
        title,
        String(b.summary || ''),
        content,
        conclusions,
        risks,
        String(b.related_codes || ''),
        String(b.tags || ''),
        finiteInt(b.importance, 3, 1, 5),
        String(b.source_name || ''),
        String(b.source_url || ''),
        'active',
        hash,
        now,
        now,
        req.user!.id
      )
    ctx.store.audit(req.user!.id, 'research.create', { id: resIns.lastInsertRowid, title })
    ok(res, { id: Number(resIns.lastInsertRowid) })
  })

  r.put('/research/:id', (req: AuthedRequest, res) => {
    const b = req.body as Record<string, unknown>
    const id = finiteInt(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER)
    const existing = ctx.store.db.prepare('SELECT * FROM research_items WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined
    if (!existing) throw new Error('研究不存在')
    assertOwnerOrAdmin(req, existing.created_by)
    const content = String(b.content ?? existing.content ?? '')
    const hash = sha256(String(b.title ?? existing.title) + content)
    ctx.store.db
      .prepare(
        'UPDATE research_items SET category = ?, title = ?, summary = ?, content = ?, conclusions = ?, risks = ?, related_codes = ?, tags = ?, importance = ?, source_name = ?, source_url = ?, content_hash = ?, updated_at = ? WHERE id = ?'
      )
      .run(
        String(b.category ?? existing.category),
        String(b.title ?? existing.title),
        String(b.summary ?? existing.summary ?? ''),
        content,
        String(b.conclusions ?? existing.conclusions ?? ''),
        String(b.risks ?? existing.risks ?? ''),
        String(b.related_codes ?? existing.related_codes ?? ''),
        String(b.tags ?? existing.tags ?? ''),
        finiteInt(b.importance ?? existing.importance, 3, 1, 5),
        String(b.source_name ?? existing.source_name ?? ''),
        String(b.source_url ?? existing.source_url ?? ''),
        hash,
        nowIso(),
        id
      )
    ctx.store.audit(req.user!.id, 'research.update', { id })
    ok(res, { updated: true })
  })

  r.delete('/research/:id', (req: AuthedRequest, res) => {
    const id = finiteInt(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER)
    const existing = ctx.store.db.prepare('SELECT created_by FROM research_items WHERE id = ?').get(id) as
      | { created_by: number | null }
      | undefined
    if (!existing) throw new Error('研究不存在')
    assertOwnerOrAdmin(req, existing.created_by)
    const reason = String(req.body?.reason || '用户删除')
    ctx.store.db.prepare('UPDATE research_items SET deleted_at = ?, deleted_reason = ? WHERE id = ?').run(nowIso(), reason, id)
    ctx.store.audit(req.user!.id, 'research.delete', { id })
    ok(res, { deleted: true })
  })

  r.post('/research/:id/restore', (req: AuthedRequest, res) => {
    const id = finiteInt(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER)
    const existing = ctx.store.db.prepare('SELECT created_by FROM research_items WHERE id = ?').get(id) as
      | { created_by: number | null }
      | undefined
    if (!existing) throw new Error('研究不存在')
    assertOwnerOrAdmin(req, existing.created_by)
    ctx.store.db.prepare('UPDATE research_items SET deleted_at = NULL, deleted_reason = NULL WHERE id = ?').run(id)
    ctx.store.audit(req.user!.id, 'research.restore', { id })
    ok(res, { restored: true })
  })

  r.post('/research/:id/supersede', (req: AuthedRequest, res) => {
    const id = finiteInt(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER)
    const nextId = finiteInt(req.body?.newId, 0, 1, Number.MAX_SAFE_INTEGER)
    if (!id || !nextId) throw new Error('缺少新研究 ID')
    const existing = ctx.store.db.prepare('SELECT created_by FROM research_items WHERE id = ?').get(id) as
      | { created_by: number | null }
      | undefined
    if (!existing) throw new Error('研究不存在')
    assertOwnerOrAdmin(req, existing.created_by)
    ctx.store.db.prepare("UPDATE research_items SET status = 'superseded' WHERE id = ?").run(id)
    ctx.store.db.prepare('UPDATE research_items SET supersedes_id = ? WHERE id = ?').run(id, nextId)
    ctx.store.audit(req.user!.id, 'research.supersede', { oldId: id, newId: nextId })
    ok(res, { superseded: true })
  })

  // ---------- evaluations ----------
  r.get('/evaluations', (req: AuthedRequest, res) => {
    const code = String(req.query.code || '')
    const rating = String(req.query.rating || '')
    const approval = String(req.query.approval || '')
    const q = String(req.query.q || '').trim()
    const like = `%${q}%`
    const rows = ctx.store.db
      .prepare(
        `SELECT id, stock_code, stock_name, eval_date, rating, approval_status, substr(overall_eval,1,300) overall_eval,
                substr(deep_analysis,1,300) deep_preview, created_at, updated_at
         FROM stock_evaluations
         WHERE (? = '' OR stock_code = ?)
           AND (? = '' OR rating = ?)
           AND (? = '' OR approval_status = ?)
           AND (? = '' OR stock_code LIKE ? OR stock_name LIKE ?)
         ORDER BY eval_date DESC, id DESC LIMIT 300`
      )
      .all(code, code, rating, rating, approval, approval, q, like, like)
    ok(res, rows)
  })

  r.get('/evaluations/:id', (req: AuthedRequest, res) => {
    const row = ctx.store.db.prepare('SELECT * FROM stock_evaluations WHERE id = ?').get(Number(req.params.id))
    if (!row) throw new Error('评价不存在')
    ok(res, row)
  })

  r.post('/evaluations', (req: AuthedRequest, res) => {
    const b = req.body as Record<string, unknown>
    validateEvaluation(b)
    const code = normalizeCode(String(b.stock_code || ''))
    const evalDate = String(b.eval_date || today())
    const now = nowIso()
    const existing = ctx.store.db
      .prepare('SELECT id FROM stock_evaluations WHERE stock_code = ? AND eval_date = ?')
      .get(code, evalDate) as { id: number } | undefined
    if (existing) {
      ctx.store.db
        .prepare(
          'UPDATE stock_evaluations SET stock_name = ?, fundamental_eval = ?, sector_eval = ?, supply_chain_eval = ?, chain_position_eval = ?, overall_eval = ?, rating = ?, deep_analysis = ?, approval_status = ?, updated_at = ? WHERE id = ?'
        )
        .run(
          String(b.stock_name || ''),
          String(b.fundamental_eval),
          String(b.sector_eval),
          String(b.supply_chain_eval),
          String(b.chain_position_eval),
          String(b.overall_eval),
          String(b.rating),
          String(b.deep_analysis),
          'approved',
          now,
          existing.id
        )
      ok(res, { id: existing.id, updated: true })
      return
    }
    const ins = ctx.store.db
      .prepare(
        'INSERT INTO stock_evaluations (stock_code, stock_name, eval_date, fundamental_eval, sector_eval, supply_chain_eval, chain_position_eval, overall_eval, rating, deep_analysis, approval_status, analysis_date, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        code,
        String(b.stock_name || ''),
        evalDate,
        String(b.fundamental_eval),
        String(b.sector_eval),
        String(b.supply_chain_eval),
        String(b.chain_position_eval),
        String(b.overall_eval),
        String(b.rating),
        String(b.deep_analysis),
        'approved',
        evalDate,
        now,
        now,
        req.user!.id
      )
    ctx.store.audit(req.user!.id, 'evaluation.create', { id: ins.lastInsertRowid, code })
    ok(res, { id: Number(ins.lastInsertRowid) })
  })

  r.post('/evaluations/:id/approve', (req: AuthedRequest, res) => {
    const id = finiteInt(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER)
    const existing = ctx.store.db.prepare('SELECT created_by FROM stock_evaluations WHERE id = ?').get(id) as
      | { created_by: number | null }
      | undefined
    if (!existing) throw new Error('评价不存在')
    assertOwnerOrAdmin(req, existing.created_by)
    const b = req.body as { status?: string; comment?: string }
    const status = b.status === 'rejected' ? 'rejected' : 'approved'
    ctx.store.db
      .prepare('UPDATE stock_evaluations SET approval_status = ?, approve_comment = ?, updated_at = ? WHERE id = ?')
      .run(status, String(b.comment || ''), nowIso(), id)
    ctx.store.audit(req.user!.id, 'evaluation.approve', { id, status })
    ok(res, { status })
  })

  // ---------- unified deep reports (stock evaluations + research) ----------
  r.get('/deep-reports', (req: AuthedRequest, res) => {
    ok(
      res,
      listDeepReports(ctx, {
        scope: String(req.query.scope || 'all'),
        code: String(req.query.code || ''),
        q: String(req.query.q || ''),
        limit: Number(req.query.limit || 120)
      })
    )
  })

  r.get('/deep-reports/:sourceType/:id', (req: AuthedRequest, res) => {
    const sourceType = String(req.params.sourceType || '')
    const id = Number(req.params.id)
    if (!Number.isFinite(id)) throw new Error('报告 ID 无效')
    if (sourceType === 'stock_eval') {
      const row = ctx.store.db.prepare('SELECT * FROM stock_evaluations WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined
      if (!row) throw new Error('评价不存在')
      const content = String(row.deep_analysis || '')
      const stockCode = row.stock_code ? String(row.stock_code) : null
      const stockName = row.stock_name ? String(row.stock_name) : null
      ok(res, {
        uid: `eval:${row.id}`,
        id: Number(row.id),
        sourceType: 'stock_eval',
        scope: 'stock',
        title: extractReportTitle(content, `${stockName || stockCode || ''} · 五步法深度研报`),
        date: String(row.eval_date || String(row.created_at || '').slice(0, 10)),
        content,
        summary: extractReportSummary(row.overall_eval, content),
        rating: row.rating || null,
        stockCode,
        stockName,
        fiveSteps: {
          fundamental: String(row.fundamental_eval || ''),
          sector: String(row.sector_eval || ''),
          supplyChain: String(row.supply_chain_eval || ''),
          chainPosition: String(row.chain_position_eval || ''),
          overall: String(row.overall_eval || '')
        },
        charCount: content.length
      })
      return
    }
    if (sourceType === 'research') {
      const row = ctx.store.db.prepare('SELECT * FROM research_items WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined
      if (!row) throw new Error('研究不存在')
      const content = String(row.content || '')
      ok(res, {
        uid: `research:${row.id}`,
        id: Number(row.id),
        sourceType: 'research',
        scope: String(row.category || '') === 'stock' ? 'stock' : 'industry',
        title: String(row.title || ''),
        date: String(row.created_at || '').slice(0, 10),
        content,
        summary: String(row.summary || ''),
        conclusions: String(row.conclusions || ''),
        risks: String(row.risks || ''),
        category: row.category || null,
        relatedCodes: row.related_codes || null,
        tags: row.tags || null,
        sourceName: row.source_name || null,
        sourceUrl: row.source_url || null,
        charCount: content.length
      })
      return
    }
    throw new Error('未知的报告类型')
  })

  r.get('/feedback', (req: AuthedRequest, res) => {
    const code = String(req.query.code || '')
    const status = String(req.query.status || '')
    const rows = ctx.store.db
      .prepare(
        'SELECT * FROM stock_feedback WHERE (? = ? OR stock_code = ?) AND (? = ? OR status = ?) ORDER BY id DESC LIMIT 100'
      )
      .all(code, '', code, status, '', status)
    ok(res, rows)
  })

  r.post('/feedback', (req: AuthedRequest, res) => {
    const b = req.body as { stockCode?: string; stockName?: string; evalId?: number; kind?: string; content?: string }
    const content = String(b.content || '').trim()
    if (!content) throw new Error('反馈内容不能为空')
    const now = nowIso()
    const ins = ctx.store.db
      .prepare(
        'INSERT INTO stock_feedback (stock_code, stock_name, eval_id, kind, content, source, status, user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        normalizeCode(String(b.stockCode || '')),
        String(b.stockName || ''),
        b.evalId ? Number(b.evalId) : null,
        String(b.kind || 'comment'),
        content,
        'user',
        'open',
        req.user!.id,
        now,
        now
      )
    ctx.store.audit(req.user!.id, 'feedback.create', { id: ins.lastInsertRowid })
    ok(res, { id: Number(ins.lastInsertRowid) })
  })

  r.post('/feedback/:id/answer', (req: AuthedRequest, res) => {
    const id = finiteInt(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER)
    const existing = ctx.store.db.prepare('SELECT user_id FROM stock_feedback WHERE id = ?').get(id) as
      | { user_id: number | null }
      | undefined
    if (!existing) throw new Error('反馈不存在')
    assertOwnerOrAdmin(req, existing.user_id)
    const answer = String(req.body?.answer || '').trim()
    if (!answer) throw new Error('回答不能为空')
    ctx.store.db
      .prepare("UPDATE stock_feedback SET answer = ?, status = 'answered', answered_at = ?, updated_at = ? WHERE id = ?")
      .run(answer, nowIso(), nowIso(), id)
    ok(res, { answered: true })
  })

  // ---------- watchlist ----------
  r.get('/watchlist', (req: AuthedRequest, res) => {
    const rows = ctx.store.db
      .prepare(
        'SELECT w.*, s.name, s.industry, s.market FROM watchlist w LEFT JOIN stock_meta s ON s.code = w.code WHERE w.user_id = ? ORDER BY w.sort ASC, w.id ASC'
      )
      .all(req.user!.id)
    const groups = ctx.store.db
      .prepare('SELECT group_name, COUNT(*) count FROM watchlist WHERE user_id = ? GROUP BY group_name ORDER BY MIN(sort)')
      .all(req.user!.id)
    ok(res, { items: rows, groups })
  })

  r.post('/watchlist', (req: AuthedRequest, res) => {
    const b = req.body as { codes?: string[]; code?: string; group?: string; note?: string; overwrite?: boolean }
    const rawList = b.codes || (b.code ? [b.code] : [])
    const group = String(b.group || '默认').slice(0, 50)
    const max = (
      ctx.store.db.prepare('SELECT COALESCE(MAX(sort),0) m FROM watchlist WHERE user_id = ?').get(req.user!.id) as { m: number }
    ).m
    const addedCodes: string[] = []
    const duplicates: string[] = []
    const invalid: { raw: string; reason: string }[] = []
    const seen = new Set<string>()
    let sortCursor = max
    for (const rawItem of rawList) {
      const raw = String(rawItem ?? '').trim()
      if (!raw) continue
      const norm = normalizeCode(raw)
      if (!/^(sh|sz|bj|hk)\d{5,6}$/.test(norm)) {
        // Resolve exact stock name from stock_meta when user pasted Chinese name.
        const byName = ctx.store.db
          .prepare('SELECT code FROM stock_meta WHERE name = ? LIMIT 1')
          .get(raw) as { code: string } | undefined
        if (byName && /^(sh|sz|bj|hk)\d{5,6}$/.test(byName.code)) {
          const code = byName.code
          if (seen.has(code)) continue
          seen.add(code)
          const exists = ctx.store.db
            .prepare('SELECT id FROM watchlist WHERE user_id = ? AND code = ?')
            .get(req.user!.id, code) as { id: number } | undefined
          if (exists && !b.overwrite) {
            duplicates.push(code)
            continue
          }
          sortCursor += 1
          ctx.store.db
            .prepare(
              b.overwrite
                ? 'INSERT INTO watchlist (user_id, code, group_name, sort, note, added_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, code) DO UPDATE SET group_name = excluded.group_name, note = CASE WHEN excluded.note <> \'\' THEN excluded.note ELSE watchlist.note END'
                : 'INSERT OR IGNORE INTO watchlist (user_id, code, group_name, sort, note, added_at) VALUES (?, ?, ?, ?, ?, ?)'
            )
            .run(req.user!.id, code, group, sortCursor, String(b.note || raw), nowIso())
          addedCodes.push(code)
          continue
        }
        invalid.push({ raw, reason: /^\d{5}$/.test(raw) ? '港股请补全 hk 前缀或 .HK 后缀' : '无效的证券代码' })
        continue
      }
      if (seen.has(norm)) continue
      seen.add(norm)
      const exists = ctx.store.db
        .prepare('SELECT id FROM watchlist WHERE user_id = ? AND code = ?')
        .get(req.user!.id, norm) as { id: number } | undefined
      if (exists && !b.overwrite) {
        duplicates.push(norm)
        continue
      }
      const meta = ctx.store.db.prepare('SELECT name FROM stock_meta WHERE code = ?').get(norm) as { name: string } | undefined
      sortCursor += 1
      ctx.store.db
        .prepare(
          b.overwrite
            ? 'INSERT INTO watchlist (user_id, code, group_name, sort, note, added_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, code) DO UPDATE SET group_name = excluded.group_name, note = CASE WHEN excluded.note <> \'\' THEN excluded.note ELSE watchlist.note END'
            : 'INSERT OR IGNORE INTO watchlist (user_id, code, group_name, sort, note, added_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(req.user!.id, norm, group, sortCursor, String(b.note || meta?.name || ''), nowIso())
      addedCodes.push(norm)
    }
    if (!addedCodes.length && !duplicates.length && invalid.length) {
      throw new Error(`未识别到有效证券代码：${invalid.map((x) => x.raw).join('、')}`)
    }
    ok(res, { added: addedCodes.length, codes: addedCodes, duplicates, invalid })
  })

  r.put('/watchlist/:id', (req: AuthedRequest, res) => {
    const b = req.body as { group?: string; note?: string; sort?: number }
    const existing = ctx.store.db
      .prepare('SELECT * FROM watchlist WHERE id = ? AND user_id = ?')
      .get(Number(req.params.id), req.user!.id) as Record<string, unknown> | undefined
    if (!existing) throw new Error('自选不存在')
    ctx.store.db
      .prepare('UPDATE watchlist SET group_name = ?, note = ?, sort = ? WHERE id = ?')
      .run(
        String(b.group ?? existing.group_name ?? '默认'),
        String(b.note ?? existing.note ?? ''),
        Number(b.sort ?? existing.sort ?? 0),
        Number(req.params.id)
      )
    ok(res, { updated: true })
  })

  r.delete('/watchlist/:id', (req: AuthedRequest, res) => {
    ctx.store.db.prepare('DELETE FROM watchlist WHERE id = ? AND user_id = ?').run(Number(req.params.id), req.user!.id)
    ok(res, { deleted: true })
  })

  r.post('/watchlist/reorder', (req: AuthedRequest, res) => {
    const ids = (req.body?.ids as number[]) || []
    const stmt = ctx.store.db.prepare('UPDATE watchlist SET sort = ? WHERE id = ? AND user_id = ?')
    ids.forEach((id, i) => stmt.run(i, Number(id), req.user!.id))
    ok(res, { reordered: ids.length })
  })

  r.get('/watchlist/industries', (req: AuthedRequest, res) => {
    const rows = ctx.store.db
      .prepare(
        `SELECT COALESCE(NULLIF(s.industry, ''), w.group_name, '未分类') industry, COUNT(*) count
         FROM watchlist w LEFT JOIN stock_meta s ON s.code = w.code
         WHERE w.user_id = ? GROUP BY COALESCE(NULLIF(s.industry, ''), w.group_name, '未分类') ORDER BY count DESC LIMIT 20`
      )
      .all(req.user!.id)
    ok(res, rows)
  })

  // ---------- diary (per-user isolated for non-admin accounts) ----------
  const isAdminUser = (u: AuthedRequest['user']): boolean => u?.role === 'admin'
  const diaryPrefixFor = (u: AuthedRequest['user']): string =>
    isAdminUser(u) ? 'journal/diary/' : `journal/diary/users/${u!.id}/`
  const diaryRelFor = (u: AuthedRequest['user'], date: string): string =>
    `${diaryPrefixFor(u)}${date.slice(0, 4)}/${date.slice(5, 7)}/${date}.md`
  const assertCanReadDiary = (u: AuthedRequest['user'], p: string): void => {
    if (isAdminUser(u)) {
      if (p.startsWith('journal/diary/users/')) throw new Error('无权访问其他用户的私人日记')
      if (!p.startsWith('journal/diary/') && !p.startsWith('journal/heartbeat/') && !p.startsWith('journal/retrospectives/')) {
        throw new Error('只能读取日记与复盘目录')
      }
      return
    }
    const own = diaryPrefixFor(u)
    if (!p.startsWith(own)) throw new Error('无权访问其他用户的投资日记')
  }
  const assertCanEditDiary = (u: AuthedRequest['user'], p: string): void => {
    if (isAdminUser(u)) {
      if (!p.startsWith('journal/diary/') || p.startsWith('journal/diary/users/')) {
        throw new Error('只能编辑本人普通日记')
      }
      return
    }
    if (!p.startsWith(diaryPrefixFor(u))) throw new Error('无权编辑其他用户的投资日记')
  }
  const buildDiaryTemplate = (date: string): string => `# ${date} 投资日记

## 1. 盘前计划

- 今日重点：
- 观察清单：
- 仓位计划：

## 2. 收盘复盘

- 指数与主线：
- 持仓表现：
- 异常信号：

## 3. 交易决策

- 今日交易：
- 决策依据：
- 证伪条件：

## 4. 认知增量

- 新事实：
- 修正的旧判断：

## 5. 研究产出

- 今日研究：
- 待验证：

## 6. 纪律治理

- 是否遵守仓位上限：
- 是否有情绪化交易：

## 7. 明日验证

- 需要验证的假设：
- 触发条件：

## 8. 一句话

`

  r.get('/diary/coverage', (req: AuthedRequest, res) => {
    if (!isAdminUser(req.user)) {
      ok(res, {
        coverage: { missingSummaries: [], duplicateDates: [], nonCanonicalCount: 0, summaryLine: '周期覆盖正常' },
        summaryStatus: null
      })
      return
    }
    ok(res, {
      coverage: findMissingPeriods(ctx.store, req.user!.id),
      summaryStatus: ctx.heartbeat.rhythm.getSummaryStatus(req.user!.id)
    })
  })

  r.get('/diary/tree', (req: AuthedRequest, res) => {
    const rows = isAdminUser(req.user)
      ? (ctx.store.db
          .prepare(
            "SELECT path, doc_id AS id, title, mtime, bytes FROM brain_docs WHERE (path LIKE 'journal/diary/%' AND path NOT LIKE 'journal/diary/users/%') OR path LIKE 'journal/heartbeat/%' OR path LIKE 'journal/retrospectives/%'"
          )
          .all() as { path: string; id: string; title: string; mtime: number; bytes: number }[])
      : (ctx.store.db
          .prepare(
            'SELECT path, doc_id AS id, title, mtime, bytes FROM brain_docs WHERE path LIKE ? ORDER BY path DESC'
          )
          .all(`${diaryPrefixFor(req.user)}%`) as { path: string; id: string; title: string; mtime: number; bytes: number }[])
    const dailyCounts = new Map<string, number>()
    const parsedRows = rows.map((r) => {
      const meta = parseJournalEntry(r.path)
      if (meta.kind === 'daily' && meta.periodKey) {
        dailyCounts.set(meta.periodKey, (dailyCounts.get(meta.periodKey) || 0) + 1)
      }
      return {
        ...r,
        year: meta.year,
        month: meta.month,
        quarter: meta.quarter,
        periodKind: meta.kind,
        periodKey: meta.periodKey,
        sortKey: meta.sortKey,
        heartbeat: meta.heartbeat,
        retrospective: meta.kind === 'retrospective',
        nonCanonical: meta.nonCanonical
      }
    })
    parsedRows.sort((a, b) => {
      // Summaries (annual/quarterly/monthly/weekly) and daily diaries sit above heartbeat logs
      const bucket = (x: typeof a): number => (x.heartbeat ? 1 : 0)
      if (bucket(a) !== bucket(b)) return bucket(a) - bucket(b)
      if (a.sortKey !== b.sortKey) return b.sortKey.localeCompare(a.sortKey)
      return b.path.localeCompare(a.path)
    })
    const items = parsedRows.map((item) => ({
      ...item,
      duplicateDate: item.periodKind === 'daily' && (dailyCounts.get(item.periodKey) || 0) > 1
    }))
    ok(res, items)
  })

  r.get('/diary', (req: AuthedRequest, res) => {
    const id = String(req.query.id || '')
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('文档 ID 无效')
    const p = ctx.brain.pathById(id)
    assertCanReadDiary(req.user, p)
    const doc = ctx.brain.readById(id)
    ok(res, { id: doc.id, path: doc.path, title: doc.title, frontmatter: doc.frontmatter, body: doc.body, raw: doc.raw })
  })

  r.get('/diary/template', (req: AuthedRequest, res) => {
    const date = String(req.query.date || today())
    const body = buildDiaryTemplate(date)
    ok(res, { date, path: diaryRelFor(req.user, date), body })
  })

  r.post('/diary', (req: AuthedRequest, res) => {
    const b = req.body as { date?: string; body?: string }
    const date = String(b.date || today())
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日期格式错误')
    const rel = diaryRelFor(req.user, date)
    const body = String(b.body || '')
    const content = `---\ntype: diary\ntitle: ${date} 投资日记\ndate: ${date}\nupdated: ${date}\nowner: ${req.user!.id}\n---\n\n${body}`
    let exists = true
    try {
      ctx.brain.read(rel)
    } catch {
      exists = false
    }
    const doc = ctx.brain.write(rel, content, req.user!.id, { mode: exists ? 'replace' : 'create', checkDuplicate: false })
    ok(res, { path: doc.path })
  })

  r.put('/diary', (req: AuthedRequest, res) => {
    const b = req.body as { id?: string; body?: string }
    const id = String(b.id || '')
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('文档 ID 无效')
    const p = ctx.brain.pathById(id)
    assertCanEditDiary(req.user, p)
    const doc = ctx.brain.readById(id)
    const content = doc.frontmatterRaw
      ? `---\n${doc.frontmatterRaw}\n---\n\n${String(b.body || '')}`
      : String(b.body || '')
    const saved = ctx.brain.write(p, content, req.user!.id)
    ok(res, { id: saved.id, path: saved.path, bytes: saved.bytes })
  })

  r.post('/diary/quick', (req: AuthedRequest, res) => {
    const b = req.body as { body?: string; kind?: string }
    const date = today()
    const rel = diaryRelFor(req.user, date)
    const text = String(b.body || '').trim()
    if (!text) throw new Error('内容为空')
    let exists = true
    try {
      ctx.brain.read(rel)
    } catch {
      exists = false
    }
    if (!exists) {
      // Seed full 8-section standard template on first quick note so today's diary stays complete.
      ctx.brain.write(
        rel,
        `---\ntype: diary\ntitle: ${date} 投资日记\ndate: ${date}\nupdated: ${date}\nowner: ${req.user!.id}\n---\n\n${buildDiaryTemplate(date).trimEnd()}\n\n## 快速记录\n\n- ${new Date().toTimeString().slice(0, 5)} ${text}\n`,
        req.user!.id,
        { mode: 'create', checkDuplicate: false }
      )
    } else {
      ctx.brain.append(rel, `\n### 快速记录 ${new Date().toTimeString().slice(0, 5)}\n\n${text}\n`, req.user!.id)
    }
    ok(res, { path: rel })
  })

  return r
}
