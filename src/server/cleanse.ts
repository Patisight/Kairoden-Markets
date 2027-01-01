import fs from 'node:fs'
import path from 'node:path'
import yaml from 'js-yaml'
import { BrainService } from './brain'
import { CognitiveRepository } from './cognitiveRepo'
import { Store } from './db'
import { classifyIntelSignal } from './intelRadar'
import { normalizeCode } from './market'
import { ensureDir, nowIso, today } from './util'

export interface CleanseReport {
  ok: boolean
  at: string
  noisyIntelArchived: number
  cGradeIntelMarked: number
  clauseResearchArchived: number
  legacyEvaluationsSettled: number
  backfillV1Archived: number
  thesesTrimmed: number
  predictionsMigrated: number
  scoreboardTrimmed: boolean
  lessonsArchived: boolean
  caseMemoriesSeeded: number
  thesesIndexed: number
  brainReindexed: number
  warnings: string[]
}

export interface CleanseOptions {
  /** Full import/cleanse rewrites oversized pages; non-destructive mode only reconciles structured data. */
  destructive?: boolean
}

function stripBom(value: string): string {
  return value.replace(/^\ufeff/, '')
}

function normalizeText(value: string): string {
  return stripBom(String(value ?? '')).replace(/\r\n?/g, '\n')
}

function sliceAtLineStart(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  const cut = text.slice(0, maxLen)
  const paraIdx = cut.lastIndexOf('\n\n')
  if (paraIdx >= maxLen * 0.5) return cut.slice(0, paraIdx).trimEnd()
  const lineIdx = cut.lastIndexOf('\n')
  if (lineIdx >= maxLen * 0.5) return cut.slice(0, lineIdx).trimEnd()
  return cut.trimEnd()
}

function sliceAtLineEnd(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  const start = text.length - maxLen
  const paraIdx = text.indexOf('\n\n', start)
  if (paraIdx >= 0 && paraIdx < start + maxLen * 0.5) return text.slice(paraIdx + 2).trimStart()
  const lineIdx = text.indexOf('\n', start)
  if (lineIdx >= 0 && lineIdx < start + maxLen * 0.5) return text.slice(lineIdx + 1).trimStart()
  return text.slice(start).trimStart()
}

