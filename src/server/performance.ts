import { Store } from './db'
import { cashOf, rebuildRealSnapshots } from './trading'
import { money, round } from './util'

export type PerfRange = '7D' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | 'ALL'

export function normalizePerfRange(raw?: unknown): PerfRange {
  const s = String(raw ?? '')
    .trim()
    .toUpperCase()
  if (s === '7D' || s === '1M' || s === '3M' || s === '6M' || s === 'YTD' || s === '1Y' || s === 'ALL') return s
  return 'ALL'
}

export interface PerfPoint {
  date: string
  total: number
  twr: number
  benchmark: number | null
  drawdown: number
  /** Daily return (%) after removing external cash flows. */
  dailyRet: number
  /** Daily P&L in yuan after removing external cash flows. */
  dailyPnl: number
  /** External net cash flow booked on this date. */
  netFlow: number
}

export interface PerfDailyPoint {
  date: string
  startTotal: number
  endTotal: number
  netFlow: number
  pnl: number
  ret: number
  benchmarkRet: number | null
  excess: number | null
  twr: number
  drawdown: number
}

export interface PerfWeeklyPoint {
  week: string
  weekStart: string
  startDate: string
  endDate: string
  startTotal: number
  endTotal: number
  netFlow: number
  pnl: number
  ret: number
  benchmark: number | null
  excess: number | null
}

export interface DrawdownEpisode {
  peakDate: string
  troughDate: string
  recoveryDate: string | null
  depth: number
  days: number
  recoveryDays: number | null
  peakTwr: number
  troughTwr: number
  ongoing: boolean
}

export interface PerfSummary {
  accountId: number
  accountName: string
  start: string | null
  end: string | null
  initial: number
  latest: number
  twr: number
  annualized: number | null
  maxDrawdown: number
  maxDrawdownEpisode: DrawdownEpisode | null
  drawdownEpisodes: DrawdownEpisode[]
  benchmarkTwr: number | null
  excess: number | null
  days: number
  tradeCount: number
  sellCount: number
  realizedPnl: number
  winRate: number | null
  profitLossRatio: number | null
  maxConcentration: number | null
  volatility: number | null
  sharpe: number | null
  range: PerfRange
  series: PerfPoint[]
  monthly: { month: string; ret: number; benchmark: number | null }[]
  daily: PerfDailyPoint[]
  weekly: PerfWeeklyPoint[]
}

function weekStartOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  const day = d.getUTCDay()
  const diff = (day + 6) % 7
  d.setUTCDate(d.getUTCDate() - diff)
  return d.toISOString().slice(0, 10)
}

function isoWeekKey(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const dayNum = (target.getUTCDay() + 6) % 7
  target.setUTCDate(target.getUTCDate() - dayNum + 3)
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4))
  const firstDayNum = (firstThursday.getUTCDay() + 6) % 7
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3)
  const week = 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * 86400000))
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function episodeOf(
  points: PerfPoint[],
  peak: number,
  trough: number,
  recovery: number | null
): DrawdownEpisode {
  const peakPoint = peak < 0 ? { date: points[0].date, twr: 0 } : points[peak]
  const troughPoint = points[trough]
  const peakMult = 1 + peakPoint.twr / 100
  const depth = peakMult !== 0 ? round((((1 + troughPoint.twr / 100) / peakMult) - 1) * 100, 2) : 0
  return {
    peakDate: peakPoint.date,
    troughDate: troughPoint.date,
    recoveryDate: recovery != null ? points[recovery].date : null,
    depth,
    days: Math.max(0, Math.round((Date.parse(troughPoint.date) - Date.parse(peakPoint.date)) / 86400000)),
    recoveryDays:
      recovery != null
        ? Math.max(0, Math.round((Date.parse(points[recovery].date) - Date.parse(troughPoint.date)) / 86400000))
        : null,
    peakTwr: peakPoint.twr,
    troughTwr: troughPoint.twr,
    ongoing: recovery == null
  }
}

/**
 * A drawdown “wave” is one peak-to-trough episode, ending when the previous high
 * is recovered. This is deliberately not the continuous underwater curve.
 */
export function drawdownEpisodes(points: PerfPoint[]): DrawdownEpisode[] {
  const out: DrawdownEpisode[] = []
  if (points.length < 2) return out
  let peak = points[0].twr < 0 ? -1 : 0
  let trough = peak < 0 ? 0 : -1
  for (let i = 1; i < points.length; i++) {
    const p = points[i]
    const peakTwr = peak < 0 ? 0 : points[peak].twr
    if (trough < 0) {
      if (p.twr < peakTwr) trough = i
      else peak = i
      continue
    }
    if (p.twr < points[trough].twr) trough = i
    if (p.twr >= peakTwr) {
      out.push(episodeOf(points, peak, trough, i))
      peak = i
      trough = -1
    }
  }
  if (trough >= 0) out.push(episodeOf(points, peak, trough, null))
  return out.sort((a, b) => a.depth - b.depth)
}

