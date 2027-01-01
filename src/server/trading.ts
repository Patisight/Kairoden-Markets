import { Store } from './db'
import { INDEX_CODES, MarketService, Quote, marketStatus, normalizeCode } from './market'
import { bjDate, money, nowIso, round, today } from './util'

export interface FeeConfig {
  commissionRate: number
  minCommission: number
  stampTaxRate: number
  transferFeeRate: number
  lotSize: number
  /** Simulated market impact/slippage in basis points (buy pays up, sell receives less). */
  slippageBps: number
}

export const DEFAULT_FEES: FeeConfig = {
  commissionRate: 0.00025,
  minCommission: 5,
  stampTaxRate: 0.0005,
  transferFeeRate: 0.00001,
  lotSize: 100,
  slippageBps: 2
}

/** Instruments quoted to 3 decimal places in A-shares (ETFs, funds, convertible bonds). */
export function isThreeDecimalPrice(code: string): boolean {
  return /^(sh50|sh51|sh52|sh56|sh58|sz15|sz16|sz18|sh110|sh111|sh113|sh118|sz123|sz127|sz128)/i.test(
    normalizeCode(code)
  )
}

/** Round execution/display prices by instrument tick size (3dp for ETFs/funds/CBs, 2dp for stocks). */
export function priceRound(v: number, code: string): number {
  return round(v, isThreeDecimalPrice(code) ? 3 : 2)
}

/** ETFs / LOFs / index funds are exempt from the transfer fee in A-share simulation. */
export function isEtfOrFund(code: string): boolean {
  return /^(sh50|sh51|sh52|sh56|sh58|sz15|sz16|sz18)/i.test(normalizeCode(code))
}

/** Convertible bonds are exempt from stamp tax. */
export function isConvertibleBond(code: string): boolean {
  return /^(sh110|sh111|sh113|sh118|sz123|sz127|sz128)/i.test(normalizeCode(code))
}

/** T+0 instruments whose shares are sellable immediately on the day of purchase. */
export function isT0Instrument(code: string): boolean {
  const norm = normalizeCode(code)
  return isConvertibleBond(norm) || /^(sh511|sh513|sh518|sz159920|sz159934|sz159941)/i.test(norm)
}

/**
 * Single source of truth for simulated trading costs. ETFs skip the transfer fee;
 * convertible bonds and ETFs skip stamp tax (which is only charged on stock sells).
 */
export function calculateTradeFees(
  code: string,
  direction: 'buy' | 'sell',
  amount: number,
  fees: FeeConfig
): { commission: number; stampTax: number; transferFee: number; totalFees: number } {
  const commission = amount > 0 ? money(Math.max(fees.minCommission, amount * fees.commissionRate)) : 0
  const etf = isEtfOrFund(code)
  const cb = isConvertibleBond(code)
  const transferFee = etf ? 0 : money(amount * fees.transferFeeRate)
  const stampTax = direction === 'sell' && !etf && !cb ? money(amount * fees.stampTaxRate) : 0
  const totalFees = money(commission + stampTax + transferFee)
  return { commission, stampTax, transferFee, totalFees }
}

export interface OrderInput {
  code: string
  name?: string
  direction: 'buy' | 'sell'
  orderType: 'market' | 'limit'
  quantity: number
  price?: number
  reason: string
  falsification: string
  positionPlan: string
  strategy?: string
  allowPending?: boolean
}

export interface PositionRow {
  id: number
  account_id: number
  user_id: number
  code: string
  name: string | null
  quantity: number
  available_qty: number
  avg_cost: number
  market_value: number
  unrealized_pnl: number
  unrealized_pnl_pct: number
  price?: number
  prev_close?: number
  today_pnl?: number
  today_pnl_pct?: number
  weight?: number
}

export interface AccountSummary {
  id: number
  name: string
  type: string
  readonly: number
  initialCapital: number
  cash: number
  frozenCapital: number
  marketValue: number
  totalAssets: number
  totalPnl: number
  totalPnlPct: number
  todayPnl: number
  todayPnlPct: number
  positionCount: number
  realizedPnl: number
  positions: PositionRow[]
  updatedAt: string
  note?: string
  quoteStale?: boolean
  quoteTime?: string
}

interface TradeRow {
  id: number
  code: string
  name: string | null
  direction: string
  quantity: number
  price: number
  amount: number
  commission: number
  stamp_tax: number
  transfer_fee: number
  net_amount: number
  cash_delta: number
  pnl: number
  pnl_pct: number
  cost_basis: number
  traded_at: string
  trade_date: string
}

interface LotState {
  qty: number
  costBasis: number
}

/** Cash is derived from the immutable ledger: initial capital + signed trade cash flows + external cash flows. */
export function cashOf(store: Store, accountId: number): number {
  const account = store.db
    .prepare('SELECT initial_capital, type, manual_cash FROM accounts WHERE id = ?')
    .get(accountId) as
    | { initial_capital: number; type: string; manual_cash: number | null }
    | undefined
  if (!account) return 0
  const row = store.db
    .prepare('SELECT COUNT(*) c, COALESCE(SUM(cash_delta),0) v FROM trades WHERE account_id = ?')
    .get(accountId) as { c: number; v: number }
  const flow = store.db
    .prepare(
      "SELECT COALESCE(SUM(CASE WHEN kind = 'withdraw' THEN -ABS(amount) WHEN kind = 'deposit' THEN ABS(amount) ELSE amount END), 0) v FROM cash_flows WHERE account_id = ?"
    )
    .get(accountId) as { v: number }
  if (account.type === 'real_record') {
    if (account.manual_cash != null) return money(Number(account.manual_cash))
    // A real ledger without an explicit cash balance is inferred from its trades.
    // Preserve the legacy zero-cash behaviour when there is no ledger at all.
    if (Number(row.c) === 0) return 0
    return money(Math.max(0, Number(account.initial_capital || 0) + Number(row.v) + Number(flow.v)))
  }
  return money(Number(account.initial_capital) + Number(row.v) + Number(flow.v))
}

const BEIJING_OFFSET_MS = 8 * 3600_000

function two(n: number): string {
  return String(n).padStart(2, '0')
}

/** Normalise the many date shapes brokers export into a Beijing calendar date + ISO timestamp. */
export function parseRealTradeDate(raw?: string | number | null): { tradedAt: string; tradeDate: string } {
  const input = raw == null ? '' : String(raw).trim()
  if (!input) return { tradedAt: nowIso(), tradeDate: today() }
  const assertValidYmd = (y: number, m: number, d: number, label: string): string => {
    if (m < 1 || m > 12 || d < 1 || d > 31) throw new Error(`交易日期不存在：${label}`)
    const probe = new Date(Date.UTC(y, m - 1, d))
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
      throw new Error(`交易日期不存在：${label}`)
    }
    return `${y}-${two(m)}-${two(d)}`
  }
  const compact = input.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (compact) {
    const tradeDate = assertValidYmd(Number(compact[1]), Number(compact[2]), Number(compact[3]), input)
    return { tradedAt: `${tradeDate}T00:00:00+08:00`, tradeDate }
  }
  const dateOnly = input.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/)
  if (dateOnly) {
    const tradeDate = assertValidYmd(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]), input)
    return { tradedAt: `${tradeDate}T00:00:00+08:00`, tradeDate }
  }
  const isoPrefix = input.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[ T]/)
  if (isoPrefix) {
    assertValidYmd(Number(isoPrefix[1]), Number(isoPrefix[2]), Number(isoPrefix[3]), input)
  }
  const parsed = Date.parse(input.includes(' ') ? input.replace(' ', 'T') : input)
  if (Number.isFinite(parsed)) {
    const tradeDate = bjDate(parsed)
    const bjIso = new Date(parsed + BEIJING_OFFSET_MS).toISOString().replace('Z', '+08:00')
    return { tradedAt: bjIso, tradeDate }
  }
  throw new Error(`无法识别的交易日期：${input}`)
}

function looseNumber(v: unknown): number | null {
  if (v == null) return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).replace(/[,\s￥¥$%]/g, '').trim()
  if (!s) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function normalizeDirection(raw: unknown): 'buy' | 'sell' | null {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]/g, '')
  if (!s) return null
  // Explicitly reject cancelled, rejected, pending or unfilled broker rows before checking direction.
  if (/撤单|撤销|废单|未成|拒单|拒绝|挂单|委托|cancel|reject|pending|unfilled/.test(s)) return null
  if (['买入', '买', '证券买入', '买入成交', '证券买入成交', '担保品买入', 'b', 'buy', 'bought', '买进'].includes(s)) {
    return 'buy'
  }
  if (['卖出', '卖', '证券卖出', '卖出成交', '证券卖出成交', '担保品卖出', 's', 'sell', 'sold'].includes(s)) {
    return 'sell'
  }
  return null
}

export interface ParsedRealTrade {
  code: string
  name?: string
  direction: 'buy' | 'sell'
  quantity: number
  price: number
  tradedAt?: string
  commission?: number
  stampTax?: number
  transferFee?: number
  reason?: string
  strategy?: string
  isDuplicate?: boolean
}

export interface ParseRealTradesResult {
  trades: ParsedRealTrade[]
  skipped: { line: number; reason: string; raw: string }[]
}

const HEADER_ALIASES: Record<string, string[]> = {
  date: ['成交日期', '日期', '发生日期', '时间', '交易日期', 'date', 'tradedat', 'traded_at', '成交时间', '发生时间'],
  code: ['证券代码', '代码', '股票代码', 'code', 'symbol', 'stockcode'],
  name: ['证券名称', '名称', '股票名称', 'name', 'stockname'],
  direction: ['买卖', '方向', '操作', '委托方向', '买卖方向', 'direction', 'side', 'bs'],
  quantity: ['成交数量', '数量', '股数', '成交股数', 'quantity', 'qty', 'shares'],
  price: ['成交均价', '成交价格', '成交价', '均价', '价格', 'price'],
  commission: ['佣金', '手续费', 'commission', 'fee'],
  stampTax: ['印花税', 'stamptax', 'stamp_tax'],
  transferFee: ['过户费', 'transferfee', 'transfer_fee', '其他费用'],
  reason: ['备注', '理由', '说明', '摘要', 'reason', 'remark', 'memo']
}

function normHeader(s: string): string {
  return String(s ?? '')
    .replace(/^\ufeff/, '')
    .trim()
    .toLowerCase()
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\s_\-:：]/g, '')
}

function findColumn(headers: string[], key: string): number {
  const aliases = (HEADER_ALIASES[key] || []).map(normHeader)
  return headers.findIndex((h) => aliases.includes(normHeader(h)))
}

function pickValue(obj: Record<string, unknown>, aliases: string[]): unknown {
  const exact = aliases.find((k) => obj[k] != null)
  if (exact) return obj[exact]
  const wanted = aliases.map(normHeader)
  for (const [k, v] of Object.entries(obj)) {
    if (wanted.includes(normHeader(k)) && v != null) return v
  }
  return undefined
}

function parseDelimitedLine(line: string, delimiter: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"'
          i += 1
        } else {
          quoted = false
        }
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      quoted = true
    } else if (ch === delimiter) {
      out.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur)
  return out.map((s) => s.trim())
}

function buildParsedTrade(values: {
  code: unknown
  name?: unknown
  direction: unknown
  quantity: unknown
  price: unknown
  tradedAt?: unknown
  commission?: unknown
  stampTax?: unknown
  transferFee?: unknown
  reason?: unknown
  strategy?: unknown
}): { trade?: ParsedRealTrade; reason?: string } {
  const code = normalizeCode(String(values.code ?? '').trim())
  if (!code) return { reason: '缺少证券代码' }
  if (!/^[a-z]{2}\d{4,6}$/.test(code)) return { reason: `证券代码无效：${code}` }
  const direction = normalizeDirection(values.direction)
  if (!direction) return { reason: '缺少或无法识别买卖方向（非成交或撤单/废单行）' }
  const rawQty = looseNumber(values.quantity)
  if (rawQty == null || !Number.isFinite(rawQty) || rawQty <= 0) return { reason: '成交数量必须大于 0' }
  if (!Number.isInteger(rawQty)) return { reason: `成交数量必须是整数（不允许小数股数）：${values.quantity}` }
  const quantity = rawQty
  const price = looseNumber(values.price)
  if (price == null || !Number.isFinite(price) || price <= 0) return { reason: '成交价格必须大于 0' }
  let tradedAt: string | undefined
  if (values.tradedAt != null && String(values.tradedAt).trim() !== '') {
    try {
      const parsedDate = parseRealTradeDate(String(values.tradedAt))
      if (parsedDate.tradeDate > today()) {
        return { reason: `成交日期不能晚于今日（${today()}）：${parsedDate.tradeDate}` }
      }
      tradedAt = parsedDate.tradedAt
    } catch (e) {
      return { reason: (e as Error).message }
    }
  }
  const parseFee = (v: unknown, label: string): { value?: number; error?: string } => {
    if (v == null || String(v).trim() === '') return {}
    const n = looseNumber(v)
    if (n == null) return { error: `${label}不是有效数字：${v}` }
    if (n < 0) return { error: `${label}不能为负数：${v}` }
    return { value: money(n) }
  }
  const comm = parseFee(values.commission, '佣金')
  if (comm.error) return { reason: comm.error }
  const stamp = parseFee(values.stampTax, '印花税')
  if (stamp.error) return { reason: stamp.error }
  const trans = parseFee(values.transferFee, '过户费')
  if (trans.error) return { reason: trans.error }
  if (direction === 'buy' && (stamp.value ?? 0) > 0) {
    return { reason: '买入不产生印花税（仅卖出收取）' }
  }
  const trade: ParsedRealTrade = {
    code,
    name: values.name != null && String(values.name).trim() ? String(values.name).trim() : undefined,
    direction,
    quantity,
    price,
    tradedAt,
    commission: comm.value,
    stampTax: stamp.value,
    transferFee: trans.value,
    reason: values.reason != null && String(values.reason).trim() ? String(values.reason).trim() : undefined,
    strategy: values.strategy != null && String(values.strategy).trim() ? String(values.strategy).trim() : undefined
  }
  return { trade }
}

