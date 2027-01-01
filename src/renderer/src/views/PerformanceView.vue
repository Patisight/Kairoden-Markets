<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { AlertTriangle, ArrowRight, Download, LineChart, PanelRightClose, RefreshCw, TrendingDown, TrendingUp } from 'lucide-vue-next'
import EChart from '../components/EChart.vue'
import WorkspaceSubnav from '../components/WorkspaceSubnav.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import MetricLabel from '../components/ui/MetricLabel.vue'
import PaneRestoreRail from '../components/ui/PaneRestoreRail.vue'
import SplitHandle from '../components/ui/SplitHandle.vue'
import { useSplitPane } from '../composables/useSplitPane'
import { portfolioTabs } from '../components/workspaceTabs'
import { get, post } from '../api'
import { state, toast } from '../store'
import { bjToday, fmtMoney, fmtPct, fmtPp, fmtSigned, num, pnlClass } from '../utils/format'

type PerfRange = '7D' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | 'ALL'
type ViewMode = 'both' | 'ai' | 'user'

interface AccountRef {
  id: number
  name: string
}

interface PerfPoint {
  date: string
  total: number
  twr: number
  benchmark: number | null
  drawdown: number
}

interface DrawdownEpisode {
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

interface MonthlyPoint {
  month: string
  ret: number
  benchmark: number | null
}

interface PerfSummary {
  accountId?: number
  accountName?: string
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
  volatility: number | null
  sharpe: number | null
  series: PerfPoint[]
  daily?: unknown[]
  weekly?: unknown[]
  monthly: MonthlyPoint[]
}

interface DuelCurvePoint {
  date: string
  aiReturnPct: number | null
  userReturnPct: number | null
  benchmarkReturnPct: number | null
  aiDrawdownPct: number | null
  userDrawdownPct: number | null
  aiTotal: number | null
  userTotal: number | null
}

interface DailyComparison {
  date: string
  aiRet: number | null
  userRet: number | null
  diffRet: number | null
  benchmarkRet: number | null
  aiPnl: number | null
  userPnl: number | null
}

interface WeeklyComparison {
  week: string
  startDate: string
  endDate: string
  aiRet: number | null
  userRet: number | null
  diffRet: number | null
  benchmarkRet: number | null
  aiPnl: number | null
  userPnl: number | null
}

interface DuelMetrics {
  aiReturnPct: number | null
  userReturnPct: number | null
  benchmarkReturnPct: number | null
  alphaAiVsUserPct: number | null
  aiExcessVsBenchPct: number | null
  userExcessVsBenchPct: number | null
  aiMaxDrawdownPct: number | null
  userMaxDrawdownPct: number | null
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

interface DuelHolding {
  code: string
  name: string
  weight: number
  pnlPct: number
  aiWeight?: number
  userWeight?: number
  aiPnlPct?: number
  userPnlPct?: number
  quantity?: number
}

interface DuelData {
  range?: PerfRange
  userCurveMode?: 'ledger' | 'holdings_estimate' | 'empty'
  aiAccount?: AccountRef | null
  userAccount?: AccountRef | null
  aiSummary?: PerfSummary | null
  userSummary?: PerfSummary | null
  metrics?: DuelMetrics
  alignedCurve?: DuelCurvePoint[]
  dailyComparison?: DailyComparison[]
  weeklyComparison?: WeeklyComparison[]
  holdingsComparison?: {
    overlap?: DuelHolding[]
    aiOnly?: DuelHolding[]
    userOnly?: DuelHolding[]
  }
  hasAi?: boolean
  hasReal?: boolean
  realAccount?: AccountRef | null
}

interface SingleDailyRow {
  date: string
  open: number | null
  close: number | null
  pnl: number | null
  ret: number | null
  cumulative: number | null
  benchmark: number | null
}

interface SingleWeeklyRow {
  week: string
  startDate: string
  endDate: string
  pnl: number | null
  ret: number | null
  benchmark: number | null
}

interface ChartPalette {
  accent: string
  info: string
  bench: string
  up: string
  down: string
  flat: string
  text: string
  text2: string
  gridLine: string
  panel2: string
  lineStrong: string
}

const RANGES: { key: PerfRange; label: string }[] = [
  { key: '7D', label: '近7日' },
  { key: '1M', label: '近1月' },
  { key: '3M', label: '近3月' },
  { key: '6M', label: '近6月' },
  { key: 'YTD', label: '今年' },
  { key: '1Y', label: '近1年' },
  { key: 'ALL', label: '全部' }
]

const EMPTY_METRICS: DuelMetrics = {
  aiReturnPct: null,
  userReturnPct: null,
  benchmarkReturnPct: null,
  alphaAiVsUserPct: null,
  aiExcessVsBenchPct: null,
  userExcessVsBenchPct: null,
  aiMaxDrawdownPct: null,
  userMaxDrawdownPct: null,
  aiSharpe: null,
  userSharpe: null,
  aiWinRatePct: null,
  userWinRatePct: null,
  aiProfitLossRatio: null,
  userProfitLossRatio: null,
  aiTradeCount: 0,
  userTradeCount: 0,
  aiSellCount: 0,
  userSellCount: 0,
  aiRealizedPnl: 0,
  userRealizedPnl: 0,
  aiTotalAssets: 0,
  userTotalAssets: 0,
  aiPositionCount: 0,
  userPositionCount: 0
}

const route = useRoute()
const router = useRouter()
const duel = ref<DuelData | null>(null)
const loading = ref(false)
const loadError = ref('')
const syncing = ref(false)
const range = ref<PerfRange>('ALL')
const showBenchmark = ref(true)
const viewMode = ref<ViewMode>('both')
const viewModeTouched = ref(false)
const detailTab = ref<'daily' | 'weekly' | 'monthly' | 'holdings'>('daily')
const detailPane = useSplitPane({
  storageKey: 'performance.detail',
  defaultSize: 420,
  min: 300,
  max: 620,
  side: 'right'
})
const hoverIdx = ref<number | null>(null)
const themeTick = ref(0)

let loadSeq = 0

watch(
  () => state.theme,
  async () => {
    await nextTick()
    themeTick.value++
  }
)

function cssVar(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

function colorAlpha(color: string, alpha: number): string {
  const c = color.trim()
  if (/^#[0-9a-f]{6}$/i.test(c)) {
    const r = parseInt(c.slice(1, 3), 16)
    const g = parseInt(c.slice(3, 5), 16)
    const b = parseInt(c.slice(5, 7), 16)
    return `rgba(${r},${g},${b},${alpha})`
  }
  if (/^#[0-9a-f]{3}$/i.test(c)) {
    const r = parseInt(c[1] + c[1], 16)
    const g = parseInt(c[2] + c[2], 16)
    const b = parseInt(c[3] + c[3], 16)
    return `rgba(${r},${g},${b},${alpha})`
  }
  const m = c.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i)
  if (m) return `rgba(${m[1]},${m[2]},${m[3]},${alpha})`
  return c
}

const palette = computed<ChartPalette>(() => {
  void themeTick.value
  return {
    accent: cssVar('--accent', '#d3ae5e'),
    info: cssVar('--status-info', '#6fa9e8'),
    bench: cssVar('--faint', '#848e9f'),
    up: cssVar('--mkt-up', '#e54d50'),
    down: cssVar('--mkt-down', '#24a873'),
    flat: cssVar('--mkt-flat', '#9aa3b2'),
    text: cssVar('--muted', '#9aa3b2'),
    text2: cssVar('--text-2', '#c3c1ba'),
    gridLine: cssVar('--line-strong', 'rgba(255,255,255,0.14)'),
    panel2: cssVar('--panel-2', '#151922'),
    lineStrong: cssVar('--line-strong', 'rgba(255,255,255,0.14)')
  }
})

function barColor(v: unknown, p: ChartPalette): string {
  const cls = pnlClass(v)
  if (cls === 'up') return p.up
  if (cls === 'down') return p.down
  return p.flat
}

function negDrawdown(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  return Math.abs(n) < 0.00005 ? 0 : -Math.abs(n)
}

function fmtDrawdown(v: unknown): string {
  const d = negDrawdown(v)
  if (d == null) return '—'
  return fmtPct(d, 2, true)
}

const metrics = computed<DuelMetrics>(() => duel.value?.metrics ?? EMPTY_METRICS)
const aiAccount = computed<AccountRef | null>(() => duel.value?.aiAccount ?? null)
const realAccount = computed<AccountRef | null>(() => duel.value?.userAccount ?? duel.value?.realAccount ?? null)
const hasAi = computed(() => (duel.value ? (duel.value.hasAi ?? !!aiAccount.value) : false))
const hasReal = computed(() => (duel.value ? (duel.value.hasReal ?? !!realAccount.value) : false))
const aiSummary = computed<PerfSummary | null>(() => duel.value?.aiSummary ?? null)
const userSummary = computed<PerfSummary | null>(() => duel.value?.userSummary ?? null)
const userCurveMode = computed(() => duel.value?.userCurveMode ?? (hasReal.value ? 'ledger' : 'empty'))

const effectiveMode = computed<ViewMode>(() => {
  if (!hasReal.value) return 'ai'
  return viewMode.value
})
const showAi = computed(() => effectiveMode.value !== 'user' && hasAi.value)
const showUser = computed(() => effectiveMode.value !== 'ai' && hasReal.value)
const bothMode = computed(() => effectiveMode.value === 'both' && hasAi.value && hasReal.value)
const single = computed<PerfSummary | null>(() => (effectiveMode.value === 'user' ? userSummary.value : aiSummary.value))

const curve = computed<DuelCurvePoint[]>(() => duel.value?.alignedCurve ?? [])
const curveDates = computed(() => curve.value.map((p) => p.date))
const hasData = computed(() => curve.value.length > 0)

const overlap = computed<DuelHolding[]>(() => duel.value?.holdingsComparison?.overlap ?? [])
const aiOnly = computed<DuelHolding[]>(() => duel.value?.holdingsComparison?.aiOnly ?? [])
const userOnly = computed<DuelHolding[]>(() => duel.value?.holdingsComparison?.userOnly ?? [])

const aiEpisodes = computed<DrawdownEpisode[]>(() => aiSummary.value?.drawdownEpisodes ?? [])
const userEpisodes = computed<DrawdownEpisode[]>(() => userSummary.value?.drawdownEpisodes ?? [])

function fmtMetricNum(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  return Number(v).toFixed(digits)
}

function fmtWinRate(v: number | null | undefined): string {
  return v == null ? '—' : fmtPct(v, 1, false)
}

function cumulativeRet(prev: number | null | undefined, cur: number | null | undefined): number | null {
  if (prev == null || cur == null) return null
  const pm = 1 + num(prev) / 100
  const cm = 1 + num(cur) / 100
  return pm > 0 ? (cm / pm - 1) * 100 : null
}

function weekStart(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`)
  if (!Number.isFinite(d.getTime())) return dateStr
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() - (day - 1))
  return d.toISOString().slice(0, 10)
}

function isoWeek(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`)
  if (!Number.isFinite(d.getTime())) return dateStr
  const target = new Date(d.valueOf())
  const dayNr = (d.getUTCDay() + 6) % 7
  target.setUTCDate(target.getUTCDate() - dayNr + 3)
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4))
  const week = 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * 86400000))
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/* ---------------- daily ---------------- */

