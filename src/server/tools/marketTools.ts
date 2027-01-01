import { normalizeCode, secidOf, type Candle, type Quote } from '../market'
import { screenMarketStocks, type StockScreenSort } from '../researchData'
import { bjDate, round } from '../util'
import { fetchJson, marketPrefix, stripEm } from './net'
import { cognitiveOf, compactQuotes, firstSimAccount, fmtAccount, paginationMeta, sliceText, str, ToolContext, ToolDef } from './types'

const ASOF_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function errorText(reason: unknown): string {
  if (reason instanceof Error) return reason.message
  if (reason == null) return '未知错误'
  return String(reason)
}

function scaleValue(v: unknown): number | null {
  if (v == null || v === '' || v === '-') return null
  const n = Number(v)
  return Number.isFinite(n) ? round(n / 100, 3) : null
}

function parseJsonp(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    const start = text.indexOf('(')
    const end = text.lastIndexOf(')')
    if (start < 0 || end <= start) return null
    try {
      return JSON.parse(text.slice(start + 1, end))
    } catch {
      return null
    }
  }
}

function optionalNumber(v: unknown): number | undefined {
  if (v == null || v === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

function smaOf(values: number[], period: number): number | null {
  if (values.length < period) return null
  const win = values.slice(-period)
  return round(win.reduce((s, v) => s + v, 0) / period, 3)
}

function emaSeries(values: number[], period: number): number[] {
  const k = 2 / (period + 1)
  const out: number[] = []
  values.forEach((v, i) => out.push(i === 0 ? v : v * k + out[i - 1] * (1 - k)))
  return out
}

function macdStats(closes: number[]): {
  dif: number | null
  dea: number | null
  hist: number | null
  cross: 'golden' | 'death' | 'none'
  barsAgo: number | null
} {
  if (closes.length < 26) return { dif: null, dea: null, hist: null, cross: 'none', barsAgo: null }
  const ema12 = emaSeries(closes, 12)
  const ema26 = emaSeries(closes, 26)
  const dif = closes.map((_, i) => ema12[i] - ema26[i])
  const dea = emaSeries(dif, 9)
  const hist = dif.map((v, i) => (v - dea[i]) * 2)
  let cross: 'golden' | 'death' | 'none' = 'none'
  let barsAgo: number | null = null
  for (let i = Math.max(1, hist.length - 5); i < hist.length; i += 1) {
    if (hist[i - 1] <= 0 && hist[i] > 0) {
      cross = 'golden'
      barsAgo = hist.length - 1 - i
    } else if (hist[i - 1] >= 0 && hist[i] < 0) {
      cross = 'death'
      barsAgo = hist.length - 1 - i
    }
  }
  const last = closes.length - 1
  return {
    dif: round(dif[last], 4),
    dea: round(dea[last], 4),
    hist: round(hist[last], 4),
    cross,
    barsAgo
  }
}

function rsiLast(values: number[], period: number): number | null {
  if (values.length <= period) return null
  let gain = 0
  let loss = 0
  for (let i = 1; i <= period; i += 1) {
    const diff = values[i] - values[i - 1]
    if (diff >= 0) gain += diff
    else loss -= diff
  }
  let avgGain = gain / period
  let avgLoss = loss / period
  for (let i = period + 1; i < values.length; i += 1) {
    const diff = values[i] - values[i - 1]
    avgGain = (avgGain * (period - 1) + Math.max(0, diff)) / period
    avgLoss = (avgLoss * (period - 1) + Math.max(0, -diff)) / period
  }
  if (avgLoss === 0) return 100
  return round(100 - 100 / (1 + avgGain / avgLoss), 2)
}

function kdjStats(candles: Candle[]): { k: number | null; d: number | null; j: number | null } {
  if (candles.length < 9) return { k: null, d: null, j: null }
  let k = 50
  let d = 50
  for (let i = 0; i < candles.length; i += 1) {
    const win = candles.slice(Math.max(0, i - 8), i + 1)
    const low = Math.min(...win.map((x) => x.low))
    const high = Math.max(...win.map((x) => x.high))
    const rsv = high === low ? 50 : ((candles[i].close - low) / (high - low)) * 100
    k = (2 * k + rsv) / 3
    d = (2 * d + k) / 3
  }
  return { k: round(k, 2), d: round(d, 2), j: round(3 * k - 2 * d, 2) }
}

function bollStats(closes: number[]): {
  upper: number | null
  mid: number | null
  lower: number | null
  percentB: number | null
  bandwidthPct: number | null
  squeezeRatio: number | null
} {
  const period = 20
  if (closes.length < period) {
    return { upper: null, mid: null, lower: null, percentB: null, bandwidthPct: null, squeezeRatio: null }
  }
  const bandwidths: number[] = []
  let last: { mid: number; upper: number; lower: number; bandwidth: number } | null = null
  for (let i = period - 1; i < closes.length; i += 1) {
    const win = closes.slice(i - period + 1, i + 1)
    const mid = win.reduce((s, v) => s + v, 0) / period
    const variance = win.reduce((s, v) => s + (v - mid) ** 2, 0) / period
    const sd = Math.sqrt(variance)
    const upper = mid + 2 * sd
    const lower = mid - 2 * sd
    const bandwidth = mid ? ((upper - lower) / mid) * 100 : 0
    bandwidths.push(bandwidth)
    last = { mid, upper, lower, bandwidth }
  }
  if (!last) return { upper: null, mid: null, lower: null, percentB: null, bandwidthPct: null, squeezeRatio: null }
  const recent = bandwidths.slice(-60)
  const avgBandwidth = recent.reduce((s, v) => s + v, 0) / recent.length
  const close = closes[closes.length - 1]
  return {
    upper: round(last.upper, 3),
    mid: round(last.mid, 3),
    lower: round(last.lower, 3),
    percentB: last.upper === last.lower ? null : round(((close - last.lower) / (last.upper - last.lower)) * 100, 2),
    bandwidthPct: round(last.bandwidth, 2),
    squeezeRatio: avgBandwidth > 0 ? round(last.bandwidth / avgBandwidth, 2) : null
  }
}

function atrStats(candles: Candle[]): { atr: number | null; atrPct: number | null } {
  const period = 14
  if (candles.length < period + 1) return { atr: null, atrPct: null }
  const trs: number[] = []
  for (let i = 1; i < candles.length; i += 1) {
    const prevClose = candles[i - 1].close
    trs.push(
      Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - prevClose),
        Math.abs(candles[i].low - prevClose)
      )
    )
  }
  let atr = trs.slice(0, period).reduce((s, v) => s + v, 0) / period
  for (let i = period; i < trs.length; i += 1) {
    atr = (atr * (period - 1) + trs[i]) / period
  }
  const close = candles[candles.length - 1].close
  return { atr: round(atr, 3), atrPct: close ? round((atr / close) * 100, 2) : null }
}

