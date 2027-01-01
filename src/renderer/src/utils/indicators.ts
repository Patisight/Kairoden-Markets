export interface MaLine {
  period: number
  color: string
  visible: boolean
}

export interface IndicatorConfig {
  ma: MaLine[]
  boll: { enabled: boolean; period: number; std: number }
  macd: { fast: number; slow: number; signal: number }
  kdj: { n: number; m1: number; m2: number }
  rsi: { periods: number[] }
}

export const MA_COLORS = ['#e6c375', '#6fa9e8', '#c793e8', '#61c2a5', '#e07863', '#9aa7b8']

export function defaultIndicators(): IndicatorConfig {
  return {
    ma: [
      { period: 5, color: MA_COLORS[0], visible: true },
      { period: 10, color: MA_COLORS[1], visible: true },
      { period: 20, color: MA_COLORS[2], visible: true },
      { period: 60, color: MA_COLORS[3], visible: true }
    ],
    boll: { enabled: false, period: 20, std: 2 },
    macd: { fast: 12, slow: 26, signal: 9 },
    kdj: { n: 9, m1: 3, m2: 3 },
    rsi: { periods: [6, 12, 24] }
  }
}

export function loadIndicatorConfig(): IndicatorConfig {
  const base = defaultIndicators()
  try {
    const saved = JSON.parse(localStorage.getItem('kairoden.chart.indicators.v2') || 'null') as Partial<IndicatorConfig> | null
    if (!saved) return base
    return {
      ma: Array.isArray(saved.ma) && saved.ma.length ? saved.ma.slice(0, 6) : base.ma,
      boll: { ...base.boll, ...(saved.boll || {}) },
      macd: { ...base.macd, ...(saved.macd || {}) },
      kdj: { ...base.kdj, ...(saved.kdj || {}) },
      rsi: { ...base.rsi, ...(saved.rsi || {}) }
    }
  } catch {
    return base
  }
}

export function saveIndicatorConfig(cfg: IndicatorConfig): void {
  localStorage.setItem('kairoden.chart.indicators.v2', JSON.stringify(cfg))
}

interface Bar {
  close: number
  high: number
  low: number
}

function ma(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = []
  let sum = 0
  for (let i = 0; i < values.length; i++) {
    sum += values[i]
    if (i >= n) sum -= values[i - n]
    out.push(i >= n - 1 ? round(sum / n) : null)
  }
  return out
}

function ema(values: number[], n: number): number[] {
  const k = 2 / (n + 1)
  const out: number[] = []
  values.forEach((v, i) => out.push(i === 0 ? v : v * k + out[i - 1] * (1 - k)))
  return out
}

function round(n: number): number {
  return Math.round((n + Number.EPSILON) * 1000) / 1000
}

export interface ComputedIndicators {
  ma: Record<string, (number | null)[]>
  boll: { mid: (number | null)[]; upper: (number | null)[]; lower: (number | null)[] }
  macd: { dif: number[]; dea: number[]; macd: number[] }
  kdj: { k: number[]; d: number[]; j: number[] }
  rsi: Record<string, number[]>
}