const dailyBothAsc = computed<DailyComparison[]>(() => {
  const rows = duel.value?.dailyComparison
  if (rows && rows.length) return rows
  const c = curve.value
  const out: DailyComparison[] = []
  for (let i = 1; i < c.length; i++) {
    const prev = c[i - 1]
    const cur = c[i]
    const aiRet = cumulativeRet(prev.aiReturnPct, cur.aiReturnPct)
    const userRet = cumulativeRet(prev.userReturnPct, cur.userReturnPct)
    out.push({
      date: cur.date,
      aiRet,
      userRet,
      diffRet: aiRet != null && userRet != null ? aiRet - userRet : null,
      benchmarkRet: cumulativeRet(prev.benchmarkReturnPct, cur.benchmarkReturnPct),
      aiPnl: cur.aiTotal != null && prev.aiTotal != null ? cur.aiTotal - prev.aiTotal : null,
      userPnl: cur.userTotal != null && prev.userTotal != null ? cur.userTotal - prev.userTotal : null
    })
  }
  return out
})
const dailyBothRows = computed(() => [...dailyBothAsc.value].reverse())

const singleDailyAsc = computed<SingleDailyRow[]>(() => {
  const s = single.value?.series ?? []
  const out: SingleDailyRow[] = []
  for (let i = 1; i < s.length; i++) {
    const prev = s[i - 1]
    const cur = s[i]
    out.push({
      date: cur.date,
      open: num(prev.total),
      close: num(cur.total),
      pnl: num(cur.total) - num(prev.total),
      ret: cumulativeRet(prev.twr, cur.twr),
      cumulative: num(cur.twr),
      benchmark: cumulativeRet(prev.benchmark, cur.benchmark)
    })
  }
  return out
})
const singleDailyRows = computed(() => [...singleDailyAsc.value].reverse())

/* ---------------- weekly ---------------- */

const weeklyBothAsc = computed<WeeklyComparison[]>(() => {
  const rows = duel.value?.weeklyComparison
  if (rows && rows.length) return rows
  const c = curve.value
  const groups = new Map<string, { firstIdx: number; first: DuelCurvePoint; last: DuelCurvePoint }>()
  for (let i = 0; i < c.length; i++) {
    const p = c[i]
    const k = weekStart(p.date)
    const existing = groups.get(k)
    if (existing) {
      existing.last = p
    } else {
      groups.set(k, { firstIdx: i, first: p, last: p })
    }
  }
  const out: WeeklyComparison[] = []
  for (const g of groups.values()) {
    const prev = g.firstIdx > 0 ? c[g.firstIdx - 1] : null
    const aiRet = cumulativeRet(prev?.aiReturnPct ?? 0, g.last.aiReturnPct)
    const userRet = cumulativeRet(prev?.userReturnPct ?? 0, g.last.userReturnPct)
    out.push({
      week: isoWeek(g.first.date),
      startDate: g.first.date,
      endDate: g.last.date,
      aiRet,
      userRet,
      diffRet: aiRet != null && userRet != null ? aiRet - userRet : null,
      benchmarkRet: cumulativeRet(prev?.benchmarkReturnPct ?? 0, g.last.benchmarkReturnPct),
      aiPnl: g.last.aiTotal != null && (prev?.aiTotal ?? null) != null ? num(g.last.aiTotal) - num(prev!.aiTotal) : null,
      userPnl:
        g.last.userTotal != null && (prev?.userTotal ?? null) != null ? num(g.last.userTotal) - num(prev!.userTotal) : null
    })
  }
  return out
})
const weeklyBothRows = computed(() => [...weeklyBothAsc.value].reverse())

