<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  AlertTriangle,
  ArrowRight,
  CandlestickChart,
  Eraser,
  MessageSquare,
  Minus,
  PanelLeft,
  PanelLeftClose,
  PanelRight,
  PanelRightClose,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  Square,
  Star,
  Trash2,
  TrendingUp,
  X
} from 'lucide-vue-next'
import EChart from '../components/EChart.vue'
import StockSearchInput from '../components/StockSearchInput.vue'
import WorkspaceSubnav from '../components/WorkspaceSubnav.vue'
import ChartSidePanel from '../components/chart/ChartSidePanel.vue'
import Modal from '../components/Modal.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import SplitHandle from '@/components/ui/SplitHandle.vue'
import PaneRestoreRail from '@/components/ui/PaneRestoreRail.vue'
import { marketTabs } from '../components/workspaceTabs'
import { del, get, post } from '../api'
import { state, toast } from '../store'
import {
  fmtCompact,
  fmtCost,
  fmtMoney,
  fmtPct,
  fmtPrice,
  fmtQty,
  fmtSigned,
  num,
  pnlClass,
  shortCode,
  truncate
} from '../utils/format'
import {
  IndicatorConfig,
  MA_COLORS,
  computeIndicators,
  defaultIndicators,
  loadIndicatorConfig,
  saveIndicatorConfig,
  type ComputedIndicators
} from '../utils/indicators'
import type { DeepReportSummary } from '../types/cognitive'

const route = useRoute()
const router = useRouter()

type SubMode = 'NONE' | 'MACD' | 'KDJ' | 'RSI'
type ZoomRange = '1M' | '3M' | '6M' | '1Y' | 'ALL'

interface HoldingCostSide {
  avgCost: number
  quantity: number
  marketValue: number
  unrealizedPnl: number
  unrealizedPnlPct: number
}

interface HoldingCosts {
  ai: HoldingCostSide | null
  real: HoldingCostSide | null
}

const MIN_LEFT = 160
const MAX_LEFT = 340
const MIN_RIGHT = 270
const MAX_RIGHT = 560
const COMPACT_LEFT = 188
const COMPACT_RIGHT = 320
const DEFAULT_LEFT = 210
const DEFAULT_RIGHT = 360

function clampValue(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function storedNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = Number(localStorage.getItem(key))
    if (Number.isFinite(v) && v > 0) return clampValue(v, min, max)
  } catch {
    /* localStorage unavailable */
  }
  return fallback
}

function storedBool(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key)
    if (v == null) return fallback
    return v === '1' || v === 'true'
  } catch {
    return fallback
  }
}

function persist(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* ignore quota / privacy mode */
  }
}

function isCompactScreen(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(max-width: 1360px)').matches
}

const compactViewport = ref(isCompactScreen())
const leftCustomized = ref(false)
const rightCustomized = ref(false)

const railOpen = ref(storedBool('kairoden.chart.railOpen', true))
const sideOpen = ref(storedBool('kairoden.chart.sideOpen', true))
const showCostLines = ref(storedBool('kairoden.chart.costLines', true))
const leftWidth = ref(storedNumber('kairoden.chart.leftW', DEFAULT_LEFT, MIN_LEFT, MAX_LEFT))
const rightWidth = ref(storedNumber('kairoden.chart.rightW', DEFAULT_RIGHT, MIN_RIGHT, MAX_RIGHT))
const dragging = ref<'left' | 'right' | null>(null)

const effectiveLeftWidth = computed(() =>
  compactViewport.value && !leftCustomized.value ? Math.min(leftWidth.value, COMPACT_LEFT) : leftWidth.value
)
const effectiveRightWidth = computed(() =>
  compactViewport.value && !rightCustomized.value ? Math.min(rightWidth.value, COMPACT_RIGHT) : rightWidth.value
)

const railFilter = ref<'all' | 'position' | 'watch'>('all')
const railQuery = ref('')
const watchlistItems = ref<any[]>([])
const railQuotes = ref<Record<string, any>>({})
const code = ref(String(route.params.code || ''))
const period = ref('day')
const adjust = ref(1)
const limit = computed(() => (state.settings?.app?.klineFullHistory === false ? 1200 : 20000))
const loading = ref(false)
const forceLoading = ref(false)
const chartError = ref('')
const data = ref<any>(null)
const sub = ref<SubMode>('NONE')
const drawingTool = ref<'none' | 'hline' | 'trend' | 'rect'>('none')
const pendingPoints = ref<{ time: string; price: number }[]>([])
const chartRef = ref<any>(null)
const hoverIdx = ref<number | null>(null)
const hoverTrade = ref<any>(null)
const drawingsOpen = ref(false)
const quote = ref<any>(null)
const zoomRange = ref<ZoomRange>('1Y')
const isCustomZoom = ref(false)
const zoomPresetTick = ref(0)
let currentZoom: { start: number; end: number } | null = null
const indicatorOpen = ref(false)
const indCfg = ref<IndicatorConfig>(loadIndicatorConfig())
const indDraft = ref<IndicatorConfig>(defaultIndicators())
const rsiText = ref('6,12,24')
const fullHistory = ref(false)
const cognitive = ref<any>(null)
const watchBusy = ref(false)
const deletingDrawingId = ref<number | null>(null)

let loadedCode = ''
let cognitiveSeq = 0
let reqSeq = 0
let cleanupDrag: (() => void) | null = null
let mediaQuery: MediaQueryList | null = null
let onMediaChange: ((e: MediaQueryListEvent) => void) | null = null

const periods = [
  { key: 'day', label: '日K' },
  { key: 'week', label: '周K' },
  { key: 'month', label: '月K' },
  { key: '60m', label: '60分' },
  { key: '30m', label: '30分' },
  { key: '15m', label: '15分' },
  { key: '5m', label: '5分' },
  { key: '1m', label: '1分' }
]

const periodLabelMap: Record<string, string> = {
  all: '全周期',
  day: '日K',
  week: '周K',
  month: '月K',
  '60m': '60分',
  '30m': '30分',
  '15m': '15分',
  '5m': '5分',
  '1m': '1分',
  intraday: '分时'
}

const sourceLabelMap: Record<string, string> = {
  sina: '新浪',
  eastmoney: '东方财富',
  tencent: '腾讯',
  local: '本地缓存',
  cache: '本地缓存',
  remote: '在线行情',
  aggregate: '周期聚合'
}

function sourceLabel(src: unknown): string {
  const key = String(src || '').trim().toLowerCase()
  if (!key) return '—'
  return sourceLabelMap[key] || String(src)
}

function drawingPeriodLabel(p: unknown): string {
  const key = String(p || 'all').trim().toLowerCase()
  return periodLabelMap[key] || key
}

const subOptions: { key: SubMode; label: string }[] = [
  { key: 'NONE', label: '仅量能' },
  { key: 'MACD', label: 'MACD' },
  { key: 'KDJ', label: 'KDJ' },
  { key: 'RSI', label: 'RSI' }
]

const zoomOptions: { key: ZoomRange; label: string }[] = [
  { key: '1M', label: '近1月' },
  { key: '3M', label: '近3月' },
  { key: '6M', label: '近6月' },
  { key: '1Y', label: '近1年' },
  { key: 'ALL', label: '全部' }
]

