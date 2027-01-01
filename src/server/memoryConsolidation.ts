import { BrainService } from './brain'
import { CognitiveRepository } from './cognitiveRepo'
import { Store } from './db'
import { titleSimilarity } from './intelRadar'
import { bjDate, nowIso, safeJsonParse, today } from './util'

const LIVING_DOC_ROTATE_ALLOWLIST = new Set([
  'LOG.md',
  'knowledge/sectors/_radar.md',
  'system/mentor-principles.md',
  'system/event-calendar.md',
  'system/candidate-pool.md',
  'identity/lessons.md',
  'identity/mindset.md',
  'identity/philosophy.md',
  'identity/rules.md',
  'identity/stock-selection.md',
  'journal/strategy-state.md',
  'journal/portfolio-state.md',
  'journal/performance-log.md',
  'journal/prediction-scoreboard.md'
])

const LIVING_DOC_CHECKLIST = [
  'LOG.md',
  'identity/mindset.md',
  'identity/philosophy.md',
  'identity/rules.md',
  'identity/lessons.md',
  'identity/stock-selection.md',
  'system/mentor-principles.md',
  'system/event-calendar.md',
  'system/candidate-pool.md',
  'knowledge/sectors/_radar.md',
  'journal/strategy-state.md',
  'journal/prediction-scoreboard.md'
]

export const OVERSIZED_DOC_THRESHOLD_BYTES = 36 * 1024
export const DEFAULT_KEEP_ACTIVE_BYTES = 20 * 1024

export interface OversizedLivingDoc {
  path: string
  bytes: number
  thresholdBytes: number
  rotatable: boolean
}

export interface ReflectionDuplicateCluster {
  primaryId: number
  duplicateIds: number[]
  similarity: number
  sample: string
}

export interface TierStat {
  tier: 'L0' | 'L1' | 'L2' | 'L3' | 'Archive' | 'Other'
  label: string
  docs: number
  bytes: number
}

export interface MemoryHealthReport {
  generatedAt: string
  oversizedLivingDocs: OversizedLivingDoc[]
  readyReflections: { id: number; targetDoc: string; evidenceCount: number; proposedChange: string }[]
  duplicateReflections: ReflectionDuplicateCluster[]
  stagedMentorCount: number
  adoptedMentorCount: number
  activePhilosophyCount: number
  overduePredictionsCount: number
  tiers: TierStat[]
  totalDocs: number
  totalBytes: number
  archiveSharePct: number
  needsAttention: boolean
}

export interface RotationResult {
  path: string
  rotatable: boolean
  rotated: boolean
  beforeBytes: number
  afterBytes: number
  archivedBytes: number
  archivePath: string | null
  reason?: string
}

export interface MergeReflectionsResult {
  primary: Record<string, unknown>
  mergedIds: number[]
  evidenceCount: number
}

function slugFromPath(rel: string): string {
  return rel
    .replace(/\.md$/i, '')
    .replace(/[\\/]+/g, '-')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
    .slice(0, 48)
}

function splitFrontmatter(raw: string): { fm: string; body: string } {
  const text = raw.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')
  if (!text.startsWith('---')) return { fm: '', body: text }
  const end = text.indexOf('\n---', 3)
  if (end < 0) return { fm: '', body: text }
  return { fm: text.slice(0, end + 4), body: text.slice(end + 4).replace(/^\n+/, '') }
}

/**
 * Memory metabolism engine: prevents long-term memory bloat without blindly
 * deleting wisdom. It surfaces oversized living docs, ready-to-promote
 * reflection drafts, near-duplicate rules, staged mentor insights, and
 * overdue predictions; supports lossless cold-archive rotation and safe
 * evidence-preserving deduplication.
 */
export class MemoryConsolidationService {
  store: Store
  brain: BrainService
  cog: CognitiveRepository

  constructor(store: Store, brain: BrainService, cog?: CognitiveRepository) {
    this.store = store
    this.brain = brain
    this.cog = cog || new CognitiveRepository(store)
  }