export class TradingService {
  store: Store
  market: MarketService

  constructor(store: Store, market: MarketService) {
    this.store = store
    this.market = market
  }

  fees(): FeeConfig {
    return { ...DEFAULT_FEES, ...this.store.getSetting<Partial<FeeConfig>>('trading.fees', {}) }
  }

  getAccount(userId: number, accountId: number): Record<string, unknown> | null {
    return (
      (this.store.db.prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?').get(accountId, userId) as
        | Record<string, unknown>
        | undefined) || null
    )
  }

  accounts(userId: number): AccountSummary[] {
    const rows = this.store.db
      .prepare('SELECT * FROM accounts WHERE user_id = ? ORDER BY type DESC, id ASC')
      .all(userId) as Record<string, unknown>[]
    return rows.map((r) => this.summary(userId, Number(r.id)))
  }

  summary(userId: number, accountId: number): AccountSummary {
    const a = this.getAccount(userId, accountId)
    if (!a) throw new Error('账户不存在')
    const positions = this.positions(userId, accountId)
    const quotes = this.cachedQuotes(positions.map((p) => p.code))
    const { marketValue, withQuotes } = this.applyQuoteValues(accountId, positions, quotes)
    const cash = cashOf(this.store, accountId)
    const total = money(cash + marketValue)
    const base = this.previousCapitalBase(accountId, Number(a.initial_capital))
    const last = this.store.db
      .prepare('SELECT date, total_capital FROM account_snapshots WHERE account_id = ? ORDER BY date DESC LIMIT 1')
      .get(accountId) as { date: string; total_capital: number } | undefined
    const todayPositionsPnl = positions.reduce((s, p) => s + (p.today_pnl || 0), 0)
    const todayRealized = this.todayRealizedPnl(accountId)
    const snapshotTodayPnl = last?.date === today() ? total - base : null
    // Prefer quote-derived daily P&L; fall back to snapshot difference only when
    // there is neither a quote nor a realized trade to measure.
    const todayPnl = money(
      withQuotes > 0 || todayRealized !== 0
        ? todayPositionsPnl + todayRealized
        : snapshotTodayPnl ?? todayPositionsPnl + todayRealized
    )
    const initial = Number(a.initial_capital)
    const isReal = String(a.type) === 'real_record'
    const netFlows = isReal ? this.netCashFlows(accountId) : 0
    let totalPnl = 0
    let totalPnlPct = 0
    if (isReal && initial === 0) {
      // A real holdings snapshot may not know the starting capital. In that case
      // profit is the sum of unrealised and realised P&L, measured against cost.
      const unrealized = positions.reduce((s, p) => s + Number(p.unrealized_pnl || 0), 0)
      const realized = this.realizedPnl(accountId)
      const costBasis = positions.reduce((s, p) => s + Number(p.avg_cost || 0) * Number(p.quantity || 0), 0)
      totalPnl = money(unrealized + realized)
      totalPnlPct = costBasis > 0 ? money((totalPnl / costBasis) * 100) : 0
    } else if (isReal) {
      totalPnl = money(total - initial - netFlows)
      totalPnlPct = money((totalPnl / initial) * 100)
    } else {
      totalPnl = money(total - initial)
      totalPnlPct = initial ? money(((total - initial) / initial) * 100) : 0
    }
    return {
      id: Number(a.id),
      name: String(a.name),
      type: String(a.type),
      readonly: Number(a.readonly || 0),
      initialCapital: money(initial),
      cash,
      frozenCapital: money(Number(a.frozen_capital || 0)),
      marketValue: money(marketValue),
      totalAssets: total,
      totalPnl,
      totalPnlPct,
      todayPnl: money(todayPnl),
      todayPnlPct: base ? money((todayPnl / base) * 100) : 0,
      positionCount: positions.length,
      realizedPnl: money(this.realizedPnl(accountId)),
      positions,
      updatedAt: String(a.updated_at || nowIso()),
      note: a.note ? String(a.note) : undefined,
      quoteStale: [...quotes.values()].some((q) => !!q.stale),
      quoteTime: [...quotes.values()]
        .map((q) => String(q.time || ''))
        .filter(Boolean)
        .sort()
        .pop()
    }
  }

  private previousCapitalBase(accountId: number, initialCapital: number): number {
    const firstSnapshot = this.store.db
      .prepare('SELECT total_capital FROM account_snapshots WHERE account_id = ? ORDER BY date ASC LIMIT 1')
      .get(accountId) as { total_capital: number } | undefined
    const prevSnapshot = this.store.db
      .prepare('SELECT total_capital FROM account_snapshots WHERE account_id = ? AND date < ? ORDER BY date DESC LIMIT 1')
      .get(accountId, today()) as { total_capital: number } | undefined
    return prevSnapshot?.total_capital ?? (firstSnapshot?.total_capital ?? initialCapital)
  }

  private lastMarketValue(accountId: number): number {
    const r = this.store.db
      .prepare('SELECT total_capital, cash FROM account_snapshots WHERE account_id = ? ORDER BY date DESC LIMIT 1')
      .get(accountId) as { total_capital: number; cash: number } | undefined
    if (!r) return 0
    return money(r.total_capital - r.cash)
  }

  /** Today's realized P&L measured from yesterday's close, including sell fees. */
  private todayRealizedPnl(accountId: number): number {
    const sells = this.store.db
      .prepare(
        "SELECT code, quantity, net_amount, pnl FROM trades WHERE account_id = ? AND direction = 'sell' AND trade_date = ?"
      )
      .all(accountId, today()) as { code: string; quantity: number; net_amount: number; pnl: number }[]
    if (!sells.length) return 0
    const quotes = this.cachedQuotes(sells.map((s) => s.code))
    let total = 0
    for (const s of sells) {
      const prev = Number(quotes.get(s.code)?.prevClose || 0)
      total += prev > 0 ? Number(s.net_amount) - prev * Number(s.quantity) : Number(s.pnl)
    }
    return money(total)
  }

  /** Quantity and all-in cost of each code bought today (T+1 shares). */
  private todayBuys(accountId: number): Map<string, { qty: number; cost: number }> {
    const rows = this.store.db
      .prepare(
        `SELECT code, SUM(quantity) qty, SUM(amount + commission + transfer_fee) cost
         FROM trades WHERE account_id = ? AND direction = 'buy' AND trade_date = ? GROUP BY code`
      )
      .all(accountId, today()) as { code: string; qty: number; cost: number }[]
    return new Map(rows.map((r) => [r.code, { qty: Number(r.qty || 0), cost: Number(r.cost || 0) }]))
  }

  private cachedQuotes(codes: string[]): Map<string, Quote> {
    const map = new Map<string, Quote>()
    const unique = [...new Set(codes.filter(Boolean))]
    if (!unique.length) return map
    const placeholders = unique.map(() => '?').join(',')
    const rows = this.store.db
      .prepare(`SELECT code, payload FROM quote_cache WHERE code IN (${placeholders})`)
      .all(...unique) as { code: string; payload: string }[]
    for (const row of rows) {
      try {
        const q = JSON.parse(row.payload) as Quote
        if (q && Number(q.price) > 0) map.set(row.code, q)
      } catch {
        /* ignore corrupt cache rows */
      }
    }
    return map
  }

  /** Revalue positions from cached quotes; returns the market total and quote coverage. */
  private applyQuoteValues(
    accountId: number,
    positions: PositionRow[],
    quotes: Map<string, Quote>
  ): { marketValue: number; withQuotes: number } {
    const buys = this.todayBuys(accountId)
    let total = 0
    let withQuotes = 0
    for (const p of positions) {
      const b = buys.get(p.code)
      const buyQty = Math.min(p.quantity, Number(b?.qty || 0))
      const carriedQty = Math.max(0, p.quantity - buyQty)
      // T+0 instruments unlock immediately; T+1 availability is derived on read so a
      // new day does not require a manual ledger replay before yesterday's buys become sellable.
      p.available_qty = isT0Instrument(p.code) ? p.quantity : Math.max(0, p.quantity - buyQty)
      const q = quotes.get(p.code)
      if (q && Number(q.price) > 0) {
        withQuotes += 1
        p.price = priceRound(Number(q.price), p.code)
        p.prev_close = priceRound(Number(q.prevClose || q.price), p.code)
        p.market_value = money(p.price * p.quantity)
        p.unrealized_pnl = money(p.market_value - p.avg_cost * p.quantity)
        p.unrealized_pnl_pct = p.avg_cost ? money((p.unrealized_pnl / (p.avg_cost * p.quantity)) * 100) : 0
        // Shares bought today must be measured from their buy cost, not yesterday's
        // close; otherwise the overnight gap before purchase is counted as profit.
        const buyCost = buyQty > 0 && b && b.qty > 0 ? b.cost / b.qty : p.avg_cost
        p.today_pnl = money((p.price - p.prev_close) * carriedQty + (p.price - buyCost) * buyQty)
        const dayBase = p.prev_close * carriedQty + buyCost * buyQty
        p.today_pnl_pct = dayBase ? money((p.today_pnl / dayBase) * 100) : 0
      } else {
        const impliedDbPrice =
          Number(p.market_value) > 0 && p.quantity > 0 ? Number(p.market_value) / p.quantity : 0
        const fallbackPrice =
          Number(p.price) || lastKnownPrice(this.store, p.code) || impliedDbPrice || p.avg_cost
        p.price = priceRound(fallbackPrice, p.code)
        p.prev_close = priceRound(Number(p.prev_close) || p.price, p.code)
        p.market_value = money(p.price * p.quantity)
        p.unrealized_pnl = money(p.market_value - p.avg_cost * p.quantity)
        p.unrealized_pnl_pct = p.avg_cost ? money((p.unrealized_pnl / (p.avg_cost * p.quantity)) * 100) : 0
        p.today_pnl = 0
        p.today_pnl_pct = 0
      }
      total += p.market_value
    }
    for (const p of positions) p.weight = total ? money((p.market_value / total) * 100) : 0
    return { marketValue: money(total), withQuotes }
  }

  private realizedPnl(accountId: number): number {
    const r = this.store.db
      .prepare("SELECT COALESCE(SUM(pnl),0) v FROM trades WHERE account_id = ? AND direction = 'sell'")
      .get(accountId) as { v: number }
    return Number(r.v) || 0
  }

  private netCashFlows(accountId: number): number {
    const flow = this.store.db
      .prepare(
        "SELECT COALESCE(SUM(CASE WHEN kind = 'withdraw' THEN -ABS(amount) WHEN kind = 'deposit' THEN ABS(amount) ELSE amount END), 0) v FROM cash_flows WHERE account_id = ?"
      )
      .get(accountId) as { v: number }
    return Number(flow.v) || 0
  }

  /**
   * Recompute realised P&L on the trade rows themselves. Imported real trades can
   * arrive out of order or with missing historical buys, so an unmatched sell is
   * handled by treating the available (possibly zero) lot as its cost basis rather
   * than throwing.
   */
  private refreshTradePnl(accountId: number): void {
    const trades = this.store.db
      .prepare('SELECT * FROM trades WHERE account_id = ? ORDER BY traded_at ASC, id ASC')
      .all(accountId) as TradeRow[]
    const lots = new Map<string, LotState>()
    const upd = this.store.db.prepare('UPDATE trades SET pnl = ?, pnl_pct = ?, cost_basis = ? WHERE id = ?')
    for (const t of trades) {
      const qty = Number(t.quantity)
      const lot = lots.get(t.code) || { qty: 0, costBasis: 0 }
      if (t.direction === 'buy') {
        lot.qty += qty
        lot.costBasis += Number(t.amount) + Number(t.commission) + Number(t.transfer_fee)
        lots.set(t.code, lot)
        continue
      }
      const sellQty = Math.max(0, Math.min(qty, lot.qty))
      const perShare = lot.qty > 0 ? lot.costBasis / lot.qty : 0
      const unmatched = Math.max(0, qty - sellQty)
      // A partial history may start with a sell whose older buy was never uploaded.
      // Price the unmatched shares at the sale price so it does not fabricate profit.
      const costOut = perShare * sellQty + unmatched * Number(t.price)
      const pnl = Number(t.net_amount) - costOut
      const pnlPct = costOut > 0 ? (pnl / costOut) * 100 : 0
      upd.run(money(pnl), money(pnlPct), money(costOut), t.id)
      lot.qty -= sellQty
      lot.costBasis = Math.max(0, lot.costBasis - costOut)
      if (lot.qty === 0) lot.costBasis = 0
      lots.set(t.code, lot)
    }
  }

  positions(userId: number, accountId: number): PositionRow[] {
    return this.store.db
      .prepare('SELECT * FROM positions WHERE account_id = ? AND user_id = ? AND quantity > 0 ORDER BY market_value DESC')
      .all(accountId, userId) as PositionRow[]
  }

  priceFor(code: string): number {
    return lastKnownPrice(this.store, code)
  }

