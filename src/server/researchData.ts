import dns from 'node:dns/promises'
import net from 'node:net'
import { extractText } from 'unpdf'
import type { Store } from './db'
import { MarketService, normalizeCode, secidOf } from './market'
import { bjDate, clamp, round } from './util'

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36 KairodenMarkets/0.1'
const EM_REFERER = 'https://emweb.securities.eastmoney.com/'
const MAX_PDF_BYTES = 12 * 1024 * 1024

export interface ReadableDocument {
  url: string
  contentType: string
  title?: string
  text: string
  pages?: number
  truncated: boolean
}

export interface RevenueSegment {
  name: string
  income: number
  ratioPct: number
  profit: number
  profitRatioPct: number
  grossMarginPct: number
}

export interface RevenueBreakdown {
  code: string
  reportDate: string
  reportDates: string[]
  byProduct: RevenueSegment[]
  byIndustry: RevenueSegment[]
  byRegion: RevenueSegment[]
  businessScope: string
  commentary: string
  topSegmentRatioPct: number | null
  purityNote: string
  previous?: {
    reportDate: string
    byProduct: RevenueSegment[]
    byIndustry: RevenueSegment[]
    byRegion: RevenueSegment[]
  }
}

export interface FinancialPeriod {
  reportDate: string
  reportType: string
  revenue: number | null
  revenueYoY: number | null
  netProfit: number | null
  netProfitYoY: number | null
  deductedNetProfit: number | null
  roe: number | null
  grossMargin: number | null
  netMargin: number | null
  debtRatio: number | null
  ocfPerShare: number | null
  eps: number | null
  ocfToNetProfit: number | null
}

export interface BalanceSheetSummary {
  reportDate: string
  reportType: string
  monetaryFunds: number | null
  shortLoan: number | null
  shortDebt: number
  accountsReceivable: number | null
  inventory: number | null
  goodwill: number | null
  totalEquity: number | null
  totalAssets: number | null
  totalLiabilities: number | null
}

export interface ShareholderUnlock {
  date: string
  shares: number | null
  type: string
  totalSharesRatioPct: number | null
  daysTo: number | null
}

export interface AlertItem {
  type: string
  date: string
  content: string
  detail?: string[]
}

export interface RedFlag {
  level: 'pass' | 'warn' | 'veto'
  item: string
  detail: string
}

export interface FinancialRedFlags {
  code: string
  latestReportDate: string
  cashToShortDebt: number | null
  ocfToNetProfit: number | null
  goodwillToEquityPct: number | null
  debtRatioPct: number | null
  recentShareholderChangePct: number | null
  upcomingUnlocks: ShareholderUnlock[]
  alerts: AlertItem[]
  flags: RedFlag[]
  periods: FinancialPeriod[]
  balanceSheet: BalanceSheetSummary | null
  balanceCompanyType: number | null
  shareholderCountTrend: { date: string; holders: number | null; changePct: number | null }[]
  coreThemes: { keyword: string; content: string; classif: string }[]
  institutionalConsensus: {
    org: string
    date: string
    eps1: number | null
    pe1: number | null
    eps2: number | null
    pe2: number | null
    eps3: number | null
    pe3: number | null
  }[]
  missing: string[]
  errors: string[]
}

export interface PricePercentile {
  pct: number | null
  high: number | null
  low: number | null
}

export interface PeerComparison {
  code: string
  name: string
  revenueYoY: number | null
  netProfitYoY: number | null
  epsYoY: number | null
  pe: number | null
  peTtm: number | null
  pb: number | null
  ps: number | null
  peg: number | null
  totalMarketCap: number | null
  revenue: number | null
  netProfit: number | null
}

export interface ValuationAndPeers {
  code: string
  name: string
  price: number | null
  peTtm: number | null
  pb: number | null
  turnoverPct: number | null
  volumeRatio: number | null
  totalMarketCap: number | null
  floatMarketCap: number | null
  raw: { f50: number | null; f190: number | null }
  pricePercentile: { y1: PricePercentile; y3: PricePercentile; y5: PricePercentile }
  drawdownFrom3yHighPct: number | null
  ma: { ma5: number | null; ma10: number | null; ma20: number | null; ma60: number | null; ma120: number | null; ma250: number | null }
  peers: PeerComparison[]
  industryMedian: { peTtm: number | null; pb: number | null; psTtm: number | null; peg: number | null } | null
  industryScale: { avgTotalMarketCap: number | null; medianTotalMarketCap: number | null } | null
  notes: string[]
}

export interface AnnouncementListItem {
  artCode: string
  date: string
  title: string
  column: string
  detailApiUrl: string
  sourceUrl: string
}

export interface AnnouncementDetail {
  artCode: string
  title: string
  date: string
  noticeContent: string
  truncated: boolean
  attachUrl: string | null
  attachType: string | null
  security: { code: string; name: string }[]
  pdf: ReadableDocument | null
}

export type SearchEngine = 'auto' | 'bing' | 'baidu' | 'eastmoney'
export type SourceTier = 'A' | 'B' | 'C'

export interface WebSearchResult {
  title: string
  url: string
  snippet: string
  date?: string
  source: string
  engine: Exclude<SearchEngine, 'auto'>
  sourceTier: SourceTier
}

export interface MacroWireItem {
  id: string
  title: string
  summary: string
  content: string
  sourceName: string
  sourceUrl: string
  publishedAt: string
  category: 'overall' | 'sector'
  level?: string
  subjects?: string[]
}

export interface StockScreenCandidate {
  code: string
  name: string
  industry: string | null
  price: number | null
  changePct: number | null
  peTtm: number | null
  pb: number | null
  mktCapYi: number | null
  turnoverPct: number | null
  mainNetInflow: number | null
}

export type StockScreenSort =
  | 'changePct'
  | 'turnover'
  | 'mainInflow'
  | 'pe_asc'
  | 'mktcap_desc'

export interface ScreenMarketStocksOptions {
  industry?: string
  keyword?: string
  excludeSt?: boolean
  maxPe?: number
  minPe?: number
  maxPb?: number
  minMktcapYi?: number
  maxMktcapYi?: number
  sortBy?: StockScreenSort
  limit?: number
  /** Local SQLite store used for deterministic offline/asOf fallback. */
  store?: Store
  /** Force the local stock_meta (+ klines snapshot) path, never touch live quotes. */
  localOnly?: boolean
  /** Historical replay cutoff (YYYY-MM-DD); implies localOnly. */
  asOf?: string
}

export interface StockScreenResult {
  items: StockScreenCandidate[]
  count: number
  source: string
  note?: string
}

type Row = Record<string, unknown>

function textOf(v: unknown): string {
  return v == null ? '' : String(v).trim()
}

function errorMessage(reason: unknown): string {
  if (reason instanceof Error) return reason.message
  if (reason == null) return '未知错误'
  return String(reason)
}

function num(v: unknown): number | null {
  if (v == null || v === '' || v === '-') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function ratioPct(v: unknown): number | null {
  const n = num(v)
  return n == null ? null : round(n * 100, 2)
}

function dateOnly(v: unknown): string {
  const s = textOf(v)
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : ''
}

function marketPrefix(code: string): string {
  if (code.startsWith('sh')) return 'SH'
  if (code.startsWith('sz')) return 'SZ'
  if (code.startsWith('bj')) return 'BJ'
  return 'SH'
}

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number)
    if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true
    if (p[0] === 169 && p[1] === 254) return true
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true
    if (p[0] === 192 && p[1] === 168) return true
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true
    if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true
    if (p[0] === 192 && p[1] === 0 && (p[2] === 0 || p[2] === 2)) return true
    if (p[0] === 198 && p[1] === 51 && p[2] === 100) return true
    if (p[0] === 203 && p[1] === 0 && p[2] === 113) return true
    if (p[0] >= 224) return true
    return false
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase()
    if (low.startsWith('::ffff:')) {
      const v4 = low.slice(7)
      if (net.isIPv4(v4)) return isPrivateAddress(v4)
    }
    return (
      low === '::1' ||
      low === '::' ||
      low.startsWith('fc') ||
      low.startsWith('fd') ||
      low.startsWith('fe80') ||
      low.startsWith('ff')
    )
  }
  return true
}

async function assertPublicUrl(raw: string): Promise<URL> {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new Error('URL 无效')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只允许 http/https')
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (
    !host ||
    ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('不允许访问本地地址')
  }
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new Error('不允许访问内网地址')
    return u
  }
  const addrs = await dns.lookup(host, { all: true }).catch(() => [])
  if (!addrs.length) throw new Error('域名解析失败')
  // Allow TUN/Fake-IP proxy ranges (RFC 2544: 198.18.0.0/15) only when resolving
  // public domain names (literal 198.18.x.x URLs and all RFC1918/loopback/metadata
  // ranges remain strictly blocked).
  const isFakeIp = (ip: string): boolean => {
    if (!net.isIPv4(ip)) return false
    const p = ip.split('.').map(Number)
    return p[0] === 198 && (p[1] === 18 || p[1] === 19)
  }
  if (addrs.some((a) => isPrivateAddress(a.address) && !isFakeIp(a.address))) {
    throw new Error('不允许访问内网地址')
  }
  return u
}