const singleWeeklyAsc = computed<SingleWeeklyRow[]>(() => {
  const s = single.value?.series ?? []
  const groups = new Map<string, { firstIdx: number; first: PerfPoint; last: PerfPoint }>()
  for (let i = 0; i < s.length; i++) {
    const p = s[i]
    const k = weekStart(p.date)
    const existing = groups.get(k)
    if (existing) {
      existing.last = p
    } else {
      groups.set(k, { firstIdx: i, first: p, last: p })
    }
  }
  const out: SingleWeeklyRow[] = []
  for (const [ws, g] of groups) {
    const prev = g.firstIdx > 0 ? s[g.firstIdx - 1] : null
    const openTotal = prev ? num(prev.total) : num(g.first.total)
    out.push({
      week: isoWeek(ws),
      startDate: g.first.date,
      endDate: g.last.date,
      pnl: num(g.last.total) - openTotal,
      ret: cumulativeRet(prev?.twr ?? 0, g.last.twr),
      benchmark: cumulativeRet(prev?.benchmark ?? null, g.last.benchmark)
    })
  }
  return out
})
const singleWeeklyRows = computed(() => [...singleWeeklyAsc.value].reverse())

/* ---------------- monthly ---------------- */

const monthlyBoth = computed(() => {
  const map = new Map<string, { month: string; aiRet: number | null; userRet: number | null; benchmark: number | null }>()
  for (const m of aiSummary.value?.monthly ?? []) {
    map.set(m.month, { month: m.month, aiRet: m.ret, userRet: null, benchmark: m.benchmark })
  }
  for (const m of userSummary.value?.monthly ?? []) {
    const entry = map.get(m.month) || { month: m.month, aiRet: null, userRet: null, benchmark: null }
    entry.userRet = m.ret
    if (entry.benchmark == null) entry.benchmark = m.benchmark
    map.set(m.month, entry)
  }
  return [...map.values()].sort((a, b) => a.month.localeCompare(b.month))
})

/* ---------------- chart ---------------- */

const hudIndex = computed(() => {
  const n = curve.value.length
  if (!n) return -1
  const i = hoverIdx.value
  return i == null ? n - 1 : Math.max(0, Math.min(n - 1, i))
})
const hudPoint = computed<DuelCurvePoint | null>(() => curve.value[hudIndex.value] ?? null)
const hudDiff = computed<number | null>(() => {
  const p = hudPoint.value
  if (!p || p.aiReturnPct == null || p.userReturnPct == null) return null
  return num(p.aiReturnPct) - num(p.userReturnPct)
})

const chartOption = computed(() => {
  const pal = palette.value
  const c = curve.value
  const labels = c.map((p) => p.date)
  const showSymbol = c.length <= 5 ? ('circle' as const) : ('none' as const)
  const series: any[] = []
  const legendNames: string[] = []

  const pushReturn = (name: string, color: string, data: (number | null)[], dashed = false): void => {
    legendNames.push(name)
    series.push({
      name,
      type: 'line',
      xAxisIndex: 0,
      yAxisIndex: 0,
      data,
      symbol: showSymbol,
      symbolSize: 6,
      showSymbol: c.length <= 5,
      connectNulls: true,
      smooth: false,
      lineStyle: { color, width: dashed ? 1.3 : 2, type: dashed ? 'dashed' : 'solid' },
      itemStyle: { color },
      emphasis: { focus: 'series' }
    })
  }

  if (showAi.value) pushReturn('Kairoden模拟盘', pal.accent, c.map((p) => p.aiReturnPct))
  if (showUser.value) pushReturn('我的实盘', pal.info, c.map((p) => p.userReturnPct))
  if (showBenchmark.value) pushReturn('沪深300', pal.bench, c.map((p) => p.benchmarkReturnPct), true)

  const pushDrawdown = (name: string, color: string, area: string, data: (number | null)[]): void => {
    series.push({
      name,
      type: 'line',
      xAxisIndex: 1,
      yAxisIndex: 1,
      data,
      symbol: 'none',
      connectNulls: true,
      lineStyle: { color, width: 1.2 },
      itemStyle: { color },
      areaStyle: { color: area }
    })
  }

  if (showAi.value) {
    pushDrawdown('Kairoden回撤', colorAlpha(pal.accent, 0.78), colorAlpha(pal.accent, 0.14), c.map((p) => negDrawdown(p.aiDrawdownPct)))
  }
  if (showUser.value) {
    pushDrawdown('实盘回撤', colorAlpha(pal.info, 0.78), colorAlpha(pal.info, 0.12), c.map((p) => negDrawdown(p.userDrawdownPct)))
  }

  return {
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { color: pal.text, fontFamily: '-apple-system, PingFang SC, sans-serif' },
    axisPointer: {
      type: 'line',
      link: [{ xAxisIndex: 'all' }],
      lineStyle: { color: colorAlpha(pal.text, 0.45), type: 'dashed', width: 1 },
      label: { backgroundColor: pal.panel2, color: pal.text2, fontSize: 10, padding: [3, 6] }
    },
    tooltip: { trigger: 'axis', showContent: false },
    legend: { show: true, top: 0, right: 0, data: legendNames, textStyle: { color: pal.text, fontSize: 10.5 }, itemWidth: 12, itemHeight: 2 },
    grid: [
      { left: 16, right: 56, top: 26, height: '59%' },
      { left: 16, right: 56, top: '71%', height: '21%' }
    ],
    xAxis: [
      {
        type: 'category',
        gridIndex: 0,
        data: labels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: pal.gridLine } },
        axisTick: { show: false },
        axisLabel: { show: false },
        splitLine: { show: false }
      },
      {
        type: 'category',
        gridIndex: 1,
        data: labels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: pal.gridLine } },
        axisTick: { show: false },
        axisLabel: { color: pal.text, fontSize: 10, hideOverlap: true },
        splitLine: { show: false }
      }
    ],
    yAxis: [
      {
        type: 'value',
        gridIndex: 0,
        scale: true,
        position: 'right',
        axisLabel: { color: pal.text, fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: pal.gridLine, type: 'dashed', opacity: 0.45 } }
      },
      {
        type: 'value',
        gridIndex: 1,
        scale: true,
        position: 'right',
        max: 0,
        axisLabel: { color: pal.text, fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: pal.gridLine, type: 'dashed', opacity: 0.35 } }
      }
    ],
    series
  }
})

const dailyOption = computed(() => {
  const pal = palette.value
  const both = bothMode.value
  const rows = both ? dailyBothAsc.value : singleDailyAsc.value
  const labels = rows.map((r) => r.date)
  const series = both
    ? [
        { name: 'Kairoden日收益', type: 'bar', data: (rows as DailyComparison[]).map((r) => r.aiRet), itemStyle: { color: pal.accent }, barMaxWidth: 10 },
        { name: '实盘日收益', type: 'bar', data: (rows as DailyComparison[]).map((r) => r.userRet), itemStyle: { color: pal.info }, barMaxWidth: 10 }
      ]
    : [
        {
          name: '日收益',
          type: 'bar',
          data: (rows as SingleDailyRow[]).map((r) => ({ value: r.ret, itemStyle: { color: barColor(r.ret, pal) } })),
          barMaxWidth: 14
        },
        {
          name: '沪深300',
          type: 'line',
          data: (rows as SingleDailyRow[]).map((r) => r.benchmark),
          symbol: 'none',
          connectNulls: true,
          lineStyle: { color: pal.bench, width: 1, type: 'dashed' }
        }
      ]
  return miniBarOption(labels, series, both, pal)
})