  /** Rebuild positions and cash from the immutable trade ledger. */
  recomputeAccount(accountId: number): {
    cash: number
    marketValue: number
    totalAssets: number
    positions: PositionRow[]
    warnings: string[]
  } {
    const account = this.store.db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId) as
      | Record<string, unknown>
      | undefined
    if (!account) throw new Error('账户不存在')
    const trades = this.store.db
      .prepare('SELECT * FROM trades WHERE account_id = ? ORDER BY traded_at ASC, id ASC')
      .all(accountId) as TradeRow[]
    const flow = this.store.db
      .prepare(
        "SELECT COALESCE(SUM(CASE WHEN kind = 'withdraw' THEN -ABS(amount) WHEN kind = 'deposit' THEN ABS(amount) ELSE amount END), 0) v FROM cash_flows WHERE account_id = ?"
      )
      .get(accountId) as { v: number }
    let cash = Number(account.initial_capital) + Number(flow.v)
    const lots = new Map<string, LotState>()
    const names = new Map<string, string>()
    const warnings: string[] = []
    let realized = 0

    for (const t of trades) {
      const qty = Number(t.quantity)
      const code = t.code
      if (t.name) names.set(code, t.name)
      const lot = lots.get(code) || { qty: 0, costBasis: 0 }
      const cashDelta = Number(t.cash_delta)
      cash += Number.isFinite(cashDelta) ? cashDelta : t.direction === 'buy' ? -t.net_amount : t.net_amount
      if (t.direction === 'buy') {
        lot.qty += qty
        lot.costBasis += Number(t.amount) + Number(t.commission) + Number(t.transfer_fee)
      } else {
        if (qty > lot.qty) {
          warnings.push(`${t.traded_at} 卖出 ${code} ${qty} 股超过持仓 ${lot.qty} 股，已按可用数量处理`)
        }
        const sellQty = Math.max(0, Math.min(qty, lot.qty))
        const perShare = lot.qty > 0 ? lot.costBasis / lot.qty : 0
        // If the uploaded history starts with a sell (missing older buys), value the
        // unmatched shares at the sale price instead of treating proceeds as profit.
        const unmatched = Math.max(0, qty - sellQty)
        const costOut = perShare * sellQty + unmatched * Number(t.price)
        realized += Number(t.net_amount) - costOut
        lot.qty -= sellQty
        lot.costBasis = Math.max(0, lot.costBasis - costOut)
        if (lot.qty === 0) lot.costBasis = 0
      }
      lots.set(code, lot)
    }

    const todayStr = today()
    const boughtToday = new Map<string, number>()
    for (const t of trades) {
      if (t.direction === 'buy' && t.trade_date === todayStr) {
        boughtToday.set(t.code, (boughtToday.get(t.code) || 0) + Number(t.quantity))
      }
    }

    const positions: PositionRow[] = []
    this.store.db.prepare('DELETE FROM positions WHERE account_id = ?').run(accountId)
    const insert = this.store.db.prepare(
      'INSERT INTO positions (account_id, user_id, code, name, quantity, available_qty, avg_cost, market_value, unrealized_pnl, unrealized_pnl_pct, updated_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    for (const [code, lot] of lots) {
      if (lot.qty <= 0) continue
      const price = this.priceFor(code) || (lot.qty > 0 ? lot.costBasis / lot.qty : 0)
      const avgCost = round(lot.costBasis / lot.qty, 4)
      const mv = money(price * lot.qty)
      const pnl = money(mv - lot.costBasis)
      const pnlPct = lot.costBasis ? money((pnl / lot.costBasis) * 100) : 0
      const available = isT0Instrument(code) ? lot.qty : Math.max(0, lot.qty - (boughtToday.get(code) || 0))
      insert.run(
        accountId,
        account.user_id,
        code,
        names.get(code) || code,
        lot.qty,
        available,
        avgCost,
        mv,
        pnl,
        pnlPct,
        nowIso(),
        'trades'
      )
      positions.push({
        id: 0,
        account_id: accountId,
        user_id: Number(account.user_id),
        code,
        name: names.get(code) || code,
        quantity: lot.qty,
        available_qty: available,
        avg_cost: avgCost,
        market_value: mv,
        unrealized_pnl: pnl,
        unrealized_pnl_pct: pnlPct
      })
    }

    if (String(account.type) === 'real_record' && account.manual_cash != null) {
      cash = money(Number(account.manual_cash))
    }
    const marketValue = money(positions.reduce((s, p) => s + p.market_value, 0))
    const total = money(cash + marketValue)
    this.store.db
      .prepare('UPDATE accounts SET current_capital = ?, updated_at = ? WHERE id = ?')
      .run(total, nowIso(), accountId)