function cssVar(name: string, fallback = ''): string {
  if (typeof window === 'undefined') return fallback
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

const chartTheme = computed(() => {
  // Touch state.theme so canvas palette refreshes immediately when theme changes.
  void state.theme
  const accent = cssVar('--accent', 'gold')
  const accent2 = cssVar('--accent-2', accent)
  const up = cssVar('--mkt-up', 'crimson')
  const down = cssVar('--mkt-down', 'seagreen')
  const flat = cssVar('--mkt-flat', 'slategray')
  const muted = cssVar('--muted', flat)
  const info = cssVar('--status-info', 'cornflowerblue')
  const infoText = cssVar('--status-info-text', info)
  const warn = cssVar('--status-warn', 'goldenrod')
  const panel3 = cssVar('--panel-3', 'rgb(27,32,43)')
  const text = cssVar('--text', 'gainsboro')
  const line = cssVar('--line', 'rgba(148,163,184,0.14)')
  const lineSubtle = cssVar('--line-subtle', 'rgba(148,163,184,0.08)')
  const accentSoft = cssVar('--accent-soft', 'rgba(211,174,94,0.16)')
  const accentLine = cssVar('--accent-line', 'rgba(211,174,94,0.45)')
  const infoSoft = cssVar('--status-info-soft', 'rgba(111,169,232,0.16)')
  const upSoft = cssVar('--mkt-up-soft', 'rgba(229,77,80,0.42)')
  const downSoft = cssVar('--mkt-down-soft', 'rgba(36,168,115,0.42)')
  return {
    accent,
    accent2,
    up,
    down,
    flat,
    muted,
    info,
    infoText,
    warn,
    panel3,
    text,
    line,
    lineSubtle,
    accentSoft,
    accentLine,
    infoSoft,
    upSoft,
    downSoft,
    onMarker: 'white',
    rectFill: 'rgba(199, 147, 232, 0.10)',
    rectBorder: 'rgba(199, 147, 232, 0.55)',
    purple: 'rgb(199, 147, 232)',
    bollBand: muted,
    bollMid: warn
  }
})

const candles = computed(() => (data.value?.kline?.candles || []) as any[])

// Memoize heavy 20k-bar indicator calculation separately from UI-only toggles
// (cost lines, hover state, MA visibility/color changes).
const indicatorCalcKey = computed(() => {
  const cfg = indCfg.value
  const maPeriods = [...new Set(cfg.ma.map((m) => Math.max(1, Math.min(500, Math.floor(Number(m.period) || 1)))))]
    .sort((a, b) => a - b)
    .join(',')
  const rsiPeriods = [...new Set(cfg.rsi.periods.map((p) => Math.max(2, Math.min(200, Math.floor(Number(p) || 6)))))]
    .sort((a, b) => a - b)
    .join(',')
  return `${maPeriods}|${cfg.boll.period}:${cfg.boll.std}|${cfg.macd.fast}:${cfg.macd.slow}:${cfg.macd.signal}|${cfg.kdj.n}:${cfg.kdj.m1}:${cfg.kdj.m2}|${rsiPeriods}`
})

let cachedCandlesRef: any[] | null = null
let cachedCalcKey = ''
let cachedIndicators: ComputedIndicators = {
  ma: {},
  boll: { mid: [], upper: [], lower: [] },
  macd: { dif: [], dea: [], macd: [] },
  kdj: { k: [], d: [], j: [] },
  rsi: {}
}

const indicators = computed<ComputedIndicators>(() => {
  const c = candles.value
  const key = indicatorCalcKey.value
  if (c === cachedCandlesRef && key === cachedCalcKey) return cachedIndicators
  cachedCandlesRef = c
  cachedCalcKey = key
  if (!c.length) {
    cachedIndicators = {
      ma: {},
      boll: { mid: [], upper: [], lower: [] },
      macd: { dif: [], dea: [], macd: [] },
      kdj: { k: [], d: [], j: [] },
      rsi: {}
    }
    return cachedIndicators
  }
  cachedIndicators = computeIndicators(c, indCfg.value)
  return cachedIndicators
})

const trades = computed(() => (data.value?.trades || []) as any[])
const drawings = computed(() => (data.value?.drawings || []) as any[])
const evaluation = computed(() => data.value?.evaluation || null)
const intel = computed(() => (data.value?.intel || []) as any[])
const deepReports = computed<DeepReportSummary[]>(() => (data.value?.deepReports || []) as DeepReportSummary[])
const watchItem = computed(() => data.value?.watch || null)
const holdingCosts = computed<HoldingCosts | null>(() => data.value?.holdingCosts || null)
const isIntraday = computed(() => ['60m', '30m', '15m', '5m', '1m'].includes(period.value))
const visibleMa = computed(() => indCfg.value.ma.filter((m) => m.visible))
const railWatchlist = computed(() => watchlistItems.value)

const railPositions = computed(() => {
  const accounts = (state.overview?.accounts as any[]) || []
  const seen = new Set<string>()
  const rows: { code: string; name: string; price?: number; changePct?: number; kind: 'position' }[] = []
  for (const account of accounts) {
    for (const p of (account.positions || []) as any[]) {
      const c = String(p.code || '')
      if (!c || seen.has(c)) continue
      seen.add(c)
      rows.push({
        code: c,
        name: p.name || c,
        price: p.price != null ? num(p.price) : undefined,
        changePct: p.today_pnl_pct != null ? num(p.today_pnl_pct) : undefined,
        kind: 'position'
      })
    }
  }
  return rows
})

const railWatches = computed(() =>
  watchlistItems.value.map((w) => {
    const q = railQuotes.value[w.code]
    return {
      code: String(w.code),
      name: w.name || q?.name || w.code,
      price: q?.price != null ? num(q.price) : undefined,
      changePct: q?.changePct != null ? num(q.changePct) : undefined,
      kind: 'watch' as const
    }
  })
)

const railRows = computed(() => {
  let rows: { code: string; name: string; price?: number; changePct?: number; kind: 'position' | 'watch' }[]
  if (railFilter.value === 'position') rows = railPositions.value
  else if (railFilter.value === 'watch') rows = railWatches.value
  else {
    const held = new Set(railPositions.value.map((r) => r.code))
    rows = [...railPositions.value, ...railWatches.value.filter((r) => !held.has(r.code))]
  }
  const term = railQuery.value.trim().toLowerCase()
  if (term) rows = rows.filter((r) => `${r.code}${r.name}`.toLowerCase().includes(term))
  return rows
})

function candleLabel(c: any): string {
  if (!c) return ''
  if (!isIntraday.value) return String(c.time).slice(0, 10)
  return String(c.time).slice(5, 16)
}

const labels = computed(() => candles.value.map(candleLabel))
const labelSet = computed(() => new Set(labels.value))
const currentBar = computed(() => candles.value[candles.value.length - 1] || null)

function isPointCompatible(time: unknown): boolean {
  const s = String(time || '').trim()
  if (!s) return false
  const pointIntraday = s.includes(':')
  if (pointIntraday !== isIntraday.value) return false
  return labelSet.value.has(s)
}

function nearestIndex(trade: any): number {
  if (!isIntraday.value) {
    const d = String(trade.trade_date || trade.traded_at || '').slice(0, 10)
    let idx = labels.value.findIndex((l) => l >= d)
    if (idx < 0) idx = labels.value.length - 1
    return Math.max(0, idx)
  }
  const ts = Date.parse(trade.traded_at)
  let best = 0
  let diff = Infinity
  candles.value.forEach((c: any, i: number) => {
    const dd = Math.abs(c.ts - ts)
    if (dd < diff) {
      diff = dd
      best = i
    }
  })
  return best
}

const tradeMarkers = computed(() => {
  const th = chartTheme.value
  return trades.value.map((t) => {
    const idx = nearestIndex(t)
    return {
      value: [labels.value[idx], t.price],
      trade: t,
      itemStyle: { color: t.direction === 'buy' ? th.up : th.down },
      label: { formatter: t.direction === 'buy' ? 'B' : 'S', color: th.onMarker, fontSize: 9, fontWeight: 700 }
    }
  })
})

function lineSeries(name: string, values: any[], color: string, gridIndex: number, width = 1.15, dashed = false) {
  return {
    name,
    type: 'line',
    xAxisIndex: gridIndex,
    yAxisIndex: gridIndex,
    data: values,
    symbol: 'none',
    smooth: false,
    lineStyle: { width, color, type: dashed ? 'dashed' : 'solid', opacity: 0.88 },
    itemStyle: { color },
    connectNulls: false,
    z: 3
  }
}

const zoomStart = computed(() => {
  const n = candles.value.length
  const bars = { '1M': 24, '3M': 66, '6M': 132, '1Y': 250, ALL: n }[zoomRange.value]
  if (!n || bars >= n) return 0
  return Math.max(0, 100 - (bars / n) * 100)
})

const activeZoomWindow = computed(() => {
  void zoomPresetTick.value
  if (currentZoom) return currentZoom
  return { start: zoomStart.value, end: 100 }
})

function selectZoomRange(range: ZoomRange): void {
  zoomRange.value = range
  currentZoom = null
  isCustomZoom.value = false
  zoomPresetTick.value++
}

const hudIndex = computed(() => {
  const n = candles.value.length
  if (!n) return -1
  const i = hoverIdx.value
  return i != null && i >= 0 && i < n ? i : n - 1
})

const hoverBar = computed(() => (hudIndex.value >= 0 ? candles.value[hudIndex.value] : null))

const hudStats = computed(() => {
  const bar = hoverBar.value
  if (!bar) return null
  const prev = candles.value[hudIndex.value - 1]
  const prevClose = Number(prev?.close) || Number(bar.open) || 0
  const changePct = prevClose ? (Number(bar.close) / prevClose - 1) * 100 : 0
  const high = Number(bar.high) || 0
  const low = Number(bar.low) || 0
  const amplitude = prevClose ? ((high - low) / prevClose) * 100 : 0
  const cls = pnlClass(changePct)
  return {
    changePct,
    amplitude,
    dir: cls === 'up' ? 'hud-up' : cls === 'down' ? 'hud-down' : 'hud-flat'
  }
})

function numText(v: unknown, digits = 2): string {
  const n = Number(v)
  return Number.isFinite(n) ? n.toFixed(digits) : '—'
}

const hudMa = computed(() => {
  const i = hudIndex.value
  if (i < 0) return []
  const ind = indicators.value
  return visibleMa.value.map((m) => {
    const n = String(Math.max(1, Math.floor(m.period)))
    return { k: `MA${n}`, v: ind.ma?.[n]?.[i], color: m.color }
  })
})

const bollHud = computed(() => {
  if (!indCfg.value.boll.enabled) return null
  const i = hudIndex.value
  if (i < 0) return null
  const boll = indicators.value.boll
  return { upper: boll?.upper?.[i], mid: boll?.mid?.[i], lower: boll?.lower?.[i] }
})

const hudSub = computed(() => {
  const i = hudIndex.value
  if (i < 0 || sub.value === 'NONE') return []
  const ind = indicators.value
  const th = chartTheme.value
  if (sub.value === 'MACD') {
    return [
      { k: 'MACD', v: ind.macd?.macd?.[i], color: th.muted },
      { k: 'DIF', v: ind.macd?.dif?.[i], color: th.accent2 },
      { k: 'DEA', v: ind.macd?.dea?.[i], color: th.info }
    ]
  }
  if (sub.value === 'KDJ') {
    return [
      { k: 'K', v: ind.kdj?.k?.[i], color: th.accent2 },
      { k: 'D', v: ind.kdj?.d?.[i], color: th.info },
      { k: 'J', v: ind.kdj?.j?.[i], color: th.purple }
    ]
  }
  const cols = [th.accent2, th.info, th.purple, th.down]
  return indCfg.value.rsi.periods.map((p, idx) => ({
    k: `RSI${p}`,
    v: ind.rsi?.[String(p)]?.[i],
    color: cols[idx % cols.length]
  }))
})

const option = computed(() => {
  const c = candles.value
  const ind = indicators.value
  const th = chartTheme.value
  const hasSub = sub.value !== 'NONE'
  const gridCount = hasSub ? 3 : 2
  const axisIndexes = Array.from({ length: gridCount }, (_, i) => i)
  const subSeries: any[] = []

  if (sub.value === 'MACD') {
    subSeries.push({
      name: 'MACD',
      type: 'bar',
      xAxisIndex: 2,
      yAxisIndex: 2,
      data: (ind.macd?.macd || []).map((v: number) => {
        const cls = pnlClass(v)
        const barColor = cls === 'up' ? th.up : cls === 'down' ? th.down : th.flat
        return { value: v, itemStyle: { color: barColor, opacity: 0.72 } }
      }),
      barWidth: '55%'
    })
    subSeries.push(lineSeries('DIF', ind.macd?.dif || [], th.accent2, 2, 1.1))
    subSeries.push(lineSeries('DEA', ind.macd?.dea || [], th.info, 2, 1.1))
  } else if (sub.value === 'KDJ') {
    subSeries.push(lineSeries('K', ind.kdj?.k || [], th.accent2, 2, 1.1))
    subSeries.push(lineSeries('D', ind.kdj?.d || [], th.info, 2, 1.1))
    subSeries.push(lineSeries('J', ind.kdj?.j || [], th.purple, 2, 1.1))
  } else if (sub.value === 'RSI') {
    const cols = [th.accent2, th.info, th.purple, th.down]
    indCfg.value.rsi.periods.forEach((p, i) => {
      subSeries.push(lineSeries(`RSI${p}`, ind.rsi?.[String(p)] || [], cols[i % cols.length], 2, 1.1))
    })
  }

  const maSeries = visibleMa.value.map((m) => {
    const n = String(Math.max(1, Math.floor(m.period)))
    return lineSeries(`MA${n}`, ind.ma?.[n] || [], m.color, 0, 1.15)
  })
  const bollSeries = indCfg.value.boll.enabled
    ? [
        lineSeries('BOLL上', ind.boll?.upper || [], th.bollBand, 0, 1, true),
        lineSeries('BOLL中', ind.boll?.mid || [], th.bollMid, 0, 1, true),
        lineSeries('BOLL下', ind.boll?.lower || [], th.bollBand, 0, 1, true)
      ]
    : []

  const markLines: any[] = []
  const markAreas: any[] = []
  for (const d of drawings.value) {
    let pts: any[] = []
    try {
      pts = JSON.parse(d.points)
    } catch {
      continue
    }
    if (d.type === 'hline' && pts[0]) {
      markLines.push({
        yAxis: pts[0].price,
        lineStyle: { color: d.color || th.accent, width: 1, type: 'dashed', opacity: 0.9 },
        label: {
          show: true,
          position: 'insideEndTop',
          formatter: `${fmtPrice(pts[0].price, code.value)}`,
          color: d.color || th.accent,
          fontSize: 10
        }
      })
    }
    if (d.type === 'trend' && pts.length >= 2) {
      if (d.period === 'all' && (!isPointCompatible(pts[0].time) || !isPointCompatible(pts[1].time))) continue
      if (d.period && d.period !== 'all' && d.period !== period.value) continue
      if (!isPointCompatible(pts[0].time) || !isPointCompatible(pts[1].time)) continue
      markLines.push({
        coords: [
          [pts[0].time, pts[0].price],
          [pts[1].time, pts[1].price]
        ],
        lineStyle: { color: d.color || th.info, width: 1.2, opacity: 0.95 },
        label: { show: false }
      })
    }
    if (d.type === 'rect' && pts.length >= 2) {
      if (d.period === 'all' && (!isPointCompatible(pts[0].time) || !isPointCompatible(pts[1].time))) continue
      if (d.period && d.period !== 'all' && d.period !== period.value) continue
      if (!isPointCompatible(pts[0].time) || !isPointCompatible(pts[1].time)) continue
      markAreas.push([
        {
          coord: [pts[0].time, pts[0].price],
          itemStyle: { color: th.rectFill, borderColor: th.rectBorder, borderWidth: 1 }
        },
        { coord: [pts[1].time, pts[1].price] }
      ])
    }
  }

  if (showCostLines.value) {
    const ai = holdingCosts.value?.ai
    const real = holdingCosts.value?.real
    const refPrice = Number(quote.value?.price || (c.length ? c[c.length - 1]?.close : 0) || 0)
    if (ai && Number(ai.avgCost) > 0) {
      const avgCost = Number(ai.avgCost)
      const pnlPct = refPrice > 0 ? ((refPrice - avgCost) / avgCost) * 100 : Number(ai.unrealizedPnlPct)
      markLines.push({
        yAxis: avgCost,
        lineStyle: { color: th.accent2, width: 1.25, type: [5, 4], opacity: 0.92 },
        label: {
          show: true,
          position: 'insideEndTop',
          formatter: `AI成本 ${fmtCost(avgCost, code.value)} (${fmtPct(pnlPct)})`,
          backgroundColor: th.accentSoft,
          borderColor: th.accentLine,
          borderWidth: 1,
          borderRadius: 4,
          padding: [2, 6],
          color: th.accent2,
          fontSize: 10
        }
      })
    }
    if (real && Number(real.avgCost) > 0) {
      const avgCost = Number(real.avgCost)
      const pnlPct = refPrice > 0 ? ((refPrice - avgCost) / avgCost) * 100 : Number(real.unrealizedPnlPct)
      markLines.push({
        yAxis: avgCost,
        lineStyle: { color: th.info, width: 1.25, type: [4, 4], opacity: 0.92 },
        label: {
          show: true,
          position: 'insideStartTop',
          formatter: `我的成本 ${fmtCost(avgCost, code.value)} (${fmtPct(pnlPct)})`,
          backgroundColor: th.infoSoft,
          borderColor: th.info,
          borderWidth: 1,
          borderRadius: 4,
          padding: [2, 6],
          color: th.infoText,
          fontSize: 10
        }
      })
    }
  }

  const yAxis: any[] = [
    {
      scale: true,
      gridIndex: 0,
      position: 'right',
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: th.muted,
        fontSize: 10,
        formatter: (v: number) => fmtPrice(v, code.value),
        fontFamily: 'SF Mono, Menlo, Consolas, monospace'
      },
      splitLine: { lineStyle: { color: th.lineSubtle, type: 'dashed', width: 1 } }
    },
    {
      scale: true,
      gridIndex: 1,
      position: 'right',
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { show: false },
      splitLine: { show: false }
    }
  ]
  if (hasSub) {
    yAxis.push({
      scale: true,
      gridIndex: 2,
      position: 'right',
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: th.muted, fontSize: 10 },
      splitLine: { lineStyle: { color: th.lineSubtle, type: 'dashed', width: 1 } }
    })
  }

  const dz = activeZoomWindow.value
  return {
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { color: th.muted, fontFamily: '-apple-system, PingFang SC, sans-serif' },
    axisPointer: {
      type: 'cross',
      link: [{ xAxisIndex: 'all' }],
      lineStyle: { color: th.line, type: 'dashed', width: 1 },
      crossStyle: { color: th.line, type: 'dashed', width: 1 },
      label: { backgroundColor: th.panel3, color: th.text, fontSize: 10, padding: [3, 6] }
    },
    tooltip: { trigger: 'axis', axisPointer: { type: 'cross' }, showContent: false },
    grid: hasSub
      ? [
          { left: 26, right: 64, top: 10, height: '56%' },
          { left: 26, right: 64, top: '69%', height: '10%' },
          { left: 26, right: 64, top: '81%', height: '14%' }
        ]
      : [
          { left: 26, right: 64, top: 10, bottom: '24%' },
          { left: 26, right: 64, top: '79%', bottom: 26 }
        ],
    xAxis: axisIndexes.map((i) => ({
      type: 'category',
      data: labels.value,
      gridIndex: i,
      boundaryGap: true,
      axisLine: { lineStyle: { color: th.line } },
      axisTick: { show: false },
      axisLabel: {
        show: i === gridCount - 1,
        color: th.muted,
        fontSize: 10,
        hideOverlap: true,
        fontFamily: 'SF Mono, Menlo, Consolas, monospace'
      },
      splitLine: { show: false },
      axisPointer: {
        label: {
          show: i === gridCount - 1,
          backgroundColor: th.panel3,
          color: th.text,
          fontSize: 10,
          padding: [3, 6]
        }
      }
    })),
    yAxis,
    dataZoom: [
      {
        type: 'inside',
        xAxisIndex: axisIndexes,
        start: dz.start,
        end: dz.end,
        zoomOnMouseWheel: true,
        moveOnMouseMove: true,
        moveOnMouseWheel: false
      },
      {
        type: 'slider',
        xAxisIndex: axisIndexes,
        start: dz.start,
        end: dz.end,
        bottom: 4,
        height: 8,
        showDetail: false,
        showDataShadow: false,
        borderColor: 'transparent',
        backgroundColor: th.lineSubtle,
        fillerColor: th.accentSoft,
        handleSize: 0,
        brushSelect: false,
        textStyle: { color: 'transparent', fontSize: 0 }
      }
    ],
    series: [
      {
        name: 'K线',
        type: 'candlestick',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: c.map((x: any) => [x.open, x.close, x.low, x.high]),
        itemStyle: {
          color: th.up,
          color0: th.down,
          borderColor: th.up,
          borderColor0: th.down,
          borderWidth: 0.9
        },
        markLine: { symbol: 'none', silent: true, data: markLines },
        markArea: { silent: true, data: markAreas }
      },
      ...maSeries,
      ...bollSeries,
      {
        name: '成交量',
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: c.map((x: any) => {
          const diff = Number(x.close) - Number(x.open)
          const cls = pnlClass(diff)
          return {
            value: x.volume,
            itemStyle: {
              color: cls === 'up' ? th.upSoft : cls === 'down' ? th.downSoft : th.flat,
              opacity: cls === 'flat' ? 0.55 : 1
            }
          }
        }),
        barWidth: '60%'
      },
      ...subSeries,
      {
        name: '成交',
        type: 'scatter',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: tradeMarkers.value,
        symbolSize: 17,
        label: { show: true, position: 'inside', color: th.onMarker, fontSize: 9, fontWeight: 700 },
        emphasis: { scale: 1.4, itemStyle: { borderColor: th.onMarker, borderWidth: 1 } },
        z: 10
      }
    ]
  }
})

