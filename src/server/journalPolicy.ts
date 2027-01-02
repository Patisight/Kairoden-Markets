import path from 'node:path'
import { Store } from './db'
import { bjDate, safeJsonParse, safeRelativePath } from './util'

export type JournalPeriodKind =
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'quarterly'
  | 'annual'
  | 'retrospective'
  | 'heartbeat'

export type SummaryKind = 'weekly' | 'monthly' | 'quarterly' | 'annual'

export interface ParsedJournalEntry {
  kind: JournalPeriodKind
  year: string
  month: string
  quarter: string
  periodKey: string
  sortKey: string
  heartbeat: boolean
  nonCanonical: boolean
}

export interface CanonicalPathResult {
  path: string
  changed: boolean
  originalPath: string
  reason?: string
}

export interface SummaryAuditResult {
  ok: boolean
  score: number
  chars: number
  minChars: number
  missingSections: string[]
  duplicateSections: string[]
  issues: string[]
  summaryText: string
}

export interface MissingPeriodItem {
  kind: SummaryKind
  periodKey: string
  startDate: string
  endDate: string
  canonicalPath: string
}

export interface CoverageReport {
  missingSummaries: MissingPeriodItem[]
  duplicateDates: { date: string; paths: string[] }[]
  nonCanonicalCount: number
  summaryLine: string
}

export interface PeriodFactPack {
  kind: SummaryKind
  periodKey: string
  startDate: string
  endDate: string
  account: {
    id: number
    name: string
    startDate: string | null
    endDate: string | null
    startCapital: number | null
    endCapital: number | null
    periodReturnPct: number | null
    endCashPct: number | null
    periodMaxDrawdownPct: number | null
    snapshotDays: number
    expectedWeekdays: number
    missingSnapshotDates: string[]
    nullBenchmarkSnapshotDays: number
  } | null
  benchmark: {
    code: string
    startClose: number | null
    endClose: number | null
    selfCalcReturnPct: number | null
    systemSnapshotReturnPct: number | null
    deltaPct: number | null
    warning: string | null
  }
  trades: {
    count: number
    buys: number
    sells: number
    items: {
      date: string
      code: string
      name: string
      side: string
      quantity: number
      price: number
      amount: number
      fee: number
      pnl: number | null
    }[]
  }
  positions: {
    code: string
    name: string
    quantity: number
    avgCost: number
    lastPrice: number | null
    marketValue: number
    weightPct: number | null
    unrealizedPnl: number
  }[]
  predictions: {
    total: number
    pending: number
    hit: number
    miss: number
    voidCount: number
    resolutionRatePct: number | null
  }
  reflections: {
    draftCount: number
    promotedCount: number
    readyForReviewCount: number
  }
  diaryCoverage: {
    presentDailyCount: number
    missingWeekdays: string[]
    duplicateDates: { date: string; paths: string[] }[]
  }
  brainStats: {
    docCount: number
    brokenLinks: number
  }
}

function isoWeekSundayMonth(isoWeekStr: string): { year: string; month: string } | null {
  const m = isoWeekStr.match(/^(\d{4})-W(\d{2})$/)
  if (!m) return null
  const isoYear = Number(m[1])
  const week = Number(m[2])
  if (!isoYear || week < 1 || week > 53) return null
  // ISO week 1 always contains Jan 4.
  const jan4 = new Date(Date.UTC(isoYear, 0, 4))
  const jan4IsoDay = jan4.getUTCDay() || 7
  const monW1 = new Date(jan4)
  monW1.setUTCDate(jan4.getUTCDate() + 1 - jan4IsoDay)
  const sun = new Date(monW1)
  sun.setUTCDate(monW1.getUTCDate() + (week - 1) * 7 + 6)
  return { year: String(sun.getUTCFullYear()), month: String(sun.getUTCMonth() + 1).padStart(2, '0') }
}

function quarterEndMonth(q: number): string {
  return String(Math.min(12, Math.max(3, q * 3))).padStart(2, '0')
}