    return { cash: money(cash), marketValue, totalAssets: total, positions, warnings }
  }

  /** Refresh position market values and account totals without changing the ledger. */
  refreshValuation(accountId: number): void {
    const account = this.store.db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId) as
      | Record<string, unknown>
      | undefined
    if (!account) return
    const positions = this.store.db.prepare('SELECT * FROM positions WHERE account_id = ?').all(accountId) as PositionRow[]
    let mv = 0
    for (const p of positions) {
      const price = this.priceFor(p.code) || p.avg_cost
      const value = money(price * p.quantity)
      const pnl = money(value - p.avg_cost * p.quantity)
      this.store.db
        .prepare(
          'UPDATE positions SET market_value = ?, unrealized_pnl = ?, unrealized_pnl_pct = ?, updated_at = ? WHERE id = ?'
        )
        .run(value, pnl, p.avg_cost ? money((pnl / (p.avg_cost * p.quantity)) * 100) : 0, nowIso(), p.id)
      mv += value
    }
    const cash = cashOf(this.store, accountId)
    this.store.db
      .prepare('UPDATE accounts SET current_capital = ?, updated_at = ? WHERE id = ?')
      .run(money(cash + mv), nowIso(), accountId)
  }

  private priceLimits(code: string, name: string, prevClose: number): { limitDown: number; limitUp: number } | null {
    if (!Number.isFinite(prevClose) || prevClose <= 0) return null
    const norm = normalizeCode(code)
    // Hong Kong equities have no daily price-limit band.
    if (norm.startsWith('hk')) return null
    const meta = this.store.db.prepare('SELECT list_date FROM stock_meta WHERE code = ?').get(norm) as
      | { list_date?: string }
      | undefined
    if (meta?.list_date) {
      const listedAt = Date.parse(meta.list_date)
      if (Number.isFinite(listedAt) && Date.now() - listedAt < 7 * 86400_000) return null
    }
    const upperName = String(name || '').toUpperCase()
    let rate = 0.1
    if (isConvertibleBond(norm)) rate = 0.2
    // ChiNext (300/301) and STAR (688/689) keep 20% daily limits even when ST/*ST.
    else if (/^(sz300|sz301|sh688|sh689|sh588|sz159915|sz159949)/i.test(norm)) rate = 0.2
    else if (/(?:^|[^A-Z])\*?ST(?:[^A-Z]|$)/.test(upperName)) rate = 0.05
    else if (norm.startsWith('bj')) rate = 0.3
    const floor = isThreeDecimalPrice(norm) ? 0.001 : 0.01
    return {
      limitDown: Math.max(floor, priceRound(prevClose * (1 - rate), norm)),
      limitUp: priceRound(prevClose * (1 + rate), norm)
    }
  }

  private exactLotPerShareCost(accountId: number, code: string): number | null {
    const trades = this.store.db
      .prepare('SELECT direction, quantity, amount, commission, transfer_fee FROM trades WHERE account_id = ? AND code = ? ORDER BY traded_at ASC, id ASC')
      .all(accountId, code) as { direction: string; quantity: number; amount: number; commission: number; transfer_fee: number }[]
    let qty = 0
    let costBasis = 0
    for (const t of trades) {
      const q = Number(t.quantity)
      if (t.direction === 'buy') {
        qty += q
        costBasis += Number(t.amount) + Number(t.commission) + Number(t.transfer_fee)
      } else {
        const sellQty = Math.max(0, Math.min(q, qty))
        const perShare = qty > 0 ? costBasis / qty : 0
        qty -= sellQty
        costBasis = Math.max(0, costBasis - perShare * sellQty)
        if (qty === 0) costBasis = 0
      }
    }
    return qty > 0 ? costBasis / qty : null
  }

  private executionPrice(
    quote: Quote,
    direction: 'buy' | 'sell',
    fees: FeeConfig,
    orderType: 'market' | 'limit',
    limitPrice?: number
  ): number {
    const limits = this.priceLimits(quote.code, quote.name, quote.prevClose)
    if (limits && quote.prevClose > 0 && Math.abs(quote.price - quote.prevClose) > 0.001) {
      if (direction === 'buy' && quote.price >= limits.limitUp - 0.001) {
        throw new Error(`当前价格 ${quote.price} 已涨停（${limits.limitUp}），涨停封板无法买入`)
      }
      if (direction === 'sell' && quote.price <= limits.limitDown + 0.001) {
        throw new Error(`当前价格 ${quote.price} 已跌停（${limits.limitDown}），跌停封板无法卖出`)
      }
    }
    const slip = quote.price * (Math.max(0, fees.slippageBps || 0) / 10000)
    const raw = direction === 'buy' ? quote.price + slip : quote.price - slip
    let price = Math.max(0.001, priceRound(raw, quote.code))
    if (limits) price = Math.max(limits.limitDown, Math.min(limits.limitUp, price))
    if (orderType === 'limit') {
      if (!Number.isFinite(Number(limitPrice)) || Number(limitPrice) <= 0) throw new Error('限价无效')
      const limit = Number(limitPrice)
      if (limits && (limit < limits.limitDown - 0.001 || limit > limits.limitUp + 0.001)) {
        throw new Error(`限价 ${limit} 超出今日涨跌停区间 [${limits.limitDown}, ${limits.limitUp}]`)
      }
      if (direction === 'buy') {
        if (limit < price) throw new Error(`限价 ${limit} 低于可成交价 ${price}，不可成交，已拒绝`)
        price = Math.min(limit, price)
      } else {
        if (limit > price) throw new Error(`限价 ${limit} 高于可成交价 ${price}，不可成交，已拒绝`)
        price = Math.max(limit, price)
      }
    }
    return price
  }

  /**
   * Cost preview used by the agent before sizing an order. It applies the same
   * slippage, fees, T+1 and cash checks as the real simulation.
   */
  async previewOrder(
    userId: number,
    accountId: number,
    input: OrderInput
  ): Promise<Record<string, unknown>> {
    const account = this.getAccount(userId, accountId)
    if (!account) throw new Error('账户不存在')
    if (String(account.type) !== 'simulated') throw new Error('真实记录账户为只读个人台账，禁止执行模拟下单')
    if (Number(account.readonly)) throw new Error('账户为只读，禁止交易')
    if (input.direction !== 'buy' && input.direction !== 'sell') throw new Error('方向无效')
    const code = normalizeCode(input.code)
    if (!/^[a-z]{2}\d{5,6}$/.test(code)) throw new Error('标的代码无效')
    if (INDEX_CODES.includes(code)) throw new Error('指数不能作为交易标的')
    const quantity = Math.floor(Number(input.quantity))
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('数量必须大于 0')
    const fees = this.fees()
    if (input.direction === 'buy' && quantity % fees.lotSize !== 0) {
      throw new Error(`买入数量必须是 ${fees.lotSize} 股的整数倍`)
    }
    const quote = await this.market.getQuote(code, true)
    if (!quote || !quote.price) throw new Error('无法获取最新行情，暂不能交易')
    if (quote.stale) throw new Error('当前只有缓存行情，为避免按过期价格成交，请稍后重试')
    const price = this.executionPrice(quote, input.direction, fees, input.orderType, input.price)
    const amount = money(price * quantity)
    const { commission, stampTax, transferFee, totalFees } = calculateTradeFees(code, input.direction, amount, fees)
    const netAmount = money(
      input.direction === 'buy' ? amount + totalFees : amount - totalFees
    )
    const cash = cashOf(this.store, accountId)
    const pos = this.store.db
      .prepare('SELECT * FROM positions WHERE account_id = ? AND code = ?')
      .get(accountId, code) as PositionRow | undefined
    const currentQty = Number(pos?.quantity || 0)
    const avgCost = Number(pos?.avg_cost || 0)
    const boughtToday = this.todayBuys(accountId).get(code)?.qty || 0
    const available = isT0Instrument(code) ? currentQty : Math.max(0, currentQty - Math.min(currentQty, boughtToday))
    const summary = this.summary(userId, accountId)
    const warnings: string[] = []
    let cashAfter = money(cash + (input.direction === 'buy' ? -netAmount : netAmount))
    let qtyAfter = currentQty
    let avgCostAfter = avgCost
    let realizedPnl = 0
    let marketValueAfter = summary.marketValue
    if (input.direction === 'buy') {
      if (netAmount > cash + 0.005) {
        throw new Error(`可用资金不足：需要 ${netAmount.toFixed(2)}，可用 ${money(cash).toFixed(2)}`)
      }
      qtyAfter = currentQty + quantity
      avgCostAfter = qtyAfter > 0 ? round((avgCost * currentQty + netAmount) / qtyAfter, 4) : 0
      marketValueAfter = money(summary.marketValue + amount)
    } else {
      if (quantity > available) throw new Error(`T+1 限制：可卖 ${available} 股，本次卖出 ${quantity} 股`)
      const costBasis = money(avgCost * quantity)
      realizedPnl = money(netAmount - costBasis)
      qtyAfter = currentQty - quantity
      avgCostAfter = qtyAfter > 0 ? avgCost : 0
      marketValueAfter = money(summary.marketValue - amount)
      if (netAmount < 0) warnings.push('卖出费用高于成交额')
    }
    const totalAfter = money(cashAfter + marketValueAfter)
    return {
      code,
      name: quote.name,
      direction: input.direction,
      orderType: input.orderType,
      quantity,
      quotePrice: quote.price,
      executionPrice: price,
      slippage: money((price - quote.price) * quantity),
      amount,
      commission,
      stampTax,
      transferFee,
      totalFees,
      netAmount,
      cashBefore: money(cash),
      cashAfter,
      availableBefore: available,
      quantityBefore: currentQty,
      quantityAfter: qtyAfter,
      avgCostBefore: avgCost,
      avgCostAfter,
      realizedPnl,
      marketValueAfter,
      totalAssetsAfter: totalAfter,
      positionPctAfter: totalAfter ? money((qtyAfter * price) / totalAfter * 100) : 0,
      quoteTime: quote.time,
      warnings,
      note: '成交价已含模拟滑点；费用按当前设置计算，实际成交后由成交流水重算成本。'
    }
  }

  /** Attach running average cost/quantity to each trade for the ledger UI. */
  tradeLedger(userId: number, accountId = 0, code = '', limit = 200): Record<string, unknown>[] {
    const filterCode = code ? normalizeCode(code) : ''
    // Always replay the whole account first so a code filter never breaks the
    // running cash balance (cash_after must be 100% authentic across all trades).
    const rows = this.store.db
      .prepare(
        `SELECT * FROM trades WHERE user_id = ? AND (? = 0 OR account_id = ?)
         ORDER BY traded_at ASC, id ASC`
      )
      .all(userId, accountId, accountId) as TradeRow[]
    let runningCash: number | null = null
    let flowRows: { date: string; amount: number }[] = []
    let flowIdx = 0
    if (accountId > 0) {
      const account = this.store.db.prepare('SELECT initial_capital FROM accounts WHERE id = ?').get(accountId) as
        | { initial_capital: number }
        | undefined
      runningCash = Number(account?.initial_capital || 0)
      flowRows = this.store.db
        .prepare(
          "SELECT date, CASE WHEN kind = 'withdraw' THEN -ABS(amount) WHEN kind = 'deposit' THEN ABS(amount) ELSE amount END amount FROM cash_flows WHERE account_id = ? ORDER BY date ASC"
        )
        .all(accountId) as { date: string; amount: number }[]
    }
    const lots = new Map<string, { qty: number; cost: number }>()
    const out: Record<string, unknown>[] = []
    for (const t of rows) {
      if (runningCash != null) {
        while (flowIdx < flowRows.length && flowRows[flowIdx].date <= t.trade_date) {
          runningCash += Number(flowRows[flowIdx].amount || 0)
          flowIdx += 1
        }
      }
      const lot = lots.get(t.code) || { qty: 0, cost: 0 }
      if (t.direction === 'buy') {
        lot.qty += Number(t.quantity)
        lot.cost += Number(t.amount) + Number(t.commission) + Number(t.transfer_fee)
      } else {
        const sellQty = Math.min(Number(t.quantity), lot.qty)
        const per = lot.qty > 0 ? lot.cost / lot.qty : 0
        lot.qty -= sellQty
        lot.cost = Math.max(0, lot.cost - per * sellQty)
        if (lot.qty === 0) lot.cost = 0
      }
      lots.set(t.code, lot)
      if (runningCash != null) runningCash += Number(t.cash_delta)
      if (filterCode && t.code !== filterCode) continue
      out.push({
        ...t,
        avg_cost_after: lot.qty > 0 ? round(lot.cost / lot.qty, 4) : 0,
        position_qty_after: lot.qty,
        total_fees: money(Number(t.commission || 0) + Number(t.stamp_tax || 0) + Number(t.transfer_fee || 0)),
        cash_after: runningCash != null ? money(runningCash) : null
      })
    }
    return out.slice(-Math.max(1, Math.min(500, limit))).reverse()
  }

  /**
   * Bank-grade statement reconciliation: assets must equal capital + external
   * flows + trading P&L. A discrepancy above half a yuan means the ledger is dirty.
   */
  reconcileAccount(userId: number, accountId: number): Record<string, unknown> {
    const account = this.getAccount(userId, accountId)
    if (!account) throw new Error('账户不存在')
    const summary = this.summary(userId, accountId)
    const trades = this.store.db
      .prepare(
        'SELECT direction, amount, commission, stamp_tax, transfer_fee FROM trades WHERE account_id = ? AND user_id = ?'
      )
      .all(accountId, userId) as { direction: string; amount: number; commission: number; stamp_tax: number; transfer_fee: number }[]
    let buyCount = 0
    let sellCount = 0
    let totalBuyAmount = 0
    let totalSellAmount = 0
    let totalCommission = 0
    let totalStampTax = 0
    let totalTransferFee = 0
    for (const t of trades) {
      const amount = Number(t.amount || 0)
      if (t.direction === 'buy') {
        buyCount += 1
        totalBuyAmount += amount
      } else if (t.direction === 'sell') {
        sellCount += 1
        totalSellAmount += amount
      }
      totalCommission += Number(t.commission || 0)
      totalStampTax += Number(t.stamp_tax || 0)
      totalTransferFee += Number(t.transfer_fee || 0)
    }
    const initialCapital = money(Number(account.initial_capital || 0))
    const netCashFlows = money(this.netCashFlows(accountId))
    const realizedPnl = money(this.realizedPnl(accountId))
    const unrealizedPnl = money(summary.positions.reduce((s, p) => s + Number(p.unrealized_pnl || 0), 0))
    const expectedTotalPnl = money(realizedPnl + unrealizedPnl)
    const isReal = String(account.type) === 'real_record'
    const totalPnl =
      isReal && initialCapital === 0
        ? expectedTotalPnl
        : money(summary.totalAssets - initialCapital - netCashFlows)
    const discrepancy = money(totalPnl - expectedTotalPnl)
    return {
      accountId,
      accountName: String(account.name),
      accountType: String(account.type),
      initialCapital,
      netCashFlows,
      tradeCount: trades.length,
      buyCount,
      sellCount,
      totalBuyAmount: money(totalBuyAmount),
      totalSellAmount: money(totalSellAmount),
      totalCommission: money(totalCommission),
      totalStampTax: money(totalStampTax),
      totalTransferFee: money(totalTransferFee),
      totalFees: money(totalCommission + totalStampTax + totalTransferFee),
      cash: summary.cash,
      marketValue: summary.marketValue,
      totalAssets: summary.totalAssets,
      realizedPnl,
      unrealizedPnl,
      totalPnl,
      expectedTotalPnl,
      discrepancy,
      balanced: Math.abs(discrepancy) <= 0.5
    }
  }

  async placeOrder(userId: number, accountId: number, input: OrderInput): Promise<Record<string, unknown>> {
    const account = this.getAccount(userId, accountId)
    if (!account) throw new Error('账户不存在')
    if (String(account.type) !== 'simulated') throw new Error('真实记录账户为只读个人台账，禁止执行模拟下单')
    if (Number(account.readonly)) throw new Error('账户为只读，不允许下单')
    if (String(account.status) !== 'active') throw new Error('账户不可用')
    if (!input.reason || input.reason.trim().length < 8) throw new Error('必须填写交易逻辑（至少 8 字）')
    if (!input.falsification || input.falsification.trim().length < 4) throw new Error('必须填写证伪条件')
    if (!input.positionPlan || input.positionPlan.trim().length < 2) throw new Error('必须填写仓位变化计划')
    if (input.direction !== 'buy' && input.direction !== 'sell') throw new Error('方向无效')
    const code = normalizeCode(input.code)
    if (!/^[a-z]{2}\d{5,6}$/.test(code)) throw new Error('标的代码无效')
    if (INDEX_CODES.includes(code)) throw new Error('指数不能作为交易标的')
    const quantity = Math.floor(Number(input.quantity))
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('数量必须大于 0')
    const fees = this.fees()
    if (input.direction === 'buy' && quantity % fees.lotSize !== 0) {
      throw new Error(`买入数量必须是 ${fees.lotSize} 股的整数倍`)
    }

    const quote = await this.market.getQuote(code, true)
    if (!quote || !quote.price) throw new Error('无法获取最新行情，暂不能下单')
    if (quote.stale) throw new Error('当前只有缓存行情，为避免按过期价格成交，请稍后重试')
    // Simulated execution includes market impact/slippage. A limit order fills at
    // the better of its limit and the slipped market price.
    const execPrice = this.executionPrice(quote, input.direction, fees, input.orderType, input.price)

    const amount = money(execPrice * quantity)
    const { commission, stampTax, transferFee } = calculateTradeFees(code, input.direction, amount, fees)
    const netAmount = money(
      input.direction === 'buy' ? amount + commission + stampTax + transferFee : amount - commission - stampTax - transferFee
    )

    const result = this.store.tx(() => {
      const cash = cashOf(this.store, accountId)
      const pos = this.store.db
        .prepare('SELECT * FROM positions WHERE account_id = ? AND code = ?')
        .get(accountId, code) as PositionRow | undefined
      let pnl = 0
      let pnlPct = 0
      let costBasis = 0

      if (input.direction === 'buy') {
        if (netAmount > cash + 0.005) throw new Error(`可用资金不足：需要 ${netAmount.toFixed(2)}，可用 ${money(cash).toFixed(2)}`)
      } else {
        if (!pos || pos.quantity <= 0) throw new Error('没有可卖持仓')
        // Derive availability from the ledger instead of a cache column that may
        // still reflect yesterday's replay.
        const boughtToday = this.todayBuys(accountId).get(code)?.qty || 0
        const availableNow = isT0Instrument(code)
          ? pos.quantity
          : Math.max(0, pos.quantity - Math.min(pos.quantity, boughtToday))
        if (quantity > availableNow) {
          throw new Error(`T+1 限制：可卖 ${availableNow} 股，本次卖出 ${quantity} 股`)
        }
        const exactPerShare = this.exactLotPerShareCost(accountId, code)
        costBasis = money((exactPerShare ?? pos.avg_cost) * quantity)
        pnl = money(netAmount - costBasis)
        pnlPct = costBasis ? money((pnl / costBasis) * 100) : 0
      }

      const tradedAt = nowIso()
      const tradeDate = today()
      const orderRes = this.store.db
        .prepare(
          'INSERT INTO orders (account_id, user_id, code, name, direction, order_type, quantity, price, filled_qty, filled_price, status, reason, falsification, position_plan, strategy, commission, stamp_tax, transfer_fee, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          accountId,
          userId,
          code,
          input.name || quote.name,
          input.direction,
          input.orderType,
          quantity,
          input.orderType === 'limit' ? input.price : execPrice,
          quantity,
          execPrice,
          'filled',
          input.reason.trim(),
          input.falsification.trim(),
          input.positionPlan.trim(),
          input.strategy || 'manual',
          commission,
          stampTax,
          transferFee,
          tradedAt,
          tradedAt
        )
      const orderId = Number(orderRes.lastInsertRowid)
      this.store.db
        .prepare(
          'INSERT INTO trades (account_id, user_id, order_id, code, name, direction, quantity, price, amount, commission, stamp_tax, transfer_fee, net_amount, cash_delta, pnl, pnl_pct, cost_basis, strategy, reason, falsification, position_plan, traded_at, trade_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          accountId,
          userId,
          orderId,
          code,
          input.name || quote.name,
          input.direction,
          quantity,
          execPrice,
          amount,
          commission,
          stampTax,
          transferFee,
          netAmount,
          input.direction === 'buy' ? -netAmount : netAmount,
          pnl,
          pnlPct,
          costBasis,
          input.strategy || 'manual',
          input.reason.trim(),
          input.falsification.trim(),
          input.positionPlan.trim(),
          tradedAt,
          tradeDate
        )
      const recomputed = this.recomputeAccount(accountId)
      this.upsertSnapshot(accountId, userId, recomputed.cash, recomputed.marketValue)
      this.store.db
        .prepare('UPDATE accounts SET last_decision_date = ? WHERE id = ?')
        .run(tradeDate, accountId)
      this.store.audit(userId, 'trade.place', {
        code,
        direction: input.direction,
        quantity,
        price: execPrice,
        reason: input.reason
      })
      const after = recomputed.positions.find((p) => p.code === code)
      return {
        orderId,
        trade: {
          code,
          direction: input.direction,
          quantity,
          price: execPrice,
          quotePrice: quote.price,
          slippage: money((execPrice - quote.price) * quantity),
          fees: commission + stampTax + transferFee,
          avgCostAfter: after?.avg_cost || 0,
          quantityAfter: after?.quantity || 0
        },
        ...recomputed
      }
    })
    return result
  }

  upsertSnapshot(accountId: number, userId: number, cash: number, marketValue: number): void {
    this.upsertSnapshotForDate(accountId, userId, today(), cash, marketValue)
  }

  private upsertSnapshotForDate(
    accountId: number,
    userId: number,
    date: string,
    cash: number,
    marketValue: number,
    opts?: { benchmarkClose?: number | null; positionCount?: number }
  ): void {
    const total = money(cash + marketValue)
    const prev = this.store.db
      .prepare(
        'SELECT total_capital FROM account_snapshots WHERE account_id = ? AND date < ? ORDER BY date DESC LIMIT 1'
      )
      .get(accountId, date) as { total_capital: number } | undefined
    const initialRow = this.store.db
      .prepare('SELECT initial_capital FROM accounts WHERE id = ?')
      .get(accountId) as { initial_capital: number } | undefined
    const initial = Number(initialRow?.initial_capital || total)
    const base = prev?.total_capital ?? initial
    // External capital movement is not trading profit: strip same-day deposits and
    // withdrawals from the daily delta, and cumulative net flows from total P&L.
    const dayFlow = Number(
      (
        this.store.db
          .prepare(
            "SELECT COALESCE(SUM(CASE WHEN kind = 'withdraw' THEN -ABS(amount) WHEN kind = 'deposit' THEN ABS(amount) ELSE amount END), 0) v FROM cash_flows WHERE account_id = ? AND date = ?"
          )
          .get(accountId, date) as { v: number }
      ).v || 0
    )
    const dailyPnl = money(total - base - dayFlow)
    const dailyPct = base ? money((dailyPnl / base) * 100) : 0
    const netFlows = Number(
      (
        this.store.db
          .prepare(
            "SELECT COALESCE(SUM(CASE WHEN kind = 'withdraw' THEN -ABS(amount) WHEN kind = 'deposit' THEN ABS(amount) ELSE amount END), 0) v FROM cash_flows WHERE account_id = ? AND date <= ?"
          )
          .get(accountId, date) as { v: number }
      ).v || 0
    )
    const totalPnl = money(total - initial - netFlows)
    const totalPct = initial ? money((totalPnl / initial) * 100) : 0
    const posCount =
      opts?.positionCount ??
      (
        this.store.db.prepare('SELECT COUNT(*) c FROM positions WHERE account_id = ? AND quantity > 0').get(accountId) as {
          c: number
        }
      ).c
    const series = this.store.db
      .prepare('SELECT total_capital, max_drawdown FROM account_snapshots WHERE account_id = ? AND date < ? ORDER BY date ASC')
      .all(accountId, date) as { total_capital: number; max_drawdown: number }[]
    let peak = 0
    let maxDd = 0
    for (const s of series) {
      peak = Math.max(peak, s.total_capital)
      if (peak > 0) maxDd = Math.min(maxDd, (s.total_capital - peak) / peak)
    }
    peak = Math.max(peak, total)
    if (peak > 0) maxDd = Math.min(maxDd, (total - peak) / peak)
    // Keep an intraday high-water drawdown: updating today's row later must not
    // erase a deeper drawdown observed earlier in the same day.
    const existing = this.store.db
      .prepare('SELECT max_drawdown, benchmark_close FROM account_snapshots WHERE account_id = ? AND date = ?')
      .get(accountId, date) as { max_drawdown: number; benchmark_close: number | null } | undefined
    if (existing) maxDd = Math.min(maxDd, Number(existing.max_drawdown) / 100)
    const benchClose = opts?.benchmarkClose !== undefined ? opts.benchmarkClose : (existing?.benchmark_close ?? null)
    this.store.db
      .prepare(
        'INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, benchmark_close, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account_id, date) DO UPDATE SET total_capital=excluded.total_capital, cash=excluded.cash, market_value=excluded.market_value, daily_pnl=excluded.daily_pnl, daily_pnl_pct=excluded.daily_pnl_pct, total_pnl=excluded.total_pnl, total_pnl_pct=excluded.total_pnl_pct, max_drawdown=excluded.max_drawdown, position_count=excluded.position_count, benchmark_close=excluded.benchmark_close'
      )
      .run(
        accountId,
        userId,
        date,
        total,
        money(cash),
        money(marketValue),
        dailyPnl,
        dailyPct,
        totalPnl,
        totalPct,
        money(maxDd * 100),
        posCount,
        benchClose,
        nowIso()
      )
  }

  cancelOrder(userId: number, orderId: number): void {
    const order = this.store.db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').get(orderId, userId) as
      | Record<string, unknown>
      | undefined
    if (!order) throw new Error('委托不存在')
    if (order.status !== 'pending') throw new Error('只有未成交委托可以撤销')
    this.store.db
      .prepare("UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?")
      .run(nowIso(), orderId)
    this.store.audit(userId, 'order.cancel', { orderId })
  }

  setRealPositions(
    userId: number,
    accountId: number,
    holdings: { code: string; name?: string; quantity: number; avgCost: number; price?: number }[],
    opts?: { cash?: number | null; initialCapital?: number }
  ): AccountSummary {
    const account = this.getAccount(userId, accountId)
    if (!account) throw new Error('账户不存在')
    if (String(account.type) !== 'real_record') throw new Error('只有真实记录账户可以手工记录持仓')
    const cashProvided = opts?.cash !== undefined
    const manualCash = cashProvided ? (opts?.cash == null ? null : Number(opts?.cash)) : undefined
    const existingCash = account.manual_cash != null ? Number(account.manual_cash) : 0
    if (manualCash != null && (!Number.isFinite(manualCash) || manualCash < 0)) {
      throw new Error('现金余额必须是非负数字')
    }
    if (
      opts?.initialCapital !== undefined &&
      (!Number.isFinite(Number(opts.initialCapital)) || Number(opts.initialCapital) < 0)
    ) {
      throw new Error('初始资金必须是非负数字')
    }
    this.store.tx(() => {
      this.store.db.prepare('DELETE FROM positions WHERE account_id = ?').run(accountId)
      const insert = this.store.db.prepare(
        'INSERT INTO positions (account_id, user_id, code, name, quantity, available_qty, avg_cost, market_value, unrealized_pnl, unrealized_pnl_pct, updated_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      let costTotal = 0
      let mvTotal = 0
      const seen = new Set<string>()
      for (const h of holdings) {
        const code = normalizeCode(h.code)
        if (!code) throw new Error('持仓代码不能为空')
        if (seen.has(code)) throw new Error(`持仓代码重复：${code}`)
        seen.add(code)
        const rawQty = Number(h.quantity)
        const avgCost = Number(h.avgCost)
        const rawPrice = h.price != null ? Number(h.price) : avgCost
        if (!Number.isFinite(rawQty) || rawQty <= 0) throw new Error(`${code} 数量必须大于 0`)
        if (!Number.isInteger(rawQty)) throw new Error(`${code} 数量必须是整数（不允许小数股数）：${rawQty}`)
        const qty = rawQty
        if (!Number.isFinite(avgCost) || avgCost <= 0) throw new Error(`${code} 成本必须大于 0`)
        if (!Number.isFinite(rawPrice) || rawPrice <= 0) throw new Error(`${code} 现价无效`)
        const price = rawPrice
        const mv = money(price * qty)
        const cost = money(avgCost * qty)
        insert.run(
          accountId,
          userId,
          code,
          h.name || code,
          qty,
          qty,
          round(avgCost, 4),
          mv,
          money(mv - cost),
          cost ? money(((mv - cost) / cost) * 100) : 0,
          nowIso(),
          'manual'
        )
        costTotal += cost
        mvTotal += mv
      }
      const effectiveCash = cashProvided ? (manualCash ?? 0) : existingCash
      const initialCapital =
        opts?.initialCapital !== undefined
          ? money(Number(opts.initialCapital))
          : money(costTotal + effectiveCash)
      const currentCapital = money(mvTotal + effectiveCash)
      if (cashProvided) {
        this.store.db
          .prepare(
            'UPDATE accounts SET initial_capital = ?, current_capital = ?, manual_cash = ?, updated_at = ? WHERE id = ?'
          )
          .run(initialCapital, currentCapital, manualCash ?? null, nowIso(), accountId)
      } else {
        this.store.db
          .prepare('UPDATE accounts SET initial_capital = ?, current_capital = ?, updated_at = ? WHERE id = ?')
          .run(initialCapital, currentCapital, nowIso(), accountId)
      }
      this.store.audit(userId, 'real_positions.update', { accountId, count: holdings.length })
    })
    const summary = this.summary(userId, accountId)
    this.upsertSnapshot(accountId, userId, summary.cash, summary.marketValue)
    return this.summary(userId, accountId)
  }

  /**
   * Import real personal trades, rebuild the ledger, and refresh the equity curve.
   * Only `real_record` accounts are writable here; simulated accounts remain fully
   * owned by the autonomous trading engine.
   */
  recordRealTrades(
    userId: number,
    accountId: number,
    input: {
      trades: Array<{
        code: string
        name?: string
        direction: 'buy' | 'sell'
        quantity: number
        price: number
        tradedAt?: string
        commission?: number
        stampTax?: number
        transferFee?: number
        reason?: string
        strategy?: string
      }>
      mode?: 'append' | 'replace'
      anchorMode?: 'incremental' | 'rebuild'
      strictSellCheck?: boolean
      allowFuture?: boolean
      skipDuplicates?: boolean
      initialCapital?: number
      cash?: number | null
      rebuildPositions?: boolean
      backfillSnapshots?: boolean
    }
  ): {
    inserted: number
    skippedDuplicates: number
    tradesCount: number
    snapshotsCreated: number
    warnings: string[]
    account: AccountSummary
  } {
    const account = this.getAccount(userId, accountId)
    if (!account) throw new Error('账户不存在')
    if (String(account.type) !== 'real_record') throw new Error('只有真实记录账户可以录入个人交易')
    if (input.initialCapital !== undefined) {
      const initial = Number(input.initialCapital)
      if (!Number.isFinite(initial) || initial < 0) throw new Error('初始资金必须是非负数字')
    }
    if (input.cash !== undefined && input.cash !== null) {
      const cash = Number(input.cash)
      if (!Number.isFinite(cash) || cash < 0) throw new Error('现金余额必须是非负数字')
    }
    const rows = Array.isArray(input.trades) ? input.trades : []
    if (!rows.length) {
      throw new Error(
        input.mode === 'replace'
          ? '覆盖导入至少需要 1 笔有效交易，已拒绝清空历史记录'
          : '没有可录入的交易'
      )
    }

    const tradeSig = (d: string, code: string, dir: string, qty: number, price: number, comm: number, stamp: number, trans: number): string =>
      `${d}|${code}|${dir}|${qty}|${round(price, 4)}|${money(comm)}|${money(stamp)}|${money(trans)}`

    const existingTradeCount = (
      this.store.db.prepare('SELECT COUNT(*) c FROM trades WHERE account_id = ?').get(accountId) as { c: number }
    ).c
    const manualPositions = this.store.db
      .prepare("SELECT * FROM positions WHERE account_id = ? AND source = 'manual' AND quantity > 0")
      .all(accountId) as PositionRow[]
    const useIncremental =
      input.mode !== 'replace' &&
      (input.anchorMode === 'incremental' || (input.anchorMode !== 'rebuild' && manualPositions.length > 0 && existingTradeCount === 0))
    const warnings: string[] = []
    let skippedDuplicates = 0

    const inserted = this.store.tx(() => {
      const existingSigs = new Set<string>()
      if (input.mode !== 'replace' && input.skipDuplicates) {
        const old = this.store.db
          .prepare('SELECT trade_date, code, direction, quantity, price, commission, stamp_tax, transfer_fee FROM trades WHERE account_id = ?')
          .all(accountId) as {
          trade_date: string
          code: string
          direction: string
          quantity: number
          price: number
          commission: number
          stamp_tax: number
          transfer_fee: number
        }[]
        for (const o of old) {
          existingSigs.add(tradeSig(o.trade_date, o.code, o.direction, Number(o.quantity), Number(o.price), Number(o.commission), Number(o.stamp_tax), Number(o.transfer_fee)))
        }
      }

      if (input.mode === 'replace') {
        this.store.db.prepare('DELETE FROM trades WHERE account_id = ? AND user_id = ?').run(accountId, userId)
        this.store.db.prepare('DELETE FROM holdings_history WHERE account_id = ? AND user_id = ?').run(accountId, userId)
        this.store.db.prepare('DELETE FROM positions WHERE account_id = ?').run(accountId)
      }
      if (input.initialCapital !== undefined) {
        this.store.db
          .prepare('UPDATE accounts SET initial_capital = ?, updated_at = ? WHERE id = ?')
          .run(money(Number(input.initialCapital)), nowIso(), accountId)
      }
      if (input.cash !== undefined) {
        this.store.db
          .prepare('UPDATE accounts SET manual_cash = ?, updated_at = ? WHERE id = ?')
          .run(input.cash == null ? null : money(Number(input.cash)), nowIso(), accountId)
      }

      const fee = (value: unknown, label: string): number => {
        if (value == null || String(value).trim() === '') return 0
        const n = Number(value)
        if (!Number.isFinite(n) || n < 0) throw new Error(`${label}必须是非负数字`)
        return money(n)
      }

      // Build available lot map to catch overselling when strictSellCheck is enabled (or in incremental mode).
      const availLots = new Map<string, { qty: number; avgCost: number; name: string; price: number }>()
      if (input.mode !== 'replace') {
        const curPos = this.store.db
          .prepare('SELECT code, name, quantity, avg_cost, market_value FROM positions WHERE account_id = ? AND quantity > 0')
          .all(accountId) as PositionRow[]
        for (const p of curPos) {
          const q = Number(p.quantity)
          availLots.set(p.code, {
            qty: q,
            avgCost: Number(p.avg_cost || 0),
            name: String(p.name || p.code),
            price: q > 0 ? Number(p.market_value || 0) / q : Number(p.avg_cost || 0)
          })
        }
      }

      const normalizedRows = rows.map((t) => {
        const code = normalizeCode(t.code)
        if (!code) throw new Error('交易代码不能为空')
        const direction = String(t.direction).toLowerCase()
        if (direction !== 'buy' && direction !== 'sell') throw new Error(`交易方向无效：${t.direction}`)
        const rawQty = Number(t.quantity)
        const price = Number(t.price)
        if (!Number.isFinite(rawQty) || rawQty <= 0) throw new Error(`${code} 成交数量必须大于 0`)
        if (!Number.isInteger(rawQty)) throw new Error(`${code} 成交数量必须是整数（不允许小数股数）：${rawQty}`)
        const quantity = rawQty
        if (!Number.isFinite(price) || price <= 0) throw new Error(`${code} 成交价格必须大于 0`)
        const storedPrice = round(price, 4)
        const amount = money(quantity * storedPrice)
        const commission = fee(t.commission, '佣金')
        const stampTax = fee(t.stampTax, '印花税')
        const transferFee = fee(t.transferFee, '过户费')
        if (direction === 'buy' && stampTax > 0) {
          throw new Error(`${code} 买入不产生印花税（仅卖出收取）`)
        }
        const { tradedAt, tradeDate } = parseRealTradeDate(t.tradedAt)
        if (!input.allowFuture && tradeDate > today()) {
          throw new Error(`成交日期不能晚于今日（${today()}）：${tradeDate}（计划单请勿录入真实成交）`)
        }
        const netAmount = money(
          direction === 'buy' ? amount + commission + transferFee : amount - commission - stampTax - transferFee
        )
        return {
          code,
          name: t.name || code,
          direction: direction as 'buy' | 'sell',
          quantity,
          storedPrice,
          amount,
          commission,
          stampTax,
          transferFee,
          netAmount,
          tradedAt,
          tradeDate,
          reason: t.reason || '个人交易记录',
          strategy: t.strategy || 'real_record'
        }
      })

      normalizedRows.sort((a, b) => a.tradedAt.localeCompare(b.tradedAt))

      // For non-incremental rebuild check, seed chronological lot simulation from existing trades when strictSellCheck.
      const simLots = new Map<string, number>()
      if (input.strictSellCheck && !useIncremental && input.mode !== 'replace') {
        const oldTrades = this.store.db
          .prepare('SELECT code, direction, quantity, traded_at FROM trades WHERE account_id = ? ORDER BY traded_at ASC, id ASC')
          .all(accountId) as { code: string; direction: string; quantity: number; traded_at: string }[]
        for (const o of oldTrades) {
          const cur = simLots.get(o.code) || 0
          simLots.set(o.code, o.direction === 'buy' ? cur + Number(o.quantity) : Math.max(0, cur - Number(o.quantity)))
        }
      } else if (useIncremental) {
        for (const [c, lot] of availLots.entries()) simLots.set(c, lot.qty)
      }

      const insert = this.store.db.prepare(
        'INSERT INTO trades (account_id, user_id, order_id, code, name, direction, quantity, price, amount, commission, stamp_tax, transfer_fee, net_amount, cash_delta, pnl, pnl_pct, cost_basis, strategy, reason, falsification, position_plan, traded_at, trade_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      let count = 0
      let cashDeltaSum = 0
      for (const r of normalizedRows) {
        const sig = tradeSig(r.tradeDate, r.code, r.direction, r.quantity, r.storedPrice, r.commission, r.stampTax, r.transferFee)
        if (input.skipDuplicates && existingSigs.has(sig)) {
          skippedDuplicates += 1
          continue
        }
        existingSigs.add(sig)

        if (r.direction === 'buy') {
          simLots.set(r.code, (simLots.get(r.code) || 0) + r.quantity)
        } else {
          const held = simLots.get(r.code) || 0
          if (r.quantity > held) {
            const missing = r.quantity - held
            if (input.strictSellCheck) {
              throw new Error(
                `卖出 ${r.code} ${r.quantity} 股超过当前持仓 ${held} 股（缺少 ${missing} 股期初持仓或前置买入记录），请先补录期初持仓，以免虚增盈利`
              )
            }
            warnings.push(`${r.tradeDate} 卖出 ${r.code} ${r.quantity} 股超过已知持仓 ${held} 股，缺少 ${missing} 股期初成本（已按成交价计成本，可能产生对账差额）`)
          }
          simLots.set(r.code, Math.max(0, held - r.quantity))
        }

        let pnl = 0
        let pnlPct = 0
        let costBasis = 0
        const cashDelta = r.direction === 'buy' ? -r.netAmount : r.netAmount
        if (useIncremental) {
          cashDeltaSum = money(cashDeltaSum + cashDelta)
          const existingLot = availLots.get(r.code)
          if (r.direction === 'buy') {
            const prevQty = existingLot?.qty || 0
            const prevCost = prevQty * (existingLot?.avgCost || 0)
            const newQty = prevQty + r.quantity
            const newCost = prevCost + r.netAmount
            availLots.set(r.code, {
              qty: newQty,
              avgCost: newQty > 0 ? round(newCost / newQty, 4) : 0,
              name: existingLot?.name || r.name,
              price: r.storedPrice
            })
          } else if (existingLot) {
            const sellQty = Math.min(r.quantity, existingLot.qty)
            const unmatched = Math.max(0, r.quantity - sellQty)
            costBasis = money(existingLot.avgCost * sellQty + unmatched * r.storedPrice)
            pnl = money(r.netAmount - costBasis)
            pnlPct = costBasis > 0 ? money((pnl / costBasis) * 100) : 0
            const nextQty = Math.max(0, existingLot.qty - sellQty)
            if (nextQty === 0) availLots.delete(r.code)
            else availLots.set(r.code, { ...existingLot, qty: nextQty })
          }
        }
        insert.run(
          accountId,
          userId,
          null,
          r.code,
          r.name,
          r.direction,
          r.quantity,
          r.storedPrice,
          r.amount,
          r.commission,
          r.stampTax,
          r.transferFee,
          r.netAmount,
          cashDelta,
          pnl,
          pnlPct,
          costBasis,
          r.strategy,
          r.reason,
          null,
          null,
          r.tradedAt,
          r.tradeDate
        )
        count += 1
      }

      if (useIncremental && count > 0) {
        const curCash = cashOf(this.store, accountId)
        const nextCash = money(curCash + cashDeltaSum)
        this.store.db.prepare('DELETE FROM positions WHERE account_id = ?').run(accountId)
        const insPos = this.store.db.prepare(
          'INSERT INTO positions (account_id, user_id, code, name, quantity, available_qty, avg_cost, market_value, unrealized_pnl, unrealized_pnl_pct, updated_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        let mvTotal = 0
        for (const [code, lot] of availLots.entries()) {
          if (lot.qty <= 0) continue
          const mv = money(lot.price * lot.qty)
          const cost = money(lot.avgCost * lot.qty)
          mvTotal += mv
          insPos.run(
            accountId,
            userId,
            code,
            lot.name,
            lot.qty,
            lot.qty,
            round(lot.avgCost, 4),
            mv,
            money(mv - cost),
            cost > 0 ? money(((mv - cost) / cost) * 100) : 0,
            nowIso(),
            'manual'
          )
        }
        this.store.db
          .prepare('UPDATE accounts SET manual_cash = ?, current_capital = ?, updated_at = ? WHERE id = ?')
          .run(nextCash, money(nextCash + mvTotal), nowIso(), accountId)
      }
      return count
    })

    if (!useIncremental) {
      if (input.rebuildPositions !== false) this.recomputeAccount(accountId)
      this.refreshTradePnl(accountId)
    }
    let snapshotsCreated = 0
    if (useIncremental || input.backfillSnapshots === false) {
      const s = this.summary(userId, accountId)
      this.upsertSnapshot(accountId, userId, s.cash, s.marketValue)
      snapshotsCreated = 1
    } else {
      snapshotsCreated = this.backfillRealSnapshots(userId, accountId)
    }
    const tradesCount = (
      this.store.db.prepare('SELECT COUNT(*) c FROM trades WHERE account_id = ?').get(accountId) as { c: number }
    ).c
    this.store.audit(userId, 'real_trades.record', { accountId, inserted, skippedDuplicates, tradesCount, useIncremental })
    return {
      inserted,
      skippedDuplicates,
      tradesCount: Number(tradesCount),
      snapshotsCreated,
      warnings,
      account: this.summary(userId, accountId)
    }
  }

  duplicateTradeSignatures(accountId: number): Set<string> {
    const out = new Set<string>()
    const rows = this.store.db
      .prepare('SELECT trade_date, code, direction, quantity, price, commission, stamp_tax, transfer_fee FROM trades WHERE account_id = ?')
      .all(accountId) as {
      trade_date: string
      code: string
      direction: string
      quantity: number
      price: number
      commission: number
      stamp_tax: number
      transfer_fee: number
    }[]
    for (const o of rows) {
      out.add(
        `${o.trade_date}|${o.code}|${o.direction}|${Number(o.quantity)}|${round(Number(o.price), 4)}|${money(Number(o.commission))}|${money(Number(o.stamp_tax))}|${money(Number(o.transfer_fee))}`
      )
    }
    return out
  }

  deleteRealTrade(userId: number, accountId: number, tradeId: number): AccountSummary {
    const account = this.getAccount(userId, accountId)
    if (!account) throw new Error('账户不存在')
    if (String(account.type) !== 'real_record') throw new Error('只有真实记录账户可以删除个人交易')
    const result = this.store.db
      .prepare('DELETE FROM trades WHERE id = ? AND account_id = ? AND user_id = ?')
      .run(tradeId, accountId, userId)
    if (!result.changes) throw new Error('交易记录不存在')
    this.recomputeAccount(accountId)
    this.refreshTradePnl(accountId)
    this.backfillRealSnapshots(userId, accountId)
    this.store.audit(userId, 'real_trades.delete', { accountId, tradeId })
    return this.summary(userId, accountId)
  }

  /** Parse broker-style JSON/CSV/TSV text into structured real-account trades. */
  parseRealTradesText(rawText: string): ParseRealTradesResult {
    const trades: ParsedRealTrade[] = []
    const skipped: { line: number; reason: string; raw: string }[] = []
    const text = String(rawText ?? '').replace(/^\ufeff/, '').trim()
    if (!text) return { trades, skipped }
    if (text.startsWith('[') || text.startsWith('{')) {
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch (e) {
        throw new Error(`JSON 解析失败：${(e as Error).message}`)
      }
      const items = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { trades?: unknown }).trades)
          ? ((parsed as { trades: unknown[] }).trades)
          : null
      if (!items) throw new Error('JSON 必须是交易数组或 { trades: [...] }')
      items.forEach((item, idx) => {
        const raw = JSON.stringify(item)
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          skipped.push({ line: idx + 1, reason: '不是交易对象', raw })
          return
        }
        const obj = item as Record<string, unknown>
        const built = buildParsedTrade({
          code: pickValue(obj, ['code', 'symbol', 'stockCode', '证券代码', '代码', '股票代码']),
          name: pickValue(obj, ['name', 'stockName', '证券名称', '名称', '股票名称']),
          direction: pickValue(obj, ['direction', 'side', '买卖', '方向', '操作', '委托方向']),
          quantity: pickValue(obj, ['quantity', 'qty', 'shares', '成交数量', '数量', '股数']),
          price: pickValue(obj, ['price', '成交均价', '成交价格', '成交价', '均价', '价格']),
          tradedAt: pickValue(obj, ['tradedAt', 'traded_at', 'date', 'time', '成交日期', '日期', '时间', '交易日期']),
          commission: pickValue(obj, ['commission', '佣金', '手续费']),
          stampTax: pickValue(obj, ['stampTax', 'stamp_tax', '印花税']),
          transferFee: pickValue(obj, ['transferFee', 'transfer_fee', '过户费']),
          reason: pickValue(obj, ['reason', '备注', '理由', '说明']),
          strategy: pickValue(obj, ['strategy', '策略'])
        })
        if (built.trade) trades.push(built.trade)
        else skipped.push({ line: idx + 1, reason: built.reason || '无法识别', raw })
      })
      return { trades, skipped }
    }

    const lines = text.split(/\r?\n/)
    let headerIndex = -1
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim()) {
        headerIndex = i
        break
      }
    }
    if (headerIndex < 0) return { trades, skipped }
    const headerRaw = lines[headerIndex]
    let delimiter = ','
    if (headerRaw.includes('\t')) delimiter = '\t'
    else if (headerRaw.includes(';') && !headerRaw.includes(',')) delimiter = ';'
    const headers = parseDelimitedLine(headerRaw, delimiter)
    const cols = {
      date: findColumn(headers, 'date'),
      code: findColumn(headers, 'code'),
      name: findColumn(headers, 'name'),
      direction: findColumn(headers, 'direction'),
      quantity: findColumn(headers, 'quantity'),
      price: findColumn(headers, 'price'),
      commission: findColumn(headers, 'commission'),
      stampTax: findColumn(headers, 'stampTax'),
      transferFee: findColumn(headers, 'transferFee'),
      reason: findColumn(headers, 'reason')
    }
    if (cols.code < 0 || cols.direction < 0) {
      skipped.push({
        line: headerIndex + 1,
        reason: '表头缺少证券代码或买卖方向列',
        raw: headerRaw
      })
      return { trades, skipped }
    }
    const cell = (cells: string[], idx: number): string | undefined => (idx >= 0 ? cells[idx] : undefined)
    for (let i = headerIndex + 1; i < lines.length; i++) {
      const line = lines[i]
      if (!line.trim()) continue
      const cells = parseDelimitedLine(line, delimiter)
      const built = buildParsedTrade({
        code: cell(cells, cols.code),
        name: cell(cells, cols.name),
        direction: cell(cells, cols.direction),
        quantity: cell(cells, cols.quantity),
        price: cell(cells, cols.price),
        tradedAt: cell(cells, cols.date),
        commission: cell(cells, cols.commission),
        stampTax: cell(cells, cols.stampTax),
        transferFee: cell(cells, cols.transferFee),
        reason: cell(cells, cols.reason)
      })
      if (built.trade) trades.push(built.trade)
      else skipped.push({ line: i + 1, reason: built.reason || '无法识别', raw: line })
    }
    return { trades, skipped }
  }

  /**
   * Replay a real-account ledger over cached daily bars to fill the equity curve.
   * When the user never told us their starting capital, the peak cumulative net
   * buy outlay becomes the implicit capital denominator.
   */
  backfillRealSnapshots(userId: number, accountId: number): number {
    return rebuildRealSnapshots(this.store, userId, accountId)
  }

  /**
   * Fetch any missing daily bars + fresh quotes first, then rebuild the real-account
   * curve. This makes backfilling work even for stocks added seconds ago.
   */
  async syncRealCurve(userId: number, accountId: number): Promise<number> {
    const account = this.getAccount(userId, accountId)
    if (!account) throw new Error('账户不存在')
    const held = this.store.db
      .prepare('SELECT DISTINCT code FROM positions WHERE account_id = ? AND quantity > 0')
      .all(accountId) as { code: string }[]
    const traded = this.store.db
      .prepare('SELECT DISTINCT code FROM trades WHERE account_id = ? AND user_id = ?')
      .all(accountId, userId) as { code: string }[]
    const codes = [...new Set([...held.map((r) => r.code), ...traded.map((r) => r.code), 'sh000300'])].filter(Boolean)
    await Promise.allSettled(codes.map((code) => this.market.getKline(code, 'day', 1, 260).catch(() => null)))
    try {
      await this.enrichPositions(userId, accountId)
    } catch {
      /* live quotes are best-effort; cached closes still produce a usable curve */
    }
    return rebuildRealSnapshots(this.store, userId, accountId)
  }

  /**
   * Synthesize closing snapshots for up to the last 5 missed trading weekdays
   * strictly between an account's latest snapshot date and today using K-line
   * daily closes (so weekends or laptop sleep never drop a Friday close).
   */
  private async backfillMissedSnapshots(userId: number, accountId: number, isReal: boolean): Promise<number> {
    const account = this.getAccount(userId, accountId)
    if (!account) return 0
    const latestRow = this.store.db
      .prepare('SELECT MAX(date) d FROM account_snapshots WHERE account_id = ?')
      .get(accountId) as { d: string | null } | undefined
    const latestSnapDate = latestRow?.d || null
    if (!latestSnapDate) return 0
    const todayStr = today()
    const recentWeekdays: string[] = []
    let cursor = Date.parse(`${todayStr}T00:00:00+08:00`) - 86400_000
    while (recentWeekdays.length < 5) {
      const dow = new Date(cursor + BEIJING_OFFSET_MS).getUTCDay()
      if (dow >= 1 && dow <= 5) {
        const d = bjDate(cursor)
        if (d < todayStr) recentWeekdays.push(d)
      }
      cursor -= 86400_000
    }
    const candidates = recentWeekdays.filter((d) => d > latestSnapDate).sort()
    if (!candidates.length) return 0
    const trades = this.store.db
      .prepare('SELECT * FROM trades WHERE account_id = ? ORDER BY trade_date ASC, traded_at ASC, id ASC')
      .all(accountId) as TradeRow[]
    const currentPositions = this.positions(userId, accountId)
    const heldCodes = currentPositions.map((p) => p.code)
    const tradeCodes = trades.map((t) => t.code)
    const allCodes = [...new Set([...heldCodes, ...tradeCodes, 'sh000300'])].filter(Boolean)
    if (!heldCodes.length && !tradeCodes.length && cashOf(this.store, accountId) <= 0) return 0
    await Promise.allSettled(allCodes.map((code) => this.market.getKline(code, 'day', 1, 30).catch(() => null)))
    const maxCandidate = candidates[candidates.length - 1]
    const closes = loadDailyCloses(this.store, allCodes, maxCandidate)
    const tradingDays = candidates.filter((d) =>
      [...heldCodes, 'sh000300'].some((c) => (closes.get(c)?.get(d) || 0) > 0)
    )
    if (!tradingDays.length) return 0

    const flows = this.store.db
      .prepare(
        "SELECT date, CASE WHEN kind = 'withdraw' THEN -ABS(amount) WHEN kind = 'deposit' THEN ABS(amount) ELSE amount END amount FROM cash_flows WHERE account_id = ? ORDER BY date ASC"
      )
      .all(accountId) as { date: string; amount: number }[]
    const initial = Number(account.initial_capital || 0)
    const hasManualCash = isReal && account.manual_cash != null
    const manualCash = hasManualCash ? Number(account.manual_cash) : 0
    const latestCloseUpTo = (code: string, date: string): number => {
      const byDate = closes.get(code)
      if (!byDate) return 0
      let found = 0
      for (const [d, close] of [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (d <= date) found = close
        else break
      }
      return found
    }

    let created = 0
    for (const d of tradingDays) {
      let cash = 0
      let mv = 0
      let posCount = 0
      if (trades.length > 0) {
        const qtyMap = new Map<string, number>()
        const lastTradePrice = new Map<string, number>()
        let cumDelta = 0
        let laterDelta = 0
        for (const t of trades) {
          const td = String(t.trade_date)
          if (td <= d) {
            cumDelta += Number(t.cash_delta || 0)
            lastTradePrice.set(t.code, Number(t.price || 0))
            const q = Number(t.quantity || 0)
            if (t.direction === 'buy') qtyMap.set(t.code, (qtyMap.get(t.code) || 0) + q)
            else qtyMap.set(t.code, Math.max(0, (qtyMap.get(t.code) || 0) - q))
          } else {
            laterDelta += Number(t.cash_delta || 0)
          }
        }
        const flowUpTo = flows.filter((f) => f.date <= d).reduce((s, f) => s + Number(f.amount || 0), 0)
        const flowAfter = flows.filter((f) => f.date > d).reduce((s, f) => s + Number(f.amount || 0), 0)
        cash = hasManualCash
          ? Math.max(0, money(manualCash - laterDelta - flowAfter))
          : money(Math.max(0, initial + flowUpTo + cumDelta))
        for (const [code, qty] of qtyMap) {
          if (qty <= 0) continue
          const price =
            latestCloseUpTo(code, d) ||
            lastTradePrice.get(code) ||
            currentPositions.find((p) => p.code === code)?.avg_cost ||
            lastKnownPrice(this.store, code)
          mv += price * qty
          posCount += 1
        }
      } else {
        cash = cashOf(this.store, accountId)
        for (const p of currentPositions) {
          const price = latestCloseUpTo(p.code, d) || p.avg_cost || lastKnownPrice(this.store, p.code)
          mv += price * p.quantity
          posCount += 1
        }
      }
      const benchClose = latestCloseUpTo('sh000300', d) || null
      this.upsertSnapshotForDate(accountId, userId, d, cash, money(mv), {
        benchmarkClose: benchClose,
        positionCount: posCount
      })
      created += 1
    }
    return created
  }

  /**
   * Refresh today's snapshot for every simulated and real-record account with data,
   * and backfill missed recent trading weekdays (safe to run on weekends too).
   */
  async snapshotAll(): Promise<number> {
    const bj = new Date(Date.now() + BEIJING_OFFSET_MS)
    const dow = bj.getUTCDay()
    const isWeekday = dow >= 1 && dow <= 5
    const bjMinutes = bj.getUTCHours() * 60 + bj.getUTCMinutes()
    const canWriteToday = isWeekday && bjMinutes >= 9 * 60 + 25
    const rows = this.store.db
      .prepare("SELECT id, user_id, type FROM accounts WHERE type IN ('simulated', 'real_record')")
      .all() as { id: number; user_id: number; type: string }[]
    let count = 0
    for (const a of rows) {
      try {
        const isReal = a.type === 'real_record'
        count += await this.backfillMissedSnapshots(a.user_id, a.id, isReal)
        const snapCount = Number(
          (
            this.store.db.prepare('SELECT COUNT(*) c FROM account_snapshots WHERE account_id = ?').get(a.id) as {
              c: number
            }
          ).c || 0
        )
        // Avoid writing premature today snapshots between 00:00 and 09:24 Beijing time
        // (or on weekends) using stale prior-day prices, unless the account has no snapshots yet.
        if (!canWriteToday && snapCount > 0) continue
        if (isReal) {
          const positions = (
            this.store.db
              .prepare('SELECT COUNT(*) c FROM positions WHERE account_id = ? AND quantity > 0')
              .get(a.id) as { c: number }
          ).c
          const trades = (
            this.store.db.prepare('SELECT COUNT(*) c FROM trades WHERE account_id = ?').get(a.id) as { c: number }
          ).c
          const cash = cashOf(this.store, a.id)
          if (Number(positions) === 0 && Number(trades) === 0 && cash <= 0) continue
          let summary: AccountSummary
          try {
            const enriched = await this.enrichPositions(a.user_id, a.id)
            summary = enriched.account
          } catch {
            summary = this.summary(a.user_id, a.id)
          }
          this.upsertSnapshot(a.id, a.user_id, summary.cash, summary.marketValue)
          count += 1
          continue
        }
        const r = await this.enrichPositions(a.user_id, a.id)
        // Never write a stale quote over an existing official equity curve.
        if (r.account.quoteStale && snapCount > 0) continue
        this.upsertSnapshot(a.id, a.user_id, r.account.cash, r.account.marketValue)
        count += 1
      } catch {
        /* keep other accounts going */
      }
    }
    return count
  }

  async enrichPositions(userId: number, accountId: number): Promise<{ account: AccountSummary; quotes: Quote[] }> {
    const s = this.summary(userId, accountId)
    const quotes = await this.market.getQuotes(s.positions.map((p) => p.code), { maxAgeMs: 15_000 })
    const qmap = new Map(quotes.map((q) => [q.code, q]))
    const { marketValue } = this.applyQuoteValues(accountId, s.positions, qmap)
    s.marketValue = marketValue
    s.totalAssets = money(s.cash + marketValue)
    s.todayPnl = money(
      s.positions.reduce((acc, p) => acc + (p.today_pnl || 0), 0) + this.todayRealizedPnl(accountId)
    )
    const base = this.previousCapitalBase(accountId, s.initialCapital)
    s.todayPnlPct = base ? money((s.todayPnl / base) * 100) : 0
    if (s.type === 'real_record' && s.initialCapital === 0) {
      const unrealized = s.positions.reduce((acc, p) => acc + Number(p.unrealized_pnl || 0), 0)
      const realized = this.realizedPnl(accountId)
      const costBasis = s.positions.reduce((acc, p) => acc + Number(p.avg_cost || 0) * Number(p.quantity || 0), 0)
      s.totalPnl = money(unrealized + realized)
      s.totalPnlPct = costBasis > 0 ? money((s.totalPnl / costBasis) * 100) : 0
    } else {
      const netFlows = s.type === 'real_record' ? this.netCashFlows(accountId) : 0
      s.totalPnl = money(s.totalAssets - s.initialCapital - netFlows)
      s.totalPnlPct = s.initialCapital ? money((s.totalPnl / s.initialCapital) * 100) : 0
    }
    s.quoteStale = quotes.some((q) => !!q.stale)
    s.quoteTime = quotes
      .map((q) => String(q.time || ''))
      .filter(Boolean)
      .sort()
      .pop()
    return { account: s, quotes }
  }

  async overview(userId: number): Promise<{
    accounts: AccountSummary[]
    indices: Quote[]
    market: ReturnType<typeof import('./market').marketStatus>
  }> {
    const accounts = this.accounts(userId)
    // Pre-warm position and index quotes in a single batch so enrichPositions
    // and market.indices hit cache instead of serializing 3 upstream roundtrips.
    const warmCodes = [...new Set([...accounts.flatMap((a) => a.positions.map((p) => p.code)), ...INDEX_CODES])]
    if (warmCodes.length) {
      await this.market.getQuotes(warmCodes, { maxAgeMs: 15_000 }).catch(() => [])
    }
    const enriched: AccountSummary[] = []
    for (const a of accounts) {
      try {
        const r = await this.enrichPositions(userId, a.id)
        enriched.push(r.account)
      } catch {
        enriched.push(a)
      }
    }
    const indices = await this.market.indices()
    return { accounts: enriched, indices, market: marketStatus() }
  }
}