function levelOf(candles: Candle[], bars: number, key: 'low' | 'high'): number | null {
  if (candles.length < bars) return null
  const win = candles.slice(-bars)
  return key === 'low' ? round(Math.min(...win.map((c) => c.low)), 3) : round(Math.max(...win.map((c) => c.high)), 3)
}

function volumeStats(candles: Candle[]): { vol5: number | null; vol20: number | null; ratio: number | null } {
  if (candles.length < 20) return { vol5: null, vol20: null, ratio: null }
  const avg = (n: number): number => {
    const win = candles.slice(-n)
    return win.reduce((s, c) => s + (c.volume || 0), 0) / n
  }
  const vol5 = avg(5)
  const vol20 = avg(20)
  return {
    vol5: Math.round(vol5),
    vol20: Math.round(vol20),
    ratio: vol20 > 0 ? round(vol5 / vol20, 2) : null
  }
}

function alignmentOf(ma: {
  ma5: number | null
  ma10: number | null
  ma20: number | null
  ma60: number | null
}): '多头排列' | '均线粘合' | '空头排列' | '震荡整理' {
  const { ma5, ma10, ma20, ma60 } = ma
  if (ma5 == null || ma10 == null || ma20 == null || ma60 == null) return '震荡整理'
  if (ma5 > ma10 && ma10 > ma20 && ma20 > ma60) return '多头排列'
  if (ma5 < ma10 && ma10 < ma20 && ma20 < ma60) return '空头排列'
  const trio = [ma5, ma10, ma20]
  const max = Math.max(...trio)
  const min = Math.min(...trio)
  if (max > 0 && ((max - min) / max) * 100 <= 2) return '均线粘合'
  return '震荡整理'
}

function aggregateWeeklyBars(candles: Candle[]): Candle[] {
  const groups = new Map<string, Candle[]>()
  for (const candle of candles) {
    const bj = new Date(candle.ts + 8 * 3600_000)
    const weekday = bj.getUTCDay() || 7
    const monday = new Date(bj.getTime() - (weekday - 1) * 86400_000)
    const key = monday.toISOString().slice(0, 10)
    const group = groups.get(key) || []
    group.push(candle)
    groups.set(key, group)
  }
  return [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, bars]) => ({
      ts: Date.parse(`${key}T00:00:00+08:00`),
      time: key,
      open: bars[0].open,
      high: Math.max(...bars.map((b) => b.high)),
      low: Math.min(...bars.map((b) => b.low)),
      close: bars[bars.length - 1].close,
      volume: bars.reduce((s, b) => s + (b.volume || 0), 0),
      amount: bars.reduce((s, b) => s + (b.amount || 0), 0)
    }))
}

function analyzeBars(candles: Candle[], timeframe: 'day' | 'week'): Record<string, unknown> {
  const closes = candles.map((c) => c.close)
  const latest = candles[candles.length - 1]
  const close = latest.close
  const ma = {
    ma5: smaOf(closes, 5),
    ma10: smaOf(closes, 10),
    ma20: smaOf(closes, 20),
    ma60: smaOf(closes, 60),
    ma120: smaOf(closes, 120),
    ma250: smaOf(closes, 250)
  }
  const alignment = alignmentOf(ma)
  const ret = (bars: number): number | null =>
    closes.length > bars ? round((close / closes[closes.length - 1 - bars] - 1) * 100, 2) : null
  const macd = macdStats(closes)
  const boll = bollStats(closes)
  const atr = atrStats(candles)
  const kdj = kdjStats(candles)
  const volume = volumeStats(candles)
  const rsi6 = rsiLast(closes, 6)
  const rsi14 = rsiLast(closes, 14)
  const bias20 = ma.ma20 ? round(((close - ma.ma20) / ma.ma20) * 100, 2) : null
  const bias60 = ma.ma60 ? round(((close - ma.ma60) / ma.ma60) * 100, 2) : null
  const ret5d = ret(5)
  const ret20d = ret(20)
  const ret60d = ret(60)
  const ret120d = ret(120)
  const ranges = {
    low20d: levelOf(candles, 20, 'low'),
    high20d: levelOf(candles, 20, 'high'),
    low60d: levelOf(candles, 60, 'low'),
    high60d: levelOf(candles, 60, 'high'),
    low120d: levelOf(candles, 120, 'low'),
    high120d: levelOf(candles, 120, 'high')
  }

  const tags: string[] = []
  if (alignment === '多头排列' || alignment === '空头排列' || alignment === '均线粘合') tags.push(alignment)
  if (ma.ma20 != null) {
    if (close > ma.ma20) tags.push('价格站上MA20')
    else if (close < ma.ma20) tags.push('价格跌破MA20')
  }
  if (ma.ma60 != null) {
    if (close > ma.ma60) tags.push('价格站上MA60')
    else if (close < ma.ma60) tags.push('价格跌破MA60')
  }
  if (macd.cross === 'golden') tags.push('MACD金叉(近5周期)')
  if (macd.cross === 'death') tags.push('MACD死叉(近5周期)')
  if (rsi14 != null && rsi14 >= 80) tags.push('RSI14超买')
  if (rsi14 != null && rsi14 <= 20) tags.push('RSI14超卖')
  if (boll.percentB != null) {
    if (boll.percentB > 100) tags.push('突破布林上轨')
    else if (boll.percentB < 0) tags.push('跌破布林下轨')
  }
  if (boll.squeezeRatio != null && boll.squeezeRatio <= 0.7) tags.push('布林带缩口')
  if (boll.squeezeRatio != null && boll.squeezeRatio >= 1.5) tags.push('布林带开口')
  if (volume.ratio != null && volume.ratio >= 1.5) tags.push('近5周期放量')
  if (volume.ratio != null && volume.ratio <= 0.6) tags.push('近5周期缩量')
  if (ranges.high20d != null && close >= ranges.high20d * 0.98) tags.push('接近20周期高点')
  if (ranges.low20d != null && close <= ranges.low20d * 1.02) tags.push('接近20周期低点')
  if (atr.atrPct != null && atr.atrPct >= 4) tags.push('波动率偏高')

  return {
    timeframe,
    bars: candles.length,
    lastDate: latest.time,
    lastClose: round(close, 3),
    ret5d,
    ret20d,
    ret60d,
    ret120d,
    returns: { ret5d, ret20d, ret60d, ret120d },
    ma5: ma.ma5,
    ma10: ma.ma10,
    ma20: ma.ma20,
    ma60: ma.ma60,
    ma120: ma.ma120,
    ma250: ma.ma250,
    ma,
    alignment,
    bias20,
    bias60,
    bias: { bias20, bias60 },
    macd,
    rsi6,
    rsi14,
    rsi: { rsi6, rsi14 },
    kdj,
    boll,
    atr14: atr.atr,
    atrPct: atr.atrPct,
    atr,
    volumeRatio: volume.ratio,
    low20d: ranges.low20d,
    high20d: ranges.high20d,
    low60d: ranges.low60d,
    high60d: ranges.high60d,
    low120d: ranges.low120d,
    high120d: ranges.high120d,
    supportResistance: ranges,
    volume,
    tags
  }
}