function uniqueDestPath(baseFull: string): string {
  if (!fs.existsSync(baseFull)) return baseFull
  const ext = path.extname(baseFull)
  const stem = baseFull.slice(0, baseFull.length - ext.length)
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${stem}-v${i}${ext}`
    if (!fs.existsSync(candidate)) return candidate
  }
  return `${stem}-${Date.now()}${ext}`
}

function normalizeBrainRel(input: string): string {
  let value = stripBom(String(input || ''))
    .replace(/\\/g, '/')
    .replace(/^[a-zA-Z]:\/?/, '')
    .replace(/^\/+/, '')
  const parts = value.split('/').filter((part) => part && part !== '.')
  if (parts.length && ['theses', 'journal', 'insights'].includes(parts[0].toLowerCase())) {
    parts[0] = parts[0].toLowerCase()
  }
  return parts.join('/')
}

/**
 * Heuristic detector for B-grade intraday/close price-chatter intel items that
 * polluted the intelligence stream without carrying durable fundamental facts.
 */
export function isNoisyPriceIntel(title: string, summary = ''): boolean {
  const text = `${title} ${summary}`.trim()
  if (!text) return false
  // Protect genuine earnings, policy, macro, capacity, order, and BIS/regulatory releases.
  if (/三季报|年报|半年报|一季报|预告|快报|说明会|调研纪要|政策|新政|央行|社融|经济数据|出口|产能|订单|涨价|降费|许可|规则|法案|收购|并购|回购|增持/.test(text)) {
    // Unless the title itself is explicitly a daily-close rule check sample
    if (!/\d{1,2}\/\d{1,2}\s*收\s*\d+(\.\d+)?/.test(title)) return false
  }
  const patterns = [
    /\d{1,2}\/\d{1,2}\s*收\s*\d+(\.\d+)?/, // e.g. "示例股 11/9 收 12.00"
    /收盘(价|报|涨|跌|于)\s*\d+/,
    /(今日|当日|早盘|尾盘).{0,8}(涨停|跌停|主力资金净(流入|流出)|龙虎榜|换手率)/,
    /资金今日(流入|流出)/,
    /超线\s*\d+\/\d+\s*正式成立/,
    /两融余额.{0,12}(回升|下降|增减)/,
    /^两融\s+\d{1,2}\/\d{1,2}[:：]/
  ]
  return patterns.some((re) => re.test(title))
}

function extractSectionBody(mdBody: string, headingRe: RegExp): string {
  const lines = mdBody.split('\n')
  const collected: string[] = []
  let active = false
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (/^##\s+/.test(line)) {
      if (active) break
      if (headingRe.test(line)) active = true
      continue
    }
    if (active) {
      if (!line || /^>\s*\[\d{4}-\d{2}-\d{2}/.test(line) || line === '---' || line.startsWith('|')) continue
      collected.push(line.replace(/^>\s*/, '').replace(/^[-*]\s+/, '').replace(/\[\[([^|\]]+\|)?([^\]]+)\]\]/g, '$2'))
      if (collected.join(' ').length >= 220) break
    }
  }
  return collected.join(' ').replace(/\s+/g, ' ').trim()
}

export function cleanThesisSummary(
  doc: { body: string; frontmatter?: Record<string, unknown> },
  stockName: string
): { trackBeta: string; moatAlpha: string; falsifiers: string } {
  const fm = doc.frontmatter || {}
  const tags = Array.isArray(fm.tags) ? fm.tags.map(String) : []
  const tracks = tags
    .filter((t) => t.startsWith('主线/'))
    .map((t) => t.slice(3).trim())
    .filter(Boolean)
  const trackBeta = String(fm.track || (tracks.length ? tracks.join(' · ') : stockName)).slice(0, 120)

  const headText = normalizeText(doc.body)
    .split('\n')
    .filter((line) => {
      const t = line.trim()
      return t && !/^>\s*\[\d{4}-\d{2}-\d{2}/.test(t) && !t.includes('已无损归档至') && !t.includes('已归档至')
    })
    .join('\n')

  const oneLiner = extractSectionBody(headText, /^##\s*(一句话定性|核心定性|为什么买)/)
  const fallbackBody = headText
    .split('\n')
    .map((l) => l.trim().replace(/^>\s*/, '').replace(/^[-*]\s+/, '').replace(/\[\[([^|\]]+\|)?([^\]]+)\]\]/g, '$2'))
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('---') && !l.startsWith('|') && !l.startsWith('事实档案见'))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  const moatAlpha = (oneLiner || fallbackBody || stockName).slice(0, 160)

  const falsifySection = extractSectionBody(headText, /^##\s*证伪/)
  const falsifyMatch = headText.match(/证伪(?:边界|条件|线|信号)?[：:]\s*([^\n]{4,120})/)
  const falsifierRaw = falsifySection || (falsifyMatch ? falsifyMatch[1] : '')
  const falsifiers = (falsifierRaw && !/归档至|证据链前/.test(falsifierRaw) ? falsifierRaw : '基本面核心逻辑破坏').slice(0, 160)
  return { trackBeta, moatAlpha, falsifiers }
}

function parseTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim())
}

function mapPredictionStatus(raw: string): 'pending' | 'hit' | 'miss' | 'expired' | 'void' {
  const s = raw.trim()
  if (/命中|已兑现|成立|✅/.test(s)) return 'hit'
  if (/失误|证伪|否定|未兑现|❌/.test(s)) return 'miss'
  if (/过期|作废|撤销|取消|合并/.test(s)) return 'void'
  return 'pending'
}

function normalizeVerifyBy(raw: string, createdDate: string): string {
  const s = String(raw || '').trim()
  const ymd = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`
  }
  const ym = s.match(/(\d{4})-(\d{1,2})/)
  if (ym) {
    return `${ym[1]}-${ym[2].padStart(2, '0')}-28`
  }
  const md = s.match(/(?:^|\D)(1?\d)\/(\d{1,2})(?:\D|$)/)
  const baseYear = (createdDate.match(/^(\d{4})/) || [])[1] || today().slice(0, 4)
  if (md) {
    return `${baseYear}-${md[1].padStart(2, '0')}-${md[2].padStart(2, '0')}`
  }
  if (/2026\s*年报|2027-04/.test(s)) return '2027-04-30'
  if (/三季报/.test(s)) return `${baseYear}-10-31`
  if (/半年报|中报/.test(s)) return `${baseYear}-08-31`
  if (/一季报/.test(s)) return '2027-04-30'
  return s
}