function cutoffFor(lastDate: string, range: PerfRange): string | null {
  switch (range) {
    case '7D':
      return shiftDate(lastDate, -7)
    case '1M':
      return shiftDate(lastDate, -30)
    case '3M':
      return shiftDate(lastDate, -91)
    case '6M':
      return shiftDate(lastDate, -182)
    case 'YTD':
      return `${lastDate.slice(0, 4)}-01-01`
    case '1Y':
      return shiftDate(lastDate, -365)
    default:
      return null
  }
}

/**
 * Slice a TWR series to a calendar window and rebase it to 0% at the window start.
 * When the window covers the whole series, inception-based returns are preserved.
 */
export function sliceAndRebase(series: PerfPoint[], range: PerfRange): PerfPoint[] {
  if (series.length === 0 || range === 'ALL') return series
  const lastDate = series[series.length - 1].date
  const cutoff = cutoffFor(lastDate, range)
  if (!cutoff) return series
  let firstIdx = series.findIndex((p) => p.date >= cutoff)
  if (firstIdx < 0) return []
  if (firstIdx === 0) return series
  const anchor = series[firstIdx - 1]
  const anchorMult = 1 + anchor.twr / 100
  let benchBase: number | null = null
  for (let i = firstIdx - 1; i >= 0; i -= 1) {
    if (series[i].benchmark != null) {
      benchBase = series[i].benchmark
      break
    }
  }
  if (benchBase == null) {
    for (let i = firstIdx; i < series.length; i += 1) {
      if (series[i].benchmark != null) {
        benchBase = series[i].benchmark
        break
      }
    }
  }
  const benchBaseMult = benchBase != null ? 1 + benchBase / 100 : null
  const out: PerfPoint[] = []
  let peakMult = 1
  for (let i = firstIdx; i < series.length; i += 1) {
    const p = series[i]
    const rebasedTwr = anchorMult !== 0 ? round(((1 + p.twr / 100) / anchorMult - 1) * 100, 2) : 0
    let bench: number | null = p.benchmark
    if (p.benchmark != null && benchBaseMult != null && benchBaseMult !== 0) {
      bench = round(((1 + p.benchmark / 100) / benchBaseMult - 1) * 100, 2)
    }
    peakMult = Math.max(1, 1 + rebasedTwr / 100, peakMult)
    const drawdown = peakMult > 0 ? round(((1 + rebasedTwr / 100) / peakMult - 1) * 100, 2) : 0
    out.push({
      ...p,
      twr: rebasedTwr,
      benchmark: bench,
      drawdown
    })
  }
  return out
}

export class PerformanceService {
  store: Store

  constructor(store: Store) {
    this.store = store
  }

  benchmarkSeries(code = 'sh000300'): { ts: number; date: string; close: number }[] {
    const rows = this.store.db
      .prepare('SELECT ts, close FROM klines WHERE code = ? AND period = ? ORDER BY ts ASC')
      .all(code, 'day') as { ts: number; close: number }[]
    return rows.map((r) => {
      const d = new Date(r.ts + 8 * 3600_000).toISOString().slice(0, 10)
      return { ts: r.ts, date: d, close: r.close }
    })
  }