export function parseJournalEntry(relPath: string): ParsedJournalEntry {
  const rel = String(relPath || '').replace(/\\/g, '/')
  const base = path.posix.basename(rel)
  const isHeartbeat = rel.startsWith('journal/heartbeat/')
  const isRetro = rel.startsWith('journal/retrospectives/')

  // Retrospectives live in journal/retrospectives/YYYY-MM-DD-HHMM-title.md
  if (isRetro) {
    const dm = base.match(/(\d{4})-(\d{2})-(\d{2})/)
    const y = dm ? dm[1] : ''
    const mo = dm ? dm[2] : ''
    const d = dm ? `${dm[1]}-${dm[2]}-${dm[3]}` : base
    return {
      kind: 'retrospective',
      year: y,
      month: mo,
      quarter: mo ? `Q${Math.ceil(Number(mo) / 3)}` : '',
      periodKey: d,
      sortKey: `${d}-3`,
      heartbeat: false,
      nonCanonical: false
    }
  }

  // Heartbeat logs: canonical path is journal/heartbeat/YYYY/MM/YYYY-MM-DD.md
  if (isHeartbeat) {
    const dm = base.match(/(\d{4})-(\d{2})-(\d{2})/)
    const y = dm ? dm[1] : ''
    const mo = dm ? dm[2] : ''
    const d = dm ? `${dm[1]}-${dm[2]}-${dm[3]}` : base
    const expected = dm ? `journal/heartbeat/${y}/${mo}/${d}.md` : ''
    return {
      kind: 'heartbeat',
      year: y,
      month: mo,
      quarter: mo ? `Q${Math.ceil(Number(mo) / 3)}` : '',
      periodKey: d,
      sortKey: `${d}-0`,
      heartbeat: true,
      nonCanonical: !!(expected && rel !== expected)
    }
  }

  // Annual summary: YYYY-年度总结.md or YYYY-annual.md
  const annM = base.match(/^(\d{4})-(?:年度|年终|annual)/i)
  if (annM) {
    const y = annM[1]
    const expected = `journal/diary/${y}/${y}-年度总结.md`
    return {
      kind: 'annual',
      year: y,
      month: '',
      quarter: '',
      periodKey: y,
      sortKey: `${y}-12-31-9`,
      heartbeat: false,
      nonCanonical: rel.startsWith('journal/diary/') && !rel.startsWith('journal/diary/users/') && rel !== expected
    }
  }

  // Quarterly summary: YYYY-Q4-季度总结.md or YYYY-Q4.md
  const qM = base.match(/^(\d{4})-(Q[1-4])(?:[-.]|$)/i)
  if (qM) {
    const y = qM[1]
    const q = qM[2].toUpperCase()
    const qNum = Number(q[1])
    const expected = `journal/diary/${y}/${y}-${q}-季度总结.md`
    return {
      kind: 'quarterly',
      year: y,
      month: quarterEndMonth(qNum),
      quarter: q,
      periodKey: `${y}-${q}`,
      sortKey: `${y}-${quarterEndMonth(qNum)}-31-8`,
      heartbeat: false,
      nonCanonical: rel.startsWith('journal/diary/') && !rel.startsWith('journal/diary/users/') && rel !== expected
    }
  }

  // Monthly summary: YYYY-MM-月度反思.md or YYYY-MM-monthly.md
  const moM = base.match(/^(\d{4})-(\d{2})-(?:月度|monthly)/i)
  if (moM) {
    const y = moM[1]
    const mo = moM[2]
    const expected = `journal/diary/${y}/${mo}/${y}-${mo}-月度反思.md`
    return {
      kind: 'monthly',
      year: y,
      month: mo,
      quarter: `Q${Math.ceil(Number(mo) / 3)}`,
      periodKey: `${y}-${mo}`,
      sortKey: `${y}-${mo}-31-7`,
      heartbeat: false,
      nonCanonical: rel.startsWith('journal/diary/') && !rel.startsWith('journal/diary/users/') && rel !== expected
    }
  }

  // Weekly summary: YYYY-W52.md
  const wkM = base.match(/^(\d{4})-W(\d{2})(?:[-.]|$)/i)
  if (wkM) {
    const isoWeek = `${wkM[1]}-W${wkM[2]}`
    const derived = isoWeekSundayMonth(isoWeek)
    const dirM = rel.match(/\/(\d{4})\/(\d{2})\//)
    const y = dirM ? dirM[1] : derived?.year || wkM[1]
    const mo = dirM ? dirM[2] : derived?.month || ''
    const expected = derived ? `journal/diary/${derived.year}/${derived.month}/${isoWeek}.md` : ''
    return {
      kind: 'weekly',
      year: y,
      month: mo,
      quarter: mo ? `Q${Math.ceil(Number(mo) / 3)}` : '',
      periodKey: isoWeek,
      sortKey: `${y}-${mo || '12'}-31-6-${isoWeek}`,
      heartbeat: false,
      nonCanonical: !!(expected && rel.startsWith('journal/diary/') && !rel.startsWith('journal/diary/users/') && rel !== expected)
    }
  }

  // Daily diary: YYYY-MM-DD.md
  const dm = base.match(/(\d{4})-(\d{2})-(\d{2})/)
  if (dm) {
    const y = dm[1]
    const mo = dm[2]
    const d = `${y}-${mo}-${dm[3]}`
    const userM = rel.match(/^journal\/diary\/users\/(\d+)\//)
    const expected = userM
      ? `journal/diary/users/${userM[1]}/${y}/${mo}/${d}.md`
      : `journal/diary/${y}/${mo}/${d}.md`
    return {
      kind: 'daily',
      year: y,
      month: mo,
      quarter: `Q${Math.ceil(Number(mo) / 3)}`,
      periodKey: d,
      sortKey: `${d}-1`,
      heartbeat: false,
      nonCanonical: rel.startsWith('journal/diary/') && rel !== expected
    }
  }

  return {
    kind: 'daily',
    year: '',
    month: '',
    quarter: '',
    periodKey: base,
    sortKey: base,
    heartbeat: false,
    nonCanonical: false
  }
}

/**
 * Normalize agent writes targeting journal/diary/ or journal/heartbeat/ into one
 * canonical path layout so daily/weekly/monthly/quarterly/annual entries never
 * split across parallel directories.
 */
export function canonicalizeJournalPath(rawRel: string): CanonicalPathResult {
  const originalPath = safeRelativePath(rawRel)
  if (!originalPath.startsWith('journal/diary/') && !originalPath.startsWith('journal/heartbeat/')) {
    return { path: originalPath, changed: false, originalPath }
  }
  const base = path.posix.basename(originalPath)

  // Heartbeat logs: always journal/heartbeat/YYYY/MM/YYYY-MM-DD.md
  if (originalPath.startsWith('journal/heartbeat/')) {
    const dm = base.match(/^(\d{4})-(\d{2})-(\d{2})(?:[-_].*)?\.md$/i)
    if (dm) {
      const canonical = `journal/heartbeat/${dm[1]}/${dm[2]}/${dm[1]}-${dm[2]}-${dm[3]}.md`
      if (canonical !== originalPath) {
        return { path: canonical, changed: true, originalPath, reason: '心跳日记已统一归入 YYYY/MM/YYYY-MM-DD.md' }
      }
    }
    return { path: originalPath, changed: false, originalPath }
  }

  // Per-user isolated diaries: preserve users/<id>/ prefix while fixing missing /MM/
  const userMatch = originalPath.match(/^journal\/diary\/users\/(\d+)\/(.+)$/)
  if (userMatch) {
    const uid = userMatch[1]
    const rest = userMatch[2]
    const dm = path.posix.basename(rest).match(/^(\d{4})-(\d{2})-(\d{2})\.md$/i)
    if (dm) {
      const canonical = `journal/diary/users/${uid}/${dm[1]}/${dm[2]}/${dm[1]}-${dm[2]}-${dm[3]}.md`
      if (canonical !== originalPath) {
        return { path: canonical, changed: true, originalPath, reason: '用户日记已规范化到 YYYY/MM/YYYY-MM-DD.md' }
      }
    }
    return { path: originalPath, changed: false, originalPath }
  }

  // Annual summary
  const annM = base.match(/^(\d{4})-(?:年度|年终|annual).*(?:\.md)$/i)
  if (annM) {
    const canonical = `journal/diary/${annM[1]}/${annM[1]}-年度总结.md`
    if (canonical !== originalPath) {
      return { path: canonical, changed: true, originalPath, reason: '年度总结已统一归入 journal/diary/YYYY/YYYY-年度总结.md' }
    }
    return { path: canonical, changed: false, originalPath }
  }

  // Quarterly summary
  const qM = base.match(/^(\d{4})-(Q[1-4])(?:[-_].*)?\.md$/i)
  if (qM) {
    const q = qM[2].toUpperCase()
    const canonical = `journal/diary/${qM[1]}/${qM[1]}-${q}-季度总结.md`
    if (canonical !== originalPath) {
      return { path: canonical, changed: true, originalPath, reason: '季度总结已统一归入 journal/diary/YYYY/YYYY-Qn-季度总结.md' }
    }
    return { path: canonical, changed: false, originalPath }
  }

  // Monthly summary
  const moM = base.match(/^(\d{4})-(\d{2})-(?:月度|monthly).*(?:\.md)$/i)
  if (moM) {
    const canonical = `journal/diary/${moM[1]}/${moM[2]}/${moM[1]}-${moM[2]}-月度反思.md`
    if (canonical !== originalPath) {
      return { path: canonical, changed: true, originalPath, reason: '月度总结已统一归入 journal/diary/YYYY/MM/YYYY-MM-月度反思.md' }
    }
    return { path: canonical, changed: false, originalPath }
  }

  // Weekly summary
  const wkM = base.match(/^(\d{4})-W(\d{2})(?:[-_].*)?\.md$/i)
  if (wkM) {
    const isoWeek = `${wkM[1]}-W${wkM[2]}`
    const derived = isoWeekSundayMonth(isoWeek)
    if (derived) {
      const canonical = `journal/diary/${derived.year}/${derived.month}/${isoWeek}.md`
      if (canonical !== originalPath) {
        return { path: canonical, changed: true, originalPath, reason: '周度总结已统一归入 journal/diary/YYYY/MM/YYYY-Wxx.md' }
      }
    }
    return { path: originalPath, changed: false, originalPath }
  }

  // Daily diary
  const dm = base.match(/^(\d{4})-(\d{2})-(\d{2})\.md$/i)
  if (dm) {
    const canonical = `journal/diary/${dm[1]}/${dm[2]}/${dm[1]}-${dm[2]}-${dm[3]}.md`
    if (canonical !== originalPath) {
      return { path: canonical, changed: true, originalPath, reason: '日日记已统一归入 journal/diary/YYYY/MM/YYYY-MM-DD.md' }
    }
  }
  return { path: originalPath, changed: false, originalPath }
}

const CN_NUM: Record<string, string> = {
  一: '1',
  二: '2',
  三: '3',
  四: '4',
  五: '5',
  六: '6',
  七: '7',
  八: '8',
  九: '9',
  十: '10',
  十一: '11',
  十二: '12'
}

function normalizeSectionPrefix(headingText: string): string {
  const clean = headingText.trim()
  const m = clean.match(/^(零|十[一二]?|[一二三四五六七八九]|\d{1,2})\s*[、.．·]\s*/)
  if (!m) return ''
  const raw = m[1]
  return raw === '零' ? '0' : CN_NUM[raw] || raw
}

export function detectDuplicateJournalHeaders(markdown: string): string[] {
  const lines = String(markdown || '').split(/\r?\n/)
  const seen = new Map<string, string>()
  const dups = new Set<string>()
  let inFence = false
  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const hm = line.match(/^##\s+(.+)$/)
    if (!hm) continue
    const title = hm[1].trim()
    const num = normalizeSectionPrefix(title)
    const key = num ? `num:${num}` : `title:${title.toLowerCase()}`
    if (seen.has(key)) dups.add(title)
    else seen.set(key, title)
  }
  return [...dups]
}

/**
 * Replace an existing H2 section inside a Markdown diary by section number prefix
 * or exact heading match; if absent, append it cleanly before "## 七、" / "## 八、" / EOF.
 */
export function upsertDiarySection(existingMd: string, heading: string, body: string): { content: string; action: 'replaced' | 'inserted' } {
  const cleanHeading = heading.replace(/^#+\s*/, '').trim()
  const targetNum = normalizeSectionPrefix(cleanHeading)
  const block = `## ${cleanHeading}\n\n${String(body || '').trim()}\n`
  const text = String(existingMd || '')
  if (!text.trim()) {
    return { content: `${block}`, action: 'inserted' }
  }

  const lines = text.split(/\r?\n/)
  const sections: { start: number; end: number; title: string; num: string }[] = []
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    if (/^```/.test(lines[i].trim())) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const hm = lines[i].match(/^##\s+(.+)$/)
    if (hm) {
      if (sections.length) sections[sections.length - 1].end = i
      sections.push({ start: i, end: lines.length, title: hm[1].trim(), num: normalizeSectionPrefix(hm[1].trim()) })
    }
  }

  const matchedIdx = sections.findIndex((s) =>
    (targetNum && s.num === targetNum) || s.title.toLowerCase() === cleanHeading.toLowerCase()
  )
  if (matchedIdx >= 0) {
    const target = sections[matchedIdx]
    const before = lines.slice(0, target.start).join('\n').replace(/\s*$/, '')
    const after = lines.slice(target.end).join('\n').replace(/^\s*/, '')
    const parts = [before, block.trimEnd(), after].filter((p) => p.length > 0)
    return { content: parts.join('\n\n') + '\n', action: 'replaced' }
  }

  // Insert in numeric order if heading has a numeric prefix.
  if (targetNum) {
    const tNum = Number(targetNum)
    const afterSec = sections.find((s) => s.num && Number(s.num) > tNum)
    if (afterSec) {
      const before = lines.slice(0, afterSec.start).join('\n').replace(/\s*$/, '')
      const after = lines.slice(afterSec.start).join('\n').replace(/^\s*/, '')
      return { content: `${before}\n\n${block.trimEnd()}\n\n${after}\n`, action: 'inserted' }
    }
  }

  return { content: `${text.replace(/\s*$/, '')}\n\n${block}`, action: 'inserted' }
}

const SUMMARY_MIN_CHARS: Record<SummaryKind, number> = {
  weekly: 2200,
  monthly: 4200,
  quarterly: 5200,
  annual: 6200
}

const SUMMARY_PILLARS: { name: string; pattern: RegExp }[] = [
  { name: '硬事实与净值概览', pattern: /硬事实|净值|总览|收益概览|组合事实|核心数据|本周事实|月度事实|年度事实/i },
  { name: '归因/交易与回撤分析', pattern: /归因|回撤|成交|交易|盈亏|持仓表现/i },
  { name: '基准与口径交叉校验', pattern: /基准|口径|沪深300|sh000300|自算|对账/i },
  { name: '红队反方质询/辩题', pattern: /红队|反方|辩题|质询|自我辩论|最难接受/i },
  { name: '缺口清单与未核实项', pattern: /缺口|局限|未核实|缺失|无法回答|待核/i },
  { name: '下期验证假设/行动路线', pattern: /假设|计划|路线|待办|下周|下月|明年|2027|验证点|改进/i },
  { name: '一句话沉淀', pattern: /一句话|核心结论|元结论/i }
]

export function auditSummaryArtifact(opts: {
  kind: SummaryKind
  content: string
  path: string
}): SummaryAuditResult {
  const content = String(opts.content || '')
  const chars = content.replace(/\s+/g, '').length
  const minChars = SUMMARY_MIN_CHARS[opts.kind]
  const parsed = parseJournalEntry(opts.path)
  const missingSections: string[] = []
  const issues: string[] = []
  let score = 0

  // 1. Canonical path (15 pts)
  if (!parsed.nonCanonical) score += 15
  else issues.push(`文件未落在规范路径（当前：${opts.path}）`)

  // 2. Depth & length (25 pts)
  if (chars >= minChars) {
    score += 25
  } else {
    const ratio = Math.min(1, chars / minChars)
    score += Math.round(ratio * 20)
    issues.push(`篇幅不足：当前 ${chars} 字符（非空白），${opts.kind} 要求 ≥ ${minChars} 字符`)
  }

  // 3. Analytical pillars (35 pts, 5 each)
  for (const pillar of SUMMARY_PILLARS) {
    if (pillar.pattern.test(content)) score += 5
    else missingSections.push(pillar.name)
  }
  if (missingSections.length) {
    issues.push(`缺少核心分析模块：${missingSections.join('、')}`)
  }

  // 4. Quantitative grounding (15 pts)
  const metricMatches = content.match(/-?\d+(?:\.\d+)?\s*(?:%|pct|元|万|亿|笔|天|条)|¥\s*[\d,]+/gi) || []
  if (metricMatches.length >= 12) score += 15
  else if (metricMatches.length >= 5) {
    score += 8
    issues.push(`量化指标偏少（仅检测到 ${metricMatches.length} 处数值读数）`)
  } else {
    issues.push(`缺少充分的系统量化数据支撑（仅 ${metricMatches.length} 处）`)
  }

  // 5. Structural cleanliness — no duplicate H2 numbering (10 pts)
  const duplicateSections = detectDuplicateJournalHeaders(content)
  if (!duplicateSections.length) score += 10
  else issues.push(`存在重复 H2 主节：${duplicateSections.join('、')}`)

  const finalScore = Math.max(0, Math.min(100, score))
  const ok = !parsed.nonCanonical && chars >= minChars && missingSections.length === 0 && duplicateSections.length === 0 && metricMatches.length >= 5
  const summaryText = ok
    ? `交付验收通过（${finalScore}/100 · ${chars} 字符 · 7 大模块齐全）`
    : `交付验收未通过（${finalScore}/100 · ${chars}/${minChars} 字符）：${issues.join('；')}`
  return { ok, score: finalScore, chars, minChars, missingSections, duplicateSections, issues, summaryText }
}

function listWeekdays(startDate: string, endDate: string): string[] {
  const out: string[] = []
  let cur = new Date(`${startDate}T00:00:00Z`)
  const end = new Date(`${endDate}T00:00:00Z`)
  while (cur <= end) {
    const dow = cur.getUTCDay()
    if (dow !== 0 && dow !== 6) out.push(cur.toISOString().slice(0, 10))
    cur = new Date(cur.getTime() + 86400_000)
  }
  return out
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/**
 * Deterministic SQLite-backed fact pack for weekly/monthly/quarterly/annual summaries.
 * Computing hard metrics, dual benchmark reconciliation, missing dates, and duplicates
 * in code eliminates LLM arithmetic drift and prevents superficial summaries.
 */
export function buildPeriodFactPack(
  store: Store,
  userId: number,
  target: { kind: SummaryKind; periodKey: string; startDate: string; endDate: string }
): PeriodFactPack {
  const simAcc = (store.db
    .prepare("SELECT id, name, initial_capital FROM accounts WHERE user_id = ? AND type = 'simulated' ORDER BY id LIMIT 1")
    .get(userId) ||
    store.db
      .prepare('SELECT id, name, initial_capital FROM accounts WHERE user_id = ? ORDER BY id LIMIT 1')
      .get(userId)) as { id: number; name: string; initial_capital: number } | undefined

  const expectedWeekdays = listWeekdays(target.startDate, target.endDate)

  let accountPack: PeriodFactPack['account'] = null
  let systemBenchRet: number | null = null
  if (simAcc) {
    const priorSnap = store.db
      .prepare(
        'SELECT date, total_capital, cash, max_drawdown, benchmark_close FROM account_snapshots WHERE account_id = ? AND date < ? ORDER BY date DESC LIMIT 1'
      )
      .get(simAcc.id, target.startDate) as
      | { date: string; total_capital: number; cash: number; max_drawdown: number; benchmark_close: number | null }
      | undefined
    const snaps = store.db
      .prepare(
        'SELECT date, total_capital, cash, max_drawdown, benchmark_close FROM account_snapshots WHERE account_id = ? AND date >= ? AND date <= ? ORDER BY date ASC'
      )
      .all(simAcc.id, target.startDate, target.endDate) as {
      date: string
      total_capital: number
      cash: number
      max_drawdown: number
      benchmark_close: number | null
    }[]
    const baseSnap = priorSnap || snaps[0]
    const lastSnap = snaps[snaps.length - 1]
    const snapDateSet = new Set(snaps.map((s) => s.date))
    const missingSnapshotDates = expectedWeekdays.filter((d) => !snapDateSet.has(d))
    const nullBenchmarkSnapshotDays = snaps.filter((s) => s.benchmark_close == null).length

    let peak = baseSnap ? Number(baseSnap.total_capital) : 0
    let periodMaxDd = 0
    for (const s of snaps) {
      peak = Math.max(peak, Number(s.total_capital))
      if (peak > 0) periodMaxDd = Math.min(periodMaxDd, ((Number(s.total_capital) - peak) / peak) * 100)
    }
    const startCap = baseSnap ? round2(Number(baseSnap.total_capital)) : null
    const endCap = lastSnap ? round2(Number(lastSnap.total_capital)) : null
    const periodRet = startCap && endCap ? round2(((endCap - startCap) / startCap) * 100) : null
    const endCashPct = lastSnap && endCap && endCap > 0 ? round2((Number(lastSnap.cash) / endCap) * 100) : null
    if (baseSnap?.benchmark_close != null && lastSnap?.benchmark_close != null && Number(baseSnap.benchmark_close) > 0) {
      systemBenchRet = round2(((Number(lastSnap.benchmark_close) - Number(baseSnap.benchmark_close)) / Number(baseSnap.benchmark_close)) * 100)
    }
    accountPack = {
      id: simAcc.id,
      name: simAcc.name,
      startDate: baseSnap?.date || null,
      endDate: lastSnap?.date || null,
      startCapital: startCap,
      endCapital: endCap,
      periodReturnPct: periodRet,
      endCashPct,
      periodMaxDrawdownPct: round2(periodMaxDd),
      snapshotDays: snaps.length,
      expectedWeekdays: expectedWeekdays.length,
      missingSnapshotDates,
      nullBenchmarkSnapshotDays
    }
  }

  // Dual benchmark check directly from klines (sh000300)
  const startUtcMs = Date.parse(`${target.startDate}T00:00:00+08:00`)
  const endUtcMs = Date.parse(`${target.endDate}T23:59:59+08:00`)
  const klineRows = store.db
    .prepare("SELECT ts, close FROM klines WHERE code = 'sh000300' AND period = 'day' AND ts <= ? ORDER BY ts ASC")
    .all(endUtcMs) as { ts: number; close: number }[]
  const priorBench = [...klineRows].reverse().find((r) => r.ts < startUtcMs)
  const firstInPeriod = klineRows.find((r) => r.ts >= startUtcMs)
  const lastInPeriod = klineRows[klineRows.length - 1]
  const benchStart = priorBench?.close ?? firstInPeriod?.close ?? null
  const benchEnd = lastInPeriod && lastInPeriod.ts >= startUtcMs ? lastInPeriod.close : null
  const selfBenchRet =
    benchStart != null && benchEnd != null && benchStart > 0 ? round2(((benchEnd - benchStart) / benchStart) * 100) : null
  const deltaPct =
    selfBenchRet != null && systemBenchRet != null ? round2(systemBenchRet - selfBenchRet) : null
  let benchWarning: string | null = null
  if (accountPack && accountPack.nullBenchmarkSnapshotDays > 0) {
    benchWarning = `系统 account_snapshots 中有 ${accountPack.nullBenchmarkSnapshotDays} 天 benchmark_close 为 NULL，必须以 klines 沪深300 自算值双列披露`
  } else if (deltaPct != null && Math.abs(deltaPct) >= 0.5) {
    benchWarning = `系统快照基准（${systemBenchRet}%）与沪深300 K线自算（${selfBenchRet}%）相差 ${deltaPct}pct，必须双列披露并登记口径待核`
  }

  // Trades (schema uses direction, commission/stamp_tax/transfer_fee, pnl)
  const tradeRows = simAcc
    ? (store.db
        .prepare(
          'SELECT trade_date, code, name, direction, quantity, price, amount, commission, stamp_tax, transfer_fee, pnl FROM trades WHERE account_id = ? AND trade_date >= ? AND trade_date <= ? ORDER BY trade_date ASC, id ASC'
        )
        .all(simAcc.id, target.startDate, target.endDate) as {
        trade_date: string
        code: string
        name: string
        direction: string
        quantity: number
        price: number
        amount: number
        commission: number | null
        stamp_tax: number | null
        transfer_fee: number | null
        pnl: number | null
      }[])
    : []

  // Current positions (no last_price column — derive from market_value / quantity)
  const posRows = simAcc
    ? (store.db
        .prepare(
          'SELECT code, name, quantity, avg_cost, market_value, unrealized_pnl FROM positions WHERE account_id = ? AND quantity > 0 ORDER BY market_value DESC'
        )
        .all(simAcc.id) as {
        code: string
        name: string
        quantity: number
        avg_cost: number
        market_value: number
        unrealized_pnl: number
      }[])
    : []
  const totalEndCap = accountPack?.endCapital || 0

  // Predictions up to period end (table is shared / no user_id column)
  const preds = { total: 0, pending: 0, hit: 0, miss: 0, voidCount: 0, resolutionRatePct: null as number | null }
  try {
    const pRows = store.db
      .prepare('SELECT status, COUNT(*) c FROM prediction_items WHERE created_date <= ? GROUP BY status')
      .all(target.endDate) as { status: string; c: number }[]
    for (const r of pRows) {
      preds.total += Number(r.c)
      if (r.status === 'pending') preds.pending += Number(r.c)
      else if (r.status === 'hit') preds.hit += Number(r.c)
      else if (r.status === 'miss') preds.miss += Number(r.c)
      else if (r.status === 'void') preds.voidCount += Number(r.c)
    }
    const resolved = preds.hit + preds.miss
    preds.resolutionRatePct = preds.total > 0 ? round2((resolved / preds.total) * 100) : null
  } catch {
    /* optional */
  }

  // Reflections backlog (table is shared / no user_id column)
  const refs = { draftCount: 0, promotedCount: 0, readyForReviewCount: 0 }
  try {
    const rRows = store.db
      .prepare('SELECT status, evidence_count FROM reflection_candidates')
      .all() as { status: string; evidence_count: number }[]
    for (const r of rRows) {
      if (r.status === 'draft') {
        refs.draftCount += 1
        if (Number(r.evidence_count || 0) >= 3) refs.readyForReviewCount += 1
      } else if (r.status === 'promoted') {
        refs.promotedCount += 1
      }
    }
  } catch {
    /* optional */
  }

  // Diary coverage & duplicates in period
  const diaryRows = store.db
    .prepare("SELECT path FROM brain_docs WHERE path LIKE 'journal/diary/%' AND path NOT LIKE 'journal/diary/users/%'")
    .all() as { path: string }[]
  const byDate = new Map<string, string[]>()
  for (const r of diaryRows) {
    const p = parseJournalEntry(r.path)
    if (p.kind !== 'daily') continue
    if (p.periodKey >= target.startDate && p.periodKey <= target.endDate) {
      const arr = byDate.get(p.periodKey) || []
      arr.push(r.path)
      byDate.set(p.periodKey, arr)
    }
  }
  const missingWeekdays = expectedWeekdays.filter((d) => !byDate.has(d))
  const duplicateDates = [...byDate.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([date, paths]) => ({ date, paths: paths.sort() }))

  const docCount = (store.db.prepare('SELECT COUNT(*) c FROM brain_docs').get() as { c: number }).c
  const brokenLinks = (store.db.prepare('SELECT COUNT(*) c FROM brain_links WHERE target_path IS NULL').get() as { c: number }).c

  return {
    kind: target.kind,
    periodKey: target.periodKey,
    startDate: target.startDate,
    endDate: target.endDate,
    account: accountPack,
    benchmark: {
      code: 'sh000300',
      startClose: benchStart != null ? round2(benchStart) : null,
      endClose: benchEnd != null ? round2(benchEnd) : null,
      selfCalcReturnPct: selfBenchRet,
      systemSnapshotReturnPct: systemBenchRet,
      deltaPct,
      warning: benchWarning
    },
    trades: {
      count: tradeRows.length,
      buys: tradeRows.filter((t) => t.direction === 'buy').length,
      sells: tradeRows.filter((t) => t.direction === 'sell').length,
      items: tradeRows.map((t) => ({
        date: t.trade_date,
        code: t.code,
        name: t.name,
        side: t.direction,
        quantity: Number(t.quantity),
        price: round2(Number(t.price)),
        amount: round2(Number(t.amount)),
        fee: round2(Number(t.commission || 0) + Number(t.stamp_tax || 0) + Number(t.transfer_fee || 0)),
        pnl: t.pnl != null ? round2(Number(t.pnl)) : null
      }))
    },
    positions: posRows.map((p) => {
      const qty = Number(p.quantity || 0)
      const mv = round2(Number(p.market_value || 0))
      return {
        code: p.code,
        name: p.name,
        quantity: qty,
        avgCost: round2(Number(p.avg_cost || 0)),
        lastPrice: qty > 0 ? round2(mv / qty) : null,
        marketValue: mv,
        weightPct: totalEndCap > 0 ? round2((mv / totalEndCap) * 100) : null,
        unrealizedPnl: round2(Number(p.unrealized_pnl || 0))
      }
    }),
    predictions: preds,
    reflections: refs,
    diaryCoverage: {
      presentDailyCount: byDate.size,
      missingWeekdays,
      duplicateDates
    },
    brainStats: { docCount, brokenLinks }
  }
}

export function findArtifactForPeriod(store: Store, kind: SummaryKind, periodKey: string): string | null {
  const esc = periodKey.replace(/[%_]/g, '')
  const rows = store.db
    .prepare("SELECT path FROM brain_docs WHERE path LIKE 'journal/diary/%' AND path LIKE ? ORDER BY mtime DESC")
    .all(`%${esc}%`) as { path: string }[]
  for (const r of rows) {
    const parsed = parseJournalEntry(r.path)
    if (parsed.kind === kind && parsed.periodKey === periodKey) return r.path
  }
  return null
}

/**
 * Audit historical period completeness so missing monthly/quarterly/annual summaries
 * and duplicated diary dates surface loudly in the UI instead of staying invisible.
 */
export function findMissingPeriods(store: Store, userId: number, now = new Date()): CoverageReport {
  const bj = new Date(now.getTime() + 8 * 3600_000)
  const todayStr = bj.toISOString().slice(0, 10)
  const curYear = bj.getUTCFullYear()
  const curMonth = bj.getUTCMonth() + 1

  let earliestDate = ''
  try {
    const candidates: string[] = []
    const sRow = store.db.prepare('SELECT MIN(date) d FROM account_snapshots WHERE user_id = ?').get(userId) as { d?: string } | undefined
    if (sRow?.d) candidates.push(sRow.d)
    const tRow = store.db.prepare('SELECT MIN(trade_date) d FROM trades WHERE user_id = ?').get(userId) as { d?: string } | undefined
    if (tRow?.d) candidates.push(tRow.d)
    earliestDate = candidates.sort()[0] || ''
  } catch {
    earliestDate = ''
  }

  const missingSummaries: MissingPeriodItem[] = []
  if (earliestDate) {
    // Check last 2 completed calendar years
    for (let y = curYear - 1; y >= curYear - 2; y--) {
      const end = `${y}-12-31`
      if (earliestDate > end) continue
      const key = String(y)
      if (!findArtifactForPeriod(store, 'annual', key)) {
        missingSummaries.push({
          kind: 'annual',
          periodKey: key,
          startDate: `${y}-01-01`,
          endDate: end,
          canonicalPath: `journal/diary/${y}/${y}-年度总结.md`
        })
      }
    }

    // Check last 4 completed quarters
    let qy = curYear
    let qq = Math.ceil(curMonth / 3) - 1
    for (let i = 0; i < 4; i++) {
      if (qq <= 0) {
        qq = 4
        qy -= 1
      }
      const startM = String((qq - 1) * 3 + 1).padStart(2, '0')
      const endMNum = qq * 3
      const endM = String(endMNum).padStart(2, '0')
      const lastDay = new Date(Date.UTC(qy, endMNum, 0)).getUTCDate()
      const start = `${qy}-${startM}-01`
      const end = `${qy}-${endM}-${String(lastDay).padStart(2, '0')}`
      if (earliestDate <= end) {
        const key = `${qy}-Q${qq}`
        if (!findArtifactForPeriod(store, 'quarterly', key)) {
          missingSummaries.push({
            kind: 'quarterly',
            periodKey: key,
            startDate: start,
            endDate: end,
            canonicalPath: `journal/diary/${qy}/${key}-季度总结.md`
          })
        }
      }
      qq -= 1
    }

    // Check last 6 completed calendar months
    let my = curYear
    let mm = curMonth - 1
    for (let i = 0; i < 6; i++) {
      if (mm <= 0) {
        mm = 12
        my -= 1
      }
      const mStr = String(mm).padStart(2, '0')
      const lastDay = new Date(Date.UTC(my, mm, 0)).getUTCDate()
      const start = `${my}-${mStr}-01`
      const end = `${my}-${mStr}-${String(lastDay).padStart(2, '0')}`
      if (earliestDate <= end) {
        const key = `${my}-${mStr}`
        if (!findArtifactForPeriod(store, 'monthly', key)) {
          missingSummaries.push({
            kind: 'monthly',
            periodKey: key,
            startDate: start,
            endDate: end,
            canonicalPath: `journal/diary/${my}/${mStr}/${key}-月度反思.md`
          })
        }
      }
      mm -= 1
    }
  }

  // Detect duplicate daily diary dates and non-canonical paths
  const rows = store.db
    .prepare(
      "SELECT path FROM brain_docs WHERE (path LIKE 'journal/diary/%' AND path NOT LIKE 'journal/diary/users/%') OR path LIKE 'journal/heartbeat/%'"
    )
    .all() as { path: string }[]
  const byDaily = new Map<string, string[]>()
  let nonCanonicalCount = 0
  for (const r of rows) {
    const parsed = parseJournalEntry(r.path)
    if (parsed.nonCanonical) nonCanonicalCount += 1
    if (parsed.kind === 'daily' && parsed.periodKey <= todayStr) {
      const list = byDaily.get(parsed.periodKey) || []
      list.push(r.path)
      byDaily.set(parsed.periodKey, list)
    }
  }
  const duplicateDates = [...byDaily.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([date, paths]) => ({ date, paths: paths.sort() }))
    .sort((a, b) => b.date.localeCompare(a.date))

  const parts: string[] = []
  const mc = missingSummaries.filter((m) => m.kind === 'monthly').length
  const qc = missingSummaries.filter((m) => m.kind === 'quarterly').length
  const ac = missingSummaries.filter((m) => m.kind === 'annual').length
  if (ac) parts.push(`缺 ${ac} 份年评`)
  if (qc) parts.push(`缺 ${qc} 份季评`)
  if (mc) parts.push(`缺 ${mc} 份月评`)
  if (duplicateDates.length) parts.push(`${duplicateDates.length} 天日记重复`)
  if (nonCanonicalCount) parts.push(`${nonCanonicalCount} 篇路径待规范`)

  return {
    missingSummaries,
    duplicateDates,
    nonCanonicalCount,
    summaryLine: parts.length ? parts.join(' · ') : '周期覆盖完整，无重复或非规范路径'
  }
}

export function safeParsePhaseDates(raw: string | null | undefined): Record<string, string> {
  return safeJsonParse<Record<string, string>>(raw || '{}', {})
}