const weeklyOption = computed(() => {
  const pal = palette.value
  const both = bothMode.value
  const rows = both ? weeklyBothAsc.value : singleWeeklyAsc.value
  const labels = rows.map((r) => r.week)
  const series = both
    ? [
        { name: 'Kairoden周收益', type: 'bar', data: (rows as WeeklyComparison[]).map((r) => r.aiRet), itemStyle: { color: pal.accent }, barMaxWidth: 12 },
        { name: '实盘周收益', type: 'bar', data: (rows as WeeklyComparison[]).map((r) => r.userRet), itemStyle: { color: pal.info }, barMaxWidth: 12 }
      ]
    : [
        {
          name: '周收益',
          type: 'bar',
          data: (rows as SingleWeeklyRow[]).map((r) => ({ value: r.ret, itemStyle: { color: barColor(r.ret, pal) } })),
          barMaxWidth: 16
        },
        {
          name: '沪深300',
          type: 'line',
          data: (rows as SingleWeeklyRow[]).map((r) => r.benchmark),
          symbol: 'none',
          connectNulls: true,
          lineStyle: { color: pal.bench, width: 1, type: 'dashed' }
        }
      ]
  return miniBarOption(labels, series, both, pal)
})

const monthlyOption = computed(() => {
  const pal = palette.value
  const both = bothMode.value
  if (both) {
    const rows = monthlyBoth.value
    return miniBarOption(
      rows.map((r) => r.month),
      [
        { name: 'Kairoden月收益', type: 'bar', data: rows.map((r) => r.aiRet), itemStyle: { color: pal.accent }, barMaxWidth: 12 },
        { name: '实盘月收益', type: 'bar', data: rows.map((r) => r.userRet), itemStyle: { color: pal.info }, barMaxWidth: 12 }
      ],
      true,
      pal
    )
  }
  const m = single.value?.monthly ?? []
  return miniBarOption(
    m.map((x) => x.month),
    [
      {
        name: '月度收益',
        type: 'bar',
        data: m.map((x) => ({ value: x.ret, itemStyle: { color: barColor(x.ret, pal) } })),
        barMaxWidth: 18
      },
      {
        name: '沪深300',
        type: 'line',
        data: m.map((x) => x.benchmark),
        symbol: 'circle',
        symbolSize: 3,
        connectNulls: true,
        lineStyle: { color: pal.bench, width: 1, type: 'dashed' },
        itemStyle: { color: pal.bench }
      }
    ],
    true,
    pal
  )
})

function miniBarOption(labels: string[], series: any[], withLegend: boolean, pal: ChartPalette): Record<string, any> {
  return {
    animation: false,
    backgroundColor: 'transparent',
    legend: withLegend
      ? { show: true, top: 0, right: 0, textStyle: { color: pal.text, fontSize: 10 }, itemWidth: 10, itemHeight: 2 }
      : { show: false },
    grid: { left: 42, right: 18, top: withLegend ? 24 : 10, bottom: 20 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: pal.panel2,
      borderColor: pal.lineStrong,
      textStyle: { color: pal.text2, fontSize: 11 },
      valueFormatter: (v: unknown) => (v == null ? '—' : `${Number(v).toFixed(2)}%`)
    },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: pal.gridLine } },
      axisTick: { show: false },
      axisLabel: { color: pal.text, fontSize: 10, hideOverlap: true }
    },
    yAxis: {
      type: 'value',
      axisLabel: { color: pal.text, fontSize: 10, formatter: '{value}%' },
      splitLine: { lineStyle: { color: pal.gridLine, type: 'dashed', opacity: 0.4 } }
    },
    series
  }
}

function onChartReady(chart: any): void {
  const zr = chart.getZr()
  zr.off('globalout')
  zr.on('globalout', () => {
    hoverIdx.value = null
  })
  chart.off('updateAxisPointer')
  chart.on('updateAxisPointer', (ev: any) => {
    const infos = (ev?.axesInfo || []) as any[]
    const raw = (infos.find((info) => info?.axisDim === 'x') || infos[0])?.value
    if (raw == null) return
    let idx: number | null = null
    if (typeof raw === 'number' && Number.isFinite(raw)) idx = Math.round(raw)
    else {
      const found = curveDates.value.indexOf(String(raw))
      if (found >= 0) idx = found
    }
    const n = curve.value.length
    if (idx == null || !n) return
    hoverIdx.value = Math.max(0, Math.min(n - 1, idx))
  })
}

/* ---------------- data ---------------- */

