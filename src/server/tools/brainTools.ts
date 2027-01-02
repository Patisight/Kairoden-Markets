import { MemoryConsolidationService } from '../memoryConsolidation'
import { cognitiveOf, enforceSovereignGuard, optStr, paginationMeta, sliceText, str, ToolDef } from './types'
import { safeJsonParse, safeRelativePath, today } from '../util'
import { canonicalizeJournalPath, detectDuplicateJournalHeaders, upsertDiarySection } from '../journalPolicy'

function escapeLike(input: string): string {
  return String(input || '').replace(/[\\%_]/g, '\\$&')
}

export const brainTools: ToolDef[] = [
  {
    name: 'memory_catalog',
    description: '按目录列出 Brain 记忆目录（标题、路径、标签、摘要），用于系统盘点某类记忆。',
    parameters: {
      type: 'object',
      properties: {
        prefix: { type: 'string', description: '如 theses/、facts/、insights/、journal/diary/' },
        query: { type: 'string', description: '可选标题/路径过滤' },
        limit: { type: 'number' }
      },
      required: []
    },
    handler: (ctx, args) => {
      const prefix = optStr(args.prefix, 100)
      const q = optStr(args.query, 100)
      const rawLimit = Number(args.limit || 80)
      const limit = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 80))
      const escPrefix = escapeLike(prefix)
      const escQ = escapeLike(q)
      const rows = ctx.store.db
        .prepare(
          `SELECT path, title, type, tags, mtime, excerpt FROM brain_docs
           WHERE (? = '' OR path LIKE ? ESCAPE '\\') AND (? = '' OR title LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\')
           ORDER BY mtime DESC LIMIT ?`
        )
        .all(prefix, `${escPrefix}%`, q, `%${escQ}%`, `%${escQ}%`, limit) as {
        path: string
        title: string
        type: string
        tags: string
        mtime: number
        excerpt: string
      }[]
      const items = rows.map((r) => ({
        path: r.path,
        title: r.title,
        type: r.type,
        tags: safeJsonParse<string[]>(r.tags, []),
        updatedAt: new Date(Number(r.mtime || 0)).toISOString().slice(0, 10),
        excerpt: String(r.excerpt || '').slice(0, 180)
      }))
      return { text: JSON.stringify(items, null, 2), data: items }
    }
  },
  {
    name: 'list_skills',
    description: '列出 Brain 技能库（投资方法论/分析流程），需要时用 read_skill 读取全文。',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: (ctx) => {
      const rows = ctx.store.db
        .prepare("SELECT path, title, excerpt FROM brain_docs WHERE path LIKE 'skills/%' ORDER BY path")
        .all() as { path: string; title: string; excerpt: string }[]
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'read_skill',
    description: '读取一个 Brain 技能全文（SKILL.md 或技能说明），支持 offset/limit 分块读取。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        offset: { type: 'number', description: '可选，正文字符起始偏移' },
        limit: { type: 'number', description: '可选，本次读取的最大字符数' }
      },
      required: ['path']
    },
    handler: (ctx, args) => {
      const safePath = safeRelativePath(str(args.path, 'path'))
      if (!safePath.toLowerCase().startsWith('skills/')) {
        throw new Error('read_skill 仅允许读取 skills/ 目录下的技能文档')
      }
      const doc = ctx.brain.read(safePath)
      const slice = sliceText(doc.raw, args, { legacyCap: 20000, ellipsis: '\n…（已截断）', maxLimit: 50000 })
      const data: Record<string, unknown> = { path: doc.path, title: doc.title }
      if (args.offset != null || args.limit != null) {
        const meta = paginationMeta(slice)
        Object.assign(data, meta)
        data.pagination = meta
      }
      return { text: slice.text, data }
    }
  },
  {
    name: 'memory_search',
    description: '在 AI Brain 中通过 FTS5 毫秒级全文检索记忆（标题、标签、正文、同义词）。',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' }, limit: { type: 'number' } },
      required: ['query']
    },
    handler: (ctx, args) => {
      const hits = ctx.brain.search(str(args.query, 'query', 100), Math.max(1, Math.min(30, Number(args.limit || 10))))
      return {
        text: JSON.stringify(
          hits.map((h) => ({
            path: h.path,
            title: h.title,
            type: h.type,
            tags: h.tags,
            score: h.score,
            snippet: h.snippet
          })),
          null,
          2
        ),
        data: hits
      }
    }
  },
  {
    name: 'memory_read',
    description: '读取 Brain 中一篇记忆的完整内容，支持 offset/limit 分块读取长文。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        offset: { type: 'number', description: '可选，正文字符起始偏移' },
        limit: { type: 'number', description: '可选，本次读取的最大字符数' }
      },
      required: ['path']
    },
    handler: (ctx, args) => {
      const doc = ctx.brain.read(str(args.path, 'path'))
      const slice = sliceText(doc.raw, args, { legacyCap: 16000, ellipsis: '\n\n…（已截断）', maxLimit: 50000 })
      const data: Record<string, unknown> = {
        path: doc.path,
        title: doc.title,
        tags: doc.tags,
        frontmatter: doc.frontmatter
      }
      if (args.offset != null || args.limit != null) {
        const meta = paginationMeta(slice)
        Object.assign(data, meta)
        data.pagination = meta
      }
      return { text: slice.text, data }
    }
  },
  {
    name: 'memory_write',
    description:
      '新建或整页写入一篇 Markdown 记忆。root 只读；journal/diary 与 journal/heartbeat 会自动规范化到唯一标准路径；禁止静默覆盖。若改原则请优先使用 propose_reflection。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
        mode: { type: 'string', enum: ['create', 'replace'] }
      },
      required: ['path', 'content']
    },
    write: true,
    handler: (ctx, args) => {
      const rawRel = str(args.path, 'path')
      const canon = canonicalizeJournalPath(rawRel)
      enforceSovereignGuard(ctx, '写入 Brain 记忆', canon.path)
      const mode = (args.mode as 'create' | 'replace') || 'create'
      const body = str(args.content, 'content', 180000)
      const doc = ctx.brain.write(canon.path, body, ctx.userId, { mode })
      const notes: string[] = []
      if (canon.changed) notes.push(`路径已自动规范化：${canon.originalPath} → ${doc.path}`)
      if (doc.path.startsWith('journal/diary/')) {
        const dups = detectDuplicateJournalHeaders(doc.raw)
        if (dups.length) {
          notes.push(`⚠️ 检测到重复 H2 主节（${dups.join('、')}），请改用 upsert_diary_section 按节合并，勿重复叠加同名主节`)
        }
      }
      return {
        text: `已写入 ${doc.path}（${doc.bytes} 字节）${notes.length ? '\n' + notes.join('\n') : ''}`,
        data: { path: doc.path, normalizedFrom: canon.changed ? canon.originalPath : null }
      }
    }
  },
  {
    name: 'memory_append',
    description: '在记忆页末尾追加内容（journal/diary 与 journal/heartbeat 会自动规范路径；更新已有日记主节请优先用 upsert_diary_section 以免重复章节）。',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content']
    },
    write: true,
    handler: (ctx, args) => {
      const rawRel = str(args.path, 'path')
      const canon = canonicalizeJournalPath(rawRel)
      enforceSovereignGuard(ctx, '追加 Brain 记忆', canon.path)
      const doc = ctx.brain.append(canon.path, str(args.content, 'content', 180000), ctx.userId)
      const notes: string[] = []
      if (canon.changed) notes.push(`路径已自动规范化：${canon.originalPath} → ${doc.path}`)
      if (doc.path.startsWith('journal/diary/')) {
        const dups = detectDuplicateJournalHeaders(doc.raw)
        if (dups.length) {
          notes.push(`⚠️ 检测到重复 H2 主节（${dups.join('、')}），请改用 upsert_diary_section 按节合并`)
        }
      }
      return {
        text: `已追加到 ${doc.path}${notes.length ? '\n' + notes.join('\n') : ''}`,
        data: { path: doc.path, normalizedFrom: canon.changed ? canon.originalPath : null }
      }
    }
  },
  {
    name: 'upsert_diary_section',
    description:
      '按主节名/编号原位更新或插入今日（或指定日期）日记的单个 H2 章节，避免同一份日记重复出现两套「一～五」。',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD，默认今日' },
        heading: { type: 'string', description: 'H2 节标题，如 "二、收盘与持仓" 或 "五、研究产出"' },
        content: { type: 'string', description: '该主节正文（不含 ## 标题行）' }
      },
      required: ['heading', 'content']
    },
    write: true,
    handler: (ctx, args) => {
      const d = String(args.date || today()).trim()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('date 必须为 YYYY-MM-DD')
      const rel = `journal/diary/${d.slice(0, 4)}/${d.slice(5, 7)}/${d}.md`
      enforceSovereignGuard(ctx, '更新日记章节', rel)
      const heading = str(args.heading, 'heading', 160)
      const body = str(args.content, 'content', 60000)
      let existing = ''
      let exists = true
      try {
        existing = ctx.brain.read(rel).raw
      } catch {
        exists = false
        existing = `---\ntype: diary\ntitle: ${d} 投资日记\ndate: ${d}\nupdated: ${d}\n---\n\n# ${d} 投资日记\n`
      }
      const merged = upsertDiarySection(existing, heading, body)
      const doc = ctx.brain.write(rel, merged.content, ctx.userId, { mode: exists ? 'replace' : 'create', checkDuplicate: false })
      return {
        text: `已${merged.action === 'replaced' ? '原位更新' : '插入'} ${doc.path} 章节「## ${heading.replace(/^#+\s*/, '')}」（${doc.bytes} 字节）`,
        data: { path: doc.path, action: merged.action }
      }
    }
  },
  {
    name: 'memory_replace',
    description: '对记忆页做精确文本替换（不是整页覆盖）。',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, search: { type: 'string' }, replace: { type: 'string' } },
      required: ['path', 'search', 'replace']
    },
    write: true,
    handler: (ctx, args) => {
      const rel = str(args.path, 'path')
      enforceSovereignGuard(ctx, '修改 Brain 记忆', rel)
      const doc = ctx.brain.replaceExact(
        rel,
        str(args.search, 'search', 4000),
        args.replace == null ? '' : String(args.replace),
        ctx.userId
      )
      return { text: `已精确替换 ${doc.path}`, data: { path: doc.path } }
    }
  },
  {
    name: 'memory_links',
    description: '查看一篇记忆的出链、反链、标签与相关认知。',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    handler: (ctx, args) => {
      const r = ctx.brain.linksOf(str(args.path, 'path'))
      return { text: JSON.stringify(r, null, 2), data: r }
    }
  },
  {
    name: 'memory_graph',
    description: '查看以某页为中心的知识图谱子图（1–3 跳）。',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, depth: { type: 'number' } },
      required: []
    },
    handler: (ctx, args) => {
      const g = ctx.brain.graph(args.path ? String(args.path) : undefined, Math.max(1, Math.min(3, Number(args.depth || 2))), 200)
      return { text: JSON.stringify(g, null, 2), data: g }
    }
  },
  {
    name: 'memory_health',
    description: 'Brain 体检：孤立页、断链、重复、缺 frontmatter、超 40KB、过期、root 篡改。',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: (ctx) => {
      const h = ctx.brain.auditReport()
      return { text: JSON.stringify(h, null, 2), data: h }
    }
  },
  {
    name: 'memory_audit',
    description: '记忆治理审计：统计与重复簇汇总。',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: (ctx) => {
      const h = ctx.brain.auditReport()
      return { text: JSON.stringify(h, null, 2), data: h }
    }
  },
  {
    name: 'memory_move',
    description: '移动/改名记忆页，并自动重写双链。',
    parameters: {
      type: 'object',
      properties: { from: { type: 'string' }, to: { type: 'string' } },
      required: ['from', 'to']
    },
    write: true,
    handler: (ctx, args) => {
      const from = str(args.from, 'from')
      const to = str(args.to, 'to')
      enforceSovereignGuard(ctx, '移动 Brain 记忆', from)
      enforceSovereignGuard(ctx, '移动 Brain 记忆', to)
      const r = ctx.brain.move(from, to, ctx.userId)
      return { text: `已移动，重写链接 ${r.rewritten} 处`, data: r }
    }
  },
  {
    name: 'memory_delete',
    description: '软删除记忆页到 .trash。',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, reason: { type: 'string' } },
      required: ['path']
    },
    write: true,
    handler: (ctx, args) => {
      const rel = str(args.path, 'path')
      enforceSovereignGuard(ctx, '删除 Brain 记忆', rel)
      const r = ctx.brain.softDelete(rel, ctx.userId, String(args.reason || ''))
      return { text: `已软删除到 ${r.trashPath}`, data: r }
    }
  },
  {
    name: 'memory_archive_section',
    description: '把记忆页中的某个标题章节归档到 journal/archive/ 并在原位留双链锚点，控制长页膨胀。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        heading: { type: 'string', description: '要归档的章节标题（不含 #）' }
      },
      required: ['path', 'heading']
    },
    write: true,
    handler: (ctx, args) => {
      const rel = str(args.path, 'path')
      const heading = str(args.heading, 'heading', 200)
      enforceSovereignGuard(ctx, '归档 Brain 记忆段落', rel)
      enforceSovereignGuard(ctx, '归档 Brain 记忆段落', 'journal/archive/')
      try {
        const r = ctx.brain.archiveSection(rel, heading, ctx.userId)
        return {
          text: `已将「${heading}」归档至 ${r.archivePath}（移除 ${r.removedChars} 字）`,
          data: { path: rel, heading, ...r }
        }
      } catch (e) {
        return {
          text: `归档失败：${(e as Error).message}`,
          data: { path: rel, heading, ok: false, error: (e as Error).message },
          success: false
        }
      }
    }
  },
  {
    name: 'memory_recent',
    description: '列出最近更新的 Brain 记忆文档（按 updated_at / mtime 倒序），可按 layer 过滤。',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number' },
        layer: { type: 'string', description: '可选目录层，如 insights、theses、journal' }
      },
      required: []
    },
    handler: (ctx, args) => {
      const rawLimit = Number(args.limit || 20)
      const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 20))
      const layer = optStr(args.layer, 100).replace(/^\/+|\/+$/g, '')
      const escLayer = escapeLike(layer)
      const rows = ctx.store.db
        .prepare(
          `SELECT path, title, type, tags, mtime, bytes, excerpt, updated_at FROM brain_docs
           WHERE (? = '' OR path = ? OR path LIKE ? ESCAPE '\\')
           ORDER BY COALESCE(updated_at, '') DESC, mtime DESC
           LIMIT ?`
        )
        .all(layer, layer, `${escLayer}/%`, limit) as {
        path: string
        title: string
        type: string
        tags: string
        mtime: number
        bytes: number
        excerpt: string
        updated_at: string | null
      }[]
      const items = rows.map((r) => ({
        path: r.path,
        title: r.title,
        type: r.type,
        tags: safeJsonParse<string[]>(r.tags, []),
        bytes: Number(r.bytes || 0),
        updatedAt: r.updated_at || new Date(Number(r.mtime || 0)).toISOString(),
        excerpt: String(r.excerpt || '').slice(0, 180)
      }))
      return { text: JSON.stringify(items, null, 2), data: items }
    }
  },
  {
    name: 'memory_supersede',
    description: '用新版本取代旧认知，旧文保留并标记 superseded。',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, new_path: { type: 'string' }, note: { type: 'string' } },
      required: ['path']
    },
    write: true,
    handler: (ctx, args) => {
      const rel = str(args.path, 'path')
      const newPath = args.new_path ? String(args.new_path) : ''
      enforceSovereignGuard(ctx, '替代 Brain 记忆', rel)
      if (newPath) enforceSovereignGuard(ctx, '替代 Brain 记忆', newPath)
      const r = ctx.brain.supersede(rel, ctx.userId, {
        newPath: newPath || undefined,
        note: args.note ? String(args.note) : undefined
      })
      return { text: `旧页保留，新页 ${r.newPath}`, data: r }
    }
  },
  {
    name: 'get_brain_stats',
    description: '查看 Brain 统计（文档数、链接、标签、root 版本、断链）与近30日认知漂移指标。',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: (ctx) => {
      const s = ctx.brain.stats()
      const drift = cognitiveOf(ctx).driftAudit(30)
      const out = { ...s, driftAudit: drift }
      return { text: JSON.stringify(out, null, 2), data: out }
    }
  },
  {
    name: 'consolidate_memory',
    description:
      '【记忆新陈代谢引擎】防止长期进化导致「记忆爆炸」又不随意删减智慧。action=audit 体检超体积活文档、已达标待晋升反思(≥3实证)、相似待合并反思簇、暂存交锋与到期预判；action=rotate 将白名单活文档的早期段落无损冷档至 journal/archive/（保留原文链接与最新活跃内容）；action=merge 安全合并重复反思候选并去重累计实证。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['audit', 'rotate', 'merge'] },
        path: { type: 'string', description: 'rotate 目标白名单活文档（省略则轮转所有超体积白名单文档）' },
        keep_kb: { type: 'number', description: 'rotate 保留的最新活跃体积（KB，默认 20）' },
        primary_id: { type: 'number', description: 'merge 主反思候选 ID' },
        duplicate_ids: { type: 'array', items: { type: 'number' }, description: 'merge 要并入的重复候选 ID 列表' }
      },
      required: ['action']
    },
    write: true,
    handler: (ctx, args) => {
      const action = str(args.action, 'action', 20)
      const svc = ctx.memoryConsolidation || new MemoryConsolidationService(ctx.store, ctx.brain, cognitiveOf(ctx))
      if (action === 'audit') {
        const report = svc.audit()
        return { text: JSON.stringify(report, null, 2), data: report }
      }
      enforceSovereignGuard(ctx, '执行记忆新陈代谢整理')
      if (action === 'rotate') {
        const keepBytes = args.keep_kb != null ? Math.max(8, Math.min(32, Number(args.keep_kb))) * 1024 : undefined
        const target = optStr(args.path, 200).trim()
        const results = target
          ? [svc.rotateLivingDoc(target, ctx.userId, { keepBytes })]
          : svc.rotateAllOversized(ctx.userId, { keepBytes })
        return { text: JSON.stringify(results, null, 2), data: results }
      }
      if (action === 'merge') {
        const primaryId = Number(args.primary_id)
        const dupIds = Array.isArray(args.duplicate_ids) ? args.duplicate_ids.map(Number) : []
        if (!Number.isFinite(primaryId) || primaryId <= 0) throw new Error('primary_id 无效')
        const merged = svc.mergeDuplicateReflections(primaryId, dupIds, ctx.userId)
        return { text: JSON.stringify(merged, null, 2), data: merged }
      }
      throw new Error(`未知 action：${action}`)
    }
  }
]