function tradeAmount(t: any): number {
  return Number(t?.amount || (Number(t?.price) || 0) * (Number(t?.quantity) || 0))
}

function tradeFees(t: any): number {
  return Number(t?.commission || 0) + Number(t?.stamp_tax || 0) + Number(t?.transfer_fee || 0)
}

function resetStockTransientState(resetZoom = true): void {
  chartError.value = ''
  hoverIdx.value = null
  hoverTrade.value = null
  pendingPoints.value = []
  drawingTool.value = 'none'
  if (resetZoom) {
    currentZoom = null
    isCustomZoom.value = false
    zoomPresetTick.value++
  }
}

async function load(force = false, opts: { preserveZoom?: boolean } = {}): Promise<void> {
  if (!code.value) return
  const seq = ++reqSeq
  if (force) forceLoading.value = true
  else loading.value = true
  chartError.value = ''
  if (!opts.preserveZoom) {
    currentZoom = null
    isCustomZoom.value = false
    zoomPresetTick.value++
  }
  if (loadedCode !== code.value) {
    loadedCode = code.value
    cognitive.value = null
    cognitiveSeq++
  }
  try {
    const r = await get<any>(
      `/chart?code=${encodeURIComponent(code.value)}&period=${period.value}&adjust=${adjust.value}&limit=${limit.value}${force ? '&force=1' : ''}`
    )
    if (seq !== reqSeq) return
    data.value = r
    quote.value = r.quote
    fullHistory.value = !!r.kline?.fullHistory
    hoverIdx.value = null
    hoverTrade.value = null
    chartError.value = ''
    if (!cognitive.value) void loadCognitive()
  } catch (e) {
    if (seq === reqSeq) {
      const msg = (e as Error).message || '加载 K 线失败'
      chartError.value = msg
      data.value = null
      quote.value = null
      toast(msg, 'error')
    }
  } finally {
    if (seq === reqSeq) {
      loading.value = false
      forceLoading.value = false
    }
  }
}