// ---------------------------------------------------------------------------
// Standalone ledger/curve helpers (no MarketService dependency) so performance
// views can rebuild a real-account curve from cached bars on demand.
// ---------------------------------------------------------------------------

/** Latest trustworthy price for a code: live quote cache first, then daily close. */
function lastKnownPrice(store: Store, code: string): number {
  const cached = store.db
    .prepare('SELECT payload FROM quote_cache WHERE code = ?')
    .get(code) as { payload: string } | undefined
  if (cached) {
    try {
      const q = JSON.parse(cached.payload) as Quote
      if (q.price > 0) return q.price
    } catch {
      /* ignore corrupt cache rows */
    }
  }
  const day = store.db
    .prepare("SELECT close FROM klines WHERE code = ? AND period = 'day' ORDER BY ts DESC LIMIT 1")
    .get(code) as { close: number } | undefined
  if (day?.close) return day.close
  const legacy = store.db
    .prepare("SELECT close FROM klines WHERE code = ? AND period LIKE 'day:%' ORDER BY ts DESC LIMIT 1")
    .get(code) as { close: number } | undefined
  return legacy?.close || 0
}

/**
 * Load cached daily closes with strict period isolation: canonical 'day' bars win.
 * Legacy 'day:...' adjusted bars are used per-code only when that code has no
 * canonical 'day' rows at all, so 'day:0' can never overwrite 'day'.
 */