function combineSignal(timeoutMs: number, parent?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(Math.max(1, timeoutMs))
  if (!parent) return timeoutSignal
  const anyFn = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any
  if (typeof anyFn === 'function') return anyFn.call(AbortSignal, [timeoutSignal, parent])
  const ctrl = new AbortController()
  const onAbort = (reason: unknown): void => {
    if (ctrl.signal.aborted) return
    parent.removeEventListener('abort', onParentAbort)
    timeoutSignal.removeEventListener('abort', onTimeoutAbort)
    ctrl.abort(reason)
  }
  const onParentAbort = (): void => onAbort(parent.reason)
  const onTimeoutAbort = (): void => onAbort(timeoutSignal.reason)
  if (parent.aborted) onAbort(parent.reason)
  else if (timeoutSignal.aborted) onAbort(timeoutSignal.reason)
  else {
    parent.addEventListener('abort', onParentAbort, { once: true })
    timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true })
  }
  return ctrl.signal
}

async function fetchPublicDetailed(
  raw: string,
  init: Omit<RequestInit, 'redirect'> = {}
): Promise<{ res: Response; finalUrl: string }> {
  let current = await assertPublicUrl(raw)
  let method = init.method
  let body = init.body
  for (let hop = 0; hop < 5; hop += 1) {
    const res = await fetch(current, {
      ...init,
      method,
      body,
      redirect: 'manual',
      signal: init.signal ?? AbortSignal.timeout(20000)
    })
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location')
      await res.body?.cancel().catch(() => undefined)
      if (!location) return { res, finalUrl: current.toString() }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && String(method || 'GET').toUpperCase() === 'POST')) {
        method = 'GET'
        body = undefined
      }
      current = await assertPublicUrl(new URL(location, current).toString())
      continue
    }
    return { res, finalUrl: current.toString() }
  }
  throw new Error('重定向次数过多')
}

export async function ssrfSafeFetch(url: string, init: Omit<RequestInit, 'redirect'> = {}): Promise<Response> {
  return (await fetchPublicDetailed(url, init)).res
}

function safeCodePoint(code: number): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return ' '
  try {
    return String.fromCodePoint(code)
  } catch {
    return ' '
  }
}

function decodeEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => safeCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => safeCodePoint(Number(dec)))
}

function stripHtml(input: string): string {
  return decodeEntities(input.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function readableHtml(html: string): { title?: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  let s = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  s = s.replace(/<br\s*\/?>/gi, '\n')
  s = s.replace(/<\/(p|h[1-6]|li|tr|div|section|article|header|footer|blockquote|table|pre)>/gi, '\n')
  s = s.replace(/<(p|h[1-6]|li|tr|div|section|article|header|footer|blockquote|table|pre)\b[^>]*>/gi, '\n')
  s = decodeEntities(s.replace(/<[^>]+>/g, ' '))
  s = s
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { title: titleMatch ? stripHtml(titleMatch[1]) : undefined, text: s }
}

function looksLikePdf(url: string, contentType: string): boolean {
  if (contentType.includes('application/pdf')) return true
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.pdf')
  } catch {
    return /\.pdf(\?|#|$)/i.test(url)
  }
}

async function readResponseBuffer(res: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined)
    throw new Error('文件超过大小限制')
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > maxBytes) throw new Error('文件超过大小限制')
    return buf
  }
  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error('文件超过大小限制')
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

export async function fetchReadableDocument(
  url: string,
  maxChars = 16000,
  signal?: AbortSignal
): Promise<ReadableDocument> {
  const res = await ssrfSafeFetch(url, {
    signal: combineSignal(30000, signal),
    headers: {
      'User-Agent': USER_AGENT,
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
      Accept: 'text/html,application/pdf,*/*'
    }
  })
  if (!res.ok) throw new Error(`文档抓取失败 ${res.status}`)
  const contentType = (res.headers.get('content-type') || '').toLowerCase()
  const finalUrl = res.url || url
  const buf = await readResponseBuffer(res, MAX_PDF_BYTES)
  const limit = Math.max(1000, Math.floor(Number(maxChars) || 16000))
  if (looksLikePdf(finalUrl, contentType)) {
    const parsed = await extractText(new Uint8Array(buf), { mergePages: true })
    const raw = Array.isArray(parsed.text) ? parsed.text.join('\n') : parsed.text
    const text = String(raw || '')
      .replace(/\r/g, '')
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    return {
      url: finalUrl,
      contentType: contentType || 'application/pdf',
      text: text.slice(0, limit),
      pages: parsed.totalPages,
      truncated: text.length > limit
    }
  }
  const { title, text } = readableHtml(buf.toString('utf8'))
  return {
    url: finalUrl,
    contentType,
    title,
    text: text.slice(0, limit),
    truncated: text.length > limit
  }
}

async function fetchJson<T>(
  url: string,
  referer = EM_REFERER,
  timeoutMs = 15000,
  signal?: AbortSignal
): Promise<T> {
  const res = await ssrfSafeFetch(url, {
    signal: combineSignal(timeoutMs, signal),
    headers: {
      'User-Agent': USER_AGENT,
      Referer: referer,
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
      Accept: 'application/json,text/plain,*/*'
    }
  })
  if (!res.ok) throw new Error(`数据源返回 ${res.status}`)
  const text = await res.text()
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error('数据源返回非 JSON')
  }
}

async function fetchText(
  url: string,
  referer: string,
  timeoutMs = 8000,
  signal?: AbortSignal
): Promise<string> {
  const res = await ssrfSafeFetch(url, {
    signal: combineSignal(timeoutMs, signal),
    headers: {
      'User-Agent': USER_AGENT,
      Referer: referer,
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
      Accept: 'text/html,application/xhtml+xml,*/*'
    }
  })
  if (!res.ok) throw new Error(`搜索源返回 ${res.status}`)
  return res.text()
}

function asRows(v: unknown): Row[] {
  return Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Row[]) : []
}

function segmentOf(row: Row): RevenueSegment {
  const income = num(row.MAIN_BUSINESS_INCOME)
  const profit = num(row.MAIN_BUSINESS_RPOFIT)
  const ratio = ratioPct(row.MBI_RATIO)
  return {
    name: textOf(row.ITEM_NAME) || '未披露',
    income: income == null ? 0 : round(income, 2),
    ratioPct: ratio == null ? 0 : ratio,
    profit: profit == null ? 0 : round(profit, 2),
    profitRatioPct: ratioPct(row.MBR_RATIO) ?? 0,
    grossMarginPct: ratioPct(row.GROSS_RPOFIT_RATIO) ?? 0
  }
}

function segmentsByType(rows: Row[], type: '1' | '2' | '3'): RevenueSegment[] {
  return rows
    .filter((r) => textOf(r.MAINOP_TYPE) === type)
    .map(segmentOf)
    .sort((a, b) => b.ratioPct - a.ratioPct)
}

export async function getRevenueBreakdown(codeInput: string): Promise<RevenueBreakdown> {
  const code = normalizeCode(codeInput)
  if (!code) throw new Error('股票代码无效')
  const emCode = `${marketPrefix(code)}${code.slice(2)}`
  const url = `https://emweb.securities.eastmoney.com/PC_HSF10/BusinessAnalysis/PageAjax?code=${emCode}`
  const data = await fetchJson<{ zyfw?: unknown; jyps?: unknown; zygcfx?: unknown }>(url)
  const scopeRows = asRows(data.zyfw)
  const commentaryRows = asRows(data.jyps).slice().sort((a, b) => dateOnly(b.REPORT_DATE).localeCompare(dateOnly(a.REPORT_DATE)))
  const composition = asRows(data.zygcfx)
  const dates = [...new Set(composition.map((r) => dateOnly(r.REPORT_DATE)).filter(Boolean))].sort((a, b) => b.localeCompare(a))
  const latestDate = dates[0] || dateOnly(commentaryRows[0]?.REPORT_DATE)
  const latestRows = composition.filter((r) => dateOnly(r.REPORT_DATE) === latestDate)
  const previousDate = dates[1] || ''
  const previousRows = previousDate ? composition.filter((r) => dateOnly(r.REPORT_DATE) === previousDate) : []
  const byProduct = segmentsByType(latestRows, '2')
  const byIndustry = segmentsByType(latestRows, '1')
  const byRegion = segmentsByType(latestRows, '3')
  const allSegments = [...byProduct, ...byIndustry, ...byRegion]
  const focus = byProduct.length ? byProduct : allSegments
  const topSegmentRatioPct = focus.length ? Math.max(...focus.map((s) => s.ratioPct)) : null
  const topName = focus.find((s) => s.ratioPct === topSegmentRatioPct)?.name || ''
  let purityNote = '未获取到收入拆分数据，无法判断主业纯度。'
  if (topSegmentRatioPct != null) {
    if (topSegmentRatioPct >= 70) {
      purityNote = `主业高度集中：${topName} 占营收 ${topSegmentRatioPct}%，收入结构清晰但单业务依赖较高。`
    } else if (topSegmentRatioPct >= 40) {
      purityNote = `主业相对集中：第一大板块 ${topName} 占营收 ${topSegmentRatioPct}%，需关注其余板块对整体毛利的稀释。`
    } else {
      purityNote = `收入结构较分散：第一大板块 ${topName} 仅占营收 ${topSegmentRatioPct}%，多元业务可能降低单一赛道弹性。`
    }
  }
  return {
    code,
    reportDate: latestDate,
    reportDates: dates.slice(0, 2),
    byProduct,
    byIndustry,
    byRegion,
    businessScope: textOf(scopeRows[0]?.BUSINESS_SCOPE),
    commentary: textOf(commentaryRows[0]?.BUSINESS_REVIEW),
    topSegmentRatioPct,
    purityNote,
    previous: previousDate
      ? {
          reportDate: previousDate,
          byProduct: segmentsByType(previousRows, '2'),
          byIndustry: segmentsByType(previousRows, '1'),
          byRegion: segmentsByType(previousRows, '3')
        }
      : undefined
  }
}