async function loadCognitive(): Promise<void> {
  const target = code.value
  if (!target) return
  const seq = ++cognitiveSeq
  try {
    const r = await get<any>(`/stock/${encodeURIComponent(target)}/cognitive`)
    if (seq === cognitiveSeq && target === code.value) cognitive.value = r
  } catch {
    if (seq === cognitiveSeq) cognitive.value = null
  }
}

function askAI(): void {
  if (!code.value) return
  const label = `${quote.value?.name || shortCode(code.value)}（${code.value}）`
  void router.push({
    path: '/agent',
    query: {
      mode: 'mentor',
      stock: code.value,
      prompt: `请以投研搭档身份完整分析 ${label}：结合最新 K 线与量能、基本面与财务质量、行业供需和产业链位置、估值锚与关键催化，给出清晰的多空判断、可验证的证伪线与下一步跟踪清单。`
    }
  })
}

async function loadRailWatchlist(): Promise<void> {
  try {
    const r = await get<any>('/watchlist')
    watchlistItems.value = (r?.items || []) as any[]
  } catch {
    watchlistItems.value = []
    return
  }
  const codes = watchlistItems.value.map((i) => String(i.code)).filter(Boolean)
  if (!codes.length) {
    railQuotes.value = {}
    return
  }
  try {
    const chunks: string[][] = []
    for (let i = 0; i < codes.length; i += 40) chunks.push(codes.slice(i, i + 40))
    const results = await Promise.all(chunks.map((c) => get<any[]>(`/market/quotes?codes=${c.join(',')}`)))
    const map: Record<string, any> = {}
    for (const qs of results) for (const q of qs) map[q.code] = q
    railQuotes.value = map
  } catch {
    /* quotes are advisory; the rail still lists watchlist codes */
  }
}

function switchStock(nextCode: string, updateRoute = true): void {
  const target = String(nextCode || '').trim()
  if (!target) return
  const changed = code.value !== target
  code.value = target
  if (updateRoute) void router.replace(`/chart/${target}`)
  if (changed) {
    resetStockTransientState(true)
    data.value = null
    quote.value = null
    cognitive.value = null
    cognitiveSeq++
    loadedCode = ''
    void load(false, { preserveZoom: false })
  }
}

function selectStock(item: { code: string; name: string }): void {
  switchStock(item.code, true)
}

const lastDailyAdjust = ref(1)

function setPeriod(p: string): void {
  if (period.value === p) return
  const wasIntraday = ['60m', '30m', '15m', '5m', '1m'].includes(period.value)
  const willBeIntraday = ['60m', '30m', '15m', '5m', '1m'].includes(p)
  if (!wasIntraday && willBeIntraday) {
    lastDailyAdjust.value = adjust.value
    adjust.value = 0
  } else if (wasIntraday && !willBeIntraday) {
    adjust.value = lastDailyAdjust.value
  }
  period.value = p
  resetStockTransientState(true)
  void load(false, { preserveZoom: false })
}

function setAdjust(v: number): void {
  if (isIntraday.value || adjust.value === v) return
  adjust.value = v
  lastDailyAdjust.value = v
  void load(false, { preserveZoom: true })
}

async function toggleWatch(): Promise<void> {
  if (!code.value || watchBusy.value) return
  watchBusy.value = true
  try {
    if (watchItem.value) {
      await del(`/watchlist/${watchItem.value.id}`)
      toast('已从自选移除', 'success')
    } else {
      await post('/watchlist', { codes: [code.value] })
      toast('已加入自选', 'success')
    }
    await load(false, { preserveZoom: true })
    await loadRailWatchlist()
  } catch (e) {
    toast((e as Error).message || '操作自选失败', 'error')
  } finally {
    watchBusy.value = false
  }
}

function startTool(tool: 'hline' | 'trend' | 'rect'): void {
  drawingTool.value = drawingTool.value === tool ? 'none' : tool
  pendingPoints.value = []
  toast(
    drawingTool.value === 'none'
      ? '已退出画线'
      : drawingTool.value === 'hline'
        ? '点击 K 线图添加水平线'
        : '依次点击两个点完成画线',
    'info',
    2200
  )
}