export function loadDailyCloses(
  store: Store,
  codes: string[],
  upTo: string
): Map<string, Map<string, number>> {
  const closes = new Map<string, Map<string, number>>()
  const unique = [...new Set(codes.filter(Boolean))]
  if (!unique.length) return closes
  const placeholders = unique.map(() => '?').join(',')
  const addRows = (rows: { code: string; ts: number; close: number }[]): void => {
    for (const bar of rows) {
      const date = bjDate(bar.ts)
      if (date > upTo) continue
      const close = Number(bar.close)
      if (!(close > 0)) continue
      const byDate = closes.get(bar.code) || new Map<string, number>()
      byDate.set(date, close)
      closes.set(bar.code, byDate)
    }
  }
  const dayRows = store.db
    .prepare(
      `SELECT code, ts, close FROM klines WHERE code IN (${placeholders}) AND period = 'day' ORDER BY ts ASC`
    )
    .all(...unique) as { code: string; ts: number; close: number }[]
  addRows(dayRows)
  const missing = unique.filter((code) => !(closes.get(code)?.size))
  if (missing.length) {
    const legacyPlaceholders = missing.map(() => '?').join(',')
    const legacyRows = store.db
      .prepare(
        `SELECT code, ts, close FROM klines WHERE code IN (${legacyPlaceholders}) AND period LIKE 'day:%' ORDER BY ts ASC`
      )
      .all(...missing) as { code: string; ts: number; close: number }[]
    addRows(legacyRows)
  }
  return closes
}