  series(userId: number, accountId: number, benchmarkCode = 'sh000300'): PerfPoint[] {
    const account = this.store.db
      .prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?')
      .get(accountId, userId) as Record<string, unknown> | undefined
    if (!account) throw new Error('账户不存在')
    const snaps = this.store.db
      .prepare('SELECT date, total_capital FROM account_snapshots WHERE account_id = ? ORDER BY date ASC')
      .all(accountId) as { date: string; total_capital: number }[]
    if (!snaps.length) return []
    const flows = this.store.db
      .prepare('SELECT date, kind, amount FROM cash_flows WHERE account_id = ? AND kind IN (?, ?)')
      .all(accountId, 'deposit', 'withdraw') as { date: string; kind: string; amount: number }[]
    const flowByDate = new Map<string, number>()
    for (const f of flows) {
      const raw = Number(f.amount) || 0
      const signed = f.kind === 'withdraw' ? -Math.abs(raw) : Math.abs(raw)
      flowByDate.set(f.date, (flowByDate.get(f.date) || 0) + signed)
    }
    const bench = this.benchmarkSeries(benchmarkCode)
    const benchByDate = new Map(bench.map((b) => [b.date, b.close]))
    let benchBase: number | null = null
    const snapStartMs = Date.parse(`${snaps[0].date}T00:00:00Z`)
    const maxGapMs = 10 * 86400_000
    for (const b of bench) {
      if (b.date >= snaps[0].date) {
        if (Math.abs(Date.parse(`${b.date}T00:00:00Z`) - snapStartMs) <= maxGapMs) benchBase = b.close
        break
      }
    }
    if (benchBase == null) {
      for (let i = bench.length - 1; i >= 0; i -= 1) {
        const b = bench[i]
        if (b.date < snaps[0].date) {
          if (Math.abs(snapStartMs - Date.parse(`${b.date}T00:00:00Z`)) <= maxGapMs) benchBase = b.close
          break
        }
      }
    }

    const initial = Number(account.initial_capital || 0)
    const isRealAccount = String(account.type) === 'real_record'
    const createdDate = String(account.created_at || '').slice(0, 10)
    // Only trust the account-level initial capital as an inception anchor when the
    // first snapshot really is the opening balance. Legacy/seeded simulated curves
    // that begin later must keep their own first snapshot as the 0% baseline.
    const anchorEligible = isRealAccount || !createdDate || createdDate <= snaps[0].date
    let index = 1
    let peakIndex = 1
    let maxDd = 0
    const points: PerfPoint[] = []
    let prev: number | null = null
    for (let i = 0; i < snaps.length; i += 1) {
      const s = snaps[i]
      const total = money(s.total_capital)
      const flow = flowByDate.get(s.date) || 0
      let dailyRet = 0
      let dailyPnl = 0
      if (i === 0) {
        if (initial > 0 && anchorEligible) {
          // Day-1 performance must survive even for holdings-only accounts: anchor the
          // index to the funded capital instead of silently flattening the first move.
          const adjusted = total - flow
          if (Math.abs(adjusted - initial) > 0.01) {
            const candidate = adjusted / initial
            if (candidate > 0) {
              index = candidate
              peakIndex = Math.max(1, index)
            }
          }
          dailyPnl = money(adjusted - initial)
          dailyRet = round((dailyPnl / initial) * 100, 4)
        }
      } else if (prev != null && prev > 0) {
        const r = (total - flow - prev) / prev
        index *= 1 + r
        dailyPnl = money(total - flow - prev)
        dailyRet = round(r * 100, 4)
      }
      peakIndex = Math.max(peakIndex, index)
      const dd = peakIndex > 0 ? (index / peakIndex - 1) * 100 : 0
      maxDd = Math.min(maxDd, dd)
      const bClose = benchByDate.get(s.date)
      points.push({
        date: s.date,
        total,
        twr: round((index - 1) * 100, 2),
        benchmark: bClose && benchBase ? round((bClose / benchBase - 1) * 100, 2) : null,
        drawdown: round(dd, 2),
        dailyRet,
        dailyPnl,
        netFlow: flow
      })
      prev = total
    }
    return points
  }