  audit(): MemoryHealthReport {
    const oversizedLivingDocs: OversizedLivingDoc[] = []
    for (const rel of LIVING_DOC_CHECKLIST) {
      try {
        const doc = this.brain.read(rel)
        if (doc.bytes > OVERSIZED_DOC_THRESHOLD_BYTES) {
          oversizedLivingDocs.push({
            path: rel,
            bytes: doc.bytes,
            thresholdBytes: OVERSIZED_DOC_THRESHOLD_BYTES,
            rotatable: LIVING_DOC_ROTATE_ALLOWLIST.has(rel)
          })
        }
      } catch {
        /* optional doc may not exist */
      }
    }
    oversizedLivingDocs.sort((a, b) => b.bytes - a.bytes)

    const drafts = this.store.db
      .prepare(
        "SELECT id, target_doc, proposed_change, rationale, evidence_count, status FROM reflection_candidates WHERE status IN ('draft', 'validated') ORDER BY evidence_count DESC, id ASC"
      )
      .all() as {
      id: number
      target_doc: string | null
      proposed_change: string
      rationale: string
      evidence_count: number
      status: string
    }[]

    const readyReflections = drafts
      .filter((d) => Math.max(1, Number(d.evidence_count || 1)) >= 3)
      .map((d) => ({
        id: d.id,
        targetDoc: d.target_doc || 'identity/rules.md',
        evidenceCount: Math.max(1, Number(d.evidence_count || 1)),
        proposedChange: String(d.proposed_change || '').slice(0, 180)
      }))

    const duplicateReflections: ReflectionDuplicateCluster[] = []
    const claimed = new Set<number>()
    for (let i = 0; i < drafts.length; i++) {
      const a = drafts[i]
      if (claimed.has(a.id)) continue
      const group: number[] = []
      let maxSim = 0
      for (let j = i + 1; j < drafts.length; j++) {
        const b = drafts[j]
        if (claimed.has(b.id)) continue
        const sim = titleSimilarity(a.proposed_change, b.proposed_change)
        if (sim >= 0.52) {
          group.push(b.id)
          claimed.add(b.id)
          if (sim > maxSim) maxSim = sim
        }
      }
      if (group.length) {
        claimed.add(a.id)
        duplicateReflections.push({
          primaryId: a.id,
          duplicateIds: group,
          similarity: Math.round(maxSim * 100) / 100,
          sample: String(a.proposed_change || '').slice(0, 100)
        })
      }
    }

    const mentorRows = this.store.db
      .prepare('SELECT status, COUNT(*) c FROM mentor_dialogues GROUP BY status')
      .all() as { status: string; c: number }[]
    const mentorMap = new Map(mentorRows.map((r) => [r.status, Number(r.c || 0)]))
    const stagedMentorCount = mentorMap.get('staged') || 0
    const adoptedMentorCount = mentorMap.get('adopted') || 0

    let activePhilosophyCount = 0
    try {
      const row = this.store.db
        .prepare("SELECT COUNT(*) c FROM philosophy_evolutions WHERE status = 'active'")
        .get() as { c: number }
      activePhilosophyCount = Number(row?.c || 0)
    } catch {
      activePhilosophyCount = 0
    }

    const overduePredictionsCount = this.cog.listDuePredictions(today()).length

    const tierAgg = new Map<TierStat['tier'], { label: string; docs: number; bytes: number }>([
      ['L0', { label: 'L0 核心心法与宪法', docs: 0, bytes: 0 }],
      ['L1', { label: 'L1 规则与导师共识', docs: 0, bytes: 0 }],
      ['L2', { label: 'L2 标的台账与世界模型', docs: 0, bytes: 0 }],
      ['L3', { label: 'L3 事实/研报/日记', docs: 0, bytes: 0 }],
      ['Archive', { label: '冷档历史归档', docs: 0, bytes: 0 }],
      ['Other', { label: '其他', docs: 0, bytes: 0 }]
    ])

    const allDocs = this.store.db
      .prepare('SELECT path, bytes FROM brain_docs')
      .all() as { path: string; bytes: number }[]

    let totalBytes = 0
    for (const d of allDocs) {
      const p = String(d.path || '')
      const b = Number(d.bytes || 0)
      totalBytes += b
      let tier: TierStat['tier'] = 'Other'
      if (p.includes('/archive/') || p.startsWith('journal/archive/') || p.startsWith('identity/evolution-history/')) {
        tier = 'Archive'
      } else if (
        p.startsWith('root/') ||
        p === 'identity/mindset.md' ||
        p === 'identity/philosophy.md' ||
        p === 'identity/thinking.md' ||
        p === 'identity/identity.md' ||
        p === 'identity/stock-selection.md'
      ) {
        tier = 'L0'
      } else if (
        p.startsWith('identity/') ||
        p.startsWith('system/mentor-') ||
        p.startsWith('skills/')
      ) {
        tier = 'L1'
      } else if (p.startsWith('theses/') || p.startsWith('knowledge/') || p.startsWith('world/')) {
        tier = 'L2'
      } else if (p.startsWith('facts/') || p.startsWith('insights/') || p.startsWith('journal/') || p.startsWith('system/')) {
        tier = 'L3'
      }
      const bucket = tierAgg.get(tier)!
      bucket.docs += 1
      bucket.bytes += b
    }

    const tiers: TierStat[] = [...tierAgg.entries()]
      .map(([tier, v]) => ({ tier, ...v }))
      .filter((t) => t.docs > 0 || t.tier !== 'Other')

    const archiveBytes = tierAgg.get('Archive')?.bytes || 0
    const archiveSharePct = totalBytes > 0 ? Math.round((archiveBytes / totalBytes) * 1000) / 10 : 0
    const needsAttention =
      oversizedLivingDocs.length > 0 ||
      readyReflections.length > 0 ||
      duplicateReflections.length > 0 ||
      overduePredictionsCount > 0 ||
      stagedMentorCount > 0

    return {
      generatedAt: nowIso(),
      oversizedLivingDocs,
      readyReflections,
      duplicateReflections,
      stagedMentorCount,
      adoptedMentorCount,
      activePhilosophyCount,
      overduePredictionsCount,
      tiers,
      totalDocs: allDocs.length,
      totalBytes,
      archiveSharePct,
      needsAttention
    }
  }