function periodOf(row: Row): FinancialPeriod {
  const netProfit = num(row.PARENTNETPROFIT)
  const ocfPerShare = num(row.MGJYXJJE)
  const eps = num(row.EPSJB)
  let ocfToNetProfit = num(row.NCO_NETPROFIT)
  if (ocfToNetProfit == null && ocfPerShare != null && eps != null && eps !== 0) {
    ocfToNetProfit = round(ocfPerShare / eps, 4)
  } else if (ocfToNetProfit != null) {
    ocfToNetProfit = round(ocfToNetProfit, 2)
  }
  return {
    reportDate: dateOnly(row.REPORT_DATE),
    reportType: textOf(row.REPORT_TYPE),
    revenue: num(row.TOTALOPERATEREVE),
    revenueYoY: num(row.TOTALOPERATEREVETZ),
    netProfit,
    netProfitYoY: num(row.PARENTNETPROFITTZ),
    deductedNetProfit: num(row.KCFJCXSYJLR),
    roe: num(row.ROEJQ),
    grossMargin: num(row.XSMLL),
    netMargin: num(row.XSJLL),
    debtRatio: num(row.ZCFZL),
    ocfPerShare,
    eps,
    ocfToNetProfit
  }
}

function balanceOf(row: Row): BalanceSheetSummary {
  const shortLoan = num(row.SHORT_LOAN)
  const shortBond = num(row.SHORT_BOND_PAYABLE)
  const shortFin = num(row.SHORT_FIN_PAYABLE)
  const dueWithin1y = num(row.NONCURRENT_LIAB_1YEAR)
  const shortDebt = (shortLoan || 0) + (shortBond || 0) + (shortFin || 0) + (dueWithin1y || 0)
  return {
    reportDate: dateOnly(row.REPORT_DATE),
    reportType: textOf(row.REPORT_TYPE),
    monetaryFunds: num(row.MONETARYFUNDS),
    shortLoan,
    shortDebt: round(shortDebt, 2),
    accountsReceivable: num(row.ACCOUNTS_RECE),
    inventory: num(row.INVENTORY),
    goodwill: num(row.GOODWILL),
    totalEquity: num(row.TOTAL_EQUITY) ?? num(row.TOTAL_PARENT_EQUITY),
    totalAssets: num(row.TOTAL_ASSETS),
    totalLiabilities: num(row.TOTAL_LIABILITIES)
  }
}