  summary(
    userId: number,
    accountId: number,
    benchmarkCode = 'sh000300',
    range: PerfRange = 'ALL'
  ): PerfSummary {
    const account = this.store.db
      .prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?')
      .get(accountId, userId) as Record<string, unknown> | undefined
    if (!account) throw new Error('账户不存在')
    const rawSeries = this.series(userId, accountId, benchmarkCode)
    const series = sliceAndRebase(rawSeries, range)
    const initial = Number(account.initial_capital)
    const last = series[series.length - 1]
    const first = series[0]
    const trades =
      range === 'ALL'
        ? (this.store.db
            .prepare('SELECT direction, pnl, pnl_pct, quantity, price FROM trades WHERE account_id = ?')
            .all(accountId) as { direction: string; pnl: number; pnl_pct: number; quantity: number; price: number }[])
        : first && last
          ? (this.store.db
              .prepare(
                'SELECT direction, pnl, pnl_pct, quantity, price FROM trades WHERE account_id = ? AND trade_date >= ? AND trade_date <= ?'
              )
              .all(accountId, first.date, last.date) as {
              direction: string
              pnl: number
              pnl_pct: number
              quantity: number
              price: number
            }[])
          : []
    const sells = trades.filter((t) => t.direction === 'sell')
    const wins = sells.filter((t) => Number(t.pnl) > 0)
    const losses = sells.filter((t) => Number(t.pnl) < 0)
    const realizedPnl = round(
      sells.reduce((s, t) => s + Number(t.pnl || 0), 0),
      2
    )
    const avgWin = wins.length ? wins.reduce((s, t) => s + Number(t.pnl), 0) / wins.length : 0
    const avgLoss = losses.length ? Math.abs(losses.reduce((s, t) => s + Number(t.pnl), 0) / losses.length) : 0
    const days = first && last ? Math.max(1, Math.round((Date.parse(last.date) - Date.parse(first.date)) / 86400000)) : 0
    const twr = last?.twr ?? 0
    const annualized =
      twr <= -100
        ? null
        : days >= 14
          ? round((Math.pow(1 + twr / 100, 365 / days) - 1) * 100, 2)
          : twr
    // Compute volatility and Sharpe from unrounded daily decimal returns with consistent 252-day annualization.
    const daily: number[] = []
    for (let i = 1; i < series.length; i++) {
      const prevTotal = series[i - 1].total
      if (prevTotal > 0) daily.push((series[i].total - series[i].netFlow - prevTotal) / prevTotal)
    }
    let volatility: number | null = null
    let sharpe: number | null = null
    if (daily.length >= 5 && twr > -100) {
      const mean = daily.reduce((s, x) => s + x, 0) / daily.length
      const variance = daily.reduce((s, x) => s + (x - mean) ** 2, 0) / (daily.length - 1)
      const volRaw = Math.sqrt(variance) * Math.sqrt(252)
      volatility = round(volRaw * 100, 2)
      if (volRaw > 0 && volatility > 0) {
        const annRetRaw = mean * 252
        const rawSharpe = (annRetRaw - 0.02) / volRaw
        sharpe = Number.isFinite(rawSharpe) ? round(rawSharpe, 2) : null
      }
    }
    const positions = this.store.db
      .prepare('SELECT market_value FROM positions WHERE account_id = ? AND quantity > 0')
      .all(accountId) as { market_value: number }[]
    const cash = cashOf(this.store, accountId)
    const totalMv = positions.reduce((s, p) => s + Number(p.market_value), 0)
    const totalAssets = totalMv + cash > 0 ? totalMv + cash : totalMv
    const maxConcentration =
      totalAssets > 0 && positions.length > 0
        ? round((Math.max(0, ...positions.map((p) => Number(p.market_value))) / totalAssets) * 100, 2)
        : null
    const benchLast = [...series].reverse().find((p) => p.benchmark != null)?.benchmark ?? null
    const latestTotal = last?.total ?? money(Number(account.current_capital || 0))
    const episodes = drawdownEpisodes(series)
    const maxEpisode = episodes[0] || null
    return {
      accountId,
      accountName: String(account.name),
      start: first?.date ?? null,
      end: last?.date ?? null,
      initial,
      latest: latestTotal,
      twr,
      annualized,
      maxDrawdown: maxEpisode ? maxEpisode.depth : 0,
      maxDrawdownEpisode: maxEpisode,
      drawdownEpisodes: episodes.slice(0, 8),
      benchmarkTwr: benchLast,
      excess: benchLast != null ? round(twr - benchLast, 2) : null,
      days,
      tradeCount: trades.length,
      sellCount: sells.length,
      realizedPnl,
      winRate: sells.length ? round((wins.length / sells.length) * 100, 1) : null,
      profitLossRatio: avgLoss > 0 ? round(avgWin / avgLoss, 2) : null,
      maxConcentration,
      volatility,
      sharpe,
      range,
      series,
      monthly: this.monthly(series),
      daily: this.dailyBreakdown(series),
      weekly: this.weeklyBreakdown(series)
    }
  }

  dailyBreakdown(series: PerfPoint[]): PerfDailyPoint[] {
    const out: PerfDailyPoint[] = []
    for (let i = 0; i < series.length; i += 1) {
      const p = series[i]
      const prev = i > 0 ? series[i - 1] : null
      const startTotal = prev ? prev.total : money(p.total - p.netFlow - p.dailyPnl)
      const benchmarkRet =
        prev && prev.benchmark != null && p.benchmark != null
          ? round(((1 + p.benchmark / 100) / (1 + prev.benchmark / 100) - 1) * 100, 2)
          : null
      out.push({
        date: p.date,
        startTotal,
        endTotal: p.total,
        netFlow: money(p.netFlow),
        pnl: money(p.dailyPnl),
        ret: round(p.dailyRet, 2),
        benchmarkRet,
        excess: benchmarkRet != null ? round(p.dailyRet - benchmarkRet, 2) : null,
        twr: p.twr,
        drawdown: p.drawdown
      })
    }
    return out
  }

