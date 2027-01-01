import iconv from 'iconv-lite'
import { Store } from './db'
import { bjDate, bjDateTime, money, nowIso, round, safeJsonParse } from './util'

export interface Quote {
  code: string
  name: string
  price: number
  prevClose: number
  open: number
  high: number
  low: number
  change: number
  changePct: number
  volume: number
  amount: number
  turnover: number | null
  pe: number | null
  pb: number | null
  marketCap: number | null
  time: string
  source: 'tencent' | 'sina' | 'local' | 'cache'
  stale: boolean
}

export interface Candle {
  ts: number
  time: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  amount: number
}

/** Daily bars (and their adjust variants such as day:0) are date-only. */
export function isDailyPeriod(period: string): boolean {
  return period === 'day' || period.startsWith('day:')
}

/** Beijing-midnight timestamp for the calendar day a bar belongs to. */
export function dailyBarTs(ts: number): number {
  const t = Date.parse(`${bjDate(ts)}T00:00:00+08:00`)
  return Number.isFinite(t) ? t : ts
}

/**
 * Collapse daily bars to one row per trading day, keyed at Beijing midnight.
 * When both a legacy off-midnight row and a normalized row exist, the row that
 * is already at midnight wins (it is the newer, adjustment-consistent feed).
 */
export function dedupeDailyCandles(candles: Candle[]): Candle[] {
  const byDay = new Map<number, { candle: Candle; exact: boolean }>()
  for (const c of candles) {
    const ts = dailyBarTs(c.ts)
    const exact = ts === c.ts
    const current = byDay.get(ts)
    if (!current || (!current.exact && exact)) byDay.set(ts, { candle: { ...c, ts }, exact })
  }
  return [...byDay.values()].map((v) => v.candle).sort((a, b) => a.ts - b.ts)
}

const PERIOD_MAP: Record<string, { em: string; label: string }> = {
  day: { em: '101', label: '日K' },  week: { em: '102', label: '周K' },
  month: { em: '103', label: '月K' },
  '60m': { em: '60', label: '60分' },
  '30m': { em: '30', label: '30分' },
  '15m': { em: '15', label: '15分' },
  '5m': { em: '5', label: '5分' },
  '1m': { em: '1', label: '1分' }
}

export const INDEX_CODES = ['sh000001', 'sz399001', 'sz399006', 'sh000688', 'sh000300']

export function normalizeCode(input: string): string {
  let c = String(input || '').trim().toLowerCase()
  if (!c) return ''
  c = c.replace(/^(\d{4,6})\.(sh|sz|bj|hk)$/i, (_, num, m) => `${m.toLowerCase()}${num}`)
  if (/^(sh|sz|bj|hk)\d{5,6}$/.test(c)) return c
  if (/^\d{6}$/.test(c)) {
    if (/^(600|601|603|605|688|689|900|5\d{5}|110|111|113|118)/.test(c)) return 'sh' + c
    if (/^(000|001|002|003|300|301|159|200|12\d{4})/.test(c)) return 'sz' + c
    if (/^(430|83|87|88|92)/.test(c)) return 'bj' + c
    return 'sz' + c
  }
  if (/^[a-z]{1,2}\d{4,6}$/.test(c)) return c
  return c
}

export function marketOf(code: string): 'sh' | 'sz' | 'bj' | 'hk' | 'other' {
  if (code.startsWith('sh')) return 'sh'
  if (code.startsWith('sz')) return 'sz'
  if (code.startsWith('bj')) return 'bj'
  if (code.startsWith('hk')) return 'hk'
  return 'other'
}

export function secidOf(code: string): string {
  const m = marketOf(code)
  const num = code.replace(/^[a-z]+/, '')
  if (m === 'sh') return `1.${num}`
  if (m === 'hk') return `116.${num}`
  return `0.${num}`
}

export function marketStatus(now = new Date()): { open: boolean; label: string; beijingTime: string } {
  const t = new Date(now.getTime() + 8 * 3600_000)
  const day = t.getUTCDay()
  const minutes = t.getUTCHours() * 60 + t.getUTCMinutes()
  const weekday = day >= 1 && day <= 5
  const morning = minutes >= 570 && minutes <= 690
  const afternoon = minutes >= 780 && minutes <= 900
  const open = weekday && (morning || afternoon)
  const lunch = weekday && minutes > 690 && minutes < 780
  const preOpen = weekday && minutes < 570
  let label = '已收盘'
  if (open) label = morning ? '交易中 · 上午' : '交易中 · 下午'
  else if (!weekday) label = '周末休市'
  else if (lunch) label = '午间休市'
  else if (preOpen) label = '未开盘'
  return {
    open,
    label,
    beijingTime: `${bjDate(now)} ${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`
  }
}