function guessStockCode(text: string, store: Store): { code?: string; name?: string } {
  const codeMatch = text.match(/\b((?:sh|sz|bj)\d{6})\b/i)
  if (codeMatch) return { code: codeMatch[1].toLowerCase() }
  const rows = store.db.prepare('SELECT code, name FROM stock_meta WHERE length(name) >= 2').all() as {
    code: string
    name: string
  }[]
  for (const r of rows) {
    if (text.includes(r.name)) return { code: r.code, name: r.name }
  }
  return {}
}

/**
 * Cleanse legacy runtime bloat & noisy records safely and idempotently:
 * 1) Soft-archive B-grade price-chatter intel_items (recoverable, never hard-deleted).
 * 2) Archive backfill v1 meta-clause research (#70-#77 era) so they stop polluting context.
 * 3) Parse oversized prediction-scoreboard.md into structured `prediction_items` + trim active MD.
 * 4) Archive historical sections of oversized `lessons.md` while seeding structured `case_memories`.
 * 5) Parse `theses/*.md` into `theses_meta` structured table.
 */
export function cleanseAndMigrateBrain(
  store: Store,
  brain: BrainService,
  options: CleanseOptions = {}
): CleanseReport {
  const warnings: string[] = []
  const cog = new CognitiveRepository(store)
  const now = nowIso()
  const destructive = options.destructive !== false
  const actualFiles = new Map<string, string>()
  for (const file of brain.allFiles()) {
    actualFiles.set(normalizeBrainRel(file).toLowerCase(), file)
  }
  const resolveBrainPath = (relInput: string): string => {
    const rel = normalizeBrainRel(relInput)
    return actualFiles.get(rel.toLowerCase()) || rel
  }
  const readDoc = (relInput: string): ReturnType<BrainService['read']> => brain.read(resolveBrainPath(relInput))

  // 1. Re-grade & soft-archive noisy intel_items (B -> soft-archived noise, C -> low-priority commentary)
  let noisyIntelArchived = 0
  let cGradeIntelMarked = 0
  const intelRows = store.db
    .prepare('SELECT id, title, summary, source_name, signal_grade FROM intel_items WHERE deleted_at IS NULL')
    .all() as { id: number; title: string; summary: string | null; source_name: string | null; signal_grade: string | null }[]
  const markNoisy = store.db.prepare(
    "UPDATE intel_items SET signal_grade = 'B', deleted_at = ?, deleted_reason = 'cleanse:b-grade-price-noise' WHERE id = ?"
  )
  const markGrade = store.db.prepare('UPDATE intel_items SET signal_grade = ? WHERE id = ?')
  if (destructive) {
    store.tx(() => {
      for (const r of intelRows) {
        if (isNoisyPriceIntel(r.title, r.summary || '')) {
          markNoisy.run(now, r.id)
          noisyIntelArchived++
          continue
        }
        const cls = classifyIntelSignal(r.title, r.summary || '', r.source_name || '')
        if (cls.grade === 'B') {
          markNoisy.run(now, r.id)
          noisyIntelArchived++
        } else if (cls.grade === 'C' && r.signal_grade !== 'C') {
          markGrade.run('C', r.id)
          cGradeIntelMarked++
        }
      }
    })
  }

  // 2. Archive backfill-v1 meta-clause self-auditing research items
  const clauseResearchArchived = destructive
    ? store.db
        .prepare(
          "UPDATE research_items SET status = 'archived' WHERE status = 'active' AND (title LIKE '条款缺陷%' OR title LIKE '预注册条款的可执行性审计%' OR title LIKE '跌破类条款的口径缺口%' OR title LIKE '单日量价确认的证伪%' OR title LIKE '趋势轨管震荡仓位%' OR title LIKE '不交易不等于中性%')"
        )
        .run().changes
    : 0

  // 2b. Settle legacy pre-v3 unreviewed evaluations so the pending queue reflects genuine new output
  const legacyEvaluationsSettled = destructive
    ? store.db
        .prepare(
          "UPDATE stock_evaluations SET approval_status = 'approved', approve_comment = COALESCE(NULLIF(approve_comment, ''), '历史评价自动归档发布') WHERE approval_status = 'pending' AND eval_date < '2026-12-04'"
        )
        .run().changes
    : 0

  // 2c. Archive pre-v3 backfill-v1 diaries/heartbeats (2026-11-24 ~ 2026-12-03) so realistic v3 backfill can regenerate cleanly
  let backfillV1Archived = 0
  const backfillDates = [
    '2026-11-24',
    '2026-11-25',
    '2026-11-26',
    '2026-11-27',
    '2026-11-28',
    '2026-11-29',
    '2026-11-30',
    '2026-12-01',
    '2026-12-02',
    '2026-12-03'
  ]
  if (destructive) {
    for (const d of backfillDates) {
      const y = d.slice(0, 4)
      const m = d.slice(5, 7)
      for (const kind of ['diary', 'heartbeat'] as const) {
        const rel = `journal/${kind}/${y}/${m}/${d}.md`
        const actual = resolveBrainPath(rel)
        const full = path.join(brain.vaultPath, actual)
        if (!fs.existsSync(full)) continue
        try {
          const raw = normalizeText(fs.readFileSync(full, 'utf8'))
          if (!raw.includes('v3拟真补录') && (raw.includes('历史补录') || raw.includes('条款缺陷') || raw.includes('条款合规'))) {
            const destRel = `journal/archive/backfill-v1-2026-1124-1203/${kind}-${d}.md`
            const destFull = uniqueDestPath(path.join(brain.vaultPath, destRel))
            ensureDir(path.dirname(destFull))
            fs.writeFileSync(destFull, raw, 'utf8')
            if (fs.existsSync(destFull)) {
              fs.unlinkSync(full)
              backfillV1Archived++
            }
          }
        } catch {
          /* ignore single file */
        }
      }
    }
  }

  // 3. Parse prediction-scoreboard.md into structured prediction_items
  let predictionsMigrated = 0
  let scoreboardTrimmed = false
  try {
    const sb = readDoc('journal/prediction-scoreboard.md')
    const sbBody = normalizeText(sb.body)
    const existingCount = (store.db.prepare('SELECT COUNT(*) c FROM prediction_items').get() as { c: number }).c
    if (existingCount === 0) {
      const lines = sbBody.split('\n')
      const pendingLines: string[] = []
      const seenNums = new Set<number>()
      for (const line of lines) {
        if (!line.trim().startsWith('|')) continue
        const cells = parseTableCells(line)
        if (cells.length < 5) continue
        if (/^[-:]+$/.test(cells[0]) || cells[0] === '#' || cells[0] === '日期') continue
        const numMatch = cells[0].match(/^\d+$/)
        let legacyNum: number | null = null
        let createdDate = today()
        let claim = ''
        let verifyMetric = ''
        let verifyBy = ''
        let statusRaw = ''
        if (numMatch && cells.length >= 6) {
          legacyNum = Number(cells[0])
          if (seenNums.has(legacyNum)) continue
          seenNums.add(legacyNum)
          createdDate = cells[1]
          claim = cells[2]
          verifyMetric = cells[3]
          verifyBy = cells[4]
          statusRaw = cells[5]
        } else {
          createdDate = cells[0]
          claim = `${cells[1]}：${cells[2]}`
          verifyMetric = cells[3]
          verifyBy = ''
          statusRaw = cells[4]
        }
        if (!claim || claim.length < 4) continue
        const status = mapPredictionStatus(statusRaw)
        const guess = guessStockCode(claim, store)
        const cleanCreated = /^\d{4}-\d{2}-\d{2}/.test(createdDate) ? createdDate.slice(0, 10) : today()
        const cleanVerifyBy = normalizeVerifyBy(verifyBy, cleanCreated)
        cog.addPrediction({
          legacyNum,
          createdDate: cleanCreated,
          targetCode: guess.code,
          targetName: guess.name,
          claim,
          verifyMetric,
          falsifyCondition: verifyMetric,
          verifyBy: cleanVerifyBy,
          status,
          outcomeNote: status === 'pending' ? undefined : statusRaw,
          evidencePath: 'journal/archive/prediction-scoreboard-2026-history.md'
        })
        predictionsMigrated++
        if (status === 'pending') {
          pendingLines.push(`| ${legacyNum ?? '—'} | ${createdDate} | ${claim.replace(/\|/g, '｜')} | ${verifyBy || '—'} | ⏳ 待验证 |`)
        }
      }
      // Trim oversized (>40KB) scoreboard into historical archive + slim active page
      if (destructive && sb.bytes > 30 * 1024) {
        const archivePath = 'journal/archive/prediction-scoreboard-2026-history.md'
        const archiveFull = path.join(brain.vaultPath, archivePath)
        ensureDir(path.dirname(archiveFull))
        if (!fs.existsSync(archiveFull)) {
          fs.writeFileSync(archiveFull, normalizeText(sb.raw), 'utf8')
        }
        const slim = `---
type: scorecard
title: 预测记分卡（活跃窗口）
updated: ${today()}
---

# 预测记分卡（活跃待验证窗口）

> 历史已销账记录（共归档 ${predictionsMigrated} 条中的已决项）已结构化入库 \`prediction_items\` 并完整归档至 [[journal/archive/prediction-scoreboard-2026-history]]。

| # | 登记日 | 预测（可证伪表述） | 验证窗口 | 状态 |
|---|---|---|---|---|
${pendingLines.slice(-40).join('\n')}
`
        brain.write('journal/prediction-scoreboard.md', slim, null, { mode: 'replace', checkDuplicate: false })
        scoreboardTrimmed = true
      }
    }
  } catch (e) {
    warnings.push(`prediction-scoreboard 迁移跳过：${(e as Error).message}`)
  }

  // 4. Trim oversized lessons.md (>30KB) into archive + seed initial case_memories from trades
  let lessonsArchived = false
  try {
    const ls = readDoc('identity/lessons.md')
    if (destructive && ls.bytes > 30 * 1024) {
      const archivePath = 'identity/archive/lessons-2026-08~11-history.md'
      const archiveFull = path.join(brain.vaultPath, archivePath)
      ensureDir(path.dirname(archiveFull))
      if (!fs.existsSync(archiveFull)) {
        fs.writeFileSync(archiveFull, normalizeText(ls.raw), 'utf8')
      }
      const sections = normalizeText(ls.body).split(/\n(?=##\s+)/)
      const tailSections = sections.slice(-8).join('\n\n')
      const slim = `---
type: identity
title: 长期教训（活跃精炼版）
updated: ${today()}
---

# 长期教训（活跃精炼版）

> 2026-08 至 2026-11 的完整历史教训原文已无损归档至 [[identity/archive/lessons-2026-08~11-history]]（可通过 FTS5 \`memory_search\` 随时调取）。
> 新规则不再直接堆叠进本文件——请先用 \`propose_reflection\` 提出候选假设，经实证验证后晋升。

${sliceAtLineEnd(tailSections, 18000)}
`
      brain.write('identity/lessons.md', slim, null, { mode: 'replace', checkDuplicate: false })
      lessonsArchived = true
    }
  } catch (e) {
    warnings.push(`lessons 归档跳过：${(e as Error).message}`)
  }

  // Seed structured case_memories from historical trades if empty
  let caseMemoriesSeeded = 0
  const existingCases = (store.db.prepare('SELECT COUNT(*) c FROM case_memories').get() as { c: number }).c
  if (existingCases === 0) {
    const trades = store.db
      .prepare('SELECT id, code, name, direction, price, quantity, pnl, pnl_pct, reason, falsification, traded_at FROM trades ORDER BY traded_at ASC')
      .all() as {
      id: number
      code: string
      name: string | null
      direction: string
      price: number
      quantity: number
      pnl: number
      pnl_pct: number
      reason: string | null
      falsification: string | null
      traded_at: string
    }[]
    for (const t of trades) {
      if (!t.reason) continue
      cog.addCaseMemory({
        tradeId: t.id,
        code: t.code,
        name: t.name || t.code,
        direction: t.direction,
        contextSummary: `${t.traded_at.slice(0, 10)} ${t.direction.toUpperCase()} ${t.quantity}股 @ ${t.price}`,
        thesisAtEntry: t.reason,
        outcomeSummary: t.direction === 'sell' ? `实现盈亏 ${t.pnl} 元 (${t.pnl_pct}%)` : '建仓/加仓执行留痕',
        pnlPct: t.direction === 'sell' ? t.pnl_pct : null,
        attributionType:
          t.direction === 'sell'
            ? t.pnl >= 0
              ? 'thesis_realized_or_trim'
              : 'timing_or_discipline_exit'
            : 'entry_execution',
        lesson: t.falsification ? `当时预设证伪线：${t.falsification}；交易逻辑：${t.reason.slice(0, 140)}` : t.reason.slice(0, 180),
        tags: [t.name || t.code, t.direction]
      })
      caseMemoriesSeeded++
    }
  }

  // Build map of currently held positions in simulated account to calibrate initial thesis rating/targetPct
  const posRows = store.db
    .prepare(
      "SELECT p.code, p.quantity * p.avg_cost AS cost_val, a.initial_capital FROM positions p JOIN accounts a ON a.id = p.account_id WHERE a.type = 'simulated' AND p.quantity > 0"
    )
    .all() as { code: string; cost_val: number; initial_capital: number }[]
  const heldWeightByCode = new Map<string, number>()
  for (const pr of posRows) {
    const cap = Number(pr.initial_capital || 100000)
    const pct = cap > 0 ? Math.min(35, Math.max(5, Math.round((Number(pr.cost_val || 0) / cap) * 100))) : 10
    heldWeightByCode.set(normalizeCode(pr.code), pct)
  }

  // 5. Index theses/*.md into theses_meta
  let thesesIndexed = 0
  const rawThesisDocs = (store.db.prepare('SELECT path, title FROM brain_docs').all() as {
    path: string
    title: string
  }[]).filter((td) => {
    const rel = normalizeBrainRel(td.path).toLowerCase()
    return rel.startsWith('theses/') && rel.endsWith('.md') && !rel.endsWith('/_watchlist.md')
  })
  const thesisDocs = rawThesisDocs
    .map((td) => ({ ...td, path: normalizeBrainRel(td.path) }))
    .filter((td, index, all) => all.findIndex((x) => x.path === td.path) === index)
  for (const td of thesisDocs) {
    try {
      const doc = readDoc(td.path)
      const fm = doc.frontmatter || {}
      const rawCode = String(fm.code || '').trim()
      const stockName = path.basename(td.path, '.md')
      const metaRow = !rawCode
        ? (store.db.prepare('SELECT code FROM stock_meta WHERE name = ? LIMIT 1').get(stockName) as { code: string } | undefined)
        : undefined
      const code = normalizeCode(rawCode || metaRow?.code || '')
      if (!/^[a-z]{2}\d{5,6}$/.test(code)) continue
      const existing = cog.getThesis(code)
      const { trackBeta, moatAlpha, falsifiers } = cleanThesisSummary(doc, stockName)
      if (existing) {
        if (
          existing.version === 1 &&
          (existing.track_beta?.startsWith('标的/') || existing.moat_alpha?.startsWith('>') || existing.falsifiers?.includes('归档'))
        ) {
          store.db
            .prepare('UPDATE theses_meta SET track_beta = ?, moat_alpha = ?, falsifiers = ? WHERE code = ?')
            .run(trackBeta, moatAlpha, falsifiers, code)
        }
        continue
      }
      const heldWeight = heldWeightByCode.get(code) || 0
      const statusStr = String(fm.status || '')
      const tagsStr = Array.isArray(fm.tags) ? fm.tags.join(',') : ''
      const isHeld = heldWeight > 0 || /持仓|持有/.test(statusStr) || /状态\/持仓/.test(tagsStr)
      const headText = normalizeText(doc.body)
        .split('\n')
        .filter((line) => !/^>\s*\[\d{4}-\d{2}-\d{2}/.test(line.trim()))
        .join('\n')
      const rating = /警惕/.test(statusStr)
        ? '警惕'
        : /回避|清仓/.test(statusStr)
          ? '回避'
          : /核心/.test(statusStr) || /核心持仓/.test(headText.slice(0, 600))
            ? '核心'
            : isHeld
              ? '持有'
              : /警惕/.test(headText.slice(0, 800))
                ? '警惕'
                : '观察'
      cog.upsertThesis({
        code,
        name: stockName,
        trackBeta,
        moatAlpha,
        valuationRuler: 'PE/PB历史分位与产业景气结合',
        rating,
        status: statusStr.includes('清仓') ? 'archived' : 'active',
        falsifiers,
        targetPct: heldWeight || (statusStr.includes('持仓') ? 10 : 0),
        brainPath: td.path,
        changeType: 'cleanse',
        reason: 'v3 启动迁移：从历史 theses 文档提取结构化认知台账'
      })
      thesesIndexed++
    } catch (e) {
      warnings.push(`thesis ${td.path} 提取失败：${(e as Error).message}`)
    }
  }

  // 5b. Trim oversized (>26KB) active theses/*.md into journal/archive/theses/* preserving verbatim text
  let thesesTrimmed = 0
  if (destructive) {
    for (const td of thesisDocs) {
      try {
        const doc = readDoc(td.path)
        if (doc.bytes <= 26 * 1024) continue
        const stockName = path.basename(td.path, '.md')
        const archiveRel = `journal/archive/theses/${stockName}-history.md`
        const archiveFull = path.join(brain.vaultPath, archiveRel)
        ensureDir(path.dirname(archiveFull))
        if (!fs.existsSync(archiveFull)) fs.writeFileSync(archiveFull, normalizeText(doc.raw), 'utf8')
        const sections = normalizeText(doc.body).split(/\n(?=##\s+)/)
        const head = sliceAtLineStart(sections.slice(0, 2).join('\n\n'), 6000)
        const tail = sliceAtLineEnd(sections.slice(-3).join('\n\n'), 10000)
        const fm = doc.frontmatter || {}
        const fmYaml = yaml
          .dump(
            {
              type: 'thesis',
              code: String(fm.code || ''),
              status: String(fm.status || 'active'),
              updated: today(),
              tags: Array.isArray(fm.tags) ? fm.tags : []
            },
            { lineWidth: 200 }
          )
          .trim()
        const slim = `---\n${fmYaml}\n---\n\n> 26KB 历史超长推演原文已无损归档至 [[${archiveRel.replace(/\.md$/, '')}]]。\n\n${head}\n\n---\n\n${tail}\n`
        brain.write(td.path, slim, null, { mode: 'replace', checkDuplicate: false })
        thesesTrimmed++
      } catch {
        /* ignore trim error */
      }
    }
  }

  const brainReindexed = brain.reindex()
  store.audit(null, 'brain.cleanse', {
    noisyIntelArchived,
    cGradeIntelMarked,
    clauseResearchArchived,
    legacyEvaluationsSettled,
    backfillV1Archived,
    thesesTrimmed,
    predictionsMigrated,
    scoreboardTrimmed,
    lessonsArchived,
    caseMemoriesSeeded,
    thesesIndexed,
    brainReindexed
  })

  return {
    ok: true,
    at: now,
    noisyIntelArchived,
    cGradeIntelMarked,
    clauseResearchArchived,
    legacyEvaluationsSettled,
    backfillV1Archived,
    thesesTrimmed,
    predictionsMigrated,
    scoreboardTrimmed,
    lessonsArchived,
    caseMemoriesSeeded,
    thesesIndexed,
    brainReindexed,
    warnings
  }
}