  weeklyBreakdown(series: PerfPoint[]): PerfWeeklyPoint[] {
    const groups = new Map<string, { weekStart: string; week: string; points: PerfPoint[] }>()
    for (const p of series) {
      const weekStart = weekStartOf(p.date)
      const group = groups.get(weekStart) || { weekStart, week: isoWeekKey(p.date), points: [] }
      group.points.push(p)
      groups.set(weekStart, group)
    }
    const out: PerfWeeklyPoint[] = []
    for (const [weekStart, group] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const first = group.points[0]
      const last = group.points[group.points.length - 1]
      const firstIdx = series.indexOf(first)
      const prev = firstIdx > 0 ? series[firstIdx - 1] : null
      const startTotal = prev ? prev.total : money(first.total - first.netFlow - first.dailyPnl)
      const netFlow = money(group.points.reduce((s, p) => s + p.netFlow, 0))
      const pnl = money(last.total - startTotal - netFlow)
      const prevTwr = prev ? 100 + prev.twr : 100
      const ret = prevTwr !== 0 ? round(((100 + last.twr) / prevTwr - 1) * 100, 2) : 0
      let bBase: number | null = null
      for (let i = firstIdx - 1; i >= 0; i -= 1) {
        if (series[i].benchmark != null) {
          bBase = series[i].benchmark
          break
        }
      }
      if (bBase == null) bBase = group.points.find((p) => p.benchmark != null)?.benchmark ?? null
      const bLast = [...group.points].reverse().find((p) => p.benchmark != null)?.benchmark ?? null
      const benchmark =
        bBase != null && bLast != null && 1 + bBase / 100 !== 0
          ? round(((1 + bLast / 100) / (1 + bBase / 100) - 1) * 100, 2)
          : null
      out.push({
        week: group.week,
        weekStart,
        startDate: first.date,
        endDate: last.date,
        startTotal,
        endTotal: last.total,
        netFlow,
        pnl,
        ret,
        benchmark,
        excess: benchmark != null ? round(ret - benchmark, 2) : null
      })
    }
    return out
  }

  monthly(series: PerfPoint[]): { month: string; ret: number; benchmark: number | null }[] {
    const groups = new Map<string, PerfPoint[]>()
    for (const p of series) {
      const m = p.date.slice(0, 7)
      const arr = groups.get(m) || []
      arr.push(p)
      groups.set(m, arr)
    }
    const out: { month: string; ret: number; benchmark: number | null }[] = []
    for (const [month, arr] of groups) {
      const first = arr[0]
      const last = arr[arr.length - 1]
      const idx = series.indexOf(first)
      const prevPoint = idx > 0 ? series[idx - 1] : null
      const prevTwr = prevPoint ? 100 + prevPoint.twr : 100
      const ret = prevTwr !== 0 ? round(((100 + last.twr) / prevTwr - 1) * 100, 2) : 0
      let bBase: number | null = null
      for (let i = idx - 1; i >= 0; i--) {
        if (series[i].benchmark != null) {
          bBase = series[i].benchmark
          break
        }
      }
      if (bBase == null) bBase = arr.find((p) => p.benchmark != null)?.benchmark ?? null
      const bLast = [...arr].reverse().find((p) => p.benchmark != null)?.benchmark ?? null
      const bBaseMult = bBase != null ? 1 + bBase / 100 : null
      out.push({
        month,
        ret,
        benchmark:
          bBaseMult != null && bBaseMult !== 0 && bLast != null
            ? round(((1 + bLast / 100) / bBaseMult - 1) * 100, 2)
            : null
      })
    }
    return out
  }