function onChartReady(chart: any): void {
  chartRef.value = chart
  chart.off('updateAxisPointer')
  chart.off('mouseover')
  chart.off('mouseout')
  chart.off('click')
  chart.off('datazoom')
  chart.getZr().off('globalout')
  chart.getZr().off('click')

  chart.getZr().on('globalout', () => {
    hoverIdx.value = null
    hoverTrade.value = null
  })
  chart.on('datazoom', () => {
    try {
      const dz = (chart.getOption() as any)?.dataZoom?.[0]
      if (dz && Number.isFinite(dz.start) && Number.isFinite(dz.end)) {
        currentZoom = { start: dz.start, end: dz.end }
        isCustomZoom.value = true
      }
    } catch {
      /* ignore transient chart state */
    }
  })
  chart.on('updateAxisPointer', (ev: any) => {
    const infos = (ev?.axesInfo || []) as any[]
    const raw = (infos.find((info) => info?.axisDim === 'x') || infos[0])?.value
    if (raw == null) return
    let idx: number | null = null
    if (typeof raw === 'number' && Number.isFinite(raw)) idx = Math.round(raw)
    else {
      const found = labels.value.indexOf(String(raw))
      if (found >= 0) idx = found
    }
    const n = candles.value.length
    if (idx == null || !n) return
    hoverIdx.value = Math.max(0, Math.min(n - 1, idx))
  })
  chart.on('mouseover', (p: any) => {
    if (p?.seriesName === '成交') hoverTrade.value = p.data?.trade || null
  })
  chart.on('mouseout', (p: any) => {
    if (p?.seriesName === '成交') hoverTrade.value = null
  })
  chart.on('click', (p: any) => {
    if (p?.seriesName === '成交') hoverTrade.value = p.data?.trade || null
  })
  chart.getZr().on('click', (e: any) => {
    if (drawingTool.value === 'none' || !labels.value.length) return
    const pt = [e.offsetX, e.offsetY]
    const val = chart.convertFromPixel({ gridIndex: 0 }, pt)
    if (!val) return
    let idx = Math.round(Number(val[0]))
    idx = Math.max(0, Math.min(labels.value.length - 1, idx))
    const price = Number(val[1])
    if (!Number.isFinite(price)) return
    const point = { time: labels.value[idx], price: Number(price.toFixed(3)) }
    if (drawingTool.value === 'hline') {
      void saveDrawing('hline', [point])
      drawingTool.value = 'none'
      return
    }
    pendingPoints.value.push(point)
    if (pendingPoints.value.length >= 2) {
      void saveDrawing(drawingTool.value, pendingPoints.value.slice(0, 2))
      pendingPoints.value = []
      drawingTool.value = 'none'
    } else {
      toast('已选第一个点，再点击第二个点', 'info', 1800)
    }
  })
}

async function saveDrawing(type: string, points: { time: string; price: number }[]): Promise<void> {
  const th = chartTheme.value
  const color = type === 'hline' ? th.accent : type === 'trend' ? th.info : th.purple
  // Price-only horizontal lines are valid on every timeframe; trend/rect carry period-specific coordinates.
  const drawingPeriod = type === 'hline' ? 'all' : period.value
  try {
    await post('/drawings', { code: code.value, period: drawingPeriod, type, points, color })
    toast('画线已保存', 'success')
    await load(false, { preserveZoom: true })
  } catch (e) {
    toast((e as Error).message || '保存画线失败', 'error')
  }
}

async function removeDrawing(id: number): Promise<void> {
  if (deletingDrawingId.value != null) return
  deletingDrawingId.value = id
  try {
    await del(`/drawings/${id}`)
    toast('画线已删除', 'success')
    await load(false, { preserveZoom: true })
  } catch (e) {
    toast((e as Error).message || '删除画线失败', 'error')
  } finally {
    deletingDrawingId.value = null
  }
}

function openIndicatorSettings(): void {
  indDraft.value = JSON.parse(JSON.stringify(indCfg.value)) as IndicatorConfig
  rsiText.value = indDraft.value.rsi.periods.join(',')
  indicatorOpen.value = true
}

function applyMaPreset(periodsList: number[]): void {
  indDraft.value.ma = periodsList.slice(0, 6).map((p, i) => ({
    period: p,
    color: MA_COLORS[i % MA_COLORS.length],
    visible: true
  }))
}

function addMaLine(): void {
  if (indDraft.value.ma.length >= 6) return
  const used = new Set(indDraft.value.ma.map((m) => m.period))
  const candidates = [5, 10, 20, 30, 60, 120, 250]
  const next = candidates.find((p) => !used.has(p)) || 30
  indDraft.value.ma.push({ period: next, color: MA_COLORS[indDraft.value.ma.length % MA_COLORS.length], visible: true })
}

function removeMaLine(i: number): void {
  indDraft.value.ma.splice(i, 1)
}

function saveIndicators(): void {
  const periodsSet = new Set<number>()
  for (const line of indDraft.value.ma) {
    const p = Math.floor(Number(line.period))
    if (!Number.isFinite(p) || p < 1 || p > 500) {
      toast('均线周期需在 1–500 之间', 'warn')
      return
    }
    if (periodsSet.has(p)) {
      toast(`均线周期 ${p} 重复`, 'warn')
      return
    }
    periodsSet.add(p)
    line.period = p
  }
  const bollPeriod = Math.floor(Number(indDraft.value.boll.period))
  const bollStd = Number(indDraft.value.boll.std)
  if (!Number.isFinite(bollPeriod) || bollPeriod < 2 || bollPeriod > 500) {
    toast('BOLL 周期需在 2–500 之间', 'warn')
    return
  }
  if (!Number.isFinite(bollStd) || bollStd < 0.5 || bollStd > 6) {
    toast('BOLL 标准差倍数需在 0.5–6 之间', 'warn')
    return
  }
  indDraft.value.boll.period = bollPeriod
  indDraft.value.boll.std = Number(bollStd.toFixed(2))

  const fast = Math.floor(Number(indDraft.value.macd.fast))
  const slow = Math.floor(Number(indDraft.value.macd.slow))
  const signal = Math.floor(Number(indDraft.value.macd.signal))
  if (!Number.isFinite(fast) || fast < 1 || fast > 250) {
    toast('MACD 快线周期需在 1–250 之间', 'warn')
    return
  }
  if (!Number.isFinite(slow) || slow < 2 || slow > 400) {
    toast('MACD 慢线周期需在 2–400 之间', 'warn')
    return
  }
  if (fast >= slow) {
    toast('MACD 快线周期必须小于慢线', 'warn')
    return
  }
  if (!Number.isFinite(signal) || signal < 1 || signal > 100) {
    toast('MACD 信号周期需在 1–100 之间', 'warn')
    return
  }
  indDraft.value.macd = { fast, slow, signal }

  const kn = Math.floor(Number(indDraft.value.kdj.n))
  const km1 = Math.floor(Number(indDraft.value.kdj.m1))
  const km2 = Math.floor(Number(indDraft.value.kdj.m2))
  if (!Number.isFinite(kn) || kn < 1 || kn > 200) {
    toast('KDJ 参数 N 需在 1–200 之间', 'warn')
    return
  }
  if (!Number.isFinite(km1) || km1 < 1 || km1 > 100 || !Number.isFinite(km2) || km2 < 1 || km2 > 100) {
    toast('KDJ 参数 M1 / M2 需在 1–100 之间', 'warn')
    return
  }
  indDraft.value.kdj = { n: kn, m1: km1, m2: km2 }

  const rawRsiTokens = String(rsiText.value)
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const badRsiTokens: string[] = []
  const validRsi: number[] = []
  for (const tok of rawRsiTokens) {
    const n = Number(tok)
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 2 || n > 200) {
      badRsiTokens.push(tok)
    } else if (!validRsi.includes(n)) {
      validRsi.push(n)
    }
  }
  if (badRsiTokens.length) {
    toast(`RSI 存在非法周期：${badRsiTokens.join('、')}（需为 2–200 的整数）`, 'warn')
    return
  }
  if (!validRsi.length) {
    toast('RSI 至少需要一个 2–200 的周期', 'warn')
    return
  }
  if (validRsi.length > 4) {
    toast(`RSI 最多保留 4 条，请移除超出项：${validRsi.slice(4).join('、')}`, 'warn')
    return
  }
  indDraft.value.rsi.periods = validRsi
  indCfg.value = JSON.parse(JSON.stringify(indDraft.value)) as IndicatorConfig
  saveIndicatorConfig(indCfg.value)
  indicatorOpen.value = false
  toast('指标参数已保存，图表即时生效', 'success')
}

function resetIndicators(): void {
  indDraft.value = defaultIndicators()
  rsiText.value = indDraft.value.rsi.periods.join(',')
}

function persistWidths(): void {
  persist('kairoden.chart.leftW', String(Math.round(leftWidth.value)))
  persist('kairoden.chart.rightW', String(Math.round(rightWidth.value)))
}