function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function parseTencent(body: string, stocks: Map<string, string>): Quote[] {
  const out: Quote[] = []
  const re = /v_([a-z]{2}\d{5,6})="([^"]*)"/g
  for (const m of body.matchAll(re)) {
    const code = m[1]
    const f = m[2].split('~')
    if (f.length < 35 || !f[3]) continue
    const price = num(f[3])
    const prev = num(f[4])
    const timeRaw = f[30] || ''
    const time =
      timeRaw.length >= 14
        ? `${timeRaw.slice(0, 4)}-${timeRaw.slice(4, 6)}-${timeRaw.slice(6, 8)} ${timeRaw.slice(8, 10)}:${timeRaw.slice(10, 12)}:${timeRaw.slice(12, 14)}`
        : timeRaw
    out.push({
      code,
      name: f[1] || stocks.get(code) || code,
      price,
      prevClose: prev,
      open: num(f[5]),
      high: num(f[33]),
      low: num(f[34]),
      change: num(f[31]) || price - prev,
      changePct: num(f[32]),
      // Tencent reports volume in lots (手); normalize to shares to match Eastmoney/Sina.
      volume: num(f[36] || f[6]) * 100,
      amount: num(f[37]) * 10000,
      turnover: f[38] ? num(f[38]) : null,
      pe: f[39] ? num(f[39]) : null,
      pb: f[46] ? num(f[46]) : null,
      marketCap: f[45] ? num(f[45]) * 100000000 : null,
      time,
      source: 'tencent',
      stale: false
    })
  }
  return out
}

function parseSina(body: string, stocks: Map<string, string>): Quote[] {
  const out: Quote[] = []
  const re = /var hq_str_([a-z]{2}\d{5,6})="([^"]*)"/g
  for (const m of body.matchAll(re)) {
    const code = m[1]
    const f = m[2].split(',')
    if (f.length < 32 || !f[3]) continue
    const price = num(f[3])
    const prev = num(f[2])
    out.push({
      code,
      name: f[0] || stocks.get(code) || code,
      price,
      prevClose: prev,
      open: num(f[1]),
      high: num(f[4]),
      low: num(f[5]),
      change: price - prev,
      changePct: prev ? (price / prev - 1) * 100 : 0,
      volume: num(f[8]),
      amount: num(f[9]),
      turnover: null,
      pe: null,
      pb: null,
      marketCap: null,
      time: `${f[30]} ${f[31]}`,
      source: 'sina',
      stale: false
    })
  }
  return out
}

export class MarketService {
  store: Store
  private klineFetchedAt = new Map<string, number>()

  constructor(store: Store) {
    this.store = store
  }

  private stockNames(codes: string[]): Map<string, string> {
    const map = new Map<string, string>()
    if (!codes.length) return map
    const placeholders = codes.map(() => '?').join(',')
    const rows = this.store.db
      .prepare(`SELECT code, name FROM stock_meta WHERE code IN (${placeholders})`)
      .all(...codes) as { code: string; name: string }[]
    for (const r of rows) map.set(r.code, r.name)
    return map
  }

  private cachedQuotes(codes: string[], maxAgeMs: number): Map<string, Quote> {
    const map = new Map<string, Quote>()
    if (!codes.length) return map
    const placeholders = codes.map(() => '?').join(',')
    const rows = this.store.db
      .prepare(`SELECT code, payload, fetched_at FROM quote_cache WHERE code IN (${placeholders})`)
      .all(...codes) as { code: string; payload: string; fetched_at: string }[]
    const now = Date.now()
    for (const r of rows) {
      const fetched = Date.parse(r.fetched_at)
      if (Number.isFinite(fetched) && now - fetched <= maxAgeMs) {
        const q = safeJsonParse<Quote | null>(r.payload, null)
        if (q) map.set(r.code, { ...q, source: 'cache', stale: false })
      }
    }
    return map
  }

  private localQuotes(codes: string[], names: Map<string, string>): Map<string, Quote> {
    const map = new Map<string, Quote>()
    for (const code of codes) {
      const k = this.store.db
        .prepare('SELECT ts, close FROM klines WHERE code = ? AND period = ? ORDER BY ts DESC LIMIT 2')
        .all(code, 'day') as { ts: number; close: number }[]
      if (k.length) {
        const price = k[0].close
        const prev = k[1]?.close || price
        map.set(code, {
          code,
          name: names.get(code) || code,
          price,
          prevClose: prev,
          open: price,
          high: price,
          low: price,
          change: price - prev,
          changePct: prev ? (price / prev - 1) * 100 : 0,
          volume: 0,
          amount: 0,
          turnover: null,
          pe: null,
          pb: null,
          marketCap: null,
          time: bjDateTime(k[0].ts),
          source: 'local',
          stale: true
        })
      }
    }
    return map
  }