function snapshotUpsert(store: Store) {
  return store.db.prepare(
    `INSERT INTO account_snapshots (account_id, user_id, date, total_capital, cash, market_value, daily_pnl, daily_pnl_pct, total_pnl, total_pnl_pct, max_drawdown, position_count, benchmark_close, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id, date) DO UPDATE SET total_capital=excluded.total_capital, cash=excluded.cash, market_value=excluded.market_value, daily_pnl=excluded.daily_pnl, daily_pnl_pct=excluded.daily_pnl_pct, total_pnl=excluded.total_pnl, total_pnl_pct=excluded.total_pnl_pct, max_drawdown=excluded.max_drawdown, position_count=excluded.position_count, benchmark_close=excluded.benchmark_close`
  )
}

/**
 * Rebuild a real-record account equity curve from cached daily bars and the
 * immutable ledger. Falls back to a two-point holdings curve when there is no
 * trade history so "holdings-only" accounts still render a visible line.
 */
export function rebuildRealSnapshots(store: Store, userId: number, accountId: number): number {
  const account = store.db
    .prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?')
    .get(accountId, userId) as Record<string, unknown> | undefined
  if (!account) throw new Error('账户不存在')
  if (String(account.type) !== 'real_record') throw new Error('只有真实记录账户可以回填净值曲线')
  const initial = Number(account.initial_capital || 0)
  const todayStr = today()
  const trades = store.db
    .prepare('SELECT * FROM trades WHERE account_id = ? AND user_id = ? ORDER BY traded_at ASC, id ASC')
    .all(accountId, userId) as TradeRow[]
  if (!trades.length) return rebuildHoldingsSnapshots(store, userId, accountId)

  const sortedTrades = [...trades].sort(
    (a, b) =>
      String(a.trade_date).localeCompare(String(b.trade_date)) ||
      String(a.traded_at).localeCompare(String(b.traded_at)) ||
      a.id - b.id
  )
  const firstTradeDate = String(sortedTrades[0].trade_date || todayStr)
  const codes = [...new Set(sortedTrades.map((t) => t.code))]
  const allCodes = [...new Set([...codes, 'sh000300'])]
  const closes = loadDailyCloses(store, allCodes, todayStr)
  const dateSet = new Set<string>()
  for (const byDate of closes.values()) for (const date of byDate.keys()) dateSet.add(date)
  for (const t of sortedTrades) dateSet.add(String(t.trade_date))
  dateSet.add(todayStr)
  const dates = [...dateSet].filter((d) => d >= firstTradeDate && d <= todayStr).sort()
  if (!dates.length) dates.push(todayStr)

  const flowRows = store.db
    .prepare(
      "SELECT date, CASE WHEN kind = 'withdraw' THEN -ABS(amount) WHEN kind = 'deposit' THEN ABS(amount) ELSE amount END amount FROM cash_flows WHERE account_id = ? ORDER BY date ASC"
    )
    .all(accountId) as { date: string; amount: number }[]
  const upsert = snapshotUpsert(store)
  const qtyMap = new Map<string, number>()
  const lastTradePrice = new Map<string, number>()
  const lastClose = new Map<string, number>()
  let cumDelta = 0
  let peakOutlay = 0
  let flowApplied = 0
  let flowIdx = 0
  let tradeIdx = 0
  let lastBench: number | null = null
  let prevTotal: number | null = null
  let peakTotal = 0
  let worstDd = 0
  let created = 0
  store.tx(() => {
    store.db
      .prepare('DELETE FROM account_snapshots WHERE account_id = ? AND (date < ? OR date > ?)')
      .run(accountId, firstTradeDate, todayStr)
    for (const date of dates) {
      while (flowIdx < flowRows.length && flowRows[flowIdx].date <= date) {
        flowApplied += Number(flowRows[flowIdx].amount || 0)
        flowIdx += 1
      }
      while (tradeIdx < sortedTrades.length && String(sortedTrades[tradeIdx].trade_date) <= date) {
        const t = sortedTrades[tradeIdx]
        const qty = Number(t.quantity)
        cumDelta += Number(t.cash_delta)
        peakOutlay = Math.max(peakOutlay, -cumDelta)
        lastTradePrice.set(t.code, Number(t.price))
        if (t.direction === 'buy') qtyMap.set(t.code, (qtyMap.get(t.code) || 0) + qty)
        else qtyMap.set(t.code, Math.max(0, (qtyMap.get(t.code) || 0) - qty))
        tradeIdx += 1
      }
      for (const code of allCodes) {
        const close = closes.get(code)?.get(date)
        if (close != null && close > 0) {
          lastClose.set(code, close)
          if (code === 'sh000300') lastBench = close
        }
      }
      const funded = initial > 0 ? initial : Math.max(0, peakOutlay)
      const cash = Math.max(0, funded + flowApplied + cumDelta)
      let marketValue = 0
      let positionCount = 0
      for (const [code, qty] of qtyMap) {
        if (qty <= 0) continue
        const price = lastClose.get(code) ?? lastTradePrice.get(code) ?? 0
        marketValue += price * qty
        positionCount += 1
      }
      marketValue = money(marketValue)
      const total = money(cash + marketValue)
      const capitalBase = funded + flowApplied
      const totalPnl = money(total - capitalBase)
      const totalPnlPct = capitalBase > 0 ? money((totalPnl / capitalBase) * 100) : 0
      const dailyPnl = prevTotal != null ? money(total - prevTotal) : 0
      const dailyPnlPct = prevTotal != null && prevTotal > 0 ? money(((total - prevTotal) / prevTotal) * 100) : 0
      peakTotal = Math.max(peakTotal, total)
      const dd = peakTotal > 0 ? money((total / peakTotal - 1) * 100) : 0
      worstDd = Math.min(worstDd, dd)
      upsert.run(
        accountId,
        userId,
        date,
        total,
        money(cash),
        marketValue,
        dailyPnl,
        dailyPnlPct,
        totalPnl,
        totalPnlPct,
        money(worstDd),
        positionCount,
        lastBench,
        nowIso()
      )
      prevTotal = total
      created += 1
    }
  })
  return created
}