  /**
   * Compact single-line status injected into L1 memory context so the agent
   * naturally consolidates matured reflections and rotates bloated docs without
   * wasting prompt tokens.
   */
  compactStatusLine(): string {
    const r = this.audit()
    const parts: string[] = [
      `待晋升反思(实证≥3)：${r.readyReflections.length} 条`,
      `相似待合并反思簇：${r.duplicateReflections.length} 组`,
      `暂存人机交锋：${r.stagedMentorCount} 条`,
      `到期待核销预判：${r.overduePredictionsCount} 条`,
      `超体积活文档(>${Math.round(OVERSIZED_DOC_THRESHOLD_BYTES / 1024)}KB)：${r.oversizedLivingDocs.length} 份`
    ]
    const hint =
      r.oversizedLivingDocs.length > 0
        ? `｜建议对 ${r.oversizedLivingDocs.slice(0, 2).map((d) => d.path).join('、')} 执行 consolidate_memory(action="rotate")`
        : ''
    return `${parts.join(' · ')}${hint}`
  }

  /**
   * Losslessly rotate older sections of an allowlisted living document into
   * `journal/archive/<slug>-<YYYY-MM>.md`, keeping the newest ~keepBytes active.
   */
  rotateLivingDoc(
    relPath: string,
    userId: number | null,
    opts: { keepBytes?: number } = {}
  ): RotationResult {
    const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '')
    if (!LIVING_DOC_ROTATE_ALLOWLIST.has(rel)) {
      return {
        path: rel,
        rotatable: false,
        rotated: false,
        beforeBytes: 0,
        afterBytes: 0,
        archivedBytes: 0,
        archivePath: null,
        reason: `仅允许轮转白名单活文档：${[...LIVING_DOC_ROTATE_ALLOWLIST].join('、')}`
      }
    }
    const doc = this.brain.read(rel)
    const beforeBytes = doc.bytes
    const keepBytes = Math.max(8 * 1024, Math.min(32 * 1024, Number(opts.keepBytes || DEFAULT_KEEP_ACTIVE_BYTES)))
    if (beforeBytes <= keepBytes + 4096) {
      return {
        path: rel,
        rotatable: true,
        rotated: false,
        beforeBytes,
        afterBytes: beforeBytes,
        archivedBytes: 0,
        archivePath: null,
        reason: `当前体积 ${Math.round(beforeBytes / 1024)}KB 未超过轮转阈值`
      }
    }