async function fetchBalanceSheet(
  emCode: string,
  dates: string[] = []
): Promise<{ summary: BalanceSheetSummary | null; companyType: number | null; error?: string }> {
  let lastError = ''
  for (const companyType of [4, 3, 2, 1]) {
    const dateParam = dates.length ? `&dates=${dates.join(',')}` : ''
    const url = `https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/zcfzbAjaxNew?companyType=${companyType}&reportDateType=0&reportType=1&code=${emCode}${dateParam}`
    try {
      const data = await fetchJson<{ data?: unknown }>(url)
      const rows = asRows(data.data)
      if (rows.length) return { summary: balanceOf(rows[0]), companyType }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }
  return { summary: null, companyType: null, error: lastError || '资产负债表为空' }
}

function parseAlerts(dstx: unknown): AlertItem[] {
  const rows: Row[] = []
  const container = dstx && typeof dstx === 'object' ? (dstx as { data?: unknown }) : null
  const groups = Array.isArray(container?.data) ? container.data : Array.isArray(dstx) ? dstx : []
  for (const group of groups) {
    if (Array.isArray(group)) rows.push(...asRows(group))
    else if (group && typeof group === 'object') rows.push(group as Row)
  }
  return rows
    .filter((r) => textOf(r.EVENT_TYPE) || textOf(r.LEVEL1_CONTENT))
    .map((r) => ({
      type: textOf(r.EVENT_TYPE) || '公司动态',
      date: dateOnly(r.NOTICE_DATE),
      content: textOf(r.LEVEL1_CONTENT),
      detail: Array.isArray(r.LEVEL2_CONTENT) ? (r.LEVEL2_CONTENT as unknown[]).map((x) => textOf(x)).filter(Boolean) : undefined
    }))
}

function parseUnlocks(xsjj: unknown): ShareholderUnlock[] {
  const today = bjDate()
  return asRows(xsjj)
    .map((r) => {
      const date = dateOnly(r.LIFT_DATE)
      const daysTo = date ? Math.round((Date.parse(`${date}T00:00:00+08:00`) - Date.parse(`${today}T00:00:00+08:00`)) / 86400_000) : null
      return {
        date,
        shares: num(r.LIFT_NUM),
        type: textOf(r.LIFT_TYPE) || '限售解禁',
        totalSharesRatioPct: num(r.TOTAL_SHARES_RATIO),
        daysTo
      }
    })
    .filter((x) => x.date && (x.daysTo == null || x.daysTo >= 0))
    .sort((a, b) => a.date.localeCompare(b.date))
}

export async function getFinancialRedFlags(codeInput: string): Promise<FinancialRedFlags> {
  const code = normalizeCode(codeInput)
  if (!code) throw new Error('股票代码无效')
  const emCode = `${marketPrefix(code)}${code.slice(2)}`
  const zybUrl = `https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/ZYZBAjaxNew?type=0&code=${emCode}`
  const shareholderUrl = `https://emweb.securities.eastmoney.com/PC_HSF10/ShareholderResearch/PageAjax?code=${emCode}`
  const operationsUrl = `https://emweb.securities.eastmoney.com/PC_HSF10/OperationsRequired/PageAjax?code=${emCode}`

  const [zybRes, shareholderRes, operationsRes, genericBalanceRes] = await Promise.allSettled([
    fetchJson<{ data?: unknown }>(zybUrl),
    fetchJson<{ gdrs?: unknown; xsjj?: unknown }>(shareholderUrl),
    fetchJson<{ dstx?: unknown; hxtc?: unknown; jgyc?: unknown }>(operationsUrl),
    fetchBalanceSheet(emCode)
  ])

  const errors: string[] = []
  const missing: string[] = []
  const periods =
    zybRes.status === 'fulfilled'
      ? asRows(zybRes.value.data)
          .map(periodOf)
          .filter((p) => p.reportDate)
          .sort((a, b) => b.reportDate.localeCompare(a.reportDate))
          .slice(0, 8)
      : []
  if (!periods.length) {
    missing.push('主要财务指标')
    errors.push(zybRes.status === 'rejected' ? String(zybRes.reason) : '主要财务指标为空')
  }

  let balance = genericBalanceRes.status === 'fulfilled' ? genericBalanceRes.value : { summary: null, companyType: null }
  if (genericBalanceRes.status === 'rejected') errors.push(String(genericBalanceRes.reason))
  if (!balance.summary) {
    const dates = [...new Set(periods.map((p) => p.reportDate).filter(Boolean))].slice(0, 4)
    if (dates.length) {
      const dated = await fetchBalanceSheet(emCode, dates)
      if (dated.summary) balance = dated
      else if (dated.error) errors.push(dated.error)
    }
  }
  if (!balance.summary) missing.push('资产负债表')

  const gdrs = shareholderRes.status === 'fulfilled' ? asRows(shareholderRes.value.gdrs) : []
  const xsjj = shareholderRes.status === 'fulfilled' ? parseUnlocks(shareholderRes.value.xsjj) : []
  if (shareholderRes.status === 'rejected') errors.push(String(shareholderRes.reason))
  if (!gdrs.length) missing.push('股东户数')
  if (!xsjj.length) missing.push('限售解禁')

  const operation = operationsRes.status === 'fulfilled' ? operationsRes.value : {}
  if (operationsRes.status === 'rejected') errors.push(String(operationsRes.reason))
  const alerts = parseAlerts(operation.dstx)
  const coreThemes = asRows(operation.hxtc).map((r) => ({
    keyword: textOf(r.KEYWORD),
    content: textOf(r.MAINPOINT_CONTENT),
    classif: textOf(r.KEY_CLASSIF)
  }))
  const institutionalConsensus = asRows(operation.jgyc)
    .slice(0, 12)
    .map((r) => ({
      org: textOf(r.ORG_NAME_ABBR),
      date: dateOnly(r.PUBLISH_DATE),
      eps1: num(r.EPS1),
      pe1: num(r.PE1),
      eps2: num(r.EPS2),
      pe2: num(r.PE2),
      eps3: num(r.EPS3),
      pe3: num(r.PE3)
    }))
  if (operationsRes.status === 'rejected') missing.push('公司大事与机构观点')

  const latest = periods[0] || null
  const latestBalance = balance.summary
  const cashToShortDebt =
    latestBalance?.monetaryFunds != null && latestBalance.shortDebt > 0
      ? round(latestBalance.monetaryFunds / latestBalance.shortDebt, 2)
      : null
  const ocfToNetProfit = latest?.ocfToNetProfit ?? null
  const goodwillToEquityPct =
    latestBalance?.goodwill != null && latestBalance.totalEquity != null && latestBalance.totalEquity > 0
      ? round((latestBalance.goodwill / latestBalance.totalEquity) * 100, 2)
      : null
  const debtRatioPct = latest?.debtRatio ?? null
  const recentShareholderChangePct = num(gdrs[0]?.TOTAL_NUM_RATIO)
  const shareholderCountTrend = gdrs
    .slice()
    .sort((a, b) => dateOnly(b.END_DATE).localeCompare(dateOnly(a.END_DATE)))
    .slice(0, 6)
    .map((r) => ({
      date: dateOnly(r.END_DATE),
      holders: num(r.HOLDER_TOTAL_NUM),
      changePct: num(r.TOTAL_NUM_RATIO)
    }))

  const flags: RedFlag[] = []
  if (!latestBalance) {
    flags.push({ level: 'warn', item: '资产负债表', detail: '未能获取资产负债表，现金/短债、商誉与杠杆检查缺失。' })
  } else {
    if (latestBalance.totalEquity != null && latestBalance.totalEquity <= 0) {
      flags.push({
        level: 'veto',
        item: '净资产安全',
        detail: `股东权益为 ${latestBalance.totalEquity}，资不抵债风险极高。`
      })
    }
    if (latestBalance.shortLoan == null && latestBalance.shortDebt === 0) {
      flags.push({ level: 'warn', item: '现金/短期债务', detail: '短期有息负债字段缺失，无法确认偿债覆盖率。' })
    } else if (latestBalance.shortDebt <= 0) {
      flags.push({ level: 'pass', item: '现金/短期债务', detail: '无短期有息负债，现金覆盖压力较小。' })
    } else if (cashToShortDebt != null) {
      if (cashToShortDebt < 0.5) {
        flags.push({ level: 'veto', item: '现金/短期债务', detail: `货币资金仅覆盖短期有息负债的 ${cashToShortDebt} 倍，偿债压力高。` })
      } else if (cashToShortDebt < 1) {
        flags.push({ level: 'warn', item: '现金/短期债务', detail: `货币资金覆盖短期有息负债 ${cashToShortDebt} 倍，缓冲偏薄。` })
      } else {
        flags.push({ level: 'pass', item: '现金/短期债务', detail: `货币资金覆盖短期有息负债 ${cashToShortDebt} 倍。` })
      }
    } else {
      flags.push({ level: 'warn', item: '现金/短期债务', detail: '缺少货币资金数据，无法计算偿债覆盖率。' })
    }
  }

  if (latest) {
    if (latest.ocfPerShare != null && latest.ocfPerShare < 0 && latest.eps != null && latest.eps < 0) {
      flags.push({
        level: 'veto',
        item: 'OCF/净利润',
        detail: `每股经营现金流 (${latest.ocfPerShare}) 与每股收益 (${latest.eps}) 双负，盈利与造血能力均承压。`
      })
    } else if (latest.netProfit != null && latest.netProfit <= 0) {
      flags.push({ level: 'warn', item: 'OCF/净利润', detail: `最新一期净利润为 ${latest.netProfit}，经营现金流质量指标意义有限。` })
    } else if (ocfToNetProfit != null) {
      if (ocfToNetProfit < 0.3) {
        flags.push({ level: 'veto', item: 'OCF/净利润', detail: `经营现金流/净利润仅 ${ocfToNetProfit}，利润含金量低。` })
      } else if (ocfToNetProfit < 0.7) {
        flags.push({ level: 'warn', item: 'OCF/净利润', detail: `经营现金流/净利润为 ${ocfToNetProfit}，低于 0.7 的稳健线。` })
      } else {
        flags.push({ level: 'pass', item: 'OCF/净利润', detail: `经营现金流/净利润为 ${ocfToNetProfit}。` })
      }
    } else {
      flags.push({ level: 'warn', item: 'OCF/净利润', detail: '缺少经营现金流或净利润数据，无法核验利润含金量。' })
    }
  }

  if (latestBalance) {
    if (goodwillToEquityPct != null) {
      if (goodwillToEquityPct > 30) {
        flags.push({ level: 'veto', item: '商誉/净资产', detail: `商誉占净资产 ${goodwillToEquityPct}%，减值风险高。` })
      } else if (goodwillToEquityPct > 10) {
        flags.push({ level: 'warn', item: '商誉/净资产', detail: `商誉占净资产 ${goodwillToEquityPct}%，需关注减值。` })
      } else {
        flags.push({ level: 'pass', item: '商誉/净资产', detail: `商誉占净资产 ${goodwillToEquityPct}%。` })
      }
    } else if (latestBalance.goodwill == null) {
      flags.push({ level: 'warn', item: '商誉/净资产', detail: '缺少商誉数据，无法确认商誉减值风险。' })
    } else {
      flags.push({ level: 'warn', item: '商誉/净资产', detail: '净资产缺失或非正，无法计算商誉占比。' })
    }
    if (debtRatioPct != null) {
      if (debtRatioPct > 80) {
        flags.push({ level: 'veto', item: '资产负债率', detail: `资产负债率 ${debtRatioPct}%，杠杆偏高。` })
      } else if (debtRatioPct > 65) {
        flags.push({ level: 'warn', item: '资产负债率', detail: `资产负债率 ${debtRatioPct}%，高于 65% 观察线。` })
      } else {
        flags.push({ level: 'pass', item: '资产负债率', detail: `资产负债率 ${debtRatioPct}%。` })
      }
    }
  }

  if (recentShareholderChangePct != null) {
    if (recentShareholderChangePct > 30) {
      flags.push({ level: 'warn', item: '股东户数变化', detail: `股东户数较上期增加 ${recentShareholderChangePct}%，筹码趋于分散。` })
    } else {
      flags.push({ level: 'pass', item: '股东户数变化', detail: `股东户数较上期变化 ${recentShareholderChangePct}%。` })
    }
  }

  const soonUnlock = xsjj.find((u) => u.daysTo != null && u.daysTo <= 90)
  if (shareholderRes.status === 'rejected') {
    flags.push({ level: 'warn', item: '限售解禁', detail: '股东与解禁数据抓取失败，无法排除近期解禁风险。' })
  } else if (soonUnlock) {
    flags.push({
      level: 'warn',
      item: '限售解禁',
      detail: `${soonUnlock.date} 将有 ${soonUnlock.type} 解禁，占总股本 ${soonUnlock.totalSharesRatioPct ?? '未知'}%。`
    })
  } else if (xsjj.length) {
    flags.push({ level: 'pass', item: '限售解禁', detail: `未来 90 天内无已披露的限售解禁。` })
  } else {
    flags.push({ level: 'pass', item: '限售解禁', detail: '未披露近期限售解禁安排。' })
  }

  const riskAlert = alerts.find((a) => /减持|解禁|诉讼|处罚|立案|问询|冻结|质押|退市|风险/.test(`${a.type}${a.content}`))
  if (operationsRes.status === 'rejected') {
    flags.push({ level: 'warn', item: '公司风险提醒', detail: '公司大事接口抓取失败，无法排除近期风险公告。' })
  } else if (riskAlert) {
    flags.push({ level: 'warn', item: '公司风险提醒', detail: `${riskAlert.date} ${riskAlert.type}：${riskAlert.content}` })
  } else {
    flags.push({ level: 'pass', item: '公司风险提醒', detail: alerts.length ? '近期公司动态未命中高风险关键词。' : '未获取到重大风险提醒。' })
  }

  return {
    code,
    latestReportDate: latest?.reportDate || '',
    cashToShortDebt,
    ocfToNetProfit,
    goodwillToEquityPct,
    debtRatioPct,
    recentShareholderChangePct,
    upcomingUnlocks: xsjj,
    alerts,
    flags,
    periods,
    balanceSheet: latestBalance,
    balanceCompanyType: balance.companyType,
    shareholderCountTrend,
    coreThemes,
    institutionalConsensus,
    missing,
    errors
  }
}

function percentileOf(closes: number[], price: number | null): PricePercentile {
  if (!closes.length || price == null) return { pct: null, high: null, low: null }
  const high = Math.max(...closes)
  const low = Math.min(...closes)
  const below = closes.filter((c) => c <= price).length
  return { pct: round((below / closes.length) * 100, 1), high: round(high, 3), low: round(low, 3) }
}

function average(values: number[]): number | null {
  if (!values.length) return null
  return round(values.reduce((s, v) => s + v, 0) / values.length, 3)
}

export async function getValuationAndPeers(codeInput: string, market: MarketService): Promise<ValuationAndPeers> {
  const code = normalizeCode(codeInput)
  if (!code) throw new Error('股票代码无效')
  const emCode = `${marketPrefix(code)}${code.slice(2)}`
  const quoteUrl = `https://push2.eastmoney.com/api/qt/stock/get?secid=${secidOf(code)}&fields=f57,f58,f43,f50,f59,f116,f117,f162,f167,f168,f190`
  const industryUrl = `https://emweb.securities.eastmoney.com/PC_HSF10/IndustryAnalysis/PageAjax?code=${emCode}`
  const notes: string[] = []

  const [quoteRes, industryRes, klineRes] = await Promise.allSettled([
    fetchJson<{ data?: Row }>(quoteUrl, 'https://quote.eastmoney.com/'),
    fetchJson<{
      czxbj?: unknown
      gzbj?: unknown
      gsgm?: unknown
      gsgm_hypj?: unknown
      gsgm_hyzz?: unknown
      gsgm_zsz?: unknown
      gsgm_ltsz?: unknown
      gsgm_yysr?: unknown
      gsgm_jlr?: unknown
    }>(industryUrl),
    market.getKline(code, 'day', 1, 1300)
  ])

  const quote = quoteRes.status === 'fulfilled' ? quoteRes.value.data || {} : {}
  if (quoteRes.status === 'rejected') notes.push(`实时估值获取失败：${errorMessage(quoteRes.reason)}`)
  const priceDecimals = clamp(Math.floor(Number(quote.f59 ?? 2)), 0, 6)
  const price = num(quote.f43) == null ? null : round(Number(quote.f43) / Math.pow(10, priceDecimals), priceDecimals)
  const peTtm = num(quote.f162) == null ? null : round(Number(quote.f162) / 100, 2)
  const pb = num(quote.f167) == null ? null : round(Number(quote.f167) / 100, 2)
  const turnoverPct = num(quote.f168) == null ? null : round(Number(quote.f168) / 100, 2)
  const volumeRatio = num(quote.f50) == null ? null : round(Number(quote.f50) / 100, 2)

  const candles = klineRes.status === 'fulfilled' ? klineRes.value.candles : []
  if (klineRes.status === 'rejected') notes.push(`日 K 数据获取失败：${errorMessage(klineRes.reason)}`)
  const closes = candles.map((c) => c.close).filter((v) => Number.isFinite(v) && v > 0)
  const latestClose = closes.length ? closes[closes.length - 1] : price
  const window = (n: number): number[] => closes.slice(-n)
  const pricePercentile = {
    y1: percentileOf(window(250), latestClose),
    y3: percentileOf(window(750), latestClose),
    y5: percentileOf(window(1250), latestClose)
  }
  const threeYearHigh = window(750).length ? Math.max(...window(750)) : null
  const drawdownFrom3yHighPct =
    latestClose != null && threeYearHigh != null && threeYearHigh > 0
      ? round((latestClose / threeYearHigh - 1) * 100, 2)
      : null
  const ma = {
    ma5: average(window(5)),
    ma10: average(window(10)),
    ma20: average(window(20)),
    ma60: average(window(60)),
    ma120: average(window(120)),
    ma250: average(window(250))
  }

  const industry = industryRes.status === 'fulfilled' ? industryRes.value : {}
  if (industryRes.status === 'rejected') notes.push(`行业对比获取失败：${errorMessage(industryRes.reason)}`)
  const czx = asRows(industry.czxbj)
  const gz = asRows(industry.gzbj)
  const scaleRows = [
    ...asRows(industry.gsgm),
    ...asRows(industry.gsgm_zsz),
    ...asRows(industry.gsgm_ltsz),
    ...asRows(industry.gsgm_yysr),
    ...asRows(industry.gsgm_jlr)
  ]
  const peerMap = new Map<string, PeerComparison>()
  const ensurePeer = (peerCode: string, name: string): PeerComparison | null => {
    const c = normalizeCode(peerCode)
    if (!c || c === code) return null
    let peer = peerMap.get(c)
    if (!peer) {
      peer = {
        code: c,
        name,
        revenueYoY: null,
        netProfitYoY: null,
        epsYoY: null,
        pe: null,
        peTtm: null,
        pb: null,
        ps: null,
        peg: null,
        totalMarketCap: null,
        revenue: null,
        netProfit: null
      }
      peerMap.set(c, peer)
    } else if (!peer.name && name) {
      peer.name = name
    }
    return peer
  }
  for (const r of gz) {
    const name = textOf(r.CORRE_SECURITY_NAME)
    if (!name || name === '行业平均' || name === '行业中值') continue
    const peer = ensurePeer(textOf(r.CORRE_SECURITY_CODE), name)
    if (!peer) continue
    peer.pe = num(r.PE)
    peer.peTtm = num(r.PE_TTM)
    peer.pb = num(r.PB)
    peer.ps = num(r.PS_TTM) ?? num(r.PS)
    peer.peg = num(r.PEG)
  }
  for (const r of czx) {
    const peer = ensurePeer(textOf(r.CORRE_SECURITY_CODE), textOf(r.CORRE_SECURITY_NAME))
    if (!peer) continue
    peer.revenueYoY = num(r.YYSRTB)
    peer.netProfitYoY = num(r.JLRTB)
    peer.epsYoY = num(r.MGSYTB)
  }
  for (const r of scaleRows) {
    const name = textOf(r.CORRE_SECURITY_NAME)
    if (!name || name === '行业平均' || name === '行业中值') continue
    const peer = ensurePeer(textOf(r.CORRE_SECURITY_CODE), name)
    if (!peer) continue
    peer.totalMarketCap = num(r.TOTAL_CAP)
    peer.revenue = num(r.TOTAL_OPERATEINCOME)
    peer.netProfit = num(r.NETPROFIT)
  }
  const medianRow =
    gz.find((r) => textOf(r.SECURITY_CODE) === '行业中值' || textOf(r.CORRE_SECURITY_CODE) === '行业中值') || null
  const avgScaleRows = asRows(industry.gsgm_hypj)
  const medianScaleRows = asRows(industry.gsgm_hyzz)

  return {
    code,
    name: textOf(quote.f58),
    price,
    peTtm,
    pb,
    turnoverPct,
    volumeRatio,
    totalMarketCap: num(quote.f116),
    floatMarketCap: num(quote.f117),
    raw: { f50: num(quote.f50), f190: num(quote.f190) },
    pricePercentile,
    drawdownFrom3yHighPct,
    ma,
    peers: [...peerMap.values()].slice(0, 6),
    industryMedian: medianRow
      ? {
          peTtm: num(medianRow.PE_TTM),
          pb: num(medianRow.PB),
          psTtm: num(medianRow.PS_TTM) ?? num(medianRow.PS),
          peg: num(medianRow.PEG)
        }
      : null,
    industryScale:
      avgScaleRows.length || medianScaleRows.length
        ? {
            avgTotalMarketCap: num(avgScaleRows[0]?.TOTAL_CAP),
            medianTotalMarketCap: num(medianScaleRows[0]?.TOTAL_CAP)
          }
        : null,
    notes
  }
}

export async function listAnnouncements(
  codeInput: string,
  opts: { limit?: number; endDate?: string; signal?: AbortSignal } = {}
): Promise<AnnouncementListItem[]> {
  const code = normalizeCode(codeInput)
  if (!code) throw new Error('股票代码无效')
  const stock = code.replace(/^[a-z]+/, '')
  const limit = clamp(Math.floor(Number(opts.limit) || 20), 1, 100)
  const endDate = opts.endDate ? opts.endDate.slice(0, 10) : ''
  const items: AnnouncementListItem[] = []
  const seen = new Set<string>()
  for (let page = 1; page <= 10; page += 1) {
    const url = `https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=40&page_index=${page}&ann_type=A&client_source=web&stock_list=${stock}`
    const data = await fetchJson<{ data?: { list?: unknown } }>(url, 'https://data.eastmoney.com/', undefined, opts.signal)
    const rows = asRows(data.data?.list)
    if (!rows.length) break
    for (const row of rows) {
      const artCode = textOf(row.art_code)
      const date = dateOnly(row.notice_date) || dateOnly(row.display_time)
      if (!artCode || !date) continue
      if (endDate && date > endDate) continue
      if (seen.has(artCode)) continue
      seen.add(artCode)
      const columns = asRows(row.columns)
      items.push({
        artCode,
        date,
        title: textOf(row.title) || textOf(row.title_ch),
        column: columns.map((c) => textOf(c.column_name)).filter(Boolean).join('/'),
        detailApiUrl: `https://np-cnotice-stock.eastmoney.com/api/content/ann?art_code=${encodeURIComponent(artCode)}&client_source=web&page_index=1`,
        sourceUrl: `https://data.eastmoney.com/notices/detail/${stock}/${artCode}.html`
      })
      if (items.length >= limit) break
    }
    if (items.length >= limit) break
    if (rows.length < 40) break
    if (!endDate) break
  }
  return items.sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit)
}