export function computeIndicators(candles: Bar[], cfg: IndicatorConfig): ComputedIndicators {
  const closes = candles.map((c) => {
    const v = Number(c.close)
    return Number.isFinite(v) ? v : 0
  })
  const outMa: Record<string, (number | null)[]> = {}
  const seenMa = new Set<number>()
  for (const line of cfg.ma) {
    const n = Math.max(1, Math.min(500, Math.floor(Number(line.period) || 1)))
    if (seenMa.has(n)) continue
    seenMa.add(n)
    outMa[String(n)] = ma(closes, n)
  }

  const bp = Math.max(2, Math.min(500, Math.floor(cfg.boll.period || 20)))
  const std = Math.max(0.5, Math.min(6, Number(cfg.boll.std) || 2))
  const bollMid: (number | null)[] = []
  const bollUp: (number | null)[] = []
  const bollLow: (number | null)[] = []
  for (let i = 0; i < closes.length; i++) {
    if (i < bp - 1) {
      bollMid.push(null)
      bollUp.push(null)
      bollLow.push(null)
      continue
    }
    const win = closes.slice(i - bp + 1, i + 1)
    const avg = win.reduce((s, x) => s + x, 0) / bp
    const variance = win.reduce((s, x) => s + (x - avg) ** 2, 0) / bp
    const sd = Math.sqrt(variance)
    bollMid.push(round(avg))
    bollUp.push(round(avg + std * sd))
    bollLow.push(round(avg - std * sd))
  }

  const rawFast = Math.max(1, Math.min(250, Math.floor(Number(cfg.macd.fast) || 12)))
  const rawSlow = Math.max(2, Math.min(400, Math.floor(Number(cfg.macd.slow) || 26)))
  const fast = rawFast < rawSlow ? rawFast : Math.min(rawFast, rawSlow - 1)
  const slow = rawSlow > fast ? rawSlow : fast + 1
  const signal = Math.max(1, Math.min(100, Math.floor(Number(cfg.macd.signal) || 9)))
  const emaFast = ema(closes, fast)
  const emaSlow = ema(closes, slow)
  const dif = closes.map((_, i) => emaFast[i] - emaSlow[i])
  const dea = ema(dif, signal)
  const macd = dif.map((v, i) => (v - dea[i]) * 2)

  const n = Math.max(1, Math.min(200, Math.floor(cfg.kdj.n || 9)))
  const m1 = Math.max(1, Math.min(100, Math.floor(cfg.kdj.m1 || 3)))
  const m2 = Math.max(1, Math.min(100, Math.floor(cfg.kdj.m2 || 3)))
  const k: number[] = []
  const d: number[] = []
  const j: number[] = []
  let prevK = 50
  let prevD = 50
  for (let i = 0; i < candles.length; i++) {
    const from = Math.max(0, i - n + 1)
    const win = candles.slice(from, i + 1)
    const lows = win.map((x, idx) => {
      const l = Number(x.low)
      return Number.isFinite(l) && l > 0 ? l : closes[from + idx]
    })
    const highs = win.map((x, idx) => {
      const h = Number(x.high)
      return Number.isFinite(h) && h > 0 ? h : closes[from + idx]
    })
    const low = Math.min(...lows)
    const high = Math.max(...highs)
    const rsv = !Number.isFinite(low) || !Number.isFinite(high) || high <= low ? 50 : ((closes[i] - low) / (high - low)) * 100
    prevK = ((m1 - 1) * prevK + rsv) / m1
    prevD = ((m2 - 1) * prevD + prevK) / m2
    k.push(round(prevK))
    d.push(round(prevD))
    j.push(round(3 * prevK - 2 * prevD))
  }

  const outRsi: Record<string, number[]> = {}
  const seenRsi = new Set<number>()
  for (const p of cfg.rsi.periods) {
    const period = Math.max(2, Math.min(200, Math.floor(Number(p) || 6)))
    if (seenRsi.has(period)) continue
    seenRsi.add(period)
    const values: number[] = []
    let avgGain = 0
    let avgLoss = 0
    for (let i = 0; i < closes.length; i++) {
      if (i === 0) {
        values.push(50)
        continue
      }
      const diff = closes[i] - closes[i - 1]
      const gain = Math.max(0, diff)
      const loss = Math.max(0, -diff)
      if (i < period) {
        avgGain = (avgGain * (i - 1) + gain) / i
        avgLoss = (avgLoss * (i - 1) + loss) / i
      } else {
        avgGain = (avgGain * (period - 1) + gain) / period
        avgLoss = (avgLoss * (period - 1) + loss) / period
      }
      values.push(round(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss)))
    }
    outRsi[String(period)] = values
  }

  return {
    ma: outMa,
    boll: { mid: bollMid, upper: bollUp, lower: bollLow },
    macd: { dif: dif.map(round), dea: dea.map(round), macd: macd.map(round) },
    kdj: { k, d, j },
    rsi: outRsi
  }
}