  compareAccounts(
    userId: number
  ): { id: number; name: string; type: string; series: PerfPoint[]; summary: PerfSummary }[] {
    const accounts = this.store.db
      .prepare('SELECT id, name, type FROM accounts WHERE user_id = ? ORDER BY id ASC')
      .all(userId) as { id: number; name: string; type: string }[]
    return accounts.map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      series: this.series(userId, a.id),
      summary: this.summary(userId, a.id)
    }))
  }

  duelOverview(userId: number, benchmarkCode = 'sh000300', range: PerfRange = 'ALL'): DuelOverview {
    const aiAccount = this.store.db
      .prepare("SELECT id, name FROM accounts WHERE user_id = ? AND type = 'simulated' ORDER BY id LIMIT 1")
      .get(userId) as { id: number; name: string } | undefined
    const userAccount = this.store.db
      .prepare("SELECT id, name FROM accounts WHERE user_id = ? AND type = 'real_record' ORDER BY id LIMIT 1")
      .get(userId) as { id: number; name: string } | undefined

    let userTradeCount = 0
    let userPositionCount = 0
    if (userAccount) {
      userTradeCount = Number(
        (this.store.db.prepare('SELECT COUNT(*) c FROM trades WHERE account_id = ?').get(userAccount.id) as {
          c: number
        }).c
      )
      userPositionCount = Number(
        (
          this.store.db
            .prepare('SELECT COUNT(*) c FROM positions WHERE account_id = ? AND quantity > 0')
            .get(userAccount.id) as { c: number }
        ).c
      )
      const snapCount = Number(
        (this.store.db.prepare('SELECT COUNT(*) c FROM account_snapshots WHERE account_id = ?').get(userAccount.id) as {
          c: number
        }).c
      )
      // A holdings-only real account must still produce a visible curve for the duel.
      if (snapCount < 2 && (userTradeCount > 0 || userPositionCount > 0)) {
        try {
          rebuildRealSnapshots(this.store, userId, userAccount.id)
        } catch {
          /* keep the duel alive even if bars are unavailable */
        }
      }
    }

    const aiSummary = aiAccount ? this.summary(userId, aiAccount.id, benchmarkCode, range) : null
    const userSummary = userAccount ? this.summary(userId, userAccount.id, benchmarkCode, range) : null
    const allDates = [
      ...(aiSummary?.series ?? []).map((p) => p.date),
      ...(userSummary?.series ?? []).map((p) => p.date)
    ].sort()
    const globalLastDate = allDates.length ? allDates[allDates.length - 1] : ''
    const sharedCutoff = range !== 'ALL' && globalLastDate ? cutoffFor(globalLastDate, range) : null
    const aiSeries = sharedCutoff
      ? (aiSummary?.series ?? []).filter((p) => p.date >= sharedCutoff)
      : (aiSummary?.series ?? [])
    const userSeries = sharedCutoff
      ? (userSummary?.series ?? []).filter((p) => p.date >= sharedCutoff)
      : (userSummary?.series ?? [])
    const aiReturnPct = aiSummary?.twr ?? 0
    const userReturnPct = userSummary?.twr ?? 0
    const benchLast =
      [...aiSeries].reverse().find((p) => p.benchmark != null)?.benchmark ??
      [...userSeries].reverse().find((p) => p.benchmark != null)?.benchmark ??
      null
    const benchmarkReturnPct = benchLast ?? 0
    const aiPositions = aiAccount ? this.currentPositionRows(aiAccount.id) : []
    const userPositions = userAccount ? this.currentPositionRows(userAccount.id) : []
    const metrics: DuelMetrics = {
      aiReturnPct,
      userReturnPct,
      benchmarkReturnPct,
      alphaAiVsUserPct: round(aiReturnPct - userReturnPct, 2),
      aiExcessVsBenchPct: benchLast != null ? round(aiReturnPct - benchLast, 2) : 0,
      userExcessVsBenchPct: benchLast != null ? round(userReturnPct - benchLast, 2) : 0,
      aiMaxDrawdownPct: aiSummary?.maxDrawdown ?? 0,
      userMaxDrawdownPct: userSummary?.maxDrawdown ?? 0,
      aiSharpe: aiSummary?.sharpe ?? null,
      userSharpe: userSummary?.sharpe ?? null,
      aiWinRatePct: aiSummary?.winRate ?? null,
      userWinRatePct: userSummary?.winRate ?? null,
      aiProfitLossRatio: aiSummary?.profitLossRatio ?? null,
      userProfitLossRatio: userSummary?.profitLossRatio ?? null,
      aiTradeCount: aiSummary?.tradeCount ?? 0,
      userTradeCount: userSummary?.tradeCount ?? 0,
      aiSellCount: aiSummary?.sellCount ?? 0,
      userSellCount: userSummary?.sellCount ?? 0,
      aiRealizedPnl: aiSummary?.realizedPnl ?? 0,
      userRealizedPnl: userSummary?.realizedPnl ?? 0,
      aiTotalAssets: aiSummary?.latest ?? 0,
      userTotalAssets: userSummary?.latest ?? 0,
      aiPositionCount: aiPositions.length,
      userPositionCount: userPositions.length
    }
    const alignedCurve = this.alignedCurve(aiSeries, userSeries)
    const holdingsComparison = this.holdingsComparison(aiPositions, userPositions)
    const userCurveMode: DuelOverview['userCurveMode'] = !userAccount
      ? 'empty'
      : userTradeCount > 0
        ? 'ledger'
        : userPositionCount > 0
          ? 'holdings_estimate'
          : 'empty'
    return {
      aiAccount: aiAccount ? { id: aiAccount.id, name: aiAccount.name } : null,
      userAccount: userAccount ? { id: userAccount.id, name: userAccount.name } : null,
      range,
      userCurveMode,
      metrics,
      alignedCurve,
      holdingsComparison,
      aiSummary,
      userSummary,
      dailyComparison: this.dailyComparison(aiSummary, userSummary),
      weeklyComparison: this.weeklyComparison(aiSummary, userSummary)
    }
  }

  private dailyComparison(aiSummary: PerfSummary | null, userSummary: PerfSummary | null): DuelDailyComparison[] {
    const aiDaily = new Map((aiSummary?.daily ?? []).map((d) => [d.date, d]))
    const userDaily = new Map((userSummary?.daily ?? []).map((d) => [d.date, d]))
    const dates = [...new Set([...aiDaily.keys(), ...userDaily.keys()])].sort()
    return dates.map((date) => {
      const ai = aiDaily.get(date)
      const user = userDaily.get(date)
      const aiRet = ai?.ret ?? 0
      const userRet = user?.ret ?? 0
      const benchmarkRet = ai?.benchmarkRet ?? user?.benchmarkRet ?? null
      return {
        date,
        aiRet,
        userRet,
        diffRet: round(aiRet - userRet, 2),
        benchmarkRet,
        aiPnl: ai?.pnl ?? 0,
        userPnl: user?.pnl ?? 0
      }
    })
  }

  private weeklyComparison(aiSummary: PerfSummary | null, userSummary: PerfSummary | null): DuelWeeklyComparison[] {
    const aiWeeks = new Map((aiSummary?.weekly ?? []).map((w) => [w.weekStart, w]))
    const userWeeks = new Map((userSummary?.weekly ?? []).map((w) => [w.weekStart, w]))
    const weekStarts = [...new Set([...aiWeeks.keys(), ...userWeeks.keys()])].sort()
    return weekStarts.map((weekStart) => {
      const ai = aiWeeks.get(weekStart)
      const user = userWeeks.get(weekStart)
      const aiRet = ai?.ret ?? 0
      const userRet = user?.ret ?? 0
      return {
        week: ai?.week ?? user?.week ?? isoWeekKey(weekStart),
        startDate: ai?.startDate ?? user?.startDate ?? weekStart,
        endDate: ai?.endDate ?? user?.endDate ?? weekStart,
        aiRet,
        userRet,
        diffRet: round(aiRet - userRet, 2),
        benchmarkRet: ai?.benchmark ?? user?.benchmark ?? null,
        aiPnl: ai?.pnl ?? 0,
        userPnl: user?.pnl ?? 0
      }
    })
  }

  private currentPositionRows(accountId: number): DuelPositionRow[] {
    return this.store.db
      .prepare(
        'SELECT code, name, quantity, avg_cost, market_value, unrealized_pnl_pct FROM positions WHERE account_id = ? AND quantity > 0'
      )
      .all(accountId) as DuelPositionRow[]
  }

  private alignedCurve(aiSeries: PerfPoint[], userSeries: PerfPoint[]): DuelCurvePoint[] {
    const aiMap = new Map(aiSeries.map((p) => [p.date, p]))
    const userMap = new Map(userSeries.map((p) => [p.date, p]))
    const dates = [...new Set([...aiMap.keys(), ...userMap.keys()])].sort()
    let aiReturnPct: number | null = null
    let userReturnPct: number | null = null
    let benchmarkReturnPct: number | null = null
    let aiDrawdownPct: number | null = null
    let userDrawdownPct: number | null = null
    let aiTotal: number | null = null
    let userTotal: number | null = null
    const out: DuelCurvePoint[] = []
    for (const date of dates) {
      const ai = aiMap.get(date)
      if (ai) {
        aiReturnPct = ai.twr
        aiDrawdownPct = ai.drawdown
        aiTotal = ai.total
        if (ai.benchmark != null) benchmarkReturnPct = ai.benchmark
      }
      const user = userMap.get(date)
      if (user) {
        userReturnPct = user.twr
        userDrawdownPct = user.drawdown
        userTotal = user.total
        if (user.benchmark != null) benchmarkReturnPct = user.benchmark
      }
      out.push({
        date,
        aiReturnPct,
        userReturnPct,
        benchmarkReturnPct,
        aiDrawdownPct,
        userDrawdownPct,
        aiTotal,
        userTotal
      })
    }
    return out
  }

  private holdingsComparison(
    aiPositions: DuelPositionRow[],
    userPositions: DuelPositionRow[]
  ): DuelHoldingsComparison {
    const aiMap = new Map(aiPositions.map((p) => [p.code, p]))
    const userMap = new Map(userPositions.map((p) => [p.code, p]))
    const aiTotal = aiPositions.reduce((s, p) => s + Number(p.market_value || 0), 0)
    const userTotal = userPositions.reduce((s, p) => s + Number(p.market_value || 0), 0)
    const aiWeight = (p: DuelPositionRow): number =>
      aiTotal > 0 ? round((Number(p.market_value || 0) / aiTotal) * 100, 2) : 0
    const userWeight = (p: DuelPositionRow): number =>
      userTotal > 0 ? round((Number(p.market_value || 0) / userTotal) * 100, 2) : 0
    const overlap: DuelHolding[] = []
    const aiOnly: DuelHolding[] = []
    const userOnly: DuelHolding[] = []
    for (const [code, ai] of aiMap) {
      const user = userMap.get(code)
      if (user) {
        const aw = aiWeight(ai)
        const uw = userWeight(user)
        overlap.push({
          code,
          name: ai.name || user.name || code,
          weight: uw,
          pnlPct: round(Number(user.unrealized_pnl_pct || 0), 2),
          aiWeight: aw,
          userWeight: uw,
          aiPnlPct: round(Number(ai.unrealized_pnl_pct || 0), 2),
          userPnlPct: round(Number(user.unrealized_pnl_pct || 0), 2)
        })
      } else {
        const aw = aiWeight(ai)
        aiOnly.push({
          code,
          name: ai.name || code,
          weight: aw,
          pnlPct: round(Number(ai.unrealized_pnl_pct || 0), 2),
          aiWeight: aw,
          aiPnlPct: round(Number(ai.unrealized_pnl_pct || 0), 2)
        })
      }
    }
    for (const [code, user] of userMap) {
      if (aiMap.has(code)) continue
      const uw = userWeight(user)
      userOnly.push({
        code,
        name: user.name || code,
        weight: uw,
        pnlPct: round(Number(user.unrealized_pnl_pct || 0), 2),
        userWeight: uw,
        userPnlPct: round(Number(user.unrealized_pnl_pct || 0), 2)
      })
    }
    const byWeight = (a: DuelHolding, b: DuelHolding): number => b.weight - a.weight
    overlap.sort(byWeight)
    aiOnly.sort(byWeight)
    userOnly.sort(byWeight)
    return { overlap, aiOnly, userOnly }
  }
}