function rebuildHoldingsSnapshots(store: Store, userId: number, accountId: number): number {
  const todayStr = today()
  const upsert = snapshotUpsert(store)
  const positions = store.db
    .prepare('SELECT * FROM positions WHERE account_id = ? AND quantity > 0 ORDER BY market_value DESC')
    .all(accountId) as PositionRow[]
  const cash = cashOf(store, accountId)
  const account = store.db
    .prepare('SELECT initial_capital FROM accounts WHERE id = ? AND user_id = ?')
    .get(accountId, userId) as { initial_capital: number } | undefined
  const initial = Number(account?.initial_capital || 0)
  const write = (
    date: string,
    total: number,
    marketValue: number,
    dailyPnl: number,
    dailyPnlPct: number,
    totalPnl: number,
    totalPnlPct: number,
    maxDd: number,
    benchmark: number | null
  ): void => {
    upsert.run(
      accountId,
      userId,
      date,
      money(total),
      money(cash),
      money(marketValue),
      money(dailyPnl),
      money(dailyPnlPct),
      money(totalPnl),
      money(totalPnlPct),
      money(maxDd),
      positions.length,
      benchmark,
      nowIso()
    )
  }
  if (!positions.length) {
    const mvRow = store.db
      .prepare('SELECT COALESCE(SUM(market_value), 0) v FROM positions WHERE account_id = ?')
      .get(accountId) as { v: number }
    const marketValue = money(Number(mvRow?.v || 0))
    const total = money(cash + marketValue)
    write(todayStr, total, marketValue, 0, 0, total - initial, initial > 0 ? ((total - initial) / initial) * 100 : 0, 0, null)
    return 1
  }

  const codes = [...new Set([...positions.map((p) => p.code), 'sh000300'])]
  const closes = loadDailyCloses(store, codes, todayStr)
  const costBasisTotal = positions.reduce((s, p) => s + Number(p.avg_cost || 0) * Number(p.quantity || 0), 0)
  const capitalBase = initial > 0 ? initial : money(costBasisTotal + cash)
  const hasKlines = [...closes.values()].some((m) => m.size > 0)
  const liveMarketValue = money(
    positions.reduce((s, p) => {
      const price = lastKnownPrice(store, p.code) || Number(p.avg_cost || 0)
      return s + price * Number(p.quantity || 0)
    }, 0)
  )
  const liveTotal = money(cash + liveMarketValue)

  if (!hasKlines) {
    // Offline / fresh account: an inception baseline plus today's live point so the
    // curve is always visible instead of a single invisible dot.
    const yesterday = bjDate(Date.now() - 86400000)
    write(yesterday, capitalBase, Math.max(0, capitalBase - cash), 0, 0, 0, 0, 0, null)
    const dailyPnl = money(liveTotal - capitalBase)
    const dailyPct = capitalBase > 0 ? (dailyPnl / capitalBase) * 100 : 0
    write(todayStr, liveTotal, liveMarketValue, dailyPnl, dailyPct, dailyPnl, dailyPct, dailyPct < 0 ? dailyPct : 0, null)
    return 2
  }

  let dates: string[] = []
  const sim = store.db
    .prepare("SELECT id FROM accounts WHERE user_id = ? AND type = 'simulated' ORDER BY id LIMIT 1")
    .get(userId) as { id: number } | undefined
  if (sim) {
    const rows = store.db
      .prepare('SELECT date FROM account_snapshots WHERE account_id = ? AND date <= ? ORDER BY date ASC')
      .all(sim.id, todayStr) as { date: string }[]
    if (rows.length) dates = rows.map((r) => r.date).slice(-90)
  }
  if (!dates.length) {
    const set = new Set<string>()
    for (const byDate of closes.values()) for (const date of byDate.keys()) if (date <= todayStr) set.add(date)
    dates = [...set].sort().slice(-60)
  }
  const todayDow = new Date(`${todayStr}T00:00:00Z`).getUTCDay()
  const isTodayWeekday = todayDow >= 1 && todayDow <= 5
  if (isTodayWeekday || dates.length < 2) {
    dates.push(todayStr)
  }
  dates = [...new Set(dates)].filter((d) => d <= todayStr).sort()
  if (dates.length < 2) dates.unshift(bjDate(Date.now() - 86400000))

  const seriesByCode = new Map<string, [string, number][]>()
  for (const [code, byDate] of closes) {
    seriesByCode.set(code, [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0])))
  }
  const valueOn = (date: string, useLive: boolean): number => {
    if (useLive) return liveMarketValue
    return money(
      positions.reduce((s, p) => {
        const arr = seriesByCode.get(p.code)
        let price = Number(p.avg_cost || 0)
        if (arr && arr.length) {
          for (const [d, close] of arr) {
            if (d <= date) price = close
            else break
          }
        } else {
          price = lastKnownPrice(store, p.code) || price
        }
        return s + price * Number(p.quantity || 0)
      }, 0)
    )
  }
  const benchOn = (date: string): number | null => {
    const arr = seriesByCode.get('sh000300')
    if (!arr) return null
    let bench: number | null = null
    for (const [d, close] of arr) {
      if (d <= date) bench = close
      else break
    }
    return bench
  }

  let prev: number | null = null
  let peak = 0
  let worst = 0
  let created = 0
  for (let i = 0; i < dates.length; i += 1) {
    const date = dates[i]
    const useLive = i === dates.length - 1 && date === todayStr && isTodayWeekday
    const marketValue = valueOn(date, useLive)
    const total = useLive ? liveTotal : money(cash + marketValue)
    const dailyPnl = prev != null ? money(total - prev) : 0
    const dailyPct = prev != null && prev > 0 ? money(((total - prev) / prev) * 100) : 0
    const totalPnl = money(total - capitalBase)
    const totalPct = capitalBase > 0 ? money((totalPnl / capitalBase) * 100) : 0
    peak = Math.max(peak, total)
    const dd = peak > 0 ? money((total / peak - 1) * 100) : 0
    worst = Math.min(worst, dd)
    write(date, total, marketValue, dailyPnl, dailyPct, totalPnl, totalPct, worst, benchOn(date))
    prev = total
    created += 1
  }
  return created
}