export async function getAnnouncementDetail(
  artCode: string,
  opts: { includeFullPdf?: boolean; maxChars?: number } = {}
): Promise<AnnouncementDetail> {
  const id = String(artCode || '').trim()
  if (!id) throw new Error('公告编号为空')
  const url = `https://np-cnotice-stock.eastmoney.com/api/content/ann?art_code=${encodeURIComponent(id)}&client_source=web&page_index=1`
  const data = await fetchJson<{ data?: Row }>(url, 'https://data.eastmoney.com/')
  const row = data.data || {}
  const content = textOf(row.notice_content)
  const attachUrl = textOf(row.attach_url) || textOf(row.attach_url_web)
  const absoluteAttach = attachUrl
    ? attachUrl.startsWith('http')
      ? attachUrl
      : `https:${attachUrl.startsWith('/') ? '' : '//'}${attachUrl}`
    : null
  const truncated = content.length > 5000
  let pdf: ReadableDocument | null = null
  if (opts.includeFullPdf && absoluteAttach && looksLikePdf(absoluteAttach, '') && (!content || truncated)) {
    try {
      pdf = await fetchReadableDocument(absoluteAttach, opts.maxChars || 20000)
    } catch {
      pdf = null
    }
  }
  const security = asRows(row.security).map((s) => ({ code: textOf(s.code), name: textOf(s.short_name) }))
  return {
    artCode: id,
    title: textOf(row.notice_title),
    date: dateOnly(row.notice_date),
    noticeContent: content,
    truncated,
    attachUrl: absoluteAttach,
    attachType: textOf(row.attach_type) || null,
    security,
    pdf
  }
}