export interface DuelMetrics {
  aiReturnPct: number
  userReturnPct: number
  benchmarkReturnPct: number
  alphaAiVsUserPct: number
  aiExcessVsBenchPct: number
  userExcessVsBenchPct: number
  aiMaxDrawdownPct: number
  userMaxDrawdownPct: number
  aiSharpe: number | null
  userSharpe: number | null
  aiWinRatePct: number | null
  userWinRatePct: number | null
  aiProfitLossRatio: number | null
  userProfitLossRatio: number | null
  aiTradeCount: number
  userTradeCount: number
  aiSellCount: number
  userSellCount: number
  aiRealizedPnl: number
  userRealizedPnl: number
  aiTotalAssets: number
  userTotalAssets: number
  aiPositionCount: number
  userPositionCount: number
}

export interface DuelCurvePoint {
  date: string
  aiReturnPct: number | null
  userReturnPct: number | null
  benchmarkReturnPct: number | null
  aiDrawdownPct?: number | null
  userDrawdownPct?: number | null
  aiTotal?: number | null
  userTotal?: number | null
}

export interface DuelDailyComparison {
  date: string
  aiRet: number
  userRet: number
  diffRet: number
  benchmarkRet: number | null
  aiPnl: number
  userPnl: number
}

export interface DuelWeeklyComparison {
  week: string
  startDate: string
  endDate: string
  aiRet: number
  userRet: number
  diffRet: number
  benchmarkRet: number | null
  aiPnl: number
  userPnl: number
}

export interface DuelHolding {
  code: string
  name: string
  weight: number
  pnlPct: number
  aiWeight?: number
  userWeight?: number
  aiPnlPct?: number
  userPnlPct?: number
}

export interface DuelHoldingsComparison {
  overlap: DuelHolding[]
  aiOnly: DuelHolding[]
  userOnly: DuelHolding[]
}

export interface DuelOverview {
  aiAccount: { id: number; name: string } | null
  userAccount: { id: number; name: string } | null
  range: PerfRange
  userCurveMode: 'ledger' | 'holdings_estimate' | 'empty'
  metrics: DuelMetrics
  alignedCurve: DuelCurvePoint[]
  holdingsComparison: DuelHoldingsComparison
  aiSummary: PerfSummary | null
  userSummary: PerfSummary | null
  dailyComparison: DuelDailyComparison[]
  weeklyComparison: DuelWeeklyComparison[]
}

interface DuelPositionRow {
  code: string
  name: string | null
  quantity: number
  avg_cost: number
  market_value: number
  unrealized_pnl_pct: number
}