function startDrag(which: 'left' | 'right', e: PointerEvent): void {
  if (e.pointerType === 'mouse' && e.button !== 0) return
  e.preventDefault()
  cleanupDrag?.()
  dragging.value = which
  const startX = e.clientX
  const startW = which === 'left' ? effectiveLeftWidth.value : effectiveRightWidth.value
  if (which === 'left') leftCustomized.value = true
  else rightCustomized.value = true
  const onMove = (ev: PointerEvent): void => {
    const delta = ev.clientX - startX
    if (which === 'left') leftWidth.value = clampValue(startW + delta, MIN_LEFT, MAX_LEFT)
    else rightWidth.value = clampValue(startW - delta, MIN_RIGHT, MAX_RIGHT)
  }
  const finish = (): void => {
    dragging.value = null
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', finish)
    window.removeEventListener('pointercancel', finish)
    document.body.classList.remove('chart-resizing', 'is-resizing-col')
    cleanupDrag = null
    persistWidths()
  }
  cleanupDrag = () => {
    dragging.value = null
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', finish)
    window.removeEventListener('pointercancel', finish)
    document.body.classList.remove('chart-resizing', 'is-resizing-col')
    cleanupDrag = null
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', finish)
  window.addEventListener('pointercancel', finish)
  document.body.classList.add('chart-resizing', 'is-resizing-col')
}

function resetLeft(): void {
  leftCustomized.value = false
  leftWidth.value = DEFAULT_LEFT
  persistWidths()
}

function resetRight(): void {
  rightCustomized.value = false
  rightWidth.value = DEFAULT_RIGHT
  persistWidths()
}

function onSplitKeydown(which: 'left' | 'right', e: KeyboardEvent): void {
  const step = 24
  const dir = which === 'left' ? 1 : -1
  const current = which === 'left' ? effectiveLeftWidth.value : effectiveRightWidth.value
  const min = which === 'left' ? MIN_LEFT : MIN_RIGHT
  const max = which === 'left' ? MAX_LEFT : MAX_RIGHT

  const applyWidth = (next: number): void => {
    if (which === 'left') {
      leftCustomized.value = true
      railOpen.value = true
      leftWidth.value = clampValue(Math.round(next), min, max)
    } else {
      rightCustomized.value = true
      sideOpen.value = true
      rightWidth.value = clampValue(Math.round(next), min, max)
    }
    persistWidths()
  }

  if (e.key === 'ArrowLeft') {
    e.preventDefault()
    applyWidth(current - step * dir)
    return
  }
  if (e.key === 'ArrowRight') {
    e.preventDefault()
    applyWidth(current + step * dir)
    return
  }
  if (e.key === 'Home') {
    e.preventDefault()
    applyWidth(min)
    return
  }
  if (e.key === 'End') {
    e.preventDefault()
    applyWidth(max)
    return
  }
  if (e.key === 'Enter' || e.key === '0') {
    e.preventDefault()
    if (which === 'left') resetLeft()
    else resetRight()
  }
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && drawingTool.value !== 'none') {
    drawingTool.value = 'none'
    pendingPoints.value = []
  }
}

watch(railOpen, (v) => persist('kairoden.chart.railOpen', v ? '1' : '0'))
watch(sideOpen, (v) => persist('kairoden.chart.sideOpen', v ? '1' : '0'))
watch(showCostLines, (v) => persist('kairoden.chart.costLines', v ? '1' : '0'))
watch(sub, () => {
  hoverIdx.value = null
})

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  mediaQuery = window.matchMedia('(max-width: 1360px)')
  compactViewport.value = mediaQuery.matches
  onMediaChange = (e: MediaQueryListEvent) => {
    compactViewport.value = e.matches
  }
  mediaQuery.addEventListener('change', onMediaChange)

  void loadRailWatchlist()
  if (!code.value) {
    const ov = state.overview as any
    const p = ov?.accounts?.find((a: any) => a.type === 'simulated')?.positions?.[0]
    const w = ov?.watchlist?.[0]
    code.value = p?.code || w?.code || 'sh000300'
    void router.replace(`/chart/${code.value}`)
  }
  await load()
})

onBeforeUnmount(() => {
  reqSeq++
  cognitiveSeq++
  cleanupDrag?.()
  window.removeEventListener('keydown', onKey)
  if (mediaQuery && onMediaChange) mediaQuery.removeEventListener('change', onMediaChange)
  mediaQuery = null
  onMediaChange = null
})

watch(
  () => route.params.code,
  (v) => {
    if (v && String(v) !== code.value) {
      switchStock(String(v), false)
    }
  }
)
</script>