const TIER_A_DOMAINS = [
  'cninfo.com.cn',
  'sse.com.cn',
  'szse.cn',
  'pbc.gov.cn',
  'stats.gov.cn',
  'csrc.gov.cn',
  'gov.cn'
]
const TIER_B_DOMAINS = [
  'eastmoney.com',
  'cls.cn',
  'stcn.com',
  'cs.com.cn',
  'caixin.com',
  'yicai.com',
  '10jqka.com.cn',
  'wallstreetcn.com',
  'reuters.com',
  'bloomberg.com',
  'cnbc.com',
  'nbd.com.cn',
  '21jingji.com',
  'jiemian.com',
  'thepaper.cn'
]

function hostMatches(host: string, domains: string[]): boolean {
  return domains.some((d) => host === d || host.endsWith(`.${d}`))
}

export function classifySourceTier(url: string): SourceTier {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return 'C'
  }
  const host = parsed.hostname.toLowerCase()
  const path = parsed.pathname.toLowerCase()
  if (hostMatches(host, TIER_A_DOMAINS)) return 'A'
  if (hostMatches(host, ['np-anotice-stock.eastmoney.com', 'np-cnotice-stock.eastmoney.com', 'pdf.dfcfw.com'])) return 'A'
  if (host === 'data.eastmoney.com' && /notice|ann/.test(path)) return 'A'
  if (hostMatches(host, TIER_B_DOMAINS)) return 'B'
  if (host === 'finance.sina.com.cn' || host.endsWith('.finance.sina.com.cn')) return 'B'
  return 'C'
}

function extractDate(input: string): string | undefined {
  const m = input.match(/(20\d{2})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})/)
  if (!m) return undefined
  const month = String(Number(m[2])).padStart(2, '0')
  const day = String(Number(m[3])).padStart(2, '0')
  return `${m[1]}-${month}-${day}`
}

function normalizeUrlKey(raw: string): string {
  try {
    const u = new URL(raw)
    u.hash = ''
    u.hostname = u.hostname.replace(/^www\./i, '').toLowerCase()
    return u.toString().replace(/\/$/, '')
  } catch {
    return raw.trim().toLowerCase()
  }
}

function normalizeTitleKey(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase()
    .slice(0, 120)
}

function makeResult(
  engine: Exclude<SearchEngine, 'auto'>,
  raw: { title: string; url: string; snippet?: string; date?: string; source?: string }
): WebSearchResult | null {
  const title = stripHtml(raw.title)
  const url = decodeEntities(raw.url || '').trim()
  if (!title || !url) return null
  let source = raw.source || ''
  if (!source) {
    try {
      source = new URL(url).hostname.replace(/^www\./, '')
    } catch {
      source = ''
    }
  }
  return {
    title,
    url,
    snippet: stripHtml(raw.snippet || '').slice(0, 500),
    date: raw.date ? raw.date.slice(0, 19) : undefined,
    source,
    engine,
    sourceTier: classifySourceTier(url)
  }
}

async function searchEastmoney(
  query: string,
  limit: number,
  signal?: AbortSignal
): Promise<WebSearchResult[]> {
  const param = {
    uid: '',
    keyword: query,
    type: ['cmsArticleWebOld'],
    client: 'web',
    clientType: 'web',
    clientVersion: 'curr',
    param: {
      cmsArticleWebOld: {
        searchScope: 'default',
        sort: 'time',
        pageIndex: 1,
        pageSize: Math.max(limit * 2, 10),
        preTag: '',
        postTag: ''
      }
    }
  }
  const url = `https://search-api-web.eastmoney.com/search/jsonp?cb=cb&param=${encodeURIComponent(JSON.stringify(param))}`
  const text = await fetchText(url, 'https://so.eastmoney.com/', 8000, signal)
  let payload: { result?: { cmsArticleWebOld?: Row[] } }
  try {
    payload = JSON.parse(text) as { result?: { cmsArticleWebOld?: Row[] } }
  } catch {
    const start = text.indexOf('(')
    const end = text.lastIndexOf(')')
    if (start < 0 || end <= start) return []
    try {
      payload = JSON.parse(text.slice(start + 1, end)) as { result?: { cmsArticleWebOld?: Row[] } }
    } catch {
      return []
    }
  }
  return asRows(payload.result?.cmsArticleWebOld)
    .map((r) =>
      makeResult('eastmoney', {
        title: textOf(r.title),
        url: textOf(r.url),
        snippet: textOf(r.content),
        date: textOf(r.date),
        source: textOf(r.mediaName)
      })
    )
    .filter((x): x is WebSearchResult => !!x)
}

async function searchBing(
  query: string,
  limit: number,
  signal?: AbortSignal
): Promise<WebSearchResult[]> {
  const url = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&count=${Math.max(limit * 2, 10)}&setlang=zh-CN&cc=cn`
  const html = await fetchText(url, 'https://cn.bing.com/', 8000, signal)
  const parts = html.split(/<li[^>]+class="b_algo"/i).slice(1)
  const results: WebSearchResult[] = []
  for (const part of parts) {
    const block = part.split(/<li[^>]+class="b_algo"/i)[0]
    const link = block.match(/<h2[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
    if (!link) continue
    const snippetMatch =
      block.match(/<p[^>]+class="b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i) ||
      block.match(/<div[^>]+class="b_caption"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i)
    const snippet = stripHtml(snippetMatch?.[1] || '')
    const result = makeResult('bing', {
      title: link[2],
      url: link[1],
      snippet,
      date: extractDate(`${snippet} ${stripHtml(block)}`)
    })
    if (result) results.push(result)
    if (results.length >= limit * 2) break
  }
  return results
}

async function searchBaidu(
  query: string,
  limit: number,
  signal?: AbortSignal
): Promise<WebSearchResult[]> {
  const url = `https://www.baidu.com/s?wd=${encodeURIComponent(query)}&rn=${Math.max(limit * 2, 10)}`
  const html = await fetchText(url, 'https://www.baidu.com/', 8000, signal)
  const parts = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1)
  const results: WebSearchResult[] = []
  for (const part of parts) {
    const block = part.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i)[0]
    const link = block.match(/<h3[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
    if (!link) continue
    const snippetMatch =
      block.match(/<span[^>]+class="[^"]*content-right[^"]*"[^>]*>([\s\S]*?)<\/span>/i) ||
      block.match(/<div[^>]+class="[^"]*c-abstract[^"]*"[^>]*>([\s\S]*?)<\/div>/i)
    const snippet = stripHtml(snippetMatch?.[1] || '')
    const result = makeResult('baidu', {
      title: link[2],
      url: link[1],
      snippet,
      date: extractDate(`${snippet} ${stripHtml(block)}`)
    })
    if (result) results.push(result)
    if (results.length >= limit * 2) break
  }
  return results
}

const TIER_RANK: Record<SourceTier, number> = { A: 0, B: 1, C: 2 }
const TIER_SCORE: Record<SourceTier, number> = { A: 18, B: 9, C: 0 }

