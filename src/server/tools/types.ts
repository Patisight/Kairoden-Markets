import { Store } from '../db'
import { MarketService, Quote } from '../market'
import { TradingService } from '../trading'
import { PerformanceService } from '../performance'
import { BrainService } from '../brain'
import type { SessionMemoryMode } from '../memoryContext'
import { EvolutionService } from '../evolution'
import { MentorService } from '../mentor'
import type { MemoryConsolidationService } from '../memoryConsolidation'
import type { AgendaService } from '../agenda'
import { CognitiveRepository } from '../cognitiveRepo'
import type {
  AnnouncementDetail,
  AnnouncementListItem,
  FinancialRedFlags,
  RevenueBreakdown,
  ValuationAndPeers,
  WebSearchResult
} from '../researchData'

export interface ToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export class ApprovalRequired extends Error {
  kind: string
  title: string
  detail: string
  toolName: string
  args: Record<string, unknown>

  constructor(kind: string, title: string, detail: string, toolName: string, args: Record<string, unknown>) {
    super(`需要审批：${title}`)
    this.kind = kind
    this.title = title
    this.detail = detail
    this.toolName = toolName
    this.args = args
  }
}

import { round, safeRelativePath } from '../util'

export interface ResearchDataPort {
  listAnnouncements(
    rawCode: string,
    opts?: { limit?: number; endDate?: string; category?: string }
  ): Promise<AnnouncementListItem[]>
  getAnnouncementDetail(
    artCode: string,
    opts?: { includeFullPdf?: boolean; maxChars?: number }
  ): Promise<AnnouncementDetail>
  getRevenueBreakdown(rawCode: string): Promise<RevenueBreakdown>
  getStepZeroRedFlags(rawCode: string): Promise<FinancialRedFlags>
  getValuationAndPeers(rawCode: string): Promise<ValuationAndPeers>
  searchWeb(
    query: string,
    opts?: { limit?: number; engine?: 'auto' | 'bing' | 'baidu' | 'eastmoney'; endDate?: string; strictDate?: boolean }
  ): Promise<WebSearchResult[]>
}

export interface SubagentTaskInput {
  role: string
  task: string
  extra?: string
}

export interface SubagentTaskResult {
  role: string
  task: string
  ok: boolean
  output: string
  error?: string
  durationMs: number
}

export interface ToolContext {
  store: Store
  market: MarketService
  trading: TradingService
  performance: PerformanceService
  brain: BrainService
  userId: number
  sessionId: string
  accountId?: number
  readOnly?: boolean
  approvalBypass?: boolean
  /** Mode of the current session; 'aide' enforces a strict sandbox protecting autonomous state. */
  sessionMode?: SessionModeLike
  /** Historical replay cutoff (YYYY-MM-DD). Market & news lookups must not see later data. */
  asOf?: string
  /** Optional cancellation signal propagated from the owning agent/heartbeat run. */
  signal?: AbortSignal
  cognitive?: CognitiveRepository
  evolution?: EvolutionService
  mentor?: MentorService
  memoryConsolidation?: MemoryConsolidationService
  agenda?: AgendaService
  researchData?: ResearchDataPort
  subagent?: (role: string, task: string, extra?: string) => Promise<string>
  subagentsParallel?: (tasks: SubagentTaskInput[]) => Promise<SubagentTaskResult[]>
}

export type SessionModeLike = SessionMemoryMode

export interface ToolResult {
  text: string
  data?: unknown
  success?: boolean
}

export type ToolHandler = (ctx: ToolContext, args: Record<string, unknown>) => Promise<ToolResult> | ToolResult

export interface ToolDef extends ToolSpec {
  handler: ToolHandler
  write?: boolean
}

export function str(v: unknown, name: string, max = 4000): string {
  const s = String(v ?? '').trim()
  if (!s) throw new Error(`参数 ${name} 不能为空`)
  if (s.length > max) throw new Error(`参数 ${name} 过长`)
  return s
}

export function optStr(v: unknown, max = 20000): string {
  return v == null ? '' : String(v).slice(0, max)
}

export function numArg(v: unknown, name: string): number {
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(`参数 ${name} 必须是数字`)
  return n
}

export interface ReadSlice {
  text: string
  totalChars: number
  offset: number
  limit: number | null
  hasMore: boolean
  nextOffset: number | null
}

/**
 * Slice long text for chunked reading. When neither `offset` nor `limit` is
 * supplied the legacy truncation behaviour is preserved so existing callers see
 * the same content they always did. When either is supplied the requested
 * window is returned together with explicit pagination metadata.
 */
export function sliceText(
  full: string,
  args: Record<string, unknown>,
  opts: { legacyCap?: number; maxLimit?: number; ellipsis?: string } = {}
): ReadSlice {
  const totalChars = full.length
  const wantsSlice = args.offset != null || args.limit != null
  if (!wantsSlice) {
    if (opts.legacyCap != null && totalChars > opts.legacyCap) {
      return {
        text: full.slice(0, opts.legacyCap) + (opts.ellipsis ?? ''),
        totalChars,
        offset: 0,
        limit: opts.legacyCap,
        hasMore: true,
        nextOffset: opts.legacyCap
      }
    }
    return { text: full, totalChars, offset: 0, limit: null, hasMore: false, nextOffset: null }
  }
  const rawOffset = Number(args.offset ?? 0)
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0
  const rawLimit = Number(args.limit)
  const maxLimit = opts.maxLimit ?? 50000
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0 ? Math.max(1, Math.min(maxLimit, Math.floor(rawLimit))) : maxLimit
  const start = Math.min(offset, totalChars)
  const end = Math.min(totalChars, start + limit)
  const hasMore = end < totalChars
  return {
    text: full.slice(start, end),
    totalChars,
    offset: start,
    limit,
    hasMore,
    nextOffset: hasMore ? end : null
  }
}