    const { fm, body } = splitFrontmatter(doc.raw)
    const isLineLog = rel === 'LOG.md'
    let headerBlock = ''
    let archiveChunks: string[] = []
    let keepChunks: string[] = []

    if (isLineLog) {
      const lines = body.split('\n')
      // Keep H1 + intro blockquote lines as header
      let startIdx = 0
      while (startIdx < lines.length && (lines[startIdx].startsWith('# ') || lines[startIdx].startsWith('>') || !lines[startIdx].trim())) {
        startIdx++
        if (startIdx >= 8) break
      }
      headerBlock = lines.slice(0, startIdx).join('\n').trim()
      const rest = lines.slice(startIdx)
      // Detect chronological direction: newest-first vs oldest-first (include time when same day)
      const firstStamp = rest.slice(0, 20).join('\n').match(/(20\d{2}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/)
      const lastStamp = rest.slice(-20).join('\n').match(/(20\d{2}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/)
      const firstKey = firstStamp ? `${firstStamp[1]} ${firstStamp[2] || ''}`.trim() : ''
      const lastKey = lastStamp ? `${lastStamp[1]} ${lastStamp[2] || ''}`.trim() : ''
      const newestFirst = !!firstKey && !!lastKey && firstKey > lastKey

      // Split into sections starting with '## ' when present, otherwise line blocks
      const hasH2 = rest.some((l) => /^##\s+/.test(l))
      const units = hasH2
        ? rest.join('\n').split(/\n(?=##\s+)/).filter((s) => s.trim())
        : rest.filter((l) => l.length > 0)

      if (units.length <= 2) {
        return {
          path: rel,
          rotatable: true,
          rotated: false,
          beforeBytes,
          afterBytes: beforeBytes,
          archivedBytes: 0,
          archivePath: null,
          reason: '段落过少，无法安全切分归档'
        }
      }

      const sep = hasH2 ? '\n\n' : '\n'
      let keptSize = Buffer.byteLength(fm + headerBlock, 'utf8') + 512
      if (newestFirst) {
        for (let i = 0; i < units.length; i++) {
          const uBytes = Buffer.byteLength(units[i], 'utf8') + sep.length
          if (keepChunks.length === 0 || (keptSize + uBytes <= keepBytes && archiveChunks.length === 0)) {
            keepChunks.push(units[i])
            keptSize += uBytes
          } else {
            archiveChunks.push(units[i])
          }
        }
      } else {
        for (let i = units.length - 1; i >= 0; i--) {
          const uBytes = Buffer.byteLength(units[i], 'utf8') + sep.length
          if (keepChunks.length === 0 || (keptSize + uBytes <= keepBytes && archiveChunks.length === 0)) {
            keepChunks.unshift(units[i])
            keptSize += uBytes
          } else {
            archiveChunks.unshift(units[i])
          }
        }
      }
      if (!archiveChunks.length) {
        return {
          path: rel,
          rotatable: true,
          rotated: false,
          beforeBytes,
          afterBytes: beforeBytes,
          archivedBytes: 0,
          archivePath: null,
          reason: '最新条目已占满活跃预算，未切出可归档内容'
        }
      }
      const archiveContent = archiveChunks.join(sep).trim()
      const keptContent = keepChunks.join(sep).trim()
      return this.commitRotation(rel, fm, headerBlock, keptContent, archiveContent, beforeBytes, userId)
    }

    // Section-based rotation for structured living docs
    const sections = body.split(/\n(?=##\s+)/)
    if (sections.length <= 2) {
      return {
        path: rel,
        rotatable: true,
        rotated: false,
        beforeBytes,
        afterBytes: beforeBytes,
        archivedBytes: 0,
        archivePath: null,
        reason: '二级标题段落不足 3 个，跳过自动轮转'
      }
    }
    headerBlock = sections[0]?.trimStart().startsWith('## ') ? '' : (sections.shift() || '').trim()
    let keptSize = Buffer.byteLength(fm + headerBlock, 'utf8') + 512
    for (let i = sections.length - 1; i >= 0; i--) {
      const sec = sections[i]
      const sBytes = Buffer.byteLength(sec, 'utf8') + 2
      if (keepChunks.length === 0 || (keptSize + sBytes <= keepBytes && archiveChunks.length === 0)) {
        keepChunks.unshift(sec)
        keptSize += sBytes
      } else {
        archiveChunks.unshift(sec)
      }
    }
    if (!archiveChunks.length) {
      return {
        path: rel,
        rotatable: true,
        rotated: false,
        beforeBytes,
        afterBytes: beforeBytes,
        archivedBytes: 0,
        archivePath: null,
        reason: '最新段落体积较大，无法在不丢失当前上下文的情况下切分'
      }
    }
    return this.commitRotation(
      rel,
      fm,
      headerBlock,
      keepChunks.join('\n\n').trim(),
      archiveChunks.join('\n\n').trim(),
      beforeBytes,
      userId
    )
  }

  private commitRotation(
    rel: string,
    fm: string,
    headerBlock: string,
    keptContent: string,
    archiveContent: string,
    beforeBytes: number,
    userId: number | null
  ): RotationResult {
    const month = bjDate().slice(0, 7)
    const slug = slugFromPath(rel)
    const archivedBytes = Buffer.byteLength(archiveContent, 'utf8')
    const stamp = nowIso().slice(0, 16).replace('T', ' ')
    const block = `\n\n---\n\n> 轮转归档自 \`${rel}\` · ${stamp}\n\n${archiveContent}\n`
    const maxArchiveBytes = 180 * 1024

    // Shard monthly archive files if appending would approach brain.write()'s 200KB cap.
    let archivePath = `journal/archive/${slug}-${month}.md`
    let existingArchive = ''
    for (let part = 1; part <= 20; part += 1) {
      const candidate = part === 1 ? `journal/archive/${slug}-${month}.md` : `journal/archive/${slug}-${month}-part${part}.md`
      try {
        const raw = this.brain.read(candidate).raw
        if (Buffer.byteLength(raw, 'utf8') + Buffer.byteLength(block, 'utf8') <= maxArchiveBytes) {
          archivePath = candidate
          existingArchive = raw
          break
        }
      } catch {
        archivePath = candidate
        existingArchive = ''
        break
      }
    }
    const archiveTarget = archivePath.replace(/\.md$/, '')
    if (existingArchive) {
      this.brain.write(archivePath, `${existingArchive.replace(/\s*$/, '')}${block}`, userId, {
        mode: 'replace',
        checkDuplicate: false
      })
    } else {
      const archiveHeader = `---\ntype: archive\ntitle: ${rel} 冷档归档 (${month})\narchived_from: ${rel}\nupdated: ${today()}\n---\n\n# ${rel} · 冷档归档（${month}）\n\n> 由记忆新陈代谢引擎无损切档，原文完整保留，可随时通过 FTS5 或 \`memory_read\` 召回。`
      this.brain.write(archivePath, `${archiveHeader}${block}`, userId, {
        mode: 'create',
        checkDuplicate: false
      })
    }

    const pointer = `> [记忆轮转 ${today()}] 早期内容（约 ${Math.round(archivedBytes / 1024)}KB）已无损冷档至 [[${archiveTarget}]]，此处保留最新活跃内容以防上下文冗余。`
    const parts = [fm, headerBlock, pointer, keptContent].filter((p) => p && p.trim())
    const nextRaw = `${parts.join('\n\n').trim()}\n`
    this.brain.write(rel, nextRaw, userId, { mode: 'replace', checkDuplicate: false })
    const afterBytes = Buffer.byteLength(nextRaw, 'utf8')
    this.store.audit(userId, 'memory.rotate', {
      path: rel,
      archivePath,
      beforeBytes,
      afterBytes,
      archivedBytes
    })
    return {
      path: rel,
      rotatable: true,
      rotated: true,
      beforeBytes,
      afterBytes,
      archivedBytes,
      archivePath
    }
  }

  rotateAllOversized(userId: number | null, opts: { keepBytes?: number } = {}): RotationResult[] {
    const report = this.audit()
    const out: RotationResult[] = []
    for (const item of report.oversizedLivingDocs) {
      if (!item.rotatable) continue
      out.push(this.rotateLivingDoc(item.path, userId, opts))
    }
    return out
  }

  /**
   * Merge near-duplicate reflection drafts into one primary candidate without
   * losing any independent evidence reference or rationale context.
   */
  mergeDuplicateReflections(
    primaryId: number,
    duplicateIds: number[],
    userId: number | null
  ): MergeReflectionsResult {
    const ids = [...new Set(duplicateIds.map(Number).filter((x) => Number.isFinite(x) && x > 0 && x !== primaryId))]
    if (!ids.length) throw new Error('至少需要一条要合并的重复候选 ID')
    const primary = this.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(primaryId) as
      | { id: number; status: string; evidence_refs: string | null; rationale: string }
      | undefined
    if (!primary) throw new Error(`主候选 #${primaryId} 不存在`)
    if (primary.status === 'promoted' || primary.status === 'rejected') {
      throw new Error(`主候选 #${primaryId} 状态为 ${primary.status}，不可作为合并目标`)
    }

    const refs = new Set<string>(safeJsonParse<string[]>(primary.evidence_refs || '[]', []).map(String).filter(Boolean))
    const mergedNotes: string[] = []
    const actualMerged: number[] = []

    this.store.tx(() => {
      for (const dupId of ids) {
        const dup = this.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(dupId) as
          | { id: number; status: string; evidence_refs: string | null; rationale: string; proposed_change: string }
          | undefined
        if (!dup || dup.status === 'promoted' || dup.status === 'superseded') continue
        for (const r of safeJsonParse<string[]>(dup.evidence_refs || '[]', [])) {
          const s = String(r || '').trim()
          if (s) refs.add(s)
        }
        mergedNotes.push(`[并入#${dup.id}] ${String(dup.rationale || '').slice(0, 140)}`)
        this.store.db
          .prepare("UPDATE reflection_candidates SET status = 'superseded' WHERE id = ?")
          .run(dup.id)
        actualMerged.push(dup.id)
      }
      if (!actualMerged.length) throw new Error('没有可合并的有效候选')
      const nextRefs = [...refs]
      const nextCount = Math.max(1, nextRefs.length)
      const nextRationale = `${String(primary.rationale || '').trim()}\n${mergedNotes.join('\n')}`.trim().slice(0, 4000)
      this.store.db
        .prepare('UPDATE reflection_candidates SET evidence_refs = ?, evidence_count = ?, rationale = ? WHERE id = ?')
        .run(JSON.stringify(nextRefs), nextCount, nextRationale, primaryId)
    })

    const updated = this.store.db.prepare('SELECT * FROM reflection_candidates WHERE id = ?').get(primaryId) as Record<
      string,
      unknown
    >
    this.store.audit(userId, 'reflection.merge', {
      primaryId,
      mergedIds: actualMerged,
      evidenceCount: Number(updated.evidence_count || 1)
    })
    return {
      primary: updated,
      mergedIds: actualMerged,
      evidenceCount: Number(updated.evidence_count || 1)
    }
  }
}