  private saveQuotes(quotes: Quote[]): void {
    const stmt = this.store.db.prepare(
      'INSERT INTO quote_cache (code, payload, fetched_at, source) VALUES (?, ?, ?, ?) ON CONFLICT(code) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at, source = excluded.source'
    )
    this.store.tx(() => {
      for (const q of quotes) stmt.run(q.code, JSON.stringify(q), nowIso(), q.source)
    })
  }

  async getQuotes(input: string[], opts: { force?: boolean; maxAgeMs?: number } = {}): Promise<Quote[]> {
    const codes = [...new Set(input.map(normalizeCode).filter((c) => /^[a-z]{2}\d{5,6}$/.test(c)))]
    if (!codes.length) return []
    const maxAge = opts.maxAgeMs ?? 20_000
    const names = this.stockNames(codes)
    const result = new Map<string, Quote>()
    if (!opts.force) {
      for (const [k, v] of this.cachedQuotes(codes, maxAge)) result.set(k, v)
    }
    const missing = codes.filter((c) => !result.has(c))
    if (missing.length) {
      let fetched: Quote[] = []
      const chunkSize = 60
      for (let i = 0; i < missing.length; i += chunkSize) {
        const chunk = missing.slice(i, i + chunkSize)
        let part: Quote[] = []
        try {
          const u = new URL('https://qt.gtimg.cn/')
          u.pathname = `/q=${chunk.map((c) => encodeURIComponent(c)).join(',')}`
          const res = await fetch(u, {
            signal: AbortSignal.timeout(4500),
            headers: { 'User-Agent': 'Mozilla/5.0 KairodenMarkets/0.1', Referer: 'https://gu.qq.com/' }
          })
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer())
            part = parseTencent(iconv.decode(buf, 'gbk'), names)
          }
        } catch {
          /* fall through */
        }
        if (!part.length) {
          try {
            const u = new URL('https://hq.sinajs.cn/')
            u.pathname = `/list=${chunk.map((c) => encodeURIComponent(c)).join(',')}`
            const res = await fetch(u, {
              signal: AbortSignal.timeout(4500),
              headers: { 'User-Agent': 'Mozilla/5.0 KairodenMarkets/0.1', Referer: 'https://finance.sina.com.cn/' }
            })
            if (res.ok) {
              const buf = Buffer.from(await res.arrayBuffer())
              part = parseSina(iconv.decode(buf, 'gbk'), names)
            }
          } catch {
            /* fall through */
          }
        }
        fetched.push(...part)
      }
      if (fetched.length) this.saveQuotes(fetched)
      for (const q of fetched) result.set(q.code, q)
      const still = missing.filter((c) => !result.has(c))
      if (still.length) {
        const stale = this.cachedQuotes(still, 24 * 3600_000)
        for (const [k, v] of stale) result.set(k, { ...v, source: 'cache', stale: true })
        const local = this.localQuotes(
          still.filter((c) => !result.has(c)),
          names
        )
        for (const [k, v] of local) result.set(k, v)
      }
    }
    return codes.map((c) => result.get(c)).filter((q): q is Quote => !!q)
  }

  async getQuote(code: string, force = false): Promise<Quote | null> {
    const q = await this.getQuotes([code], { force })
    return q[0] || null
  }

  private saveCandles(code: string, period: string, candles: Candle[]): void {
    const stmt = this.store.db.prepare(
      'INSERT INTO klines (code, period, ts, open, high, low, close, volume, turnover) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(code, period, ts) DO UPDATE SET open=excluded.open, high=excluded.high, low=excluded.low, close=excluded.close, volume=excluded.volume, turnover=excluded.turnover'
    )
    // Daily bars are date-only. Older builds stored some feeds at 08:00 Beijing
    // (UTC midnight parsed without the +08 offset), which produced a second
    // candle for the same trading day. Normalize at the write boundary so the
    // primary key can collapse them.
    const rows = isDailyPeriod(period) ? dedupeDailyCandles(candles) : candles
    this.store.tx(() => {
      for (const c of rows) {
        stmt.run(code, period, c.ts, c.open, c.high, c.low, c.close, c.volume, c.amount)
      }
    })
  }

  private parseCandleTime(raw: string): number {
    const s = raw.trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(`${s}T00:00:00+08:00`)
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) {
      return Date.parse(`${s.replace(' ', 'T')}${s.length === 16 ? ':00' : ''}+08:00`)
    }
    if (/^\d{8}$/.test(s)) return Date.parse(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T00:00:00+08:00`)
    if (/^\d{12}$/.test(s)) {
      return Date.parse(
        `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:00+08:00`
      )
    }
    return Date.parse(s)
  }

  /** Eastmoney is kept as a fallback source; Tencent/Sina are the primary feeds. */
  private async fetchEastmoneyKline(code: string, period: string, adjust = 1, limit = 600): Promise<Candle[]> {
    const p = PERIOD_MAP[period] || PERIOD_MAP.day
    const u = new URL('https://push2his.eastmoney.com/api/qt/stock/kline/get')
    u.searchParams.set('secid', secidOf(code))
    u.searchParams.set('klt', p.em)
    u.searchParams.set('fqt', String(adjust))
    u.searchParams.set('lmt', String(Math.max(1, Math.min(20000, limit))))
    u.searchParams.set('end', '20500101')
    u.searchParams.set('fields1', 'f1,f2,f3,f4,f5,f6')
    u.searchParams.set('fields2', 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61')
    const res = await fetch(u, {
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'Mozilla/5.0 KairodenMarkets/0.1', Referer: 'https://quote.eastmoney.com/' }
    })
    if (!res.ok) throw new Error(`行情源返回 ${res.status}`)
    const json = (await res.json()) as { data?: { klines?: string[] } }
    const lines = json.data?.klines || []
    const out: Candle[] = []
    for (const line of lines) {
      const f = line.split(',')
      if (f.length < 7) continue
      const ts = this.parseCandleTime(f[0])
      if (!Number.isFinite(ts)) continue
      out.push({
        ts,
        time: f[0],
        open: num(f[1]),
        close: num(f[2]),
        high: num(f[3]),
        low: num(f[4]),
        volume: num(f[5]),
        amount: num(f[6])
      })
    }
    return out
  }

  private tencentFq(adjust: number): { fq: string; key: string } {
    if (adjust === 2) return { fq: 'hfq', key: 'hfqday' }
    if (adjust === 1) return { fq: 'qfq', key: 'qfqday' }
    return { fq: '', key: 'day' }
  }

  private parseTencentDailyRow(row: unknown[]): Candle | null {
    if (!Array.isArray(row) || row.length < 6) return null
    const date = String(row[0] || '')
    const ts = this.parseCandleTime(date)
    if (!Number.isFinite(ts)) return null
    const open = num(row[1])
    const close = num(row[2])
    const high = num(row[3])
    const low = num(row[4])
    const volume = num(row[5])
    if (![open, close, high, low].every((v) => Number.isFinite(v))) return null
    return {
      ts,
      time: date,
      open,
      high,
      low,
      close,
      volume,
      // Tencent's daily payload has no amount field. Volume is in lots, so this
      // approximation (lots -> shares * price) is only used for display/sorting.
      amount: money(volume * 100 * close)
    }
  }

  private dayBefore(date: string): string {
    const t = Date.parse(`${date}T00:00:00+08:00`)
    if (!Number.isFinite(t)) return ''
    return bjDate(t - 86400_000)
  }

  /**
   * Tencent caps one response at ~640 daily bars, so full history is assembled by
   * walking backwards with date windows. This is how the chart gets the complete
   * listing history instead of just the last few hundred sessions.
   */
  async fetchTencentDaily(code: string, adjust = 1, limit = 20000): Promise<Candle[]> {
    const { fq, key } = this.tencentFq(adjust)
    const target = Math.max(20, Math.min(30000, limit))
    const out: Candle[] = []
    const seen = new Set<string>()
    let end = ''
    for (let page = 0; page < 60 && out.length < target; page++) {
      const param = end
        ? `${code},day,1990-01-01,${end},640,${fq}`
        : `${code},day,,,640,${fq}`
      const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${param}`
      let rows: unknown[] = []
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(12000),
          headers: { 'User-Agent': 'Mozilla/5.0 KairodenMarkets/0.1', Referer: 'https://gu.qq.com/' }
        })
        if (!res.ok) break
        const json = (await res.json()) as { data?: Record<string, Record<string, unknown>> }
        const block = json.data?.[code] || {}
        // Indices do not have forward/backward adjustment factors on Tencent (only `day`).
        // Stocks must never mix unadjusted `block.day` rows under a qfq/hfq cache key.
        const list = INDEX_CODES.includes(code) ? (block.day ?? block[key]) : block[key]
        if (Array.isArray(list)) rows = list as unknown[]
      } catch {
        break
      }
      if (!rows.length) break
      const parsed = rows
        .map((r) => this.parseTencentDailyRow(r as unknown[]))
        .filter((c): c is Candle => !!c)
        .sort((a, b) => a.ts - b.ts)
      let added = 0
      for (const c of parsed) {
        if (seen.has(c.time)) continue
        seen.add(c.time)
        out.push(c)
        added++
      }
      const earliest = parsed[0]?.time
      if (added === 0 || !earliest || parsed.length < 2) break
      if (earliest <= '1990-01-05') break
      const prev = this.dayBefore(earliest)
      if (!prev || prev >= earliest) break
      end = prev
      if (out.length < target && rows.length < 640) break
    }
    out.sort((a, b) => a.ts - b.ts)
    return out.slice(-target)
  }

  private parseSinaIntraday(text: string): Candle[] {
    const m = text.match(/\((\[[\s\S]*\])\)/)
    if (!m) return []
    let rows: Record<string, string>[]
    try {
      rows = JSON.parse(m[1]) as Record<string, string>[]
    } catch {
      return []
    }
    const out: Candle[] = []
    for (const r of rows) {
      const ts = this.parseCandleTime(String(r.day || ''))
      if (!Number.isFinite(ts)) continue
      out.push({
        ts,
        time: String(r.day || ''),
        open: num(r.open),
        high: num(r.high),
        low: num(r.low),
        close: num(r.close),
        volume: num(r.volume),
        amount: num(r.amount)
      })
    }
    return out
  }

  private async fetchSinaIntraday(code: string, period: string, limit: number): Promise<Candle[]> {
    const scale = period.replace('m', '')
    const datalen = Math.max(20, Math.min(1023, limit))
    const url = `https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_data=/CN_MarketDataService.getKLineData?symbol=${code}&scale=${scale}&ma=no&datalen=${datalen}`
    const res = await fetch(url, {
      signal: AbortSignal.timeout(12000),
      headers: { 'User-Agent': 'Mozilla/5.0 KairodenMarkets/0.1', Referer: 'https://finance.sina.com.cn/' }
    })
    if (!res.ok) return []
    return this.parseSinaIntraday(await res.text())
  }

  private async fetchTencentIntraday(code: string, period: string, limit: number): Promise<Candle[]> {
    const url = `https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${code},${period},,${Math.max(20, Math.min(800, limit))}`
    const res = await fetch(url, {
      signal: AbortSignal.timeout(12000),
      headers: { 'User-Agent': 'Mozilla/5.0 KairodenMarkets/0.1', Referer: 'https://gu.qq.com/' }
    })
    if (!res.ok) return []
    const json = (await res.json()) as { data?: Record<string, Record<string, unknown>> }
    const rows = json.data?.[code]?.[period]
    if (!Array.isArray(rows)) return []
    const out: Candle[] = []
    for (const raw of rows as unknown[][]) {
      if (!Array.isArray(raw) || raw.length < 6) continue
      const ts = this.parseCandleTime(String(raw[0] || ''))
      if (!Number.isFinite(ts)) continue
      out.push({
        ts,
        time: String(raw[0] || ''),
        open: num(raw[1]),
        close: num(raw[2]),
        high: num(raw[3]),
        low: num(raw[4]),
        volume: num(raw[5]),
        amount: num(raw[7] || 0)
      })
    }
    return out
  }

  async fetchRemoteKline(code: string, period: string, adjust = 1, limit = 600): Promise<Candle[]> {
    if (period === 'day') {
      const tx = await this.fetchTencentDaily(code, adjust, limit).catch(() => [])
      if (tx.length) return tx
      return this.fetchEastmoneyKline(code, period, adjust, limit)
    }
    if (period === 'week' || period === 'month') {
      const daily = await this.fetchTencentDaily(code, adjust, Math.min(30000, limit * 8)).catch(() => [])
      if (daily.length) return this.aggregate(daily, period)
      return this.fetchEastmoneyKline(code, period, adjust, limit)
    }
    const sina = await this.fetchSinaIntraday(code, period, limit).catch(() => [])
    if (sina.length) return sina
    const tx = await this.fetchTencentIntraday(code, period, limit).catch(() => [])
    if (tx.length) return tx
    return this.fetchEastmoneyKline(code, period, adjust, limit)
  }

  /** Merge incoming bars with the local cache and persist the union. */
  private mergeAndSave(code: string, cachePeriod: string, incoming: Candle[]): void {
    if (!incoming.length) return
    const local = this.getLocalKline(code, cachePeriod, 30000)
    // Local rows render time as "YYYY-MM-DD HH:mm:ss" while remote rows use
    // "YYYY-MM-DD"; keying on ts (not the display string) prevents duplicates.
    const byTs = new Map<number, Candle>()
    for (const c of local) byTs.set(c.ts, c)
    for (const c of incoming) byTs.set(c.ts, c)
    const merged = [...byTs.values()].sort((a, b) => a.ts - b.ts)
    if (merged.length > 30000) merged.splice(0, merged.length - 30000)
    this.saveCandles(code, cachePeriod, merged)
  }

  /** One-page recent refresh; keeps the full local history intact. */
  private async refreshRecent(code: string, period: string, adjust: number): Promise<void> {
    if (period === 'day') {
      const { fq, key } = this.tencentFq(adjust)
      const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${code},day,,,640,${fq}`
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(10000),
          headers: { 'User-Agent': 'Mozilla/5.0 KairodenMarkets/0.1', Referer: 'https://gu.qq.com/' }
        })
        if (!res.ok) return
        const json = (await res.json()) as { data?: Record<string, Record<string, unknown>> }
        const block = json.data?.[code] || {}
        const rows = INDEX_CODES.includes(code) ? (block.day ?? block[key]) : block[key]
        if (!Array.isArray(rows)) return
        const parsed = rows
          .map((r) => this.parseTencentDailyRow(r as unknown[]))
          .filter((c): c is Candle => !!c)
        this.saveCandles(code, adjust === 1 ? 'day' : `day:${adjust}`, parsed)
      } catch {
        /* keep local */
      }
      return
    }
    const fresh = await this.fetchSinaIntraday(code, period, 1023).catch(() => [])
    if (fresh.length) this.saveCandles(code, period, fresh)
  }

  aggregate(candles: Candle[], target: 'week' | 'month'): Candle[] {
    const groups = new Map<string, Candle[]>()
    for (const c of candles) {
      const d = new Date(c.ts)
      let key: string
      if (target === 'week') {
        // c.ts is a Beijing-date midnight (UTC 16:00 previous day), so read the
        // weekday from the Beijing calendar date rather than the UTC instant.
        const bj = bjDate(c.ts)
        const day = (new Date(`${bj}T00:00:00Z`).getUTCDay() + 6) % 7
        const monday = new Date(Date.parse(`${bj}T00:00:00Z`) - day * 86400_000)
        key = monday.toISOString().slice(0, 10)
      } else {
        key = bjDate(c.ts).slice(0, 7)
      }
      const arr = groups.get(key) || []
      arr.push(c)
      groups.set(key, arr)
    }
    return [...groups.values()].map((arr) => ({
      ts: arr[0].ts,
      time: bjDate(arr[0].ts),
      open: arr[0].open,
      high: Math.max(...arr.map((x) => x.high)),
      low: Math.min(...arr.map((x) => x.low)),
      close: arr[arr.length - 1].close,
      volume: arr.reduce((s, x) => s + x.volume, 0),
      amount: arr.reduce((s, x) => s + x.amount, 0)
    }))
  }

  private syncMeta(code: string, period: string, adjust: number): {
    count: number
    full: number
    first_ts: number | null
    last_ts: number | null
    fetched_at: string | null
  } | null {
    const row = this.store.db
      .prepare('SELECT count, full, first_ts, last_ts, fetched_at FROM kline_sync WHERE code = ? AND period = ? AND adjust = ?')
      .get(code, period, adjust) as
      | { count: number; full: number; first_ts: number | null; last_ts: number | null; fetched_at: string | null }
      | undefined
    return row || null
  }

  private updateSyncMeta(code: string, period: string, adjust: number, full: boolean): void {
    const range = this.store.db
      .prepare('SELECT COUNT(*) c, MIN(ts) first_ts, MAX(ts) last_ts FROM klines WHERE code = ? AND period = ?')
      .get(code, period) as { c: number; first_ts: number | null; last_ts: number | null }
    this.store.db
      .prepare(
        `INSERT INTO kline_sync (code, period, adjust, first_ts, last_ts, count, full, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(code, period, adjust) DO UPDATE SET
           first_ts = excluded.first_ts, last_ts = excluded.last_ts, count = excluded.count,
           full = MAX(kline_sync.full, excluded.full), fetched_at = excluded.fetched_at`
      )
      .run(code, period, adjust, range.first_ts, range.last_ts, range.c, full ? 1 : 0, nowIso())
  }

  getLocalKline(code: string, period: string, limit = 600): Candle[] {
    const rows = this.store.db
      .prepare(
        'SELECT ts, open, high, low, close, volume, turnover FROM klines WHERE code = ? AND period = ? ORDER BY ts DESC LIMIT ?'
      )
      .all(code, period, limit) as {
      ts: number
      open: number
      high: number
      low: number
      close: number
      volume: number
      turnover: number
    }[]
    const candles = rows.reverse().map((r) => ({
      ts: r.ts,
      time: bjDateTime(r.ts),
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      volume: r.volume,
      amount: r.turnover || 0
    }))
    // Legacy daily rows may still sit at 08:00 Beijing until the startup
    // cleanup runs; never render two candles for the same trading day.
    return isDailyPeriod(period) ? dedupeDailyCandles(candles) : candles
  }

  async getKline(
    input: string,
    period = 'day',
    adjust = 1,
    limit = 600,
    force = false
  ): Promise<{
    code: string
    period: string
    adjust: number
    candles: Candle[]
    source: 'remote' | 'local' | 'aggregate'
    fullHistory?: boolean
  }> {
    const code = normalizeCode(input)
    if (!PERIOD_MAP[period]) period = 'day'
    const requested = Math.max(20, Math.min(30000, Math.floor(Number(limit) || 600)))
    const intraday = ['60m', '30m', '15m', '5m', '1m'].includes(period)
    // Intraday feeds are unadjusted; otherwise the bar timestamps would not line
    // up with the quote/成交 markers.
    if (intraday) adjust = 0
    if (period === 'week' || period === 'month') {
      const daily = await this.getKline(code, 'day', adjust, Math.min(30000, requested * 8), force)
      return {
        code,
        period,
        adjust,
        candles: this.aggregate(daily.candles, period).slice(-requested),
        source: daily.source === 'remote' ? 'aggregate' : daily.source,
        fullHistory: daily.fullHistory
      }
    }
    // The cache key must include adjust; otherwise unadjusted candles overwrite
    // forward-adjusted ones (and vice versa).
    const cachePeriod = adjust === 1 ? period : `${period}:${adjust}`
    const key = `${code}:${cachePeriod}`
    const localAll = this.getLocalKline(code, cachePeriod, 30000)
    const meta = this.syncMeta(code, cachePeriod, adjust)
    const lastFetch = this.klineFetchedAt.get(key) || 0
    const fresh = Date.now() - lastFetch < 4 * 60_000
    const hasEnough = localAll.length >= Math.min(requested, 600)
    const full = !!meta?.full

    if (!force && fresh && hasEnough) {
      return { code, period, adjust, candles: localAll.slice(-requested), source: 'local', fullHistory: full }
    }
    // A large request (chart "全量") triggers one complete backfill; small tool
    // requests only refresh the recent window so they stay cheap.
    if (!force && full && hasEnough) {
      await this.refreshRecent(code, period, adjust)
      this.klineFetchedAt.set(key, Date.now())
      this.updateSyncMeta(code, cachePeriod, adjust, true)
      const merged = this.getLocalKline(code, cachePeriod, 30000)
      return { code, period, adjust, candles: merged.slice(-requested), source: 'local', fullHistory: true }
    }
    try {
      const remote = await this.fetchRemoteKline(code, period, adjust, requested)
      if (remote.length) {
        this.mergeAndSave(code, cachePeriod, remote)
        this.klineFetchedAt.set(key, Date.now())
        this.updateSyncMeta(code, cachePeriod, adjust, requested > 640)
        const merged = this.getLocalKline(code, cachePeriod, 30000)
        return {
          code,
          period,
          adjust,
          candles: merged.slice(-requested),
          source: 'remote',
          fullHistory: requested > 640 || !!this.syncMeta(code, cachePeriod, adjust)?.full
        }
      }
    } catch {
      /* fall through */
    }
    this.updateSyncMeta(code, cachePeriod, adjust, false)
    return { code, period, adjust, candles: localAll.slice(-requested), source: 'local', fullHistory: full }
  }

  /** Full-history backfill for watchlist/positions/indices. */
  async backfill(codes: string[], adjust = 1, period = 'day'): Promise<{ code: string; bars: number; first: string; last: string }[]> {
    const unique = [...new Set(codes.map(normalizeCode).filter((c) => /^[a-z]{2}\d{5,6}$/.test(c)))]
    const out: { code: string; bars: number; first: string; last: string }[] = []
    for (const code of unique) {
      try {
        const r = await this.getKline(code, period, adjust, 20000, true)
        out.push({
          code,
          bars: r.candles.length,
          first: r.candles[0]?.time?.slice(0, 10) || '',
          last: r.candles[r.candles.length - 1]?.time?.slice(0, 10) || ''
        })
      } catch {
        out.push({ code, bars: 0, first: '', last: '' })
      }
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
    return out
  }

  async indices(): Promise<Quote[]> {
    return this.getQuotes(INDEX_CODES, { maxAgeMs: 60_000 })
  }
}

export interface IndicatorSeries {
  ma: Record<string, (number | null)[]>
  boll: { mid: (number | null)[]; upper: (number | null)[]; lower: (number | null)[] }
  macd: { dif: number[]; dea: number[]; macd: number[] }
  kdj: { k: number[]; d: number[]; j: number[] }
  rsi: number[]
}

export function computeIndicators(candles: Candle[], maPeriods = [5, 10, 20, 60]): IndicatorSeries {
  const closes = candles.map((c) => c.close)
  const ma: Record<string, (number | null)[]> = {}
  for (const n of maPeriods) {
    const arr: (number | null)[] = []
    let sum = 0
    for (let i = 0; i < closes.length; i++) {
      sum += closes[i]
      if (i >= n) sum -= closes[i - n]
      arr.push(i >= n - 1 ? round(sum / n, 4) : null)
    }
    ma[String(n)] = arr
  }

  const bollMid: (number | null)[] = []
  const bollUp: (number | null)[] = []
  const bollLow: (number | null)[] = []
  for (let i = 0; i < closes.length; i++) {
    if (i < 19) {
      bollMid.push(null)
      bollUp.push(null)
      bollLow.push(null)
      continue
    }
    const win = closes.slice(i - 19, i + 1)
    const avg = win.reduce((s, x) => s + x, 0) / 20
    const variance = win.reduce((s, x) => s + (x - avg) ** 2, 0) / 20
    const sd = Math.sqrt(variance)
    bollMid.push(round(avg, 4))
    bollUp.push(round(avg + 2 * sd, 4))
    bollLow.push(round(avg - 2 * sd, 4))
  }

  const ema = (values: number[], n: number): number[] => {
    const k = 2 / (n + 1)
    const out: number[] = []
    values.forEach((v, i) => out.push(i === 0 ? v : v * k + out[i - 1] * (1 - k)))
    return out
  }
  const ema12 = ema(closes, 12)
  const ema26 = ema(closes, 26)
  const dif = closes.map((_, i) => ema12[i] - ema26[i])
  const dea = ema(dif, 9)
  const macd = dif.map((v, i) => (v - dea[i]) * 2)

  const k: number[] = []
  const d: number[] = []
  const j: number[] = []
  let prevK = 50
  let prevD = 50
  for (let i = 0; i < candles.length; i++) {
    const from = Math.max(0, i - 8)
    const win = candles.slice(from, i + 1)
    const low = Math.min(...win.map((x) => x.low))
    const high = Math.max(...win.map((x) => x.high))
    const rsv = high === low ? 50 : ((closes[i] - low) / (high - low)) * 100
    prevK = (2 / 3) * prevK + (1 / 3) * rsv
    prevD = (2 / 3) * prevD + (1 / 3) * prevK
    k.push(round(prevK, 4))
    d.push(round(prevD, 4))
    j.push(round(3 * prevK - 2 * prevD, 4))
  }

  // Standard Wilder 14-period RSI: seed avgGain/avgLoss with the simple mean of the first 14 diffs.
  const rsi: number[] = []
  let avgGain = 0
  let avgLoss = 0
  let gainSum = 0
  let lossSum = 0
  for (let i = 0; i < closes.length; i++) {
    if (i === 0) {
      rsi.push(50)
      continue
    }
    const diff = closes[i] - closes[i - 1]
    const gain = Math.max(0, diff)
    const loss = Math.max(0, -diff)
    if (i < 14) {
      gainSum += gain
      lossSum += loss
      const g = gainSum / i
      const l = lossSum / i
      rsi.push(round(l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l), 4))
      continue
    }
    if (i === 14) {
      avgGain = (gainSum + gain) / 14
      avgLoss = (lossSum + loss) / 14
    } else {
      avgGain = (avgGain * 13 + gain) / 14
      avgLoss = (avgLoss * 13 + loss) / 14
    }
    rsi.push(round(avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss), 4))
  }

  return {
    ma,
    boll: { mid: bollMid, upper: bollUp, lower: bollLow },
    macd: { dif, dea, macd },
    kdj: { k, d, j },
    rsi
  }
}