export function paginationMeta(slice: ReadSlice): {
  totalChars: number
  offset: number
  limit: number | null
  hasMore: boolean
  nextOffset: number | null
} {
  return {
    totalChars: slice.totalChars,
    offset: slice.offset,
    limit: slice.limit,
    hasMore: slice.hasMore,
    nextOffset: slice.nextOffset
  }
}

/**
 * Returns true when any supplied timestamp/date is later than the replay cutoff
 * day (`asOf`). Both date-only and ISO timestamp fields are supported so that
 * evaluation/watchlist queries never leak records created after the cutoff.
 */
export function isAfterAsOf(asOf: string | undefined, ...values: (string | number | null | undefined)[]): boolean {
  if (!asOf || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return false
  const cutoff = Date.parse(`${asOf}T23:59:59.999+08:00`)
  for (const value of values) {
    if (value == null || value === '') continue
    const s = String(value)
    if (s.slice(0, 10) > asOf) return true
    const t = Date.parse(s)
    if (Number.isFinite(t) && Number.isFinite(cutoff) && t > cutoff) return true
  }
  return false
}

export function isValidYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value
}

export function beijingNow(base = new Date()): { date: string; hour: number; minute: number } {
  const shifted = new Date(base.getTime() + 8 * 3600_000)
  return {
    date: shifted.toISOString().slice(0, 10),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes()
  }
}

export function firstSimAccount(ctx: ToolContext): number {
  const row = ctx.store.db
    .prepare("SELECT id FROM accounts WHERE user_id = ? AND type = 'simulated' ORDER BY id LIMIT 1")
    .get(ctx.userId) as { id: number } | undefined
  if (!row) throw new Error('没有可用的模拟账户')
  return row.id
}

export function cognitiveOf(ctx: ToolContext): CognitiveRepository {
  return ctx.cognitive || new CognitiveRepository(ctx.store)
}

export function evolutionOf(ctx: ToolContext): EvolutionService {
  return ctx.evolution || new EvolutionService({ store: ctx.store, performance: ctx.performance, trading: ctx.trading })
}

export function mentorOf(ctx: ToolContext): MentorService {
  return ctx.mentor || new MentorService(ctx.store, ctx.brain)
}

const SOVEREIGN_PATH_PREFIXES = [
  'identity/',
  'system/',
  'theses/',
  'journal/',
  'root/',
  'insights/research/',
  'knowledge/',
  'facts/',
  'world/',
  'frameworks/',
  'skills/'
]

/**
 * In 'aide' mode ("投研幕僚 / 协查模式"), AI provides full analytical service to
 * help the user without polluting its sovereign autonomous portfolio, watchlist,
 * core principles, or theses ledger.
 */
export function enforceSovereignGuard(ctx: ToolContext, action: string, targetPath?: string): void {
  if (ctx.sessionMode !== 'aide') return
  if (targetPath) {
    let clean = ''
    try {
      clean = safeRelativePath(targetPath).toLowerCase()
    } catch {
      clean = targetPath.replace(/\\/g, '/').replace(/^(\.\/+|\/+)/, '').toLowerCase()
    }
    if (clean === 'insights/aide' || clean.startsWith('insights/aide/')) return
    const blocked =
      clean === 'log.md' ||
      clean === 'root' ||
      SOVEREIGN_PATH_PREFIXES.some((p) => clean === p.slice(0, -1) || clean.startsWith(p))
    if (!blocked) {
      throw new Error(
        `当前处于「投研幕僚/协查沙盒模式」，禁止修改自主投资核心区 ${targetPath}（仅允许写入 insights/aide/ 目录）。`
      )
    }
    throw new Error(
      `当前处于「投研幕僚/协查沙盒模式」，禁止修改自主投资核心区 ${targetPath}。可改存到 insights/aide/ 下或直接在对话中交付报告。`
    )
  }
  throw new Error(
    `当前处于「投研幕僚/协查沙盒模式」，禁止执行「${action}」以免干扰自主投资主线。若需变更自主仓位或台账，请在「自主投资人」模式操作。`
  )
}

export function compactQuotes(qs: Quote[]): Record<string, unknown>[] {
  return qs.map((q) => ({
    code: q.code,
    name: q.name,
    price: q.price,
    changePct: round(q.changePct, 2),
    high: q.high,
    low: q.low,
    prevClose: q.prevClose,
    volume: q.volume,
    amount: q.amount,
    time: q.time,
    source: q.source,
    stale: q.stale
  }))
}

export function fmtAccount(a: ReturnType<TradingService['accounts']>[number]): Record<string, unknown> {
  return {
    id: a.id,
    name: a.name,
    type: a.type,
    readonly: a.readonly,
    initialCapital: a.initialCapital,
    cash: a.cash,
    marketValue: a.marketValue,
    totalAssets: a.totalAssets,
    totalPnl: a.totalPnl,
    totalPnlPct: a.totalPnlPct,
    todayPnl: a.todayPnl,
    todayPnlPct: a.todayPnlPct,
    positionCount: a.positionCount,
    positions: a.positions.map((p) => ({
      code: p.code,
      name: p.name,
      quantity: p.quantity,
      available: p.available_qty,
      avgCost: p.avg_cost,
      price: p.price,
      marketValue: p.market_value,
      unrealizedPnl: p.unrealized_pnl,
      unrealizedPnlPct: p.unrealized_pnl_pct,
      weight: p.weight
    }))
  }
}