async function stockName(ctx: ToolContext, code: string): Promise<string> {
  const row = ctx.store.db.prepare('SELECT name FROM stock_meta WHERE code = ?').get(code) as
    | { name?: string }
    | undefined
  return row?.name || code
}

async function historicalQuotes(ctx: ToolContext, codes: string[]): Promise<Record<string, unknown>[]> {
  const asOf = ctx.asOf && ASOF_PATTERN.test(ctx.asOf) ? ctx.asOf : undefined
  if (!asOf) return []
  const cutoffTs = Date.parse(`${asOf}T23:59:59+08:00`)
  return Promise.all(
    codes.map(async (input) => {
      const code = normalizeCode(input)
      const name = await stockName(ctx, code)
      try {
        const k = await ctx.market.getKline(code, 'day', 1, 260)
        const candles = k.candles.filter((c) => c.ts <= cutoffTs)
        const last = candles[candles.length - 1]
        const prev = candles[candles.length - 2]
        if (!last) {
          return {
            code,
            name,
            price: null,
            asOf,
            historical: true,
            stale: true,
            error: `截止 ${asOf} 无历史 K 线`
          }
        }
        const change = prev ? last.close - prev.close : 0
        return {
          code,
          name,
          price: round(last.close, 3),
          prevClose: prev ? round(prev.close, 3) : round(last.close, 3),
          open: round(last.open, 3),
          high: round(last.high, 3),
          low: round(last.low, 3),
          change: round(change, 3),
          changePct: prev && prev.close ? round((last.close / prev.close - 1) * 100, 2) : 0,
          volume: last.volume,
          amount: last.amount,
          time: last.time,
          source: 'asOf-kline',
          stale: true,
          asOf,
          historical: true,
          note: '按 asOf 截止日历史日 K 还原，禁止使用实时行情。'
        }
      } catch (err) {
        return { code, name, price: null, asOf, historical: true, stale: true, error: errorText(err) }
      }
    })
  )
}

async function fetchOverviewRaw(code: string): Promise<{ raw: Record<string, unknown>; error?: string }> {
  const fields =
    'f57,f58,f43,f44,f45,f46,f47,f48,f49,f50,f51,f52,f60,f116,f117,f162,f167,f168,f169,f170,f171,f173,f183,f184,f185,f186,f187,f188,f189,f190,f191,f192'
  try {
    const j = await fetchJson<{ data?: Record<string, unknown> }>(
      `https://push2.eastmoney.com/api/qt/stock/get?secid=${secidOf(code)}&fields=${fields}`,
      'https://quote.eastmoney.com/'
    )
    const raw = j.data || {}
    if (!Object.keys(raw).length) return { raw, error: '行情接口返回空数据' }
    return { raw }
  } catch (err) {
    return { raw: {}, error: errorText(err) }
  }
}

async function fetchFinancialRows(code: string, limit: number, asOf?: string): Promise<Record<string, unknown>[]> {
  const url = `https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/ZYZBAjaxNew?type=0&code=${marketPrefix(code)}${code.slice(2)}`
  const j = await fetchJson<{ data?: Record<string, unknown>[] }>(url, 'https://emweb.securities.eastmoney.com/')
  const rows = (j.data || [])
    .map((r) => ({
      reportDate: String(r.REPORT_DATE || '').slice(0, 10),
      noticeDate: String(r.NOTICE_DATE || r.REPORT_DATE || '').slice(0, 10),
      reportType: r.REPORT_TYPE,
      revenue: r.TOTALOPERATEREVE,
      revenueYoY: r.TOTALOPERATEREVETZ,
      netProfit: r.PARENTNETPROFIT,
      netProfitYoY: r.PARENTNETPROFITTZ,
      deductedNetProfit: r.KCFJCXSYJLR,
      roe: r.ROEJQ,
      grossMargin: r.XSMLL,
      netMargin: r.XSJLL,
      debtRatio: r.ZCFZL,
      eps: r.EPSJB,
      bps: r.BPS,
      cashPerShare: r.MGJYXJJE
    }))
    .filter((r) => (!asOf ? true : (r.noticeDate || r.reportDate) <= asOf))
  return rows.slice(0, limit)
}