async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  loadError.value = ''
  hoverIdx.value = null
  try {
    const d = await get<DuelData>(`/performance/duel?range=${range.value}`)
    if (seq !== loadSeq) return
    duel.value = d
    if (!viewModeTouched.value) viewMode.value = d && (d.hasReal ?? !!d.userAccount) ? 'both' : 'ai'
    if (viewMode.value === 'user' && !hasReal.value) viewMode.value = 'ai'
    if (viewMode.value === 'both' && !hasReal.value) viewMode.value = 'ai'
    if (detailTab.value === 'holdings' && !hasReal.value) detailTab.value = 'daily'
  } catch (e) {
    if (seq !== loadSeq) return
    loadError.value = (e as Error).message || '收益数据加载失败'
    toast(loadError.value, 'error')
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

function setMode(mode: ViewMode): void {
  if (mode !== 'ai' && !hasReal.value) return
  viewMode.value = mode
  viewModeTouched.value = true
}

function openChart(code: string): void {
  void router.push(`/chart/${code}`)
}

async function syncReal(): Promise<void> {
  const id = realAccount.value?.id
  if (!id || syncing.value) return
  syncing.value = true
  try {
    const r = await post<{ snapshotsCount?: number }>(`/accounts/${id}/backfill-snapshots`)
    toast(`已同步实盘曲线：补齐 ${num(r?.snapshotsCount)} 个快照`, 'success')
    await load()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    syncing.value = false
  }
}

function exportCsv(): void {
  const c = curve.value
  if (!c.length) {
    toast('当前区间暂无可导出的收益数据', 'warn')
    return
  }
  const includeAi = viewMode.value !== 'user'
  const includeUser = viewMode.value !== 'ai'
  const includeBench = showBenchmark.value
  const header: string[] = ['日期']
  if (includeAi) header.push('Kairoden收益率(%)')
  if (includeUser) header.push('实盘收益率(%)')
  if (includeBench) header.push('沪深300收益率(%)')
  if (includeAi) header.push('Kairoden回撤(%)')
  if (includeUser) header.push('实盘回撤(%)')
  if (includeAi) header.push('Kairoden总资产(元)')
  if (includeUser) header.push('实盘总资产(元)')
  const lines = [header.join(',')]
  for (const p of c) {
    const row: unknown[] = [p.date]
    if (includeAi) row.push(p.aiReturnPct ?? '')
    if (includeUser) row.push(p.userReturnPct ?? '')
    if (includeBench) row.push(p.benchmarkReturnPct ?? '')
    if (includeAi) row.push(p.aiDrawdownPct ?? '')
    if (includeUser) row.push(p.userDrawdownPct ?? '')
    if (includeAi) row.push(p.aiTotal ?? '')
    if (includeUser) row.push(p.userTotal ?? '')
    lines.push(row.join(','))
  }
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `kairoden-performance-${viewMode.value}-${range.value}-${bjToday()}.csv`
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

watch(range, () => {
  void load()
})

watch(
  () => route.query.view,
  (v) => {
    if (String(v || '') === 'compare' && hasReal.value) {
      viewMode.value = 'both'
      viewModeTouched.value = true
    }
  }
)

onMounted(() => {
  if (String(route.query.view || '') === 'compare') {
    viewMode.value = 'both'
    viewModeTouched.value = true
  }
  void load()
})
</script>

<template>
  <div class="ws-frame perf-ws">
    <WorkspaceSubnav title="资产组合" :tabs="portfolioTabs(route)">
      <template #actions>
        <div class="seg">
          <button type="button" :class="{ on: viewMode === 'both' }" :disabled="!hasReal" @click="setMode('both')">同图对比</button>
          <button type="button" :class="{ on: viewMode === 'ai' }" @click="setMode('ai')">仅看Kairoden</button>
          <button type="button" :class="{ on: viewMode === 'user' }" :disabled="!hasReal" @click="setMode('user')">仅看实盘</button>
        </div>
        <button
          v-if="hasReal"
          type="button"
          class="btn btn-sm"
          :disabled="syncing"
          title="根据实盘持仓与流水重新生成收益曲线"
          @click="syncReal"
        >
          <RefreshCw :size="13" :class="{ spin: syncing }" /> {{ syncing ? '同步中…' : '同步实盘曲线' }}
        </button>
        <button type="button" class="btn btn-sm" :disabled="!curve.length" @click="exportCsv">
          <Download :size="13" /> 导出 CSV
        </button>
      </template>
    </WorkspaceSubnav>

    <div v-if="loading && !duel" class="loading"><span class="spinner"></span> 计算收益与回撤…</div>

    <div v-else-if="loadError && !duel" class="ws-pane perf-empty-pane">
      <EmptyState :icon="AlertTriangle" title="收益数据加载失败" :description="loadError">
        <button type="button" class="btn btn-sm btn-primary" @click="load">
          <RefreshCw :size="13" /> 重新加载
        </button>
      </EmptyState>
    </div>

    <template v-else-if="duel">
      <div v-if="loadError" class="notice danger">
        区间收益更新失败：{{ loadError }}（当前展示上次加载结果）
        <button type="button" class="btn btn-xs" style="margin-left: 8px" @click="load">重试</button>
      </div>

      <div class="ws-kpi-strip">
        <template v-if="bothMode">
          <div class="ws-kpi">
            <div class="k-label">
              <TrendingUp :size="12" />
              <MetricLabel label="Kairoden区间收益" tip="时间加权收益率（TWR），剔除出入金时点影响，便于跨账户公平对比。" />
            </div>
            <div class="k-value num" :class="pnlClass(metrics.aiReturnPct)">{{ fmtPct(metrics.aiReturnPct) }}</div>
            <div class="k-sub">总资产 ¥{{ fmtMoney(metrics.aiTotalAssets) }}</div>
          </div>
          <div class="ws-kpi">
            <div class="k-label">
              <TrendingUp :size="12" />
              <MetricLabel label="实盘区间收益" tip="时间加权收益率（TWR），按个人记录账户计算。" />
              <span v-if="userCurveMode === 'holdings_estimate'" class="badge warn k-inline-badge">估算</span>
            </div>
            <div class="k-value num" :class="pnlClass(metrics.userReturnPct)">{{ fmtPct(metrics.userReturnPct) }}</div>
            <div class="k-sub">总资产 ¥{{ fmtMoney(metrics.userTotalAssets) }}</div>
          </div>
          <div class="ws-kpi">
            <div class="k-label">
              <MetricLabel label="相对超额 (Alpha)" tip="Kairoden模拟盘区间收益率减去实盘区间收益率，单位为百分点（pp）。" />
            </div>
            <div class="k-value num" :class="pnlClass(metrics.alphaAiVsUserPct)">{{ fmtPp(metrics.alphaAiVsUserPct) }}</div>
            <div class="k-sub">
              Kairoden超额 {{ fmtPp(metrics.aiExcessVsBenchPct) }} · 实盘超额 {{ fmtPp(metrics.userExcessVsBenchPct) }}
            </div>
          </div>
          <div class="ws-kpi">
            <div class="k-label">
              <TrendingDown :size="12" />
              <MetricLabel label="最大回撤对比" tip="区间内从阶段高点至低点的最大跌幅，数值越接近 0% 越稳健。" />
            </div>
            <div class="k-pairs">
              <div class="k-pair-row">
                <span class="k-pair-label">Kairoden</span>
                <b class="num" :class="pnlClass(negDrawdown(metrics.aiMaxDrawdownPct))">{{ fmtDrawdown(metrics.aiMaxDrawdownPct) }}</b>
              </div>
              <div class="k-pair-row">
                <span class="k-pair-label">实盘</span>
                <b class="num" :class="pnlClass(negDrawdown(metrics.userMaxDrawdownPct))">{{ fmtDrawdown(metrics.userMaxDrawdownPct) }}</b>
              </div>
            </div>
          </div>
          <div class="ws-kpi">
            <div class="k-label">
              <MetricLabel label="卖出胜率" tip="盈利卖出笔数占全部卖出笔数的比例。" />
              <span class="faint">/</span>
              <MetricLabel label="盈亏比" tip="平均盈利金额与平均亏损金额的比值。" />
            </div>
            <div class="k-pairs">
              <div class="k-pair-row">
                <span class="k-pair-label">Kairoden</span>
                <b class="num">{{ fmtWinRate(metrics.aiWinRatePct) }} · {{ fmtMetricNum(metrics.aiProfitLossRatio) }}</b>
              </div>
              <div class="k-pair-row">
                <span class="k-pair-label">实盘</span>
                <b class="num">{{ fmtWinRate(metrics.userWinRatePct) }} · {{ fmtMetricNum(metrics.userProfitLossRatio) }}</b>
              </div>
            </div>
            <div class="k-sub">成交 {{ num(metrics.aiTradeCount) }} / {{ num(metrics.userTradeCount) }} 笔</div>
          </div>
        </template>
        <template v-else>
          <div class="ws-kpi">
            <div class="k-label">
              <TrendingUp :size="12" />
              <MetricLabel label="区间收益率 (TWR)" tip="时间加权收益率，剔除出入金时点影响，反映真实投资能力。" />
            </div>
            <div class="k-value num" :class="pnlClass(single?.twr)">{{ single ? fmtPct(single.twr) : '—' }}</div>
            <div class="k-sub date-range-sub">
              <span>{{ single?.start || '—' }}</span>
              <ArrowRight :size="11" class="inline-arrow" />
              <span>{{ single?.end || '—' }}</span>
              <span>· {{ single?.days ?? 0 }} 天</span>
            </div>
          </div>
          <div class="ws-kpi">
            <div class="k-label">
              <TrendingDown :size="12" />
              <MetricLabel label="最大回撤" tip="区间内从阶段高点到低点的最大跌幅，数值越接近 0% 越稳健。" />
            </div>
            <div class="k-value num" :class="pnlClass(negDrawdown(single?.maxDrawdown))">
              {{ single ? fmtDrawdown(single.maxDrawdown) : '—' }}
            </div>
            <div class="k-sub date-range-sub">
              <template v-if="single?.maxDrawdownEpisode">
                <span>{{ single.maxDrawdownEpisode.peakDate }}</span>
                <ArrowRight :size="11" class="inline-arrow" />
                <span>{{ single.maxDrawdownEpisode.troughDate }}</span>
              </template>
              <span v-else>暂无回撤</span>
            </div>
          </div>
          <div class="ws-kpi">
            <div class="k-label">
              <MetricLabel label="相对沪深300超额" tip="账户区间收益率减去沪深300同期收益率（Alpha）。" />
            </div>
            <div class="k-value num" :class="pnlClass(single?.excess)">{{ single?.excess != null ? fmtPp(single.excess) : '—' }}</div>
            <div class="k-sub">基准 {{ single?.benchmarkTwr != null ? fmtPct(single.benchmarkTwr) : '—' }}</div>
          </div>
          <div class="ws-kpi">
            <div class="k-label">
              <MetricLabel label="年化收益" tip="将区间收益折算为一年的复合收益率（样本较短时仅供参考）。" />
              <span class="faint">/</span>
              <MetricLabel label="夏普比率" tip="单位波动率所获得的超额回报，数值越高风险收益比越佳。" />
            </div>
            <div class="k-pairs">
              <div class="k-pair-row">
                <span class="k-pair-label">年化</span>
                <b class="num" :class="pnlClass(single?.annualized)">{{ single?.annualized != null ? fmtPct(single.annualized) : '—' }}</b>
              </div>
              <div class="k-pair-row">
                <span class="k-pair-label">夏普</span>
                <b class="num">{{ fmtMetricNum(single?.sharpe) }}</b>
              </div>
            </div>
            <div class="k-sub">波动率 {{ single?.volatility != null ? fmtPct(single.volatility, 2, false) : '—' }}</div>
          </div>
          <div class="ws-kpi">
            <div class="k-label">
              <MetricLabel label="已实现盈亏" tip="历史卖出成交已落袋的累计盈亏金额。" />
            </div>
            <div class="k-value num" :class="pnlClass(single?.realizedPnl)">
              <span class="currency-prefix">¥</span>{{ single ? fmtSigned(single.realizedPnl) : '—' }}
            </div>
            <div class="k-sub">
              <MetricLabel label="卖出胜率" tip="盈利卖出笔数占全部卖出笔数的比例。" />
              <span class="num">{{ fmtWinRate(single?.winRate) }}</span>
              <span class="faint">·</span>
              <MetricLabel label="盈亏比" tip="平均盈利金额与平均亏损金额的比值。" />
              <span class="num">{{ fmtMetricNum(single?.profitLossRatio) }}</span>
            </div>
          </div>
        </template>
      </div>

      <div v-if="!hasData" class="ws-pane perf-empty-pane">
        <div class="ws-pane-head"><b>收益与回撤曲线</b></div>
        <EmptyState
          :icon="LineChart"
          title="所选区间暂无净值快照"
          description="模拟盘会定期与在成交后写入当日快照；个人记录账户可点击右上角「同步实盘曲线」生成收益曲线。"
        >
          <button v-if="hasReal" type="button" class="btn btn-sm btn-primary" :disabled="syncing" @click="syncReal">
            <RefreshCw :size="13" :class="{ spin: syncing }" /> 同步实盘曲线
          </button>
        </EmptyState>
      </div>

      <div v-else class="split-shell perf-split">
        <div class="ws-pane split-main">
          <div class="ws-pane-head chart-head">
            <div class="chart-head-title">
              <b>收益与回撤曲线</b>
              <span class="badge">{{ curve.length }} 日</span>
              <span v-if="loading" class="tiny faint"><span class="spinner inline-spin"></span> 更新中…</span>
            </div>
            <div class="chart-head-controls">
              <div class="seg range-seg">
                <button
                  v-for="r in RANGES"
                  :key="r.key"
                  type="button"
                  :class="{ on: range === r.key }"
                  @click="range = r.key"
                >
                  {{ r.label }}
                </button>
              </div>
              <button
                type="button"
                class="btn btn-xs"
                :class="{ 'btn-primary': showBenchmark }"
                @click="showBenchmark = !showBenchmark"
              >
                沪深300
              </button>
            </div>
          </div>
          <div v-if="hudPoint" class="perf-hud num">
            <div class="hud-line">
              <span class="hud-date">{{ hudPoint.date }}</span>
              <span v-if="showAi">Kairoden <b :class="pnlClass(hudPoint.aiReturnPct)">{{ fmtPct(hudPoint.aiReturnPct) }}</b></span>
              <span v-if="showUser">实盘 <b :class="pnlClass(hudPoint.userReturnPct)">{{ fmtPct(hudPoint.userReturnPct) }}</b></span>
              <span v-if="showBenchmark">沪深300 <b :class="pnlClass(hudPoint.benchmarkReturnPct)">{{ fmtPct(hudPoint.benchmarkReturnPct) }}</b></span>
              <span v-if="showAi && showUser">Kairoden vs 实盘 <b :class="pnlClass(hudDiff)">{{ fmtPp(hudDiff) }}</b></span>
              <span v-if="showAi">Kairoden回撤 <b :class="pnlClass(negDrawdown(hudPoint.aiDrawdownPct))">{{ fmtDrawdown(hudPoint.aiDrawdownPct) }}</b></span>
              <span v-if="showUser">实盘回撤 <b :class="pnlClass(negDrawdown(hudPoint.userDrawdownPct))">{{ fmtDrawdown(hudPoint.userDrawdownPct) }}</b></span>
            </div>
          </div>
          <div class="chart-fill">
            <EChart :option="chartOption" height="100%" @ready="onChartReady" />
          </div>
          <div v-if="showUser && userCurveMode === 'holdings_estimate'" class="perf-estimate-hint">
            注：实盘账户尚未录入历史成交流水，当前曲线按实盘持仓与历史收盘价估算；录入流水或点击「同步实盘曲线」可自动更新。
          </div>
        </div>

        <SplitHandle
          v-if="!detailPane.collapsed.value"
          :dragging="detailPane.dragging.value"
          :collapsed="detailPane.collapsed.value"
          side="right"
          @dragstart="detailPane.startDrag"
          @reset="detailPane.reset"
          @keydown="detailPane.onKeydown"
        />

        <div
          class="ws-pane split-pane"
          :class="{
            animating: !detailPane.dragging.value,
            'is-collapsed': detailPane.collapsed.value
          }"
          :style="{ width: detailPane.styleWidth.value }"
          :aria-hidden="detailPane.collapsed.value || undefined"
        >
          <div class="ws-pane-head detail-head">
            <div class="seg perf-tabs">
              <button type="button" :class="{ on: detailTab === 'daily' }" @click="detailTab = 'daily'">每日收益</button>
              <button type="button" :class="{ on: detailTab === 'weekly' }" @click="detailTab = 'weekly'">每周收益</button>
              <button type="button" :class="{ on: detailTab === 'monthly' }" @click="detailTab = 'monthly'">月度与回撤</button>
              <button v-if="hasReal" type="button" :class="{ on: detailTab === 'holdings' }" @click="detailTab = 'holdings'">
                持仓对比
              </button>
            </div>
            <button
              type="button"
              class="icon-btn pane-collapse-btn"
              title="折叠右侧明细（全宽查看曲线）"
              aria-label="折叠右侧明细"
              @click="detailPane.collapse()"
            >
              <PanelRightClose :size="13" />
            </button>
          </div>
          <div class="ws-pane-scroll pane-pad">
            <!-- Daily -->
            <template v-if="detailTab === 'daily'">
              <EChart :option="dailyOption" height="150px" />
              <template v-if="bothMode">
                <div class="table-wrap mt8">
                  <table class="tbl compact">
                    <thead>
                      <tr>
                        <th>日期</th>
                        <th class="right">Kairoden日收益%</th>
                        <th class="right">实盘日收益%</th>
                        <th class="right">差值</th>
                        <th v-if="showBenchmark" class="right">沪深300%</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="r in dailyBothRows" :key="r.date">
                        <td class="num tiny">{{ r.date }}</td>
                        <td class="right num" :class="pnlClass(r.aiRet)">{{ fmtPct(r.aiRet) }}</td>
                        <td class="right num" :class="pnlClass(r.userRet)">{{ fmtPct(r.userRet) }}</td>
                        <td class="right num" :class="pnlClass(r.diffRet)">{{ fmtPp(r.diffRet) }}</td>
                        <td v-if="showBenchmark" class="right num" :class="pnlClass(r.benchmarkRet)">{{ fmtPct(r.benchmarkRet) }}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div v-if="!dailyBothRows.length" class="table-empty">所选区间不足两个交易日，暂无每日对比。</div>
                </div>
              </template>
              <template v-else>
                <div class="table-wrap mt8">
                  <table class="tbl compact">
                    <thead>
                      <tr>
                        <th>日期</th>
                        <th class="right">期初（元）</th>
                        <th class="right">期末（元）</th>
                        <th class="right">日盈亏（元）</th>
                        <th class="right">日收益%</th>
                        <th class="right">累计%</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="r in singleDailyRows" :key="r.date">
                        <td class="num tiny">{{ r.date }}</td>
                        <td class="right num">{{ fmtMoney(r.open) }}</td>
                        <td class="right num">{{ fmtMoney(r.close) }}</td>
                        <td class="right num" :class="pnlClass(r.pnl)">{{ fmtSigned(r.pnl) }}</td>
                        <td class="right num" :class="pnlClass(r.ret)">{{ fmtPct(r.ret) }}</td>
                        <td class="right num" :class="pnlClass(r.cumulative)">{{ fmtPct(r.cumulative) }}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div v-if="!singleDailyRows.length" class="table-empty">所选区间不足两个交易日，暂无每日收益。</div>
                </div>
              </template>
            </template>

            <!-- Weekly -->
            <template v-else-if="detailTab === 'weekly'">
              <EChart :option="weeklyOption" height="150px" />
              <template v-if="bothMode">
                <div class="table-wrap mt8">
                  <table class="tbl compact">
                    <thead>
                      <tr>
                        <th>自然周</th>
                        <th>起止日期</th>
                        <th class="right">Kairoden周收益%</th>
                        <th class="right">实盘周收益%</th>
                        <th class="right">差值</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="r in weeklyBothRows" :key="r.startDate + r.endDate">
                        <td class="num tiny">{{ r.week }}</td>
                        <td class="num tiny nowrap">
                          {{ r.startDate }} <ArrowRight :size="10" class="inline-arrow" /> {{ r.endDate }}
                        </td>
                        <td class="right num" :class="pnlClass(r.aiRet)">{{ fmtPct(r.aiRet) }}</td>
                        <td class="right num" :class="pnlClass(r.userRet)">{{ fmtPct(r.userRet) }}</td>
                        <td class="right num" :class="pnlClass(r.diffRet)">{{ fmtPp(r.diffRet) }}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div v-if="!weeklyBothRows.length" class="table-empty">暂无周度对比。</div>
                </div>
              </template>
              <template v-else>
                <div class="table-wrap mt8">
                  <table class="tbl compact">
                    <thead>
                      <tr>
                        <th>自然周</th>
                        <th>起止日期</th>
                        <th class="right">周盈亏（元）</th>
                        <th class="right">周收益%</th>
                        <th class="right">沪深300%</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="r in singleWeeklyRows" :key="r.startDate + r.endDate">
                        <td class="num tiny">{{ r.week }}</td>
                        <td class="num tiny nowrap">
                          {{ r.startDate }} <ArrowRight :size="10" class="inline-arrow" /> {{ r.endDate }}
                        </td>
                        <td class="right num" :class="pnlClass(r.pnl)">{{ fmtSigned(r.pnl) }}</td>
                        <td class="right num" :class="pnlClass(r.ret)">{{ fmtPct(r.ret) }}</td>
                        <td class="right num" :class="pnlClass(r.benchmark)">{{ fmtPct(r.benchmark) }}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div v-if="!singleWeeklyRows.length" class="table-empty">暂无周度收益。</div>
                </div>
              </template>
            </template>

            <!-- Monthly + drawdown -->
            <template v-else-if="detailTab === 'monthly'">
              <EChart :option="monthlyOption" height="170px" />
              <div class="duel-sub-title mt12">回撤区间</div>
              <template v-if="bothMode">
                <div v-if="aiEpisodes.length" class="episode-group">
                  <div class="episode-group-head"><i class="dot gold"></i> Kairoden模拟盘</div>
                  <div
                    v-for="ep in aiEpisodes"
                    :key="'ai' + ep.peakDate + ep.troughDate"
                    class="episode-row"
                  >
                    <span class="num episode-depth" :class="pnlClass(negDrawdown(ep.depth))">{{ fmtDrawdown(ep.depth) }}</span>
                    <span class="num tiny date-range-sub">
                      {{ ep.peakDate }} <ArrowRight :size="10" class="inline-arrow" /> {{ ep.troughDate }}
                    </span>
                    <span class="spacer"></span>
                    <span class="tiny faint nowrap">{{ ep.recoveryDays != null ? `修复 ${ep.recoveryDays} 天` : '尚未修复' }}</span>
                  </div>
                </div>
                <div v-if="userEpisodes.length" class="episode-group mt12">
                  <div class="episode-group-head"><i class="dot blue"></i> 我的实盘</div>
                  <div
                    v-for="ep in userEpisodes"
                    :key="'user' + ep.peakDate + ep.troughDate"
                    class="episode-row"
                  >
                    <span class="num episode-depth" :class="pnlClass(negDrawdown(ep.depth))">{{ fmtDrawdown(ep.depth) }}</span>
                    <span class="num tiny date-range-sub">
                      {{ ep.peakDate }} <ArrowRight :size="10" class="inline-arrow" /> {{ ep.troughDate }}
                    </span>
                    <span class="spacer"></span>
                    <span class="tiny faint nowrap">{{ ep.recoveryDays != null ? `修复 ${ep.recoveryDays} 天` : '尚未修复' }}</span>
                  </div>
                </div>
                <div v-if="!aiEpisodes.length && !userEpisodes.length" class="table-empty">还没有形成一波完整回撤。</div>
              </template>
              <template v-else>
                <div
                  v-for="ep in single?.drawdownEpisodes || []"
                  :key="ep.peakDate + ep.troughDate"
                  class="episode-row"
                >
                  <span class="num episode-depth" :class="pnlClass(negDrawdown(ep.depth))">{{ fmtDrawdown(ep.depth) }}</span>
                  <span class="num tiny date-range-sub">
                    {{ ep.peakDate }} <ArrowRight :size="10" class="inline-arrow" /> {{ ep.troughDate }}
                  </span>
                  <span class="spacer"></span>
                  <span class="tiny faint nowrap">{{ ep.recoveryDays != null ? `修复 ${ep.recoveryDays} 天` : '尚未修复' }}</span>
                </div>
                <div v-if="!(single?.drawdownEpisodes || []).length" class="table-empty">还没有形成一波完整回撤。</div>
              </template>
            </template>

            <!-- Holdings -->
            <template v-else>
              <div class="duel-sub-title">共同持仓 ({{ overlap.length }})</div>
              <div class="table-wrap">
                <table v-if="overlap.length" class="tbl compact">
                  <thead>
                    <tr>
                      <th>标的</th>
                      <th class="right">Kairoden权重</th>
                      <th class="right">实盘权重</th>
                      <th class="right">Kairoden盈亏%</th>
                      <th class="right">实盘盈亏%</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr
                      v-for="h in overlap"
                      :key="h.code"
                      class="clickable"
                      tabindex="0"
                      @click="openChart(h.code)"
                      @keydown.enter.prevent="openChart(h.code)"
                      @keydown.space.prevent="openChart(h.code)"
                    >
                      <td>
                        <div class="stock-cell">
                          <span class="stock-name">{{ h.name || h.code }}</span>
                          <span class="stock-code">{{ h.code }}</span>
                        </div>
                      </td>
                      <td class="right num">{{ fmtPct(h.aiWeight ?? h.weight, 1, false) }}</td>
                      <td class="right num">{{ fmtPct(h.userWeight ?? h.weight, 1, false) }}</td>
                      <td class="right num" :class="pnlClass(h.aiPnlPct ?? h.pnlPct)">{{ fmtPct(h.aiPnlPct ?? h.pnlPct) }}</td>
                      <td class="right num" :class="pnlClass(h.userPnlPct ?? h.pnlPct)">{{ fmtPct(h.userPnlPct ?? h.pnlPct) }}</td>
                    </tr>
                  </tbody>
                </table>
                <div v-else class="table-empty">暂无共同持仓，双方配置差异见下方。</div>
              </div>

              <div class="duel-sub-title mt12">Kairoden独有 ({{ aiOnly.length }})</div>
              <button v-for="h in aiOnly" :key="'a' + h.code" type="button" class="duel-chip" @click="openChart(h.code)">
                <span class="stock-name">{{ h.name || h.code }}</span>
                <span class="stock-code">{{ h.code }}</span>
                <span class="spacer"></span>
                <span class="tiny num">{{ fmtPct(h.weight, 1, false) }}</span>
                <span class="tiny num" :class="pnlClass(h.pnlPct)">{{ fmtPct(h.pnlPct) }}</span>
              </button>
              <div v-if="!aiOnly.length" class="table-empty">Kairoden暂无独有持仓。</div>

              <div class="duel-sub-title mt12">实盘独有 ({{ userOnly.length }})</div>
              <button v-for="h in userOnly" :key="'u' + h.code" type="button" class="duel-chip" @click="openChart(h.code)">
                <span class="stock-name">{{ h.name || h.code }}</span>
                <span class="stock-code">{{ h.code }}</span>
                <span class="spacer"></span>
                <span class="tiny num">{{ fmtPct(h.weight, 1, false) }}</span>
                <span class="tiny num" :class="pnlClass(h.pnlPct)">{{ fmtPct(h.pnlPct) }}</span>
              </button>
              <div v-if="!userOnly.length" class="table-empty">实盘暂无独有持仓。</div>
            </template>
          </div>
        </div>

        <PaneRestoreRail
          v-if="detailPane.collapsed.value"
          side="right"
          label="收益明细"
          class="restore-rail-right"
          @restore="detailPane.expand()"
        />
      </div>
    </template>

    <div v-else class="ws-pane perf-empty-pane">
      <EmptyState
        :icon="LineChart"
        title="收益对比暂不可用"
        description="需要Kairoden模拟盘或个人记录账户。请先录入交易对账单或实盘持仓后重试。"
      >
        <button type="button" class="btn btn-sm btn-primary" @click="router.push('/trades')">去录入实盘交易</button>
        <button type="button" class="btn btn-sm" @click="router.push('/positions')">记录实盘持仓</button>
      </EmptyState>
    </div>
  </div>
</template>

<style scoped>
.perf-ws {
  overflow: hidden !important;
}
.perf-split {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  gap: 0;
  overflow: hidden;
}
.perf-split > .split-pane.is-collapsed {
  border-width: 0 !important;
}
.restore-rail-right {
  margin-left: 8px;
}
.detail-head {
  flex-wrap: nowrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
  padding: 8px 12px;
}
.pane-collapse-btn {
  width: 24px;
  height: 24px;
  flex: none;
  color: var(--faint);
  margin-top: 2px;
}
.pane-collapse-btn:hover {
  color: var(--text);
}
.perf-empty-pane {
  flex: 1;
  min-height: 0;
  justify-content: center;
}
.chart-head {
  flex-wrap: wrap;
  row-gap: 6px;
}
.chart-head-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}
.chart-head-controls {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  max-width: 100%;
}
.range-seg {
  flex-wrap: wrap;
  max-width: 100%;
}
.range-seg button {
  padding: 0 8px;
  font-size: 11px;
}
.k-inline-badge {
  margin-left: auto;
  padding: 0 5px;
  height: 17px;
}
.k-label {
  font-size: 11px;
  color: var(--muted);
  display: flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.k-value {
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.25;
  white-space: nowrap;
}
.k-pairs {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.k-pair-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  line-height: 1.3;
  white-space: nowrap;
}
.k-pair-label {
  font-size: 11px;
  color: var(--faint);
}
.k-pair-row b {
  font-weight: 600;
  color: var(--text);
}
.k-sub {
  font-size: 11px;
  color: var(--faint);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 4px;
  line-height: 1.35;
}
.date-range-sub {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.inline-arrow {
  color: var(--faint);
  vertical-align: -1px;
  flex: none;
}
.chart-fill {
  flex: 1;
  min-height: 260px;
  padding: 8px 10px;
  display: flex;
  min-width: 0;
}
.chart-fill > * {
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.pane-pad {
  padding: 8px 10px 12px;
}
.perf-tabs {
  flex: 1;
  min-width: 0;
  flex-wrap: wrap;
  max-width: 100%;
}
.perf-hud {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 7px 12px 6px;
  border-bottom: 1px solid var(--line);
  background: var(--panel-2);
  font-size: 11px;
  line-height: 1.55;
  color: var(--faint);
  overflow: hidden;
}
.hud-line {
  display: flex;
  align-items: center;
  gap: 6px 12px;
  flex-wrap: wrap;
  white-space: nowrap;
}
.hud-line b {
  color: var(--text-2);
  font-weight: 500;
}
.hud-date {
  color: var(--text-2);
  font-weight: 600;
}
.perf-estimate-hint {
  flex: none;
  padding: 8px 12px;
  border-top: 1px solid var(--line);
  font-size: 11px;
  color: var(--status-warn-text);
  line-height: 1.6;
  background: var(--status-warn-soft);
}
.inline-spin {
  width: 10px;
  height: 10px;
  border-width: 1.5px;
  display: inline-block;
  vertical-align: -1px;
}
.episode-group-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-2);
  margin-bottom: 2px;
}
.episode-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 4px;
  border-bottom: 1px solid var(--line-subtle);
  color: var(--text-2);
  font-size: 11.5px;
}
.episode-depth {
  min-width: 64px;
}
.episode-row:last-child {
  border-bottom: none;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: var(--r-pill);
  display: inline-block;
  background: var(--faint);
}
.dot.gold {
  background: var(--accent);
}
.dot.blue {
  background: var(--status-info);
}
.duel-sub-title {
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--muted);
  font-weight: 600;
}
.duel-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 4px;
  border: none;
  border-bottom: 1px solid var(--line-subtle);
  background: transparent;
  color: var(--text-2);
  text-align: left;
  cursor: pointer;
  font-size: 12px;
}
.duel-chip:last-of-type {
  border-bottom: none;
}
.duel-chip:hover {
  background: rgba(255, 255, 255, 0.025);
}
.duel-chip:hover .stock-name {
  color: var(--accent-2);
}
.duel-chip .stock-code {
  min-width: 54px;
}
.tbl.compact th,
.tbl.compact td {
  padding: 5px 7px;
  font-size: 11px;
  white-space: nowrap;
}
@media (max-width: 1360px) {
  .chart-head-controls {
    margin-left: 0;
  }
}
@media (max-width: 1040px) {
  .perf-split {
    flex-direction: column;
    gap: 12px;
  }
  .perf-split > .split-handle,
  .perf-split > .pane-restore-rail,
  .pane-collapse-btn {
    display: none !important;
  }
  .perf-split > .split-main,
  .perf-split > .split-pane {
    flex: 1 1 0 !important;
    width: 100% !important;
    min-width: 0 !important;
    opacity: 1 !important;
    border-width: 1px !important;
    border-color: var(--line) !important;
    pointer-events: auto !important;
  }
}
</style>