<template>
  <div class="ws-frame chart-page">
    <WorkspaceSubnav title="行情研判" :tabs="marketTabs(route, railWatchlist.length)">
      <template #actions>
        <StockSearchInput :model-value="code" width="160px" @select="selectStock" />
        <div v-if="quote" class="quote-head">
          <span class="quote-name">{{ quote.name }}</span>
          <span class="code-chip">{{ shortCode(quote.code) }}</span>
          <span class="quote-price num" :class="pnlClass(quote.changePct)">{{ fmtPrice(quote.price, quote.code) }}</span>
          <span class="num small" :class="pnlClass(quote.changePct)">{{ fmtPct(quote.changePct) }}</span>
          <span class="freshness" :class="{ stale: quote.stale }">
            <i class="dot" :class="quote.stale ? 'amber' : ''"></i>
            {{ quote.stale ? '缓存' : sourceLabel(quote.source) }}
            <template v-if="quote.time"> · {{ quote.time }}</template>
          </span>
        </div>
        <button
          type="button"
          class="icon-btn"
          :class="{ active: !!watchItem }"
          :disabled="watchBusy || !code"
          :title="watchItem ? '移出自选' : '加入自选'"
          :aria-label="watchItem ? '移出自选' : '加入自选'"
          @click="toggleWatch"
        >
          <Star :size="16" :fill="watchItem ? 'currentColor' : 'none'" />
        </button>
        <button
          type="button"
          class="icon-btn"
          :title="railOpen ? '收起左栏' : '展开左栏'"
          :aria-label="railOpen ? '收起左栏' : '展开左栏'"
          :class="{ active: railOpen }"
          @click="railOpen = !railOpen"
        >
          <PanelLeftClose v-if="railOpen" :size="15" />
          <PanelLeft v-else :size="15" />
        </button>
        <button
          type="button"
          class="icon-btn"
          :title="sideOpen ? '收起右栏' : '展开右栏'"
          :aria-label="sideOpen ? '收起右栏' : '展开右栏'"
          :class="{ active: sideOpen }"
          @click="sideOpen = !sideOpen"
        >
          <PanelRightClose v-if="sideOpen" :size="15" />
          <PanelRight v-else :size="15" />
        </button>
        <button type="button" class="btn btn-sm" :disabled="forceLoading" @click="load(true, { preserveZoom: true })">
          <RefreshCw :size="13" :class="{ spin: forceLoading }" /> 刷新
        </button>
        <button type="button" class="btn btn-sm btn-primary" :disabled="!code" @click="askAI">
          <MessageSquare :size="13" /> 问 AI 这只票
        </button>
      </template>
    </WorkspaceSubnav>

    <div class="chart-toolbar">
      <div class="seg">
        <button v-for="p in periods" :key="p.key" type="button" :class="{ on: period === p.key, accent: period === p.key }" @click="setPeriod(p.key)">
          {{ p.label }}
        </button>
      </div>
      <div class="seg">
        <button type="button" :class="{ on: adjust === 1 }" :disabled="isIntraday" @click="setAdjust(1)">前复权</button>
        <button type="button" :class="{ on: adjust === 0 }" @click="setAdjust(0)">不复权</button>
      </div>
      <div class="seg">
        <button type="button" :class="{ on: indCfg.ma.some((m) => m.visible) }" @click="openIndicatorSettings">
          MA {{ visibleMa.map((m) => m.period).join('/') || '关' }}
        </button>
        <button
          type="button"
          :class="{ on: indCfg.boll.enabled }"
          @click="indCfg.boll.enabled = !indCfg.boll.enabled; saveIndicatorConfig(indCfg)"
        >
          BOLL
        </button>
        <button type="button" :class="{ on: showCostLines }" title="显示持仓成本线" @click="showCostLines = !showCostLines">
          成本线<span v-if="holdingCosts?.ai || holdingCosts?.real" class="cost-dot"></span>
        </button>
        <button type="button" class="icon-btn" title="指标参数" aria-label="指标参数" @click="openIndicatorSettings">
          <Settings2 :size="14" />
        </button>
      </div>
      <div class="seg">
        <button v-for="s in subOptions" :key="s.key" type="button" :class="{ on: sub === s.key }" @click="sub = s.key">
          {{ s.label }}
        </button>
      </div>
      <div class="seg">
        <button
          v-for="r in zoomOptions"
          :key="r.key"
          type="button"
          :class="{ on: !isCustomZoom && zoomRange === r.key }"
          @click="selectZoomRange(r.key)"
        >
          {{ r.label }}
        </button>
      </div>
      <span class="spacer"></span>
      <div class="seg">
        <button type="button" :class="{ on: drawingTool === 'hline' }" title="水平线（全周期通用）" aria-label="水平线" @click="startTool('hline')">
          <Minus :size="13" />
        </button>
        <button type="button" :class="{ on: drawingTool === 'trend' }" title="趋势线（当前周期）" aria-label="趋势线" @click="startTool('trend')">
          <TrendingUp :size="13" />
        </button>
        <button type="button" :class="{ on: drawingTool === 'rect' }" title="矩形区域（当前周期）" aria-label="矩形" @click="startTool('rect')">
          <Square :size="12" />
        </button>
        <button type="button" title="管理画线" aria-label="管理画线" @click="drawingsOpen = true">
          <Eraser :size="13" />
        </button>
      </div>
      <span v-if="pendingPoints.length" class="tiny faint">已选 1 点，等待第 2 点（Esc 取消）</span>
      <span v-else-if="drawingTool !== 'none'" class="tiny faint">
        画线模式：{{ drawingTool === 'hline' ? '点击一次' : '点击两次' }}
      </span>
    </div>

    <div class="chart-layout">
      <aside
        class="ws-pane rail-pane split-pane"
        :class="{ animating: dragging !== 'left', 'is-collapsed': !railOpen }"
        :style="{ width: railOpen ? effectiveLeftWidth + 'px' : '0px' }"
        :aria-hidden="!railOpen ? 'true' : undefined"
      >
        <div class="rail-inner" :style="{ width: effectiveLeftWidth + 'px' }">
          <div class="ws-pane-head rail-head">
            <div class="rail-head-row">
              <span class="rail-title">标的池</span>
              <button type="button" class="icon-btn rail-collapse" title="收起左栏" aria-label="收起左栏" @click="railOpen = false">
                <PanelLeftClose :size="14" />
              </button>
            </div>
            <div class="seg rail-seg">
              <button type="button" :class="{ on: railFilter === 'position' }" @click="railFilter = 'position'">持仓</button>
              <button type="button" :class="{ on: railFilter === 'watch' }" @click="railFilter = 'watch'">自选</button>
              <button type="button" :class="{ on: railFilter === 'all' }" @click="railFilter = 'all'">全部</button>
            </div>
            <input v-model="railQuery" class="input rail-search" placeholder="筛选…" />
          </div>
          <div class="ws-pane-scroll rail-scroll">
            <button
              v-for="row in railRows"
              :key="`${row.kind}-${row.code}`"
              type="button"
              class="rail-row"
              :class="{ active: row.code === code }"
              @click="selectStock(row)"
            >
              <div class="rail-row-main">
                <span class="rail-name ellipsis">{{ row.name }}</span>
                <span class="rail-kind" :class="row.kind">{{ row.kind === 'position' ? '持' : '选' }}</span>
              </div>
              <div class="rail-row-sub">
                <span class="rail-code">{{ shortCode(row.code) }}</span>
                <span class="spacer"></span>
                <span v-if="row.price !== undefined" class="num">{{ fmtPrice(row.price, row.code) }}</span>
                <span v-if="row.changePct !== undefined" class="num tiny" :class="pnlClass(row.changePct)">{{ fmtPct(row.changePct) }}</span>
              </div>
            </button>
            <EmptyState v-if="!railRows.length" compact title="暂无匹配标的" description="可调整筛选词或切换分类。" />
          </div>
        </div>
      </aside>

      <SplitHandle
        v-if="railOpen"
        side="left"
        :dragging="dragging === 'left'"
        title="拖动调整左栏宽度 · 双击重置 · 方向键微调"
        @dragstart="startDrag('left', $event)"
        @reset="resetLeft"
        @keydown="onSplitKeydown('left', $event)"
      />

      <PaneRestoreRail
        v-else
        class="chart-restore-left"
        side="left"
        label="标的池"
        @restore="railOpen = true"
      />

      <div class="ws-pane chart-card">
        <div v-if="hoverBar && hudStats" class="chart-hud num">
          <div class="hud-line">
            <span class="hud-date">{{ candleLabel(hoverBar) }}</span>
            <span>开 <b :class="hudStats.dir">{{ fmtPrice(hoverBar.open, code) }}</b></span>
            <span>高 <b class="hud-up">{{ fmtPrice(hoverBar.high, code) }}</b></span>
            <span>低 <b class="hud-down">{{ fmtPrice(hoverBar.low, code) }}</b></span>
            <span>收 <b :class="hudStats.dir">{{ fmtPrice(hoverBar.close, code) }}</b></span>
            <span>涨跌 <b :class="hudStats.dir">{{ fmtPct(hudStats.changePct) }}</b></span>
            <span>振幅 <b>{{ hudStats.amplitude.toFixed(2) }}%</b></span>
            <span>量 <b>{{ fmtCompact(hoverBar.volume) }}</b></span>
            <span>额 <b>{{ fmtCompact(hoverBar.amount) }}</b></span>
          </div>
          <div class="hud-line hud-line-2">
            <span v-for="m in hudMa" :key="m.k" :style="{ color: m.color }">{{ m.k }} <b>{{ numText(m.v) }}</b></span>
            <span v-if="bollHud" class="hud-boll">
              BOLL <b>{{ fmtPrice(bollHud.upper, code) }}</b> / <b>{{ fmtPrice(bollHud.mid, code) }}</b> /
              <b>{{ fmtPrice(bollHud.lower, code) }}</b>
            </span>
            <span class="spacer"></span>
            <span v-for="s in hudSub" :key="s.k" :style="{ color: s.color }">{{ s.k }} <b>{{ numText(s.v) }}</b></span>
          </div>
        </div>

        <div class="chart-echart">
          <EChart :option="option" height="100%" :loading="loading" @ready="onChartReady" />

          <div v-if="!loading && chartError" class="chart-overlay">
            <EmptyState :icon="AlertTriangle" title="K 线加载失败" :description="chartError">
              <button type="button" class="btn btn-primary btn-sm" @click="load(true)">
                <RefreshCw :size="13" /> 重试加载
              </button>
            </EmptyState>
          </div>
          <div v-else-if="!loading && !candles.length" class="chart-overlay">
            <EmptyState :icon="CandlestickChart" title="暂无 K 线数据" description="当前标的或周期暂无历史行情，可尝试刷新或切换周期。">
              <button type="button" class="btn btn-sm" @click="load(true)">
                <RefreshCw :size="13" /> 刷新行情
              </button>
            </EmptyState>
          </div>
        </div>

        <div class="chart-foot">
          <template v-if="hoverTrade">
            <span class="trade-pill" :class="hoverTrade.direction === 'buy' ? 'buy' : 'sell'">
              {{ hoverTrade.direction === 'buy' ? '买入 B' : '卖出 S' }}
            </span>
            <span class="num">{{ String(hoverTrade.traded_at || hoverTrade.trade_date || '').slice(0, 16).replace('T', ' ') }}</span>
            <span>价 <b class="num">{{ fmtPrice(hoverTrade.price, code) }}</b></span>
            <span>量 <b class="num">{{ fmtQty(hoverTrade.quantity) }}</b></span>
            <span>额 <b class="num">{{ fmtMoney(tradeAmount(hoverTrade)) }}</b></span>
            <span>费 <b class="num">{{ fmtMoney(tradeFees(hoverTrade)) }}</b></span>
            <span
              v-if="hoverTrade.pnl != null && hoverTrade.direction === 'sell'"
              :class="pnlClass(hoverTrade.pnl) === 'up' ? 'hud-up' : pnlClass(hoverTrade.pnl) === 'down' ? 'hud-down' : 'hud-flat'"
            >
              本笔 <b class="num">{{ fmtSigned(hoverTrade.pnl) }}</b>
            </span>
            <span class="ellipsis">逻辑 {{ truncate(hoverTrade.reason, 60) }}</span>
          </template>
          <template v-else>
            <span>悬停查看开高低收与成交量 · 悬停 B/S 标记查看成交详情</span>
            <span class="spacer"></span>
            <span class="foot-range">
              {{ fullHistory ? '全量历史' : '近期数据' }} · {{ sourceLabel(data?.kline?.source) }} · {{ candles.length }} 根
              <template v-if="candles.length">
                · {{ candles[0]?.time?.slice(0, 10) || '' }}
                <ArrowRight :size="12" class="foot-arrow" />
                {{ currentBar?.time?.slice(0, 10) || '' }}
              </template>
            </span>
          </template>
        </div>
      </div>

      <SplitHandle
        v-if="sideOpen"
        side="right"
        :dragging="dragging === 'right'"
        title="拖动调整右栏宽度 · 双击重置 · 方向键微调"
        @dragstart="startDrag('right', $event)"
        @reset="resetRight"
        @keydown="onSplitKeydown('right', $event)"
      />

      <PaneRestoreRail
        v-else
        class="chart-restore-right"
        side="right"
        label="深研与资讯"
        @restore="sideOpen = true"
      />

      <div
        class="side-wrap split-pane"
        :class="{ animating: dragging !== 'right', 'is-collapsed': !sideOpen }"
        :style="{ width: sideOpen ? effectiveRightWidth + 'px' : '0px' }"
        :aria-hidden="!sideOpen ? 'true' : undefined"
      >
        <div class="side-inner" :style="{ width: effectiveRightWidth + 'px' }">
          <ChartSidePanel
            :code="code"
            :stock-name="quote?.name || ''"
            :evaluation="evaluation"
            :intel="intel"
            :deep-reports="deepReports"
            :cognitive="cognitive"
          />
        </div>
      </div>
    </div>

    <Modal :open="drawingsOpen" title="管理画线" narrow @close="drawingsOpen = false">
      <div v-for="d in drawings" :key="d.id" class="drawing-row">
        <span class="tag">{{ d.type === 'hline' ? '水平线' : d.type === 'trend' ? '趋势线' : '矩形' }}</span>
        <span class="tiny faint grow">{{ String(d.created_at || '').slice(0, 10) }} · {{ drawingPeriodLabel(d.period) }}</span>
        <button
          type="button"
          class="icon-btn"
          title="删除画线"
          aria-label="删除画线"
          :disabled="deletingDrawingId === d.id"
          @click="removeDrawing(d.id)"
        >
          <Trash2 :size="14" />
        </button>
      </div>
      <EmptyState
        v-if="!drawings.length"
        compact
        title="暂无画线"
        description="使用工具栏的水平线、趋势线或矩形标注关键价位，重启后保留。"
      />
    </Modal>

    <Modal :open="indicatorOpen" title="指标参数设置" wide @close="indicatorOpen = false">
      <div class="ind-section">
        <div class="row wrap">
          <div class="card-title">均线 MA</div>
          <span class="tiny faint">最多 6 条，可单独显示/隐藏与配色</span>
          <span class="spacer"></span>
          <button type="button" class="btn btn-sm" @click="applyMaPreset([5, 10, 20, 60])">经典 5/10/20/60</button>
          <button type="button" class="btn btn-sm" @click="applyMaPreset([5, 13, 34, 55])">5/13/34/55</button>
          <button type="button" class="btn btn-sm" @click="applyMaPreset([5, 10, 30, 60, 120])">5/10/30/60/120</button>
        </div>
        <div class="ma-grid mt8">
          <div v-for="(m, i) in indDraft.ma" :key="i" class="ma-row">
            <label class="check"><input v-model="m.visible" type="checkbox" /> 显示</label>
            <input v-model.number="m.period" class="input num" type="number" min="1" max="500" style="width: 82px" />
            <span class="tiny faint">周期</span>
            <input v-model="m.color" class="color-input" type="color" />
            <button type="button" class="icon-btn" title="删除" aria-label="删除均线" @click="removeMaLine(i)">
              <X :size="13" />
            </button>
          </div>
          <button type="button" class="btn btn-sm" :disabled="indDraft.ma.length >= 6" @click="addMaLine">
            <Plus :size="13" /> 添加均线
          </button>
        </div>
      </div>
      <div class="ind-section">
        <div class="row wrap">
          <div class="card-title">BOLL</div>
          <label class="check"><input v-model="indDraft.boll.enabled" type="checkbox" /> 显示布林带</label>
          <span class="spacer"></span>
          <span class="tiny faint">周期</span>
          <input v-model.number="indDraft.boll.period" class="input num" type="number" min="2" max="500" style="width: 90px" />
          <span class="tiny faint">标准差</span>
          <input v-model.number="indDraft.boll.std" class="input num" type="number" min="0.5" max="6" step="0.1" style="width: 80px" />
        </div>
      </div>
      <div class="ind-section">
        <div class="row wrap">
          <div class="card-title">MACD</div>
          <span class="tiny faint">快线</span>
          <input v-model.number="indDraft.macd.fast" class="input num" type="number" min="1" max="250" style="width: 80px" />
          <span class="tiny faint">慢线</span>
          <input v-model.number="indDraft.macd.slow" class="input num" type="number" min="2" max="400" style="width: 80px" />
          <span class="tiny faint">信号</span>
          <input v-model.number="indDraft.macd.signal" class="input num" type="number" min="1" max="100" style="width: 80px" />
        </div>
        <div class="row mt12 wrap">
          <div class="card-title">KDJ</div>
          <span class="tiny faint">N</span>
          <input v-model.number="indDraft.kdj.n" class="input num" type="number" min="1" max="200" style="width: 80px" />
          <span class="tiny faint">M1</span>
          <input v-model.number="indDraft.kdj.m1" class="input num" type="number" min="1" max="100" style="width: 80px" />
          <span class="tiny faint">M2</span>
          <input v-model.number="indDraft.kdj.m2" class="input num" type="number" min="1" max="100" style="width: 80px" />
        </div>
        <div class="row mt12 wrap">
          <div class="card-title">RSI</div>
          <span class="tiny faint">周期（逗号分隔，最多 4 条）</span>
          <input v-model="rsiText" class="input" style="width: 180px" placeholder="6,12,24" />
        </div>
      </div>
      <div class="notice mt12">
        指标在本地浏览器实时计算，修改后无需重新拉取 K 线；参数会持久化到本机。全量历史首次加载可能需要数秒，之后走本地缓存并增量更新。
      </div>
      <template #footer>
        <button type="button" class="btn" @click="resetIndicators"><RotateCcw :size="13" /> 恢复默认</button>
        <span class="spacer"></span>
        <button type="button" class="btn" @click="indicatorOpen = false">取消</button>
        <button type="button" class="btn btn-primary" @click="saveIndicators">保存并应用</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.chart-page {
  height: 100%;
  min-height: 0;
  overflow: hidden !important;
}
.quote-head {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}
.quote-name {
  font-size: 12.5px;
  font-weight: 600;
}
.quote-price {
  font-size: 15px;
  font-weight: 600;
}
.freshness.stale {
  color: var(--status-warn-text);
}
@media (max-width: 1380px) {
  .quote-head {
    gap: 4px;
  }
  .quote-head .quote-name {
    font-size: 12px;
  }
  .quote-head .quote-price {
    font-size: 13.5px;
  }
  .quote-head .freshness {
    font-size: 10px;
    gap: 4px;
  }
}