export const marketTools: ToolDef[] = [
  {
    name: 'get_portfolio',
    description: '查看当前用户全部账户的总资产、现金、持仓、盈亏、指数与市场状态。每次判断前先调用。',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: async (ctx) => {
      const overview = await ctx.trading.overview(ctx.userId)
      return {
        text: JSON.stringify(
          {
            accounts: overview.accounts.map(fmtAccount),
            indices: compactQuotes(overview.indices),
            market: overview.market
          },
          null,
          2
        ),
        data: overview
      }
    }
  },
  {
    name: 'list_positions',
    description: '查看指定账户（默认 AI 模拟盘）的持仓明细与实时行情。',
    parameters: {
      type: 'object',
      properties: { account_id: { type: 'number', description: '账户 ID，省略则用默认模拟盘' } },
      required: []
    },
    handler: async (ctx, args) => {
      const accountId = args.account_id ? Number(args.account_id) : ctx.accountId || firstSimAccount(ctx)
      const r = await ctx.trading.enrichPositions(ctx.userId, accountId)
      return { text: JSON.stringify(fmtAccount(r.account), null, 2), data: r }
    }
  },
  {
    name: 'get_quote',
    description: '获取一只或多只 A 股/指数的实时行情。代码示例：sh600519、sz000001。',
    parameters: {
      type: 'object',
      properties: {
        codes: { type: 'array', items: { type: 'string' }, description: '标的代码列表' },
        force: { type: 'boolean', description: '是否强制刷新' }
      },
      required: ['codes']
    },
    handler: async (ctx, args) => {
      const codes = (args.codes as string[]) || []
      if (ctx.asOf && ASOF_PATTERN.test(ctx.asOf)) {
        const quotes = await historicalQuotes(ctx, codes)
        return {
          text: JSON.stringify(
            {
              asOf: ctx.asOf,
              historical: true,
              note: '历史回放模式：仅返回 asOf 当日或之前的收盘数据，不使用实时行情。',
              quotes
            },
            null,
            2
          ),
          data: quotes
        }
      }
      const qs = await ctx.market.getQuotes(codes, { force: !!args.force })
      return { text: JSON.stringify(compactQuotes(qs), null, 2), data: qs }
    }
  },
  {
    name: 'get_klines',
    description: '获取 K 线（日/周/月/60m/30m/15m/5m/1m），返回最近若干根，供趋势与位置分析。',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        symbol: { type: 'string', description: 'code 的兼容别名' },
        period: { type: 'string', enum: ['day', 'week', 'month', '60m', '30m', '15m', '5m', '1m'] },
        adjust: { type: 'number', description: '1 前复权，0 不复权' },
        limit: { type: 'number', description: '本次返回根数，默认 120，最大 300' },
        days: { type: 'number', description: 'limit 的兼容别名' },
        offset: { type: 'number', description: '从最新一根向前跳过的根数，用于分段读取更早历史' },
        startDate: { type: 'string', description: '可选 YYYY-MM-DD；只返回该日及之后的 K 线' },
        endDate: { type: 'string', description: '可选 YYYY-MM-DD；历史补录时只返回到该日收盘为止的 K 线' }
      },
      required: []
    },
    handler: async (ctx, args) => {
      const rawLimit = args.limit != null ? Number(args.limit) : args.days != null ? Number(args.days) : 120
      const pageSize = Math.max(1, Math.min(300, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 120))
      const rawOffset = Number(args.offset ?? 0)
      const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0
      const startDate = String(args.startDate || '').slice(0, 10)
      const requestedEnd = String(args.endDate || '').slice(0, 10)
      const cutoff =
        ctx.asOf && ASOF_PATTERN.test(ctx.asOf)
          ? ASOF_PATTERN.test(requestedEnd) && requestedEnd < ctx.asOf
            ? requestedEnd
            : ctx.asOf
          : requestedEnd
      const hasDateRange = ASOF_PATTERN.test(startDate) || ASOF_PATTERN.test(cutoff)
      const fetchLimit = Math.min(30000, Math.max(600, pageSize + offset + 60, hasDateRange ? 2000 : 0))
      const rawAdjust = args.adjust == null ? 1 : Number(args.adjust)
      const adjust = rawAdjust === 0 || rawAdjust === 1 || rawAdjust === 2 ? rawAdjust : 1
      const k = await ctx.market.getKline(
        str(args.code || args.symbol, 'code'),
        String(args.period || 'day'),
        adjust,
        fetchLimit
      )
      let candles = k.candles
      if (ASOF_PATTERN.test(cutoff)) {
        const endTs = Date.parse(`${cutoff}T23:59:59+08:00`)
        if (Number.isFinite(endTs)) candles = candles.filter((c) => c.ts <= endTs)
      }
      if (ASOF_PATTERN.test(startDate)) {
        const startTs = Date.parse(`${startDate}T00:00:00+08:00`)
        if (Number.isFinite(startTs)) candles = candles.filter((c) => c.ts >= startTs)
      }
      const total = candles.length
      const endIndex = Math.max(0, total - offset)
      const startIndex = Math.max(0, endIndex - pageSize)
      const page = candles.slice(startIndex, endIndex)
      const hasMore = startIndex > 0
      const nextOffset = hasMore ? offset + page.length : null
      return {
        text: JSON.stringify(
          {
            code: k.code,
            period: k.period,
            source: k.source,
            asOf: cutoff || null,
            startDate: ASOF_PATTERN.test(startDate) ? startDate : null,
            endDate: ASOF_PATTERN.test(cutoff) ? cutoff : null,
            total,
            offset,
            limit: pageSize,
            returned: page.length,
            hasMore,
            nextOffset,
            candles: page.map((c) => ({
              time: c.time,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume
            }))
          },
          null,
          2
        ),
        data: {
          ...k,
          candles: page,
          total,
          offset,
          limit: pageSize,
          hasMore,
          nextOffset,
          startDate: ASOF_PATTERN.test(startDate) ? startDate : null,
          endDate: ASOF_PATTERN.test(cutoff) ? cutoff : null
        }
      }
    }
  },
  {
    name: 'get_stock_overview',
    description: '个股全景：实时行情、估值（PE/PB/市值）、52 周高低、均线位置、换手与量比。',
    parameters: {
      type: 'object',
      properties: { code: { type: 'string', description: '如 sh600519 / sz000001' } },
      required: ['code']
    },
    handler: async (ctx, args) => {
      const code = normalizeCode(str(args.code, 'code'))
      const asOf = ctx.asOf && ASOF_PATTERN.test(ctx.asOf) ? ctx.asOf : undefined
      const k = await ctx.market.getKline(code, 'day', 1, 260).catch(() => null)
      const allCandles = k?.candles || []
      const cutoffTs = asOf ? Date.parse(`${asOf}T23:59:59+08:00`) : Number.POSITIVE_INFINITY
      const candles = asOf ? allCandles.filter((c) => c.ts <= cutoffTs) : allCandles
      const latestCandle = candles[candles.length - 1] || null
      const prevCandle = candles[candles.length - 2] || null
      let quote: Quote | null = null
      let raw: Record<string, unknown> = {}
      let rawError: string | undefined
      if (!asOf) {
        const [live] = await ctx.market.getQuotes([code], { force: true })
        quote = live || null
        const rawInfo = await fetchOverviewRaw(code)
        raw = rawInfo.raw
        rawError = rawInfo.error
        if (!quote && !latestCandle) throw new Error(rawError || '无法获取行情')
      } else if (!latestCandle) {
        throw new Error(`截止 ${asOf} 无历史 K 线`)
      }
      const name = quote?.name || (await stockName(ctx, code))
      const closes = candles.map((c) => c.close)
      const high52 = candles.length ? Math.max(...candles.map((c) => c.high)) : null
      const low52 = candles.length ? Math.min(...candles.map((c) => c.low)) : null
      const ma = (n: number): number | null => {
        if (closes.length < n) return null
        const win = closes.slice(-n)
        return round(win.reduce((s, x) => s + x, 0) / n, 3)
      }
      const price = quote?.price ?? latestCandle?.close ?? null
      const changePct = quote
        ? round(quote.changePct, 2)
        : prevCandle && latestCandle && prevCandle.close
          ? round((latestCandle.close / prevCandle.close - 1) * 100, 2)
          : null
      const out = {
        code,
        name,
        price,
        changePct,
        open: quote?.open ?? latestCandle?.open ?? null,
        high: quote?.high ?? latestCandle?.high ?? null,
        low: quote?.low ?? latestCandle?.low ?? null,
        prevClose: quote?.prevClose ?? prevCandle?.close ?? latestCandle?.close ?? null,
        volume: quote?.volume ?? latestCandle?.volume ?? null,
        amount: quote?.amount ?? latestCandle?.amount ?? null,
        turnoverPct: asOf ? null : scaleValue(raw.f168),
        peTtm: asOf ? null : scaleValue(raw.f162),
        pb: asOf ? null : scaleValue(raw.f167),
        marketCap: asOf ? null : raw.f116 != null ? Number(raw.f116) : quote?.marketCap ?? null,
        floatMarketCap: asOf ? null : raw.f117 != null ? Number(raw.f117) : null,
        amplitudePct: asOf ? null : scaleValue(raw.f171),
        volumeRatio: asOf ? null : scaleValue(raw.f50),
        high52,
        low52,
        positionIn52w:
          price != null && high52 && low52 && high52 > low52
            ? round(((price - low52) / (high52 - low52)) * 100, 1)
            : null,
        ma5: ma(5),
        ma10: ma(10),
        ma20: ma(20),
        ma60: ma(60),
        ma120: ma(120),
        ma250: ma(250),
        quoteTime: asOf ? latestCandle?.time ?? null : quote?.time ?? null,
        source: asOf ? 'asOf-kline' : quote?.source ?? null,
        stale: asOf ? true : quote?.stale ?? null,
        asOf: asOf ?? null,
        historical: !!asOf,
        note: asOf
          ? '历史回放模式：估值与实时行情字段已屏蔽，仅用 asOf 前日 K 派生指标。'
          : 'PE/PB/换手来自东财 push2；52 周与均线按前复权日 K 计算。',
        errors: rawError ? [rawError] : []
      }
      return { text: JSON.stringify(out, null, 2), data: out }
    }
  },
  {
    name: 'inspect_stock',
    description:
      '【超级组合拳】一次调用并发拉取个股：价格/52周分位/均线 + 财务业绩 + 主营产品构成（纯度校验）+ 第0步资产负债与质押解禁排雷 + 同行估值对比 + 内部台账与实盘病例。看任意公司首选此工具。',
    parameters: {
      type: 'object',
      properties: { code: { type: 'string', description: '标的代码，如 sh603893' } },
      required: ['code']
    },
    handler: async (ctx, args) => {
      const code = normalizeCode(str(args.code, 'code'))
      const historicalCutoff = ctx.asOf && /^\d{4}-\d{2}-\d{2}$/.test(ctx.asOf) ? ctx.asOf : undefined
      const [quoteRes, rawRes, kRes, finRes, revRes, flagRes, peerRes] = await Promise.allSettled([
        historicalCutoff ? Promise.resolve([] as Quote[]) : ctx.market.getQuotes([code], { force: true }),
        historicalCutoff
          ? Promise.resolve<{ raw: Record<string, unknown>; error?: string }>({ raw: {} })
          : fetchOverviewRaw(code),
        ctx.market.getKline(code, 'day', 1, 260),
        fetchFinancialRows(code, 4, historicalCutoff),
        ctx.researchData ? ctx.researchData.getRevenueBreakdown(code) : Promise.resolve(null),
        ctx.researchData ? ctx.researchData.getStepZeroRedFlags(code) : Promise.resolve(null),
        ctx.researchData && !historicalCutoff ? ctx.researchData.getValuationAndPeers(code) : Promise.resolve(null)
      ])

      const allCandles = kRes.status === 'fulfilled' ? kRes.value.candles : []
      const candles = historicalCutoff
        ? allCandles.filter((c) => c.ts <= Date.parse(`${historicalCutoff}T23:59:59+08:00`))
        : allCandles
      const closes = candles.map((c) => c.close)
      const latestCandle = candles[candles.length - 1] || null
      const q = quoteRes.status === 'fulfilled' && quoteRes.value[0] ? quoteRes.value[0] : null
      const refPrice = q?.price ?? latestCandle?.close ?? null
      const high52 = candles.length ? Math.max(...candles.slice(-250).map((c) => c.high)) : null
      const low52 = candles.length ? Math.min(...candles.slice(-250).map((c) => c.low)) : null
      const ma = (n: number): number | null =>
        closes.length < n ? null : round(closes.slice(-n).reduce((s, x) => s + x, 0) / n, 3)
      const rawInfo =
        rawRes.status === 'fulfilled'
          ? rawRes.value
          : { raw: {} as Record<string, unknown>, error: errorText(rawRes.reason) }
      const raw = rawInfo.raw
      const scale = scaleValue
      const dataErrors: string[] = []
      if (rawInfo.error) dataErrors.push(`行情快照：${rawInfo.error}`)
      if (quoteRes.status === 'rejected') dataErrors.push(`实时行情：${errorText(quoteRes.reason)}`)
      if (kRes.status === 'rejected') dataErrors.push(`日 K：${errorText(kRes.reason)}`)
      if (finRes.status === 'rejected') dataErrors.push(`财务指标：${errorText(finRes.reason)}`)
      if (revRes.status === 'rejected') dataErrors.push(`主营构成：${errorText(revRes.reason)}`)
      if (flagRes.status === 'rejected') dataErrors.push(`排雷：${errorText(flagRes.reason)}`)
      if (peerRes.status === 'rejected') dataErrors.push(`同行估值：${errorText(peerRes.reason)}`)

      const cog = cognitiveOf(ctx)
      const thesis = cog.getThesis(code)
      const latestEval = ctx.store.db
        .prepare(
          'SELECT id, eval_date, rating, approval_status, substr(overall_eval,1,300) overall_eval FROM stock_evaluations WHERE stock_code = ? AND (? IS NULL OR (substr(eval_date,1,10) <= ? AND substr(COALESCE(updated_at, created_at),1,10) <= ?)) ORDER BY eval_date DESC, id DESC LIMIT 1'
        )
        .get(code, historicalCutoff || null, historicalCutoff || null, historicalCutoff || null)
      const cases = cog
        .searchCaseMemories(code, 3)
        .filter((c) => !historicalCutoff || String(c.created_at || '').slice(0, 10) <= historicalCutoff)

      const out = {
        code,
        asOf: historicalCutoff || null,
        market: {
          name: q?.name || thesis?.name || code,
          price: refPrice,
          changePct: q ? round(q.changePct, 2) : null,
          peTtm: historicalCutoff ? null : scale(raw.f162),
          pb: historicalCutoff ? null : scale(raw.f167),
          marketCap: historicalCutoff ? null : raw.f116 != null ? Number(raw.f116) : q?.marketCap ?? null,
          high52,
          low52,
          positionIn52w:
            refPrice && high52 && low52 && high52 > low52
              ? round(((refPrice - low52) / (high52 - low52)) * 100, 1)
              : null,
          ma20: ma(20),
          ma60: ma(60),
          ma120: ma(120),
          ma250: ma(250)
        },
        financials: finRes.status === 'fulfilled' ? finRes.value : { error: errorText(finRes.reason) },
        revenueBreakdown: revRes.status === 'fulfilled' ? revRes.value : { error: errorText(revRes.reason) },
        stepZeroRedFlags: flagRes.status === 'fulfilled' ? flagRes.value : { error: errorText(flagRes.reason) },
        valuationAndPeers: peerRes.status === 'fulfilled' ? peerRes.value : { error: errorText(peerRes.reason) },
        dataErrors,
        internalMemory: {
          thesis,
          latestEval: latestEval || null,
          relatedCases: cases.map((c) => ({
            direction: c.direction,
            context: c.context_summary,
            outcome: c.outcome_summary,
            lesson: c.lesson
          }))
        }
      }
      return { text: JSON.stringify(out, null, 2), data: out }
    }
  },
  {
    name: 'get_financials',
    description: '最近 8 期主要财务指标：营收/净利及同比、ROE、毛利率、净利率、资产负债率、EPS。',
    parameters: {
      type: 'object',
      properties: { code: { type: 'string' }, limit: { type: 'number' } },
      required: ['code']
    },
    handler: async (ctx, args) => {
      const code = normalizeCode(str(args.code, 'code'))
      const limit = Math.max(1, Math.min(12, Number(args.limit || 8)))
      const cutoff = ctx.asOf && /^\d{4}-\d{2}-\d{2}$/.test(ctx.asOf) ? ctx.asOf : undefined
      const rows = await fetchFinancialRows(code, limit, cutoff)
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'get_stock_news',
    description: '搜索个股/主题的财经新闻（支持历史日期截断 <= endDate），返回时间、标题、媒体、摘要与链接。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '股票名称、代码或主题' },
        limit: { type: 'number' },
        endDate: { type: 'string', description: '可选 YYYY-MM-DD；历史补录时只保留不晚于该日期的新闻' }
      },
      required: ['query']
    },
    handler: async (ctx, args) => {
      const query = str(args.query, 'query', 100)
      const limit = Math.max(1, Math.min(20, Number(args.limit || 10)))
      const requestedEnd = String(args.endDate || '').slice(0, 10)
      const cutoff =
        ctx.asOf && ASOF_PATTERN.test(ctx.asOf)
          ? ASOF_PATTERN.test(requestedEnd) && requestedEnd < ctx.asOf
            ? requestedEnd
            : ctx.asOf
          : requestedEnd
      const pageSize = ASOF_PATTERN.test(cutoff) ? 30 : Math.max(limit, 10)
      const maxPages = ASOF_PATTERN.test(cutoff) ? 5 : 1
      const items: { date: string; title: string; media: string; summary: string; url: string }[] = []
      const seen = new Set<string>()
      for (let pageIndex = 1; pageIndex <= maxPages; pageIndex += 1) {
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
              pageIndex,
              pageSize,
              preTag: '',
              postTag: ''
            }
          }
        }
        const url = `https://search-api-web.eastmoney.com/search/jsonp?cb=cb&param=${encodeURIComponent(JSON.stringify(param))}`
        const reqSig = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000)
        const res = await fetch(url, {
          signal: reqSig,
          headers: { 'User-Agent': 'Mozilla/5.0 KairodenMarkets/0.1', Referer: 'https://so.eastmoney.com/' }
        })
        if (!res.ok) throw new Error(`新闻搜索失败 ${res.status}`)
        const json = parseJsonp(await res.text()) as {
          result?: {
            cmsArticleWebOld?: {
              date: string
              title: string
              content: string
              mediaName: string
              url: string
            }[]
          }
        } | null
        const rows = json?.result?.cmsArticleWebOld || []
        if (!rows.length) break
        for (const row of rows) {
          const date = String(row.date || '')
          if (ASOF_PATTERN.test(cutoff) && date.slice(0, 10) > cutoff) continue
          const urlKey = String(row.url || '')
          if (urlKey && seen.has(urlKey)) continue
          if (urlKey) seen.add(urlKey)
          items.push({
            date,
            title: stripEm(row.title),
            media: row.mediaName,
            summary: stripEm(row.content).slice(0, 500),
            url: row.url
          })
          if (items.length >= limit) break
        }
        if (items.length >= limit) break
        if (rows.length < pageSize) break
      }
      const limited = items.slice(0, limit)
      return { text: JSON.stringify(limited, null, 2), data: limited }
    }
  },
  {
    name: 'get_announcements',
    description: '获取公司公告列表（支持 endDate 历史时间截断；返回 artCode 可继续用 get_announcement_detail 读正文/PDF）。',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        limit: { type: 'number' },
        endDate: { type: 'string', description: '可选 YYYY-MM-DD' },
        category: { type: 'string', description: '可选过滤词，如 调研、业绩、减持' }
      },
      required: ['code']
    },
    handler: async (ctx, args) => {
      const code = normalizeCode(str(args.code, 'code'))
      const limit = Math.max(1, Math.min(20, Number(args.limit || 10)))
      const requestedEnd = String(args.endDate || '').slice(0, 10)
      const cutoff =
        ctx.asOf && ASOF_PATTERN.test(ctx.asOf)
          ? ASOF_PATTERN.test(requestedEnd) && requestedEnd < ctx.asOf
            ? requestedEnd
            : ctx.asOf
          : requestedEnd
      if (ctx.researchData) {
        const items = await ctx.researchData.listAnnouncements(code, {
          limit,
          endDate: /^\d{4}-\d{2}-\d{2}$/.test(cutoff) ? cutoff : undefined,
          category: args.category ? String(args.category) : undefined
        })
        return { text: JSON.stringify(items, null, 2), data: items }
      }
      const pageSize = ASOF_PATTERN.test(cutoff) ? 40 : limit
      const maxPages = ASOF_PATTERN.test(cutoff) ? 5 : 1
      const category = args.category ? String(args.category) : ''
      const items: { artCode: string; date: string; title: string; url: string }[] = []
      const seen = new Set<string>()
      for (let pageIndex = 1; pageIndex <= maxPages; pageIndex += 1) {
        const url = `https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=${pageSize}&page_index=${pageIndex}&ann_type=A&client_source=web&stock_list=${code.slice(2)}`
        const j = await fetchJson<{ data?: { list?: Record<string, unknown>[] } }>(url, 'https://data.eastmoney.com/')
        const rows = j.data?.list || []
        if (!rows.length) break
        for (const row of rows) {
          const artCode = String(row.art_code || '')
          const date = String(row.notice_date || row.display_time || '').slice(0, 10)
          const title = String(row.title || '')
          if (ASOF_PATTERN.test(cutoff) && date > cutoff) continue
          if (category && !title.includes(category)) continue
          if (artCode && seen.has(artCode)) continue
          if (artCode) seen.add(artCode)
          items.push({
            artCode,
            date,
            title,
            url: `https://data.eastmoney.com/notices/detail/${code.slice(2)}/${artCode}.html`
          })
          if (items.length >= limit) break
        }
        if (items.length >= limit) break
        if (rows.length < pageSize) break
      }
      const limited = items.slice(0, limit)
      return { text: JSON.stringify(limited, null, 2), data: limited }
    }
  },
  {
    name: 'get_announcement_detail',
    description: '深度读取公告全文与 PDF 附件正文（自动用 unpdf 解析业绩说明会、定期报告摘要、重要事项公告），支持 offset/limit 分块读取长报告。',
    parameters: {
      type: 'object',
      properties: {
        art_code: { type: 'string', description: '公告编码，如 AN202612011832254889；若省略请填 code' },
        code: { type: 'string', description: '当只知道股票代码时，自动取最近一条（或匹配 keyword 的）公告原文' },
        keyword: { type: 'string', description: '按标题关键词匹配公告，如 业绩说明会 / 减持' },
        max_chars: { type: 'number' },
        offset: { type: 'number', description: '可选，正文字符起始偏移（用于分块读取长 PDF/公告）' },
        limit: { type: 'number', description: '可选，本次读取的最大字符数' }
      },
      required: []
    },
    handler: async (ctx, args) => {
      if (!ctx.researchData) throw new Error('公告正文解析模块未挂载')
      let artCode = String(args.art_code || '').trim()
      if (!artCode) {
        const code = normalizeCode(str(args.code, 'code'))
        const list = await ctx.researchData.listAnnouncements(code, {
          limit: 15,
          endDate: ctx.asOf && /^\d{4}-\d{2}-\d{2}$/.test(ctx.asOf) ? ctx.asOf : undefined,
          category: args.keyword ? String(args.keyword) : undefined
        })
        if (!list.length) throw new Error('未找到符合条件的公告')
        artCode = list[0].artCode
      }
      const wantsSlice = args.offset != null || args.limit != null
      const maxChars = wantsSlice
        ? 150000
        : Math.max(1000, Math.min(20000, Number(args.max_chars || 12000)))
      const detail = await ctx.researchData.getAnnouncementDetail(artCode, {
        includeFullPdf: true,
        maxChars
      })
      if (!wantsSlice) {
        return { text: JSON.stringify(detail, null, 2), data: detail }
      }
      const bodySource = detail.pdf?.text ? 'pdf' : 'noticeContent'
      const fullBody = detail.pdf?.text || detail.noticeContent || ''
      const slice = sliceText(fullBody, args, { maxLimit: 50000 })
      const meta = paginationMeta(slice)
      const paged = {
        ...detail,
        noticeContent: bodySource === 'noticeContent' ? slice.text : detail.noticeContent,
        pdf: detail.pdf ? { ...detail.pdf, text: bodySource === 'pdf' ? slice.text : detail.pdf.text } : null,
        bodySource,
        ...meta,
        pagination: meta
      }
      return { text: JSON.stringify(paged, null, 2), data: paged }
    }
  },
  {
    name: 'get_sector_ranking',
    description: '行业板块涨跌与主力资金排名（东财），用于判断主线、轮动与拥挤度。',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'number', description: '返回涨幅榜/跌幅榜各多少，默认 10' } },
      required: []
    },
    handler: async (_ctx, args) => {
      const limit = Math.max(3, Math.min(30, Number(args.limit || 10)))
      const fields = 'f12,f14,f3,f62,f184,f66,f69,f72,f75,f78,f81,f84,f87'
      const url = `https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=200&po=1&np=1&fltt=2&invt=2&fid=f3&fs=m:90+t:2&fields=${fields}`
      const j = await fetchJson<{ data?: { diff?: Record<string, unknown>[] } }>(url, 'https://quote.eastmoney.com/')
      const rows = (j.data?.diff || []).map((r) => ({
        code: r.f12,
        name: r.f14,
        changePct: Number(r.f3 || 0),
        mainNetInflow: Number(r.f62 || 0),
        mainNetPct: Number(r.f184 || 0)
      }))
      const top = rows.slice(0, limit)
      const bottom = [...rows].sort((a, b) => a.changePct - b.changePct).slice(0, limit)
      return { text: JSON.stringify({ top, bottom }, null, 2), data: { top, bottom } }
    }
  },
  {
    name: 'get_money_flow',
    description: '个股主力/超大单/大单资金流（东财，可能受数据源限流；失败时返回提示而非崩溃）。',
    parameters: {
      type: 'object',
      properties: { code: { type: 'string' }, limit: { type: 'number' } },
      required: ['code']
    },
    handler: async (_ctx, args) => {
      const code = normalizeCode(str(args.code, 'code'))
      const limit = Math.max(3, Math.min(30, Number(args.limit || 10)))
      const url = `https://push2.eastmoney.com/api/qt/stock/fflow/kline/get?lmt=${limit}&klt=101&secid=${secidOf(code)}&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65`
      const j = await fetchJson<{ data?: { klines?: string[] } }>(url, 'https://data.eastmoney.com/')
      const lines = j.data?.klines || []
      if (!lines.length) throw new Error('资金流数据暂不可用（数据源限流），请以量价与换手率替代判断')
      const rows = lines.map((line) => {
        const f = line.split(',')
        return {
          date: f[0],
          mainNet: Number(f[1] || 0),
          smallNet: Number(f[2] || 0),
          mediumNet: Number(f[3] || 0),
          largeNet: Number(f[4] || 0),
          superNet: Number(f[5] || 0),
          mainPct: Number(f[6] || 0)
        }
      })
      return { text: JSON.stringify(rows, null, 2), data: rows }
    }
  },
  {
    name: 'screen_stocks',
    description:
      '主动全市场 A 股筛选器：按行业/关键词/估值/市值/涨跌/换手/主力资金排序，发现 5000+ 股票中的长期候选。历史回放（asOf）时仅用本地 stock_meta 与已存日 K，不泄漏未来行情。',
    parameters: {
      type: 'object',
      properties: {
        industry: { type: 'string', description: '行业/板块关键词，如 半导体、电力设备' },
        keyword: { type: 'string', description: '代码、名称或行业关键词' },
        exclude_st: { type: 'boolean', description: '是否排除 ST/退市风险股，默认 true' },
        max_pe: { type: 'number', description: '市盈率上限（TTM）' },
        min_pe: { type: 'number', description: '市盈率下限（TTM）' },
        max_pb: { type: 'number', description: '市净率上限' },
        min_mktcap_yi: { type: 'number', description: '总市值下限（亿元）' },
        max_mktcap_yi: { type: 'number', description: '总市值上限（亿元）' },
        sort_by: {
          type: 'string',
          enum: ['changePct', 'turnover', 'mainInflow', 'pe_asc', 'mktcap_desc'],
          description: '排序字段，默认 changePct'
        },
        limit: { type: 'number', description: '返回条数，默认 20，最大 100' }
      },
      required: []
    },
    handler: async (ctx, args) => {
      const sortAllowed: StockScreenSort[] = ['changePct', 'turnover', 'mainInflow', 'pe_asc', 'mktcap_desc']
      const sortRaw = String(args.sort_by || 'changePct')
      const sortBy: StockScreenSort = (sortAllowed as string[]).includes(sortRaw)
        ? (sortRaw as StockScreenSort)
        : 'changePct'
      const asOf = ctx.asOf && ASOF_PATTERN.test(ctx.asOf) ? ctx.asOf : undefined
      const excludeSt =
        args.exclude_st === undefined ? true : !(args.exclude_st === false || args.exclude_st === 'false')
      const result = await screenMarketStocks({
        industry: args.industry != null ? String(args.industry) : undefined,
        keyword: args.keyword != null ? String(args.keyword) : undefined,
        excludeSt,
        maxPe: optionalNumber(args.max_pe),
        minPe: optionalNumber(args.min_pe),
        maxPb: optionalNumber(args.max_pb),
        minMktcapYi: optionalNumber(args.min_mktcap_yi),
        maxMktcapYi: optionalNumber(args.max_mktcap_yi),
        sortBy,
        limit: Math.max(1, Math.min(100, Number(args.limit) || 20)),
        store: ctx.store,
        asOf,
        localOnly: !!asOf
      })
      const out = {
        asOf: asOf ?? null,
        source: result.source,
        note: result.note,
        count: result.count,
        stocks: result.items
      }
      return { text: JSON.stringify(out, null, 2), data: out }
    }
  },
  {
    name: 'analyze_technicals',
    description:
      '确定性多周期技术结构分析（日 K / 周 K）：多周期收益、MA5-250 与排列、BIAS、MACD、RSI(6/14)、KDJ、BOLL/%B/带宽、ATR、20/60/120 周期支撑压力、量比与事实性技术标签。历史回放严格遵守 asOf 截止。',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: '标的代码，如 sh600519 / sz000001' },
        period: { type: 'string', enum: ['day', 'week', 'both'], description: '分析周期，默认 both' }
      },
      required: ['code']
    },
    handler: async (ctx, args) => {
      const code = normalizeCode(str(args.code, 'code'))
      const periodArg = String(args.period || 'both').toLowerCase()
      const wantDay = periodArg !== 'week'
      const wantWeek = periodArg !== 'day'
      const asOf = ctx.asOf && ASOF_PATTERN.test(ctx.asOf) ? ctx.asOf : undefined
      const k = await ctx.market.getKline(code, 'day', 1, 1600)
      let daily = k.candles
      if (asOf) {
        const cutoff = Date.parse(`${asOf}T23:59:59+08:00`)
        daily = daily.filter((c) => c.ts <= cutoff)
      }
      if (!daily.length) throw new Error(asOf ? `截止 ${asOf} 无历史 K 线` : `${code} 无可用 K 线`)
      const name = await stockName(ctx, code)
      const out: Record<string, unknown> = {
        code,
        name,
        asOf: asOf ?? null,
        source: asOf ? 'asOf-kline' : k.source,
        note: asOf
          ? '历史回放模式：仅使用 asOf 截止日及之前的日/周 K 线，不使用实时行情。'
          : '基于前复权日 K 聚合周 K 的确定性技术指标，不含主观预测。'
      }
      if (wantDay) out.daily = analyzeBars(daily, 'day')
      if (wantWeek) out.weekly = analyzeBars(aggregateWeeklyBars(daily), 'week')
      return { text: JSON.stringify(out, null, 2), data: out }
    }
  }
]