function queryTokens(query: string): string[] {
  const lower = query.toLowerCase()
  const segments = lower
    .split(/[\s,，、;；|/\\()（）【】\[\]{}<>《》"'“”‘’!?！？:：]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const tokens = new Set<string>()
  for (const segment of segments) {
    const cjkWords = segment.match(/[\u3400-\u9fff]+/g) || []
    const latinWords = segment.match(/[a-z0-9]+/g) || []
    for (const word of cjkWords) {
      if (word.length === 1) tokens.add(word)
      for (let i = 0; i < word.length - 1; i += 1) tokens.add(word.slice(i, i + 2))
      if (word.length > 2) tokens.add(word)
    }
    for (const word of latinWords) {
      if (word.length >= 2) tokens.add(word)
    }
  }
  if (!tokens.size && lower) tokens.add(lower)
  return [...tokens]
}

function relevanceScore(
  result: WebSearchResult,
  tokens: string[],
  query: string,
  newestTimestamp: number
): number {
  const title = result.title.toLowerCase()
  const snippet = (result.snippet || '').toLowerCase()
  let titleHits = 0
  let snippetHits = 0
  for (const token of tokens) {
    if (title.includes(token)) titleHits += 1
    if (snippet.includes(token)) snippetHits += 1
  }
  const denom = tokens.length || 1
  let score = (titleHits / denom) * 70 + (snippetHits / denom) * 25
  const q = query.toLowerCase()
  if (q && title.includes(q)) score += 25
  else if (q && snippet.includes(q)) score += 8
  score += (result.date ? 4 : 0) + TIER_SCORE[result.sourceTier]
  const ts = result.date ? Date.parse(result.date.replace(' ', 'T')) : Number.NaN
  if (Number.isFinite(ts) && newestTimestamp > 0) {
    const days = Math.max(0, (newestTimestamp - ts) / 86400_000)
    score += Math.max(0, 12 - days / 10)
  }
  return score
}

export async function multiSearchWeb(
  query: string,
  opts: {
    limit?: number
    engine?: SearchEngine
    endDate?: string
    strictDate?: boolean
    signal?: AbortSignal
  } = {}
): Promise<WebSearchResult[]> {
  const q = String(query || '').trim()
  if (!q) throw new Error('搜索关键词为空')
  const limit = clamp(Math.floor(Number(opts.limit) || 10), 1, 50)
  const engine = opts.engine || 'auto'
  const endDate = opts.endDate ? opts.endDate.slice(0, 10) : ''
  const strictDate = !!opts.strictDate

  const collected: WebSearchResult[] = []
  if (engine === 'auto') {
    const settled = await Promise.allSettled([
      searchEastmoney(q, limit, opts.signal),
      searchBing(q, limit, opts.signal),
      searchBaidu(q, limit, opts.signal)
    ])
    for (const item of settled) {
      if (item.status === 'fulfilled') collected.push(...item.value)
    }
  } else if (engine === 'eastmoney') {
    collected.push(...(await searchEastmoney(q, limit, opts.signal)))
  } else if (engine === 'bing') {
    collected.push(...(await searchBing(q, limit, opts.signal)))
  } else {
    collected.push(...(await searchBaidu(q, limit, opts.signal)))
  }

  const filtered = collected.filter((r) => {
    if (!endDate) return true
    if (!r.date) return !strictDate
    return r.date.slice(0, 10) <= endDate
  })

  filtered.sort((a, b) => {
    const tier = TIER_RANK[a.sourceTier] - TIER_RANK[b.sourceTier]
    if (tier !== 0) return tier
    return (b.date || '').localeCompare(a.date || '')
  })

  const seenUrl = new Set<string>()
  const seenTitle = new Set<string>()
  const deduped: WebSearchResult[] = []
  for (const item of filtered) {
    const urlKey = normalizeUrlKey(item.url)
    const titleKey = normalizeTitleKey(item.title)
    if (seenUrl.has(urlKey) || (titleKey && seenTitle.has(titleKey))) continue
    seenUrl.add(urlKey)
    if (titleKey) seenTitle.add(titleKey)
    deduped.push(item)
  }

  const tokens = queryTokens(q)
  const newestTimestamp = deduped.reduce((newest, item) => {
    const ts = item.date ? Date.parse(item.date.replace(' ', 'T')) : Number.NaN
    return Number.isFinite(ts) && ts > newest ? ts : newest
  }, 0)
  const scored = deduped.map((item) => ({
    item,
    score: relevanceScore(item, tokens, q, newestTimestamp)
  }))
  scored.sort((a, b) => {
    const diff = b.score - a.score
    if (diff !== 0) return diff
    const byDate = (b.item.date || '').localeCompare(a.item.date || '')
    if (byDate !== 0) return byDate
    return a.item.url.localeCompare(b.item.url)
  })
  return scored.slice(0, limit).map((entry) => entry.item)
}

// ---------------------------------------------------------------------------
// Broad macro / policy wires (财联社电报 + 东方财富全球宏观/7x24 快讯)
// ---------------------------------------------------------------------------

function toIsoTime(v: unknown): string {
  if (v == null || v === '') return ''
  const raw = String(v).trim()
  if (/^\d{10,13}$/.test(raw)) {
    const n = Number(raw)
    if (Number.isFinite(n) && n > 0) {
      const ms = n > 1e12 ? n : n * 1000
      const d = new Date(ms)
      if (Number.isFinite(d.getTime())) return d.toISOString()
    }
  }
  const parsed = Date.parse(raw.replace(' ', 'T'))
  if (Number.isFinite(parsed)) return new Date(parsed).toISOString()
  return raw
}

const SECTOR_WIRE_HINT =
  /行业|板块|产业|赛道|芯片|半导体|光伏|锂电|新能源|储能|风电|医药|汽车|军工|消费|地产|化工|有色|钢铁|煤炭|电力|通信|算力|人工智能|机器人|白酒|券商|银行|保险|农业|养殖|稀土|航天|出口|进口|关税|产能|价格|涨价|降价/

function wireCategory(title: string, content: string, subjects: string[]): 'overall' | 'sector' {
  if (subjects.length || SECTOR_WIRE_HINT.test(`${title} ${content}`)) return 'sector'
  return 'overall'
}

function subjectNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((s) => {
      if (s && typeof s === 'object') return textOf((s as Row).subject_name) || textOf((s as Row).name)
      return textOf(s)
    })
    .filter(Boolean)
}

async function fetchCailianWires(limit: number, signal?: AbortSignal): Promise<MacroWireItem[]> {
  const url = `https://www.cls.cn/nodeapi/updateTelegraphList?app=CailianpressWeb&os=web&sv=8.4.6&rn=${limit}`
  const data = await fetchJson<{ data?: { roll_data?: unknown } }>(url, 'https://www.cls.cn/', 8000, signal)
  const rows = asRows(data.data?.roll_data)
  const out: MacroWireItem[] = []
  rows.forEach((r, i) => {
    const title = textOf(r.title) || textOf(r.brief) || textOf(r.content)
    if (!title) return
    const summary = textOf(r.brief) || textOf(r.content)
    const content = textOf(r.content) || summary
    const subjects = subjectNames(r.subjects)
    out.push({
      id: textOf(r.id) || `cls-${i}`,
      title,
      summary,
      content,
      sourceName: '财联社电报',
      sourceUrl: textOf(r.shareurl) || textOf(r.share_url) || 'https://www.cls.cn/telegraph',
      publishedAt: toIsoTime(r.ctime ?? r.time ?? r.created_at),
      category: wireCategory(title, content, subjects),
      level: textOf(r.level) || undefined,
      subjects: subjects.length ? subjects : undefined
    })
  })
  return out.slice(0, limit)
}

async function fetchEastmoneyWires(limit: number, signal?: AbortSignal): Promise<MacroWireItem[]> {
  const urls = [
    `https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_news_col&column=350&orderColumn=ordertime&pageSize=${limit}&pageIndex=1`,
    `https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_news&column=102&orderColumn=ordertime&pageSize=${limit}&pageIndex=1`
  ]
  const settled = await Promise.allSettled(
    urls.map((u) => fetchJson<{ data?: Row }>(u, 'https://finance.eastmoney.com/', 8000, signal))
  )
  const out: MacroWireItem[] = []
  for (const res of settled) {
    if (res.status !== 'fulfilled') continue
    const data = res.value.data || {}
    const rows = asRows(
      data.fastNewsList ?? data.fast_news_list ?? data.list ?? data.news ?? data.roll_data ?? data.lives
    )
    rows.forEach((r, i) => {
      const title = textOf(r.title) || textOf(r.digest) || textOf(r.brief) || textOf(r.content)
      if (!title) return
      const summary = textOf(r.digest) || textOf(r.brief) || textOf(r.content)
      const content = textOf(r.content) || summary
      const subjects = subjectNames(r.subjects)
      out.push({
        id: textOf(r.code) || textOf(r.id) || `em-${i}`,
        title,
        summary,
        content,
        sourceName: '东方财富快讯',
        sourceUrl: textOf(r.url) || textOf(r.shareUrl) || textOf(r.share_url) || 'https://finance.eastmoney.com/',
        publishedAt: toIsoTime(r.showTime ?? r.time ?? r.date ?? r.ctime ?? r.publishTime),
        category: wireCategory(title, content, subjects),
        level: textOf(r.level) || undefined,
        subjects: subjects.length ? subjects : undefined
      })
    })
  }
  return out.slice(0, limit)
}

/**
 * Fetch breaking macro/policy/industry wires from Cailianpress and Eastmoney.
 * Every upstream is isolated with a short timeout and Promise.allSettled, so an
 * offline/rate-limited feed degrades to the other source instead of throwing.
 */
export async function fetchMacroWires(limit = 30, signal?: AbortSignal): Promise<MacroWireItem[]> {
  const size = clamp(Math.floor(Number(limit) || 30), 1, 100)
  const settled = await Promise.allSettled([fetchCailianWires(size, signal), fetchEastmoneyWires(size, signal)])
  const merged: MacroWireItem[] = []
  for (const res of settled) {
    if (res.status === 'fulfilled') merged.push(...res.value)
  }
  const seen = new Set<string>()
  const deduped = merged.filter((item) => {
    const key = normalizeTitleKey(item.title)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
  deduped.sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''))
  return deduped.slice(0, size)
}

// ---------------------------------------------------------------------------
// Proactive A-share screener (Eastmoney live board + deterministic local fallback)
// ---------------------------------------------------------------------------

function marketCodeOf(f13: unknown, digits: string): string {
  const market = Number(f13)
  const prefix = market === 1 ? 'sh' : market === 0 ? 'sz' : market === 2 ? 'bj' : 'sh'
  return normalizeCode(`${prefix}${digits}`)
}

function withinRange(value: number | null, min?: number, max?: number): boolean {
  if (min == null && max == null) return true
  if (value == null || !Number.isFinite(value)) return false
  if (min != null && value < min) return false
  if (max != null && value > max) return false
  return true
}

function filterScreenCandidates(
  items: StockScreenCandidate[],
  opts: ScreenMarketStocksOptions,
  local: boolean
): StockScreenCandidate[] {
  const keyword = String(opts.keyword || '').trim().toLowerCase()
  const industry = String(opts.industry || '').trim().toLowerCase()
  return items.filter((c) => {
    if (opts.excludeSt !== false && /ST|退/i.test(c.name)) return false
    if (industry && !String(c.industry || '').toLowerCase().includes(industry)) return false
    if (
      keyword &&
      !(
        c.code.toLowerCase().includes(keyword) ||
        c.name.toLowerCase().includes(keyword) ||
        String(c.industry || '').toLowerCase().includes(keyword)
      )
    ) {
      return false
    }
    if (!local) {
      if (!withinRange(c.peTtm, opts.minPe, opts.maxPe)) return false
      if (opts.maxPb != null && (c.pb == null || c.pb > opts.maxPb)) return false
      if (!withinRange(c.mktCapYi, opts.minMktcapYi, opts.maxMktcapYi)) return false
    }
    return true
  })
}

function sortScreenCandidates(
  items: StockScreenCandidate[],
  sortBy: StockScreenSort
): StockScreenCandidate[] {
  const copy = [...items]
  const byNumber = (pick: (c: StockScreenCandidate) => number | null, dir: 1 | -1): void => {
    copy.sort((a, b) => {
      const av = pick(a)
      const bv = pick(b)
      if (av == null && bv == null) return a.code.localeCompare(b.code)
      if (av == null) return 1
      if (bv == null) return -1
      const diff = (av - bv) * dir
      return diff !== 0 ? diff : a.code.localeCompare(b.code)
    })
  }
  switch (sortBy) {
    case 'turnover':
      byNumber((c) => c.turnoverPct, -1)
      break
    case 'mainInflow':
      byNumber((c) => c.mainNetInflow, -1)
      break
    case 'pe_asc':
      byNumber((c) => c.peTtm, 1)
      break
    case 'mktcap_desc':
      byNumber((c) => c.mktCapYi, -1)
      break
    case 'changePct':
    default:
      byNumber((c) => c.changePct, -1)
      break
  }
  return copy
}

interface LocalScreenRow {
  code: string
  name: string
  industry: string | null
  price?: number | null
  prevClose?: number | null
}

function localScreenCandidates(opts: ScreenMarketStocksOptions): StockScreenCandidate[] {
  if (!opts.store) return []
  const asOf = opts.asOf && /^\d{4}-\d{2}-\d{2}$/.test(opts.asOf) ? opts.asOf : ''
  const params: unknown[] = []
  let columns = 's.code AS code, s.name AS name, s.industry AS industry'
  if (asOf) {
    const cutoff = Date.parse(`${asOf}T23:59:59+08:00`)
    columns += `,
      (SELECT close FROM klines k WHERE k.code = s.code AND k.period = 'day' AND k.ts <= ? ORDER BY k.ts DESC LIMIT 1) AS price,
      (SELECT close FROM klines k WHERE k.code = s.code AND k.period = 'day' AND k.ts <= ? ORDER BY k.ts DESC LIMIT 1 OFFSET 1) AS prevClose`
    params.push(cutoff, cutoff)
  }
  let where = ' WHERE 1=1'
  if (opts.industry) {
    where += ' AND (s.industry LIKE ? OR s.name LIKE ?)'
    const like = `%${String(opts.industry).trim()}%`
    params.push(like, like)
  }
  if (opts.keyword) {
    where += ' AND (s.code LIKE ? OR s.name LIKE ? OR s.industry LIKE ?)'
    const like = `%${String(opts.keyword).trim()}%`
    params.push(like, like, like)
  }
  if (opts.excludeSt !== false) {
    where += " AND s.name NOT LIKE '%ST%' AND s.name NOT LIKE '%退%'"
  }
  const sql = `SELECT ${columns} FROM stock_meta s${where} ORDER BY s.code LIMIT 6000`
  const rows = opts.store.db.prepare(sql).all(...params) as LocalScreenRow[]
  return rows.map((r) => {
    const price = num(r.price)
    const prevClose = num(r.prevClose)
    return {
      code: r.code,
      name: r.name,
      industry: r.industry ?? null,
      price: price == null ? null : round(price, 3),
      changePct: price != null && prevClose ? round((price / prevClose - 1) * 100, 2) : null,
      peTtm: null,
      pb: null,
      mktCapYi: null,
      turnoverPct: null,
      mainNetInflow: null
    }
  })
}

/**
 * Screen the 5000+ A-share market. Live path hits the Eastmoney clist board;
 * offline (or when a store is supplied and the network is unavailable) it
 * deterministically falls back to the local stock_meta snapshot.
 */
export async function screenMarketStocks(
  opts: ScreenMarketStocksOptions = {}
): Promise<StockScreenResult> {
  const limit = clamp(Math.floor(Number(opts.limit) || 20), 1, 100)
  const effectiveAsOf = opts.asOf && /^\d{4}-\d{2}-\d{2}$/.test(opts.asOf) ? opts.asOf : ''
  const localOnly = !!opts.localOnly || !!effectiveAsOf
  const sortBy = opts.sortBy || 'changePct'

  if (localOnly) {
    const items = sortScreenCandidates(
      filterScreenCandidates(localScreenCandidates({ ...opts, asOf: effectiveAsOf }), opts, true),
      sortBy
    ).slice(0, limit)
    return {
      items,
      count: items.length,
      source: effectiveAsOf ? 'local-stock_meta+klines(asOf)' : 'local-stock_meta(offline-fallback)',
      note: effectiveAsOf
        ? `历史回放截止 ${effectiveAsOf}：仅使用本地 stock_meta 与已存日 K 快照，PE/PB/市值/资金流字段不可用，避免未来数据泄漏。`
        : '本地离线模式：仅基于 stock_meta，估值/资金流字段不可用。'
    }
  }

  const fields = 'f12,f13,f14,f2,f3,f8,f9,f23,f20,f21,f62,f100'
  const fs = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048'
  const url = `https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=6000&po=1&np=1&fltt=2&invt=2&fid=f3&fs=${fs}&fields=${fields}`
  try {
    const j = await fetchJson<{ data?: { diff?: unknown } }>(url, 'https://quote.eastmoney.com/', 8000)
    const rows = asRows(j.data?.diff)
    if (!rows.length) throw new Error('东方财富 A 股列表返回空数据')
    const candidates: StockScreenCandidate[] = rows
      .map((r) => {
        const code = marketCodeOf(r.f13, textOf(r.f12))
        const price = num(r.f2)
        const changePct = num(r.f3)
        const turnoverPct = num(r.f8)
        const peTtm = num(r.f9)
        const pb = num(r.f23)
        const marketCap = num(r.f20)
        const mainFlow = num(r.f62)
        return {
          code,
          name: textOf(r.f14),
          industry: textOf(r.f100) || null,
          price: price == null ? null : round(price, 3),
          changePct: changePct == null ? null : round(changePct, 2),
          peTtm: peTtm == null ? null : round(peTtm, 2),
          pb: pb == null ? null : round(pb, 2),
          mktCapYi: marketCap == null ? null : round(marketCap / 1e8, 2),
          turnoverPct: turnoverPct == null ? null : round(turnoverPct, 2),
          mainNetInflow: mainFlow == null ? null : round(mainFlow / 1e8, 2)
        }
      })
      .filter((c) => !!c.code)
    const items = sortScreenCandidates(filterScreenCandidates(candidates, opts, false), sortBy).slice(0, limit)
    return {
      items,
      count: items.length,
      source: 'eastmoney-live',
      note: '实时 A 股全市场快照；mainNetInflow 单位为亿元，mktCapYi 单位为亿元。'
    }
  } catch (err) {
    if (!opts.store) {
      return {
        items: [],
        count: 0,
        source: 'eastmoney-live',
        note: `实时接口不可用且无本地库：${errorMessage(err)}`
      }
    }
    const items = sortScreenCandidates(
      filterScreenCandidates(localScreenCandidates({ ...opts, asOf: '' }), opts, true),
      sortBy
    ).slice(0, limit)
    return {
      items,
      count: items.length,
      source: 'local-stock_meta(offline-fallback)',
      note: `实时接口不可用，已降级为本地 stock_meta：${errorMessage(err)}`
    }
  }
}