.chart-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 5px 8px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--panel);
}
.chart-toolbar .seg button {
  padding: 0 7px;
  font-size: 11px;
}
.cost-dot {
  display: inline-block;
  width: 5px;
  height: 5px;
  margin-left: 4px;
  border-radius: var(--r-pill);
  background: var(--accent-2);
  vertical-align: middle;
  box-shadow: 0 0 6px var(--accent-glow);
}

/* ---- resizable three-column layout ---- */
.chart-layout {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: stretch;
  gap: 0;
  overflow: hidden;
}
.rail-pane {
  flex: none;
  min-width: 0;
}
.rail-inner,
.side-inner {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}
.chart-restore-left {
  margin-right: 8px;
}
.chart-restore-right {
  margin-left: 8px;
}
:global(body.chart-resizing),
:global(body.chart-resizing *) {
  transition: none !important;
  cursor: col-resize;
  user-select: none;
}

/* ---- K-line canvas card ---- */
.chart-card {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--code-bg);
  border-color: var(--line);
}
.chart-hud {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 7px 12px 6px;
  border-bottom: 1px solid var(--line-subtle);
  background: linear-gradient(180deg, var(--panel), var(--code-bg));
  font-size: 11px;
  line-height: 1.5;
  color: var(--muted);
  overflow: hidden;
}
.hud-line {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  white-space: nowrap;
}
.hud-line b {
  color: var(--text-2);
  font-weight: 500;
}
.hud-date {
  color: var(--text);
  font-weight: 600;
}
.hud-up {
  color: var(--mkt-up) !important;
}
.hud-down {
  color: var(--mkt-down) !important;
}
.hud-flat {
  color: var(--mkt-flat) !important;
}
.hud-boll {
  color: var(--muted);
}
.hud-line-2 b {
  font-weight: 500;
}
.chart-echart {
  flex: 1;
  min-height: 0;
  position: relative;
}
.chart-echart > :deep(div) {
  height: 100% !important;
}
.chart-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--code-bg) 90%, transparent);
  z-index: 4;
}
.chart-foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px;
  border-top: 1px solid var(--line-subtle);
  color: var(--faint);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
}
.chart-foot b {
  color: var(--text-2);
  font-weight: 500;
}
.chart-foot .ellipsis {
  flex: 1;
  min-width: 0;
}
.foot-range {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.foot-arrow {
  color: var(--faint);
}
.trade-pill {
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 7px;
  border-radius: var(--r-xs);
  font-size: 10.5px;
  font-weight: 700;
}
.trade-pill.buy {
  color: var(--mkt-up-text);
  background: var(--mkt-up-soft);
}
.trade-pill.sell {
  color: var(--mkt-down-text);
  background: var(--mkt-down-soft);
}

.rail-head {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding: 7px 10px;
}
.rail-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.rail-title {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--faint);
}
.rail-collapse {
  width: 24px;
  height: 24px;
  flex: none;
  color: var(--faint);
}
.rail-collapse:hover {
  color: var(--accent-2);
}
.rail-seg {
  width: 100%;
  justify-content: space-between;
}
.rail-seg button {
  flex: 1;
  padding: 0 4px;
  font-size: 11px;
}
.rail-search {
  width: 100%;
  height: 26px;
  font-size: 11.5px;
}
.rail-scroll {
  padding: 4px;
}
.rail-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  text-align: left;
  padding: 7px 8px;
  border: none;
  border-bottom: 1px solid var(--line-subtle);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  border-radius: var(--r-sm);
}
.rail-row:hover {
  background: var(--panel-2);
}
.rail-row.active {
  background: var(--accent-soft);
  box-shadow: inset 2px 0 0 var(--accent);
}
.rail-row-main {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.rail-name {
  flex: 1;
  font-size: 12px;
  font-weight: 550;
  color: var(--text);
}
.rail-kind {
  flex: none;
  width: 17px;
  height: 17px;
  border-radius: var(--r-xs);
  font-size: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--panel-3);
  color: var(--faint);
}
.rail-kind.position {
  color: var(--accent-2);
  background: var(--accent-soft);
}
.rail-row-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--muted);
}
.rail-code {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--faint);
}
.side-wrap {
  flex: none;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.side-wrap :deep(.chart-side) {
  height: 100% !important;
  max-height: 100% !important;
  min-height: 0;
}
.drawing-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 0;
  border-bottom: 1px solid var(--line);
}
.drawing-row:last-child {
  border-bottom: none;
}
.ind-section {
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
}
.ma-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
}
.ma-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg-soft);
}
.color-input {
  width: 26px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: transparent;
  cursor: pointer;
}
</style>
