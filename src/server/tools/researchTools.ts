import yaml from 'js-yaml'
import { extractText } from 'unpdf'
import { normalizeCode } from '../market'
import { nowIso, sha256, today } from '../util'
import { assertPublicUrl, fetchPublic, htmlToText } from './net'
import {
  enforceSovereignGuard,
  isAfterAsOf,
  optStr,
  paginationMeta,
  sliceText,
  str,
  ToolContext,
  ToolDef
} from './types'

function sanitizeSlug(raw: string): string {
  return raw
    .replace(/[\\/:*?"<>|#\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64) || 'note'
}

function brainDocTitle(ctx: ToolContext, rel: string): string | null {
  const row = ctx.store.db.prepare('SELECT title FROM brain_docs WHERE path = ?').get(rel) as { title: string } | undefined
  return row ? String(row.title || '') : null
}

/**
 * Pick a Brain path for a research note. If the generated slug is already owned
 * by a document with a different title, append a numeric suffix instead of
 * silently overwriting the other research entry.
 */
function resolveResearchPath(ctx: ToolContext, baseRel: string, title: string): string {
  const exists = (rel: string): boolean => {
    if (brainDocTitle(ctx, rel) != null) return true
    try {
      ctx.brain.read(rel)
      return true
    } catch {
      return false
    }
  }
  const ownedByOther = (rel: string): boolean => {
    const stored = brainDocTitle(ctx, rel)
    if (stored != null) return stored.trim() !== title.trim()
    try {
      return ctx.brain.read(rel).title.trim() !== title.trim()
    } catch {
      return false
    }
  }
  if (!exists(baseRel) || !ownedByOther(baseRel)) return baseRel
  const stem = baseRel.replace(/\.md$/, '')
  for (let i = 2; i <= 99; i++) {
    const candidate = `${stem}-${i}.md`
    if (!exists(candidate) || !ownedByOther(candidate)) return candidate
  }
  return `${stem}-${Date.now() % 100000}.md`
}

export const researchTools: ToolDef[] = [
  {
    name: 'search_intel',
    description: '搜索资讯库（总体/板块/个股，默认过滤已软归档的股价噪音），返回标题、摘要、来源、信号等级与关联标的。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        category: { type: 'string', description: 'overall/sector/stock，可省略' },
        grade: { type: 'string', description: '可选 A/B/C 信号等级过滤' },
        limit: { type: 'number' }
      },
      required: ['query']
    },
    handler: (ctx, args) => {
      const q = `%${str(args.query, 'query', 100)}%`
      const limit = Math.max(1, Math.min(30, Number(args.limit || 10)))
      const rows = ctx.store.db
        .prepare(
          `SELECT id, category, signal_grade, stock_code, stock_name, sector, title, summary, source_name, importance, published_at
           FROM intel_items
           WHERE deleted_at IS NULL
             AND (title LIKE ? OR summary LIKE ? OR content LIKE ? OR tags LIKE ?)
             AND (? IS NULL OR category = ?)
             AND (? IS NULL OR signal_grade = ?)
             AND (? IS NULL OR substr(published_at,1,10) <= ?)
           ORDER BY importance DESC, published_at DESC LIMIT ?`
        )
        .all(
          q,
          q,
          q,
          q,
          args.category || null,
          args.category || null,
          args.grade || null,
          args.grade || null,
          ctx.asOf || null,
          ctx.asOf || null,
          limit
        )
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'get_intel',
    description: '阅读一条资讯全文（支持 offset/limit 分块读取长文）。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'number' },
        offset: { type: 'number', description: '可选，正文字符起始偏移' },
        limit: { type: 'number', description: '可选，本次读取的最大字符数' }
      },
      required: ['id']
    },
    handler: (ctx, args) => {
      const row = ctx.store.db
        .prepare('SELECT * FROM intel_items WHERE id = ? AND deleted_at IS NULL')
        .get(Number(args.id)) as Record<string, unknown> | undefined
      if (!row) throw new Error('资讯不存在')
      if (isAfterAsOf(ctx.asOf, row.published_at as string | null)) throw new Error('该资讯晚于补录日期，不能使用')
      if (row.content != null) {
        const full = String(row.content)
        const slice = sliceText(full, args, { legacyCap: 10000, ellipsis: '…' })
        row.content = slice.text
        if (args.offset != null || args.limit != null) {
          const meta = paginationMeta(slice)
          const out = { ...row, ...meta, pagination: meta }
          return { text: JSON.stringify(out, null, 2), data: out }
        }
      }
      return { text: JSON.stringify(row, null, 2), data: row }
    }
  },
  {
    name: 'search_research',
    description: '搜索研究库（宏观/行业/策略/扫描）。',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' }, category: { type: 'string' }, limit: { type: 'number' } },
      required: ['query']
    },
    handler: (ctx, args) => {
      const q = `%${str(args.query, 'query', 100)}%`
      const limit = Math.max(1, Math.min(30, Number(args.limit || 10)))
      const rows = ctx.store.db
        .prepare(
          'SELECT id, category, title, summary, conclusions, risks, related_codes, importance, status, created_at FROM research_items WHERE deleted_at IS NULL AND (title LIKE ? OR summary LIKE ? OR content LIKE ? OR conclusions LIKE ?) AND (? IS NULL OR category = ?) AND (? IS NULL OR substr(created_at,1,10) <= ?) ORDER BY created_at DESC LIMIT ?'
        )
        .all(q, q, q, q, args.category || null, args.category || null, ctx.asOf || null, ctx.asOf || null, limit)
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'get_research',
    description: '阅读一篇研究全文（支持 offset/limit 分块读取长文）。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'number' },
        offset: { type: 'number', description: '可选，正文字符起始偏移' },
        limit: { type: 'number', description: '可选，本次读取的最大字符数' }
      },
      required: ['id']
    },
    handler: (ctx, args) => {
      const row = ctx.store.db
        .prepare('SELECT * FROM research_items WHERE id = ? AND deleted_at IS NULL')
        .get(Number(args.id)) as Record<string, unknown> | undefined
      if (!row) throw new Error('研究不存在')
      if (isAfterAsOf(ctx.asOf, row.created_at as string | null, row.updated_at as string | null)) {
        throw new Error('该研究晚于补录日期，不能使用')
      }
      if (row.content != null) {
        const full = String(row.content)
        const slice = sliceText(full, args, { legacyCap: 12000, ellipsis: '…' })
        row.content = slice.text
        if (args.offset != null || args.limit != null) {
          const meta = paginationMeta(slice)
          const out = { ...row, ...meta, pagination: meta }
          return { text: JSON.stringify(out, null, 2), data: out }
        }
      }
      return { text: JSON.stringify(row, null, 2), data: row }
    }
  },
  {
    name: 'save_research',
    description:
      '写入一篇研究（SQLite 研究库 + AI Brain Markdown 双写闭环，含结论、风险、来源与双链）。在协查模式下自动落入 insights/aide/ 沙盒目录以免干扰自主台账。',
    parameters: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['macro', 'industry', 'strategy', 'scan', 'stock'] },
        title: { type: 'string' },
        summary: { type: 'string' },
        content: { type: 'string' },
        conclusions: { type: 'string' },
        risks: { type: 'string' },
        related_codes: { type: 'string' },
        tags: { type: 'string' },
        importance: { type: 'number' },
        source_name: { type: 'string' },
        source_url: { type: 'string' },
        date: { type: 'string', description: '可选 YYYY-MM-DD；历史补录时用补录日期而不是当前时间' }
      },
      required: ['category', 'title', 'summary', 'content', 'conclusions', 'risks']
    },
    write: true,
    handler: (ctx, args) => {
      const title = str(args.title, 'title', 200)
      const content = str(args.content, 'content', 60000)
      const conclusions = str(args.conclusions, 'conclusions', 10000)
      const risks = str(args.risks, 'risks', 10000)
      if (conclusions.length < 10) throw new Error('结论过短，不合格')
      if (risks.length < 5) throw new Error('必须写明风险')

      const reqDate = String(args.date || '').slice(0, 10)
      const asOf =
        ctx.asOf && /^\d{4}-\d{2}-\d{2}$/.test(ctx.asOf)
          ? /^\d{4}-\d{2}-\d{2}$/.test(reqDate) && reqDate < ctx.asOf
            ? reqDate
            : ctx.asOf
          : reqDate
      const docDate = /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? asOf : today()
      const stamp = /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? `${asOf}T15:30:00+08:00` : nowIso()
      const isAide = ctx.sessionMode === 'aide'
      const baseRel = isAide
        ? `insights/aide/${docDate}-${sanitizeSlug(title)}.md`
        : `insights/research/${docDate}-${sanitizeSlug(title)}.md`
      const rel = resolveResearchPath(ctx, baseRel, title)
      const relatedRaw = optStr(args.related_codes, 500)
      const wikiLinks = relatedRaw
        .split(/[,，\s]+/)
        .filter(Boolean)
        .slice(0, 8)
        .map((c) => `[[${c}]]`)
        .join(' ')
      const tagArr = optStr(args.tags, 300)
        .split(/[,，\s]+/)
        .filter(Boolean)
        .slice(0, 8)
      const fmYaml = yaml
        .dump(
          {
            type: 'research',
            category: String(args.category),
            mode: ctx.sessionMode || 'autonomous',
            title,
            updated: docDate,
            tags: ['研究', isAide ? '协查草稿' : String(args.category), ...tagArr]
          },
          { lineWidth: 200 }
        )
        .trim()
      const md = `---\n${fmYaml}\n---\n\n# ${title}\n\n${wikiLinks ? `关联标的：${wikiLinks}\n` : ''}${args.source_name ? `来源：${optStr(args.source_name, 200)} ${optStr(args.source_url, 400)}\n` : ''}\n## 核心摘要\n${optStr(args.summary, 2000)}\n\n## 关键结论\n${conclusions}\n\n## 风险与证伪点\n${risks}\n\n## 详细论证\n${content}\n`
      let actualRel = rel
      try {
        ctx.brain.write(rel, md, ctx.userId, { mode: 'replace', checkDuplicate: false })
      } catch {
        const fallbackDir = isAide ? 'insights/aide' : 'insights/research'
        const fallbackRel = `${fallbackDir}/${docDate}-${sanitizeSlug(title)}-${Date.now() % 10000}.md`
        ctx.brain.write(fallbackRel, md, ctx.userId, {
          mode: 'create',
          checkDuplicate: false
        })
        actualRel = fallbackRel
      }

      if (isAide) {
        return {
          text: `协查研究草稿已保存至独立沙盒 ${actualRel}（未混入自主研究库与台账）`,
          data: { brainPath: actualRel, sandbox: true }
        }
      }

      const hash = sha256(title + content)
      const res = ctx.store.db
        .prepare(
          'INSERT INTO research_items (category, title, summary, content, conclusions, risks, related_codes, tags, importance, source_name, source_url, status, content_hash, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          String(args.category),
          title,
          optStr(args.summary, 2000),
          content,
          conclusions,
          risks,
          relatedRaw,
          optStr(args.tags, 500),
          Number(args.importance || 3),
          optStr(args.source_name, 200),
          optStr(args.source_url, 1000),
          'active',
          hash,
          stamp,
          stamp,
          ctx.userId
        )
      ctx.store.audit(ctx.userId, 'research.create', { id: res.lastInsertRowid, title, brainPath: actualRel })
      return {
        text: `研究已双写入库 #${res.lastInsertRowid} + Brain(${actualRel})：${title}`,
        data: { id: Number(res.lastInsertRowid), brainPath: actualRel }
      }
    }
  },
  {
    name: 'list_evaluations',
    description: '查看个股五步法评价。',
    parameters: {
      type: 'object',
      properties: { code: { type: 'string' }, rating: { type: 'string' }, limit: { type: 'number' } },
      required: []
    },
    handler: (ctx, args) => {
      const limit = Math.max(1, Math.min(50, Number(args.limit || 20)))
      const code = args.code ? normalizeCode(String(args.code)) : null
      const rows = ctx.store.db
        .prepare(
          'SELECT id, stock_code, stock_name, eval_date, rating, approval_status, substr(overall_eval,1,200) overall_eval, updated_at FROM stock_evaluations WHERE (? IS NULL OR stock_code = ?) AND (? IS NULL OR rating = ?) AND (? IS NULL OR (substr(eval_date,1,10) <= ? AND substr(COALESCE(updated_at, created_at),1,10) <= ?)) ORDER BY eval_date DESC, id DESC LIMIT ?'
        )
        .all(
          code,
          code,
          args.rating || null,
          args.rating || null,
          ctx.asOf || null,
          ctx.asOf || null,
          ctx.asOf || null,
          limit
        )
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'get_evaluation',
    description: '阅读一份个股评价全文（五步法 + 深度分析）。',
    parameters: { type: 'object', properties: { id: { type: 'number' }, code: { type: 'string' } }, required: [] },
    handler: (ctx, args) => {
      const row = args.id
        ? ctx.store.db.prepare('SELECT * FROM stock_evaluations WHERE id = ?').get(Number(args.id))
        : ctx.store.db
            .prepare(
              'SELECT * FROM stock_evaluations WHERE stock_code = ? AND (? IS NULL OR substr(eval_date,1,10) <= ?) ORDER BY eval_date DESC, id DESC LIMIT 1'
            )
            .get(normalizeCode(String(args.code || '')), ctx.asOf || null, ctx.asOf || null)
      if (!row) throw new Error('评价不存在')
      const ev = row as Record<string, unknown>
      if (
        isAfterAsOf(
          ctx.asOf,
          ev.eval_date as string | null,
          ev.created_at as string | null,
          ev.updated_at as string | null,
          ev.analysis_date as string | null
        )
      ) {
        throw new Error('该评价晚于补录日期，不能使用')
      }
      return { text: JSON.stringify(ev, null, 2), data: ev }
    }
  },
  {
    name: 'save_evaluation',
    description:
      '写入个股五步法评价（协查模式禁止改写自主台账）。AI 工具写入一律进入「待复核」队列（approval_status 强制 pending，忽略任何 approved 请求）。评级：核心/持有/观察/警惕/回避。',
    parameters: {
      type: 'object',
      properties: {
        stock_code: { type: 'string' },
        stock_name: { type: 'string' },
        eval_date: { type: 'string' },
        fundamental_eval: { type: 'string' },
        sector_eval: { type: 'string' },
        supply_chain_eval: { type: 'string' },
        chain_position_eval: { type: 'string' },
        overall_eval: { type: 'string' },
        rating: { type: 'string', enum: ['核心', '持有', '观察', '警惕', '回避'] },
        deep_analysis: { type: 'string' },
        approval_status: { type: 'string', enum: ['pending', 'approved'] }
      },
      required: [
        'stock_code',
        'fundamental_eval',
        'sector_eval',
        'supply_chain_eval',
        'chain_position_eval',
        'overall_eval',
        'rating',
        'deep_analysis'
      ]
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '改写个股评价台账')
      const code = normalizeCode(str(args.stock_code, 'stock_code'))
      const fields = ['fundamental_eval', 'sector_eval', 'supply_chain_eval', 'chain_position_eval', 'overall_eval'] as const
      for (const f of fields) {
        if (optStr(args[f]).trim().length < 10) throw new Error(`五步法字段 ${f} 过短或为空，拒收`)
      }
      const deep = str(args.deep_analysis, 'deep_analysis', 60000)
      if (deep.length < 50) throw new Error('深度分析过短，拒收')
      if (!/来源|资料来源|出处|source/i.test(deep)) throw new Error('深度分析必须包含来源清单，拒收')
      const rating = str(args.rating, 'rating')
      if (!['核心', '持有', '观察', '警惕', '回避'].includes(rating)) throw new Error('评级不合法')
      const reqEvalDate = String(args.eval_date || '').slice(0, 10)
      const evalDate =
        ctx.asOf && /^\d{4}-\d{2}-\d{2}$/.test(ctx.asOf)
          ? /^\d{4}-\d{2}-\d{2}$/.test(reqEvalDate) && reqEvalDate < ctx.asOf
            ? reqEvalDate
            : ctx.asOf
          : reqEvalDate || today()
      const approvalStatus = 'pending' as const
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
            optStr(args.stock_name, 100),
            String(args.fundamental_eval),
            String(args.sector_eval),
            String(args.supply_chain_eval),
            String(args.chain_position_eval),
            String(args.overall_eval),
            rating,
            deep,
            approvalStatus,
            now,
            existing.id
          )
        ctx.store.audit(ctx.userId, 'evaluation.update', { id: existing.id, code, rating, approvalStatus })
        return { text: `评价已更新 #${existing.id}（状态：${approvalStatus}）`, data: { id: existing.id, approvalStatus } }
      }
      const res = ctx.store.db
        .prepare(
          'INSERT INTO stock_evaluations (stock_code, stock_name, eval_date, fundamental_eval, sector_eval, supply_chain_eval, chain_position_eval, overall_eval, rating, deep_analysis, approval_status, analysis_date, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          code,
          optStr(args.stock_name, 100),
          evalDate,
          String(args.fundamental_eval),
          String(args.sector_eval),
          String(args.supply_chain_eval),
          String(args.chain_position_eval),
          String(args.overall_eval),
          rating,
          deep,
          approvalStatus,
          evalDate,
          now,
          now,
          ctx.userId
        )
      ctx.store.audit(ctx.userId, 'evaluation.create', { id: res.lastInsertRowid, code, rating, approvalStatus })
      return {
        text: `评价已入库 #${res.lastInsertRowid}（状态：${approvalStatus}）`,
        data: { id: Number(res.lastInsertRowid), approvalStatus }
      }
    }
  },
  {
    name: 'list_watchlist',
    description: '查看自选池（分组、备注、排序）。',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: (ctx) => {
      const rows = ctx.store.db
        .prepare(
          'SELECT w.id, w.code, w.group_name, w.sort, w.note, w.added_at, s.name FROM watchlist w LEFT JOIN stock_meta s ON s.code = w.code WHERE w.user_id = ? AND (? IS NULL OR substr(w.added_at,1,10) <= ?) ORDER BY w.sort ASC, w.id ASC'
        )
        .all(ctx.userId, ctx.asOf || null, ctx.asOf || null)
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'add_watchlist',
    description: '把一只或多只标的加入自主自选池（协查模式下禁止调用）。',
    parameters: {
      type: 'object',
      properties: { codes: { type: 'array', items: { type: 'string' } }, group: { type: 'string' }, note: { type: 'string' } },
      required: ['codes']
    },
    write: true,
    handler: (ctx, args) => {
      enforceSovereignGuard(ctx, '修改自选观察池')
      const codes = ((args.codes as string[]) || []).map(normalizeCode).filter(Boolean)
      if (!codes.length) throw new Error('代码为空')
      const group = optStr(args.group, 50) || '默认'
      const note = optStr(args.note, 500)
      const max = (
        ctx.store.db.prepare('SELECT COALESCE(MAX(sort),0) m FROM watchlist WHERE user_id = ?').get(ctx.userId) as { m: number }
      ).m
      let added = 0
      codes.forEach((code, i) => {
        const meta = ctx.store.db.prepare('SELECT name FROM stock_meta WHERE code = ?').get(code) as { name: string } | undefined
        const r = ctx.store.db
          .prepare(
            'INSERT INTO watchlist (user_id, code, group_name, sort, note, added_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, code) DO UPDATE SET group_name = excluded.group_name, note = excluded.note'
          )
          .run(ctx.userId, code, group, max + i + 1, note || meta?.name || null, nowIso())
        if (r.changes) added++
      })
      ctx.store.audit(ctx.userId, 'watchlist.add', { codes, group })
      return { text: `已加入自选：${codes.join(', ')}（分组：${group}）`, data: { codes, added } }
    }
  },
  {
    name: 'web_search',
    description: '全网公开资料搜索（多引擎自动容灾：Bing 中国 + 百度 + DuckDuckGo），支持按 endDate 过滤日期。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
        engine: { type: 'string', enum: ['auto', 'bing', 'baidu', 'eastmoney'] },
        endDate: { type: 'string', description: '可选 YYYY-MM-DD' }
      },
      required: ['query']
    },
    handler: async (ctx, args) => {
      const q = str(args.query, 'query', 200)
      const limit = Math.max(1, Math.min(12, Number(args.limit || 8)))
      const reqEnd = String(args.endDate || '').slice(0, 10)
      const cutoff =
        ctx.asOf && /^\d{4}-\d{2}-\d{2}$/.test(ctx.asOf)
          ? /^\d{4}-\d{2}-\d{2}$/.test(reqEnd) && reqEnd < ctx.asOf
            ? reqEnd
            : ctx.asOf
          : reqEnd
      if (ctx.researchData) {
        const results = await ctx.researchData.searchWeb(q, {
          limit,
          engine: (args.engine as 'auto' | 'bing' | 'baidu' | 'eastmoney') || 'auto',
          endDate: /^\d{4}-\d{2}-\d{2}$/.test(cutoff) ? cutoff : undefined,
          strictDate: /^\d{4}-\d{2}-\d{2}$/.test(cutoff)
        })
        if (!results.length) return { text: '未检索到匹配结果，可尝试更换关键词或改用 get_stock_news。', data: [] }
        return { text: JSON.stringify(results, null, 2), data: results }
      }
      const u = new URL('https://html.duckduckgo.com/html/')
      u.searchParams.set('q', q)
      const reqSig = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000)
      const res = await fetchPublic(u.toString(), {
        signal: reqSig,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 KairodenMarkets/0.1',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6'
        }
      })
      if (!res.ok) throw new Error(`搜索失败 ${res.status}`)
      const html = await res.text()
      const results: { title: string; url: string; snippet: string }[] = []
      const re = /<a[^>]+class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g
      for (const m of html.matchAll(re)) {
        if (results.length >= limit) break
        let url = m[1]
        const uddg = url.match(/uddg=([^&]+)/)
        if (uddg) {
          try {
            url = decodeURIComponent(uddg[1])
          } catch {
            /* keep raw href on malformed percent-encoding */
          }
        }
        results.push({ title: htmlToText(m[2]).slice(0, 200), url, snippet: '' })
      }
      return { text: JSON.stringify(results, null, 2), data: results }
    }
  },
  {
    name: 'search_historical_news',
    description: '历史时间窗财经资料搜索（严格截断到 endDate / 补录日之前），避免未来信息泄漏。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        endDate: { type: 'string', description: '截止日期 YYYY-MM-DD（补录模式自动取当前 asOf）' },
        limit: { type: 'number' }
      },
      required: ['query']
    },
    handler: async (ctx, args) => {
      const q = str(args.query, 'query', 160)
      const reqCutoff = String(args.endDate || '').slice(0, 10)
      const cutoff =
        ctx.asOf && /^\d{4}-\d{2}-\d{2}$/.test(ctx.asOf)
          ? /^\d{4}-\d{2}-\d{2}$/.test(reqCutoff) && reqCutoff < ctx.asOf
            ? reqCutoff
            : ctx.asOf
          : reqCutoff || today()
      const limit = Math.max(1, Math.min(12, Number(args.limit || 8)))
      if (ctx.researchData) {
        const res = await ctx.researchData.searchWeb(q, { limit, engine: 'auto', endDate: cutoff, strictDate: true })
        return { text: JSON.stringify({ asOf: cutoff, results: res }, null, 2), data: res }
      }
      return { text: JSON.stringify({ asOf: cutoff, results: [] }), data: [] }
    }
  },
  {
    name: 'web_fetch',
    description: '抓取一个公开网页或 PDF 文档并提取正文（使用 unpdf 解析 PDF，禁止内网地址），支持 offset/limit 分块读取。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        offset: { type: 'number', description: '可选，正文字符起始偏移' },
        limit: { type: 'number', description: '可选，本次读取的最大字符数' }
      },
      required: ['url']
    },
    handler: async (ctx, args) => {
      const fetchSig = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000)
      const res = await fetchPublic(str(args.url, 'url', 2000), {
        signal: fetchSig,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 KairodenMarkets/0.1',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6'
        }
      })
      if (!res.ok) throw new Error(`抓取失败 ${res.status}`)
      const finalUrl = new URL(res.url)
      await assertPublicUrl(finalUrl.toString())
      const maxBytes = 8 * 1024 * 1024
      const declaredLen = Number(res.headers.get('content-length') || 0)
      if (declaredLen > maxBytes) {
        await res.body?.cancel().catch(() => undefined)
        throw new Error('文件过大（超过 8MB）')
      }
      let buf: Buffer
      if (res.body) {
        const reader = res.body.getReader()
        const chunks: Uint8Array[] = []
        let total = 0
        for (;;) {
          if (fetchSig.aborted) {
            await reader.cancel().catch(() => undefined)
            throw new Error('抓取超时或已取消')
          }
          const { done, value } = await reader.read()
          if (done) break
          if (!value) continue
          total += value.byteLength
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined)
            throw new Error('文件过大（超过 8MB）')
          }
          chunks.push(value)
        }
        buf = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)))
      } else {
        buf = Buffer.from(await res.arrayBuffer())
        if (buf.length > maxBytes) throw new Error('文件过大（超过 8MB）')
      }
      const contentType = String(res.headers.get('content-type') || '').toLowerCase()
      const isPdf = contentType.includes('pdf') || finalUrl.pathname.toLowerCase().endsWith('.pdf')
      let full = ''
      if (isPdf) {
        let pdfTimer: NodeJS.Timeout | undefined
        try {
          const pdf = await Promise.race([
            extractText(new Uint8Array(buf), { mergePages: true }),
            new Promise<never>((_resolve, reject) => {
              pdfTimer = setTimeout(() => reject(new Error('PDF 解析超时（>25s）')), 25_000)
              pdfTimer.unref?.()
            })
          ])
          full = Array.isArray(pdf.text) ? pdf.text.join('\n') : String(pdf.text || '')
        } finally {
          if (pdfTimer) clearTimeout(pdfTimer)
        }
      } else {
        const rawBytes = new Uint8Array(buf)
        let decoded = ''
        if (/gbk|gb2312|gb18030/.test(contentType)) {
          try {
            decoded = new TextDecoder('gb18030').decode(rawBytes)
          } catch {
            decoded = buf.toString('utf8')
          }
        } else {
          decoded = buf.toString('utf8')
          if (/charset\s*=\s*["']?gb(?:k|2312|18030)/i.test(decoded.slice(0, 2048))) {
            try {
              decoded = new TextDecoder('gb18030').decode(rawBytes)
            } catch {
              /* fall back to utf8 */
            }
          }
        }
        full = htmlToText(decoded)
      }
      const slice = sliceText(full, args, { legacyCap: isPdf ? 16000 : 14000, ellipsis: '', maxLimit: 50000 })
      const data: Record<string, unknown> = { url: finalUrl.toString(), chars: slice.text.length }
      if (args.offset != null || args.limit != null) {
        const meta = paginationMeta(slice)
        Object.assign(data, meta)
        data.pagination = meta
      }
      return { text: `来源：${finalUrl}\n\n${slice.text}`, data }
    }
  }
]
