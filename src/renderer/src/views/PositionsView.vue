<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  AlertTriangle,
  ArrowUpDown,
  ArrowUpRight,
  Briefcase,
  CandlestickChart,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Columns3,
  FileUp,
  MessageSquare,
  PanelRightClose,
  Plus,
  RefreshCw,
  Settings2,
  Target,
  Trash2,
  Wallet
} from 'lucide-vue-next'
import Modal from '../components/Modal.vue'
import WorkspaceSubnav from '../components/WorkspaceSubnav.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import MetricLabel from '../components/ui/MetricLabel.vue'
import PaneRestoreRail from '../components/ui/PaneRestoreRail.vue'
import RatingBadge from '../components/ui/RatingBadge.vue'
import SignalGradeBadge from '../components/ui/SignalGradeBadge.vue'
import SplitHandle from '../components/ui/SplitHandle.vue'
import { useSplitPane } from '../composables/useSplitPane'
import { portfolioTabs } from '../components/workspaceTabs'
import { get, post, put } from '../api'
import { confirmDialog, refreshOverview, saveUi, state, toast } from '../store'
import { decodeFileText } from '../utils/desktop'
import { fmtCost, fmtDate, fmtDateTime, fmtMoney, fmtPct, fmtPrice, fmtQty, fmtSigned, num, pnlClass } from '../utils/format'
import type { ThesisRecord } from '../types/cognitive'

interface LatestSignal {
  id: number
  title: string
  published_at: string
  source_name: string
}

interface CognitiveEntry {
  thesis: ThesisRecord | null
  actualPct: number
  latestSignal: LatestSignal | null
  duePredictionsCount: number
}

interface PositionsCognitive {
  totalAssets: number
  byCode: Record<string, CognitiveEntry>
  positionPlan?: PositionPlan | null
}

interface PositionPlan {
  stance: string
  cashGuidance: string
  sectorFocus: string
  sizingPhilosophy: string
  notes: string
  updatedAt: string
  updatedBy: 'agent' | 'user'
}

interface RealRow {
  code: string
  name: string
  quantity: number | string
  avgCost: number | string
  price: number | string
}

interface DuelHoldingBase {
  code: string
  name: string
  weight: number
  pnlPct: number
  quantity: number
}

interface DuelOverlap {
  code: string
  name: string
  aiWeight: number
  userWeight: number
  aiPnlPct: number
  userPnlPct: number
  aiQty: number
  userQty: number
}

interface DuelData {
  hasAi?: boolean
  hasReal?: boolean
  aiAccount?: { id: number } | null
  userAccount?: { id: number } | null
  realAccount?: { id: number } | null
  holdingsComparison: {
    overlap: DuelOverlap[]
    aiOnly: DuelHoldingBase[]
    userOnly: DuelHoldingBase[]
  }
}

interface ColDef {
  key: string
  label: string
  shortLabel?: string
  tip?: string
  always?: boolean
  numeric?: boolean
}

const router = useRouter()
const route = useRoute()
const accounts = ref<any[]>([])
const accountsError = ref('')
const cognitive = ref<PositionsCognitive | null>(null)
const cognitiveLoading = ref(false)
const cognitiveError = ref(false)
const planError = ref(false)
const duelError = ref(false)
const accountId = ref(0)
const account = ref<any>(null)
const positionsError = ref('')
const realizedByCode = ref<Record<string, number>>({})
const loading = ref(false)
const recomputing = ref(false)
const savingReal = ref(false)
const colsOpen = ref(false)
const realOpen = ref(false)
const realRows = ref<RealRow[]>([])
const realCash = ref<number | null>(null)
const realInitialCapital = ref<number | null>(null)
const realImportText = ref('')
const realFileBusy = ref(false)
const backfillBusy = ref(false)
const duelData = ref<DuelData | null>(null)
const portfolioPlan = ref<PositionPlan | null>(null)
const sortKey = ref('market_value')
const sortDir = ref<'asc' | 'desc'>('desc')
const selectedCode = ref('')
const leftTab = ref<'holdings' | 'duel'>('holdings')
const inspectorTab = ref<'plan' | 'selected'>('plan')
const inspector = useSplitPane({
  storageKey: 'positions.inspector',
  defaultSize: 360,
  min: 270,
  max: 540,
  side: 'right'
})

let initialized = false
let loadSeq = 0

const DEFAULT_SIZING =
  '不给单票画死固定百分比，不因股价小幅波动机械加减；按赔率、确定性与全市场机会成本动态配置，发现更优标的随时灵活换仓。'

const COLS: ColDef[] = [
  { key: 'name', label: '标的', always: true },
  { key: 'quantity', label: '数量（股）', numeric: true },
  { key: 'available_qty', label: '可用（股）', tip: '可卖股数（A 股 T+1 制度下当日买入需次日方可卖出）', numeric: true },
  { key: 'avg_cost', label: '持仓成本', tip: '含交易费用后的加权平均持仓成本价', numeric: true },
  { key: 'price', label: '现价', numeric: true },
  { key: 'changePct', label: '当日涨跌幅', tip: '最新价相对上一交易日收盘价的涨跌百分比', numeric: true },
  { key: 'today_pnl', label: '当日盈亏（元）', tip: '当前持仓今日账面盈亏变化金额', numeric: true },
  { key: 'market_value', label: '市值（元）', numeric: true },
  { key: 'weight', label: '持仓权重', tip: '该标的持仓市值占账户总资产的比例', numeric: true },
  { key: 'unrealized_pnl', label: '浮盈（元）', tip: '按最新价估算的未实现浮动盈亏金额', numeric: true },
  { key: 'unrealized_pnl_pct', label: '浮动盈亏率', tip: '相对持仓成本的浮动盈亏百分比', numeric: true },
  { key: 'cumulative', label: '累计已实现', tip: '该标的历史卖出成交累计已实现盈亏', numeric: true }
]

const DEFAULT_VISIBLE_COLS = [
  'name',
  'quantity',
  'avg_cost',
  'price',
  'changePct',
  'market_value',
  'weight',
  'unrealized_pnl',
  'unrealized_pnl_pct'
]

const visible = ref<string[]>(
  (() => {
    try {
      const saved = JSON.parse(localStorage.getItem('kairoden.positionCols.v2') || '[]') as string[]
      const valid = saved.filter((k) => COLS.some((c) => c.key === k))
      return valid.length ? valid : DEFAULT_VISIBLE_COLS
    } catch {
      return DEFAULT_VISIBLE_COLS
    }
  })()
)

const visibleCols = computed(() => COLS.filter((x) => visible.value.includes(x.key)))
const selected = computed(() => accounts.value.find((a) => a.id === accountId.value) || null)
const isReal = computed(() => selected.value?.type === 'real_record')
const positions = computed(() => {
  const list = [...((account.value?.positions || []) as any[])]
  const dir = sortDir.value === 'asc' ? 1 : -1
  list.sort((a, b) => {
    if (sortKey.value === 'name') return String(a.name || '').localeCompare(String(b.name || '')) * dir
    if (sortKey.value === 'changePct') return (num(a.today_pnl_pct) - num(b.today_pnl_pct)) * dir
    if (sortKey.value === 'weight') return (naturalWeightOf(a) - naturalWeightOf(b)) * dir
    if (sortKey.value === 'cumulative') return (num(realizedByCode.value[a.code]) - num(realizedByCode.value[b.code])) * dir
    return (num(a[sortKey.value]) - num(b[sortKey.value])) * dir
  })
  return list
})
const totalMv = computed(() => positions.value.reduce((s, p) => s + num(p.market_value), 0))
const totalTodayPnl = computed(() => positions.value.reduce((s, p) => s + num(p.today_pnl), 0))
const totalUnrealizedPnl = computed(() => positions.value.reduce((s, p) => s + num(p.unrealized_pnl), 0))
const totalCostBasis = computed(() => positions.value.reduce((s, p) => s + num(p.avg_cost) * num(p.quantity), 0))
const totalUnrealizedPct = computed(() => (totalCostBasis.value > 0 ? (totalUnrealizedPnl.value / totalCostBasis.value) * 100 : 0))
const duelOverlap = computed<DuelOverlap[]>(() => duelData.value?.holdingsComparison?.overlap || [])
const duelAiOnly = computed<DuelHoldingBase[]>(() => duelData.value?.holdingsComparison?.aiOnly || [])
const duelUserOnly = computed<DuelHoldingBase[]>(() => duelData.value?.holdingsComparison?.userOnly || [])
const duelHasAi = computed(() => (duelData.value ? (duelData.value.hasAi ?? !!duelData.value.aiAccount) : false))
const duelHasReal = computed(() =>
  duelData.value ? (duelData.value.hasReal ?? !!(duelData.value.realAccount ?? duelData.value.userAccount)) : false
)
const hasBothAccounts = computed(
  () => accounts.value.some((a) => a.type === 'simulated') && accounts.value.some((a) => a.type === 'real_record')
)
const effectiveLeftTab = computed(() =>
  leftTab.value === 'duel' && !(duelError.value || (duelHasAi.value && duelHasReal.value)) ? 'holdings' : leftTab.value
)

const totalAssetsNum = computed(() => num(account.value?.totalAssets))
const exposurePct = computed(() => {
  const total = totalAssetsNum.value
  if (!total) return 0
  const mv = num(account.value?.marketValue) || totalMv.value
  return (mv / total) * 100
})
const cashPct = computed(() => {
  const total = totalAssetsNum.value
  if (!total) return 0
  return (num(account.value?.cash) / total) * 100
})

const plan = computed<PositionPlan | null>(() => cognitive.value?.positionPlan || portfolioPlan.value)

const naturalWeights = computed(() => {
  const total = totalAssetsNum.value
  return positions.value
    .map((p) => {
      const entry = cognitive.value?.byCode?.[String(p.code)] || null
      const weight = total > 0 ? (num(p.market_value) / total) * 100 : 0
      return {
        code: String(p.code),
        name: String(p.name || p.code),
        weight,
        rating: String(entry?.thesis?.rating || '')
      }
    })
    .sort((a, b) => b.weight - a.weight)
})

const selectedPosition = computed(() => positions.value.find((p) => String(p.code) === selectedCode.value) || null)
const selectedEntry = computed<CognitiveEntry | null>(() => {
  if (!selectedCode.value) return null
  return cognitive.value?.byCode?.[selectedCode.value] || null
})
const selectedThesis = computed(() => selectedEntry.value?.thesis || null)
const selectedSignal = computed(() => selectedEntry.value?.latestSignal || null)
const selectedNaturalWeight = computed(() => {
  const total = totalAssetsNum.value
  if (!selectedPosition.value || !total) return 0
  return (num(selectedPosition.value.market_value) / total) * 100
})

function naturalWeightOf(p: any): number {
  const total = totalAssetsNum.value
  return total > 0 ? (num(p?.market_value) / total) * 100 : 0
}

function normalizePlan(raw: any): PositionPlan | null {
  if (!raw || typeof raw !== 'object') return null
  const p = raw.plan && typeof raw.plan === 'object' ? raw.plan : raw
  const fields = ['stance', 'cashGuidance', 'sectorFocus', 'sizingPhilosophy', 'notes']
  return fields.some((k) => typeof p[k] === 'string') ? (p as PositionPlan) : null
}

function goAgentPlan(): void {
  const prompt = '我想和你聊聊当前的整体仓位思路与后续换仓方向…'
  void router.push(`/agent?mode=mentor&prompt=${encodeURIComponent(prompt)}`)
}

function goAgentStock(code: string): void {
  void router.push(`/agent?mode=mentor&stock=${encodeURIComponent(code)}`)
}

function openChart(code: string | null | undefined): void {
  if (code) void router.push(`/chart/${code}`)
}

function selectHoldingRow(code: string): void {
  selectedCode.value = String(code)
  inspectorTab.value = 'selected'
  if (inspector.collapsed.value) inspector.expand()
}

async function onAccountChange(): Promise<void> {
  if (accountId.value) {
    await router.replace({ query: { ...route.query, account: String(accountId.value) } })
  }
  await load()
}

async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  cognitiveLoading.value = true
  accountsError.value = ''
  positionsError.value = ''
  cognitiveError.value = false
  planError.value = false
  duelError.value = false

  try {
    const [accountList, cognitiveRes, planRes] = await Promise.all([
      get<any[]>('/accounts'),
      get<PositionsCognitive>('/positions/cognitive')
        .then((v) => ({ ok: true as const, data: v }))
        .catch(() => ({ ok: false as const, data: null })),
      get<any>('/portfolio/plan')
        .then((v) => ({ ok: true as const, data: v }))
        .catch(() => ({ ok: false as const, data: null }))
    ])
    if (seq !== loadSeq) return

    accounts.value = accountList
    if (cognitiveRes.ok) {
      cognitive.value = cognitiveRes.data
    } else {
      cognitive.value = null
      cognitiveError.value = true
    }
    if (planRes.ok) {
      portfolioPlan.value = normalizePlan(planRes.data)
    } else {
      portfolioPlan.value = null
      planError.value = true
    }

    const hasBoth =
      accountList.some((a) => a.type === 'simulated') && accountList.some((a) => a.type === 'real_record')
    const duelPromise = hasBoth
      ? get<DuelData>('/performance/duel')
          .then((v) => ({ ok: true as const, data: v }))
          .catch(() => ({ ok: false as const, data: null }))
      : Promise.resolve({ ok: true as const, data: null })

    if (!initialized) {
      const explicit = Number(route.query.account || 0)
      const saved = Number(localStorage.getItem('kairoden.account.positions') || 0)
      const sim = accounts.value.find((a) => a.type === 'simulated')
      if (explicit && accounts.value.some((a) => a.id === explicit)) accountId.value = explicit
      else if (saved && accounts.value.some((a) => a.id === saved)) accountId.value = saved
      else accountId.value = (sim || accounts.value[0])?.id || 0
      initialized = true
    } else if (!accountId.value || !accounts.value.some((a) => a.id === accountId.value)) {
      const sim = accounts.value.find((a) => a.type === 'simulated')
      accountId.value = (sim || accounts.value[0])?.id || 0
    }

    if (!accountId.value) {
      account.value = null
      selectedCode.value = ''
      const duelRes = await duelPromise
      if (seq !== loadSeq) return
      duelData.value = duelRes.ok ? duelRes.data : null
      duelError.value = !duelRes.ok
      return
    }

    const [posRes, summary, duelRes] = await Promise.all([
      get<any>(`/accounts/${accountId.value}/positions`),
      get<any>(`/trades/summary?accountId=${accountId.value}`).catch(() => null),
      duelPromise
    ])
    if (seq !== loadSeq) return

    account.value = posRes.account
    duelData.value = duelRes.ok ? duelRes.data : null
    duelError.value = !duelRes.ok

    const map: Record<string, number> = {}
    for (const [code, v] of Object.entries((summary?.byCode || {}) as Record<string, { realized: number }>)) {
      map[code] = num(v.realized)
    }
    realizedByCode.value = map
    if (!selectedCode.value || !positions.value.some((p) => String(p.code) === selectedCode.value)) {
      selectedCode.value = positions.value[0]?.code ? String(positions.value[0].code) : ''
    }
  } catch (e) {
    if (seq !== loadSeq) return
    const msg = (e as Error).message || '加载失败'
    if (!accounts.value.length) accountsError.value = msg
    else positionsError.value = msg
    toast(msg, 'error')
  } finally {
    if (seq === loadSeq) {
      loading.value = false
      cognitiveLoading.value = false
    }
  }
}

function sortBy(key: string): void {
  if (key === 'name') {
    sortKey.value = key
    sortDir.value = sortDir.value === 'asc' ? 'desc' : 'asc'
    return
  }
  if (sortKey.value === key) sortDir.value = sortDir.value === 'asc' ? 'desc' : 'asc'
  else {
    sortKey.value = key
    sortDir.value = 'desc'
  }
}

function toggleCol(key: string): void {
  if (COLS.find((c) => c.key === key)?.always) return
  if (visible.value.includes(key)) visible.value = visible.value.filter((k) => k !== key)
  else visible.value = [...visible.value, key]
  localStorage.setItem('kairoden.positionCols.v2', JSON.stringify(visible.value))
  void saveUi({ positionColsV2: visible.value })
}

function footerCellClass(key: string): string {
  if (key === 'today_pnl') return pnlClass(totalTodayPnl.value)
  if (key === 'changePct') return pnlClass(account.value?.todayPnlPct)
  if (key === 'unrealized_pnl') return pnlClass(totalUnrealizedPnl.value)
  if (key === 'unrealized_pnl_pct') return pnlClass(totalUnrealizedPct.value)
  return ''
}

async function recompute(): Promise<void> {
  if (recomputing.value || !accountId.value) return
  const yes = await confirmDialog({
    title: '按成交流水重算账户？',
    message: '将删除当前持仓缓存，用全部成交流水重建数量、成本、现金与已实现盈亏，并更新今日快照。历史成交不会被修改。',
    confirmText: '重算'
  })
  if (!yes) return
  recomputing.value = true
  try {
    const r = await post<any>(`/accounts/${accountId.value}/recompute`)
    toast(`重算完成：总资产 ¥${fmtMoney(r.totalAssets)}`, 'success')
    await load()
    await refreshOverview()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    recomputing.value = false
  }
}

function openRealEditor(): void {
  realRows.value = (account.value?.positions || []).map((p: any) => ({
    code: String(p.code || ''),
    name: String(p.name || ''),
    quantity: num(p.quantity),
    avgCost: num(p.avg_cost),
    price: num(p.price) || num(p.avg_cost)
  }))
  if (!realRows.value.length) realRows.value.push({ code: '', name: '', quantity: 100, avgCost: 0, price: 0 })
  realCash.value = account.value?.cash != null ? num(account.value.cash) : null
  realInitialCapital.value = account.value?.initialCapital ? num(account.value.initialCapital) : null
  realImportText.value = ''
  realParsedSnapshotText.value = ''
  realParseErrors.value = []
  realOpen.value = true
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"'
        i++
      } else {
        quoted = !quoted
      }
    } else if (ch === delimiter && !quoted) {
      out.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur.trim())
  return out
}

function parseJsonHoldings(text: string): RealRow[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('JSON 解析失败，请检查格式')
  }
  const source = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? ((parsed as Record<string, unknown>).holdings || (parsed as Record<string, unknown>).positions || [])
      : []
  if (!Array.isArray(source)) return []
  return source
    .map((item) => {
      const o = (item || {}) as Record<string, unknown>
      return {
        code: String(o.code ?? o.symbol ?? o['代码'] ?? '').trim(),
        name: String(o.name ?? o['名称'] ?? ''),
        quantity: num(o.quantity ?? o.qty ?? o['数量']),
        avgCost: num(o.avgCost ?? o.avg_cost ?? o.cost ?? o['成本']),
        price: num(o.price ?? o.last ?? o['现价'] ?? o.avgCost ?? o.avg_cost ?? o.cost ?? o['成本'])
      }
    })
    .filter((r) => r.code || r.quantity)
}

const HEADER_ALIASES: Record<string, keyof RealRow> = {
  code: 'code',
  symbol: 'code',
  代码: 'code',
  证券代码: 'code',
  股票代码: 'code',
  name: 'name',
  名称: 'name',
  证券名称: 'name',
  股票名称: 'name',
  quantity: 'quantity',
  qty: 'quantity',
  数量: 'quantity',
  持股数量: 'quantity',
  持仓数量: 'quantity',
  avgcost: 'avgCost',
  avg_cost: 'avgCost',
  cost: 'avgCost',
  成本: 'avgCost',
  成本价: 'avgCost',
  平均成本: 'avgCost',
  price: 'price',
  现价: 'price',
  价格: 'price',
  当前价: 'price',
  last: 'price'
}

const realParsedSnapshotText = ref('')
const realParseErrors = ref<string[]>([])

function parseLooseNum(raw: unknown): number | null {
  if (raw == null) return null
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  const s = String(raw).replace(/[,\s￥¥$%]/g, '').trim()
  if (!s) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function normHoldingCode(raw: string): string {
  const c = String(raw || '').trim().toLowerCase()
  const mapped = c.replace(/^(\d{4,6})\.(sh|sz|bj|hk)$/i, (_, n, m) => `${m.toLowerCase()}${n}`)
  if (/^(sh|sz|bj|hk)\d{5,6}$/.test(mapped)) return mapped
  if (/^\d{6}$/.test(mapped)) {
    if (/^(600|601|603|605|688|689|900|5\d{5}|110|111|113|118)/.test(mapped)) return 'sh' + mapped
    if (/^(000|001|002|003|300|301|159|200|12\d{4})/.test(mapped)) return 'sz' + mapped
    if (/^(430|83|87|88|92)/.test(mapped)) return 'bj' + mapped
    return 'sz' + mapped
  }
  return mapped
}

function parseHoldingsText(text: string): { rows: RealRow[]; errors: string[] } {
  const trimmed = text.replace(/^\ufeff/, '').trim()
  if (!trimmed) return { rows: [], errors: [] }
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) return { rows: parseJsonHoldings(trimmed), errors: [] }
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
  if (!lines.length) return { rows: [], errors: [] }
  const delimiter = lines[0].includes('\t') ? '\t' : ','
  let header: (keyof RealRow | null)[] | null = null
  let start = 0
  const firstCells = splitCsvLine(lines[0], delimiter)
  const mapped = firstCells.map((c) => {
    const key = c.toLowerCase().replace(/[（(][^）)]*[）)]/g, '').replace(/[\s_-]/g, '')
    return HEADER_ALIASES[key] || null
  })
  if (mapped.some((m) => m)) {
    header = mapped
    start = 1
  }
  const rows: RealRow[] = []
  const errors: string[] = []
  for (let i = start; i < lines.length; i += 1) {
    const lineNo = i + 1
    const cells = splitCsvLine(lines[i], delimiter)
    const row: RealRow = { code: '', name: '', quantity: 0, avgCost: 0, price: 0 }
    let qtyRaw: unknown = ''
    let costRaw: unknown = ''
    let priceRaw: unknown = ''
    if (header) {
      header.forEach((field, idx) => {
        if (!field) return
        const value = cells[idx] ?? ''
        if (field === 'code') row.code = normHoldingCode(value)
        else if (field === 'name') row.name = value
        else if (field === 'quantity') qtyRaw = value
        else if (field === 'avgCost') costRaw = value
        else if (field === 'price') priceRaw = value
      })
    } else {
      row.code = normHoldingCode(String(cells[0] || ''))
      row.name = String(cells[1] || '').trim()
      qtyRaw = cells[2]
      costRaw = cells[3]
      priceRaw = cells[4]
    }
    if (!row.code && !String(qtyRaw || '').trim()) continue
    const q = parseLooseNum(qtyRaw)
    if (q == null || q <= 0) {
      errors.push(`第 ${lineNo} 行（${row.code || '未知'}）数量无效：${qtyRaw}`)
      continue
    }
    if (!Number.isInteger(q)) {
      errors.push(`第 ${lineNo} 行（${row.code || '未知'}）数量必须是整数（不允许小数股数）：${qtyRaw}`)
      continue
    }
    const cost = parseLooseNum(costRaw)
    if (cost == null || cost <= 0) {
      errors.push(`第 ${lineNo} 行（${row.code || '未知'}）成本无效：${costRaw}`)
      continue
    }
    if (priceRaw != null && String(priceRaw).trim() !== '') {
      const pr = parseLooseNum(priceRaw)
      if (pr == null || pr <= 0) {
        errors.push(`第 ${lineNo} 行（${row.code || '未知'}）现价无效：${priceRaw}（请填有效价格或留空）`)
        continue
      }
      row.price = pr
    } else {
      row.price = 0
    }
    row.quantity = q
    row.avgCost = cost
    rows.push(row)
  }
  return { rows, errors }
}

function applyRealImport(): void {
  const { rows, errors } = parseHoldingsText(realImportText.value)
  realParseErrors.value = errors
  if (!rows.length && !errors.length) throw new Error('没有解析到有效持仓，请检查 CSV/JSON 格式')
  if (!rows.length && errors.length) throw new Error(`解析失败：${errors[0]}`)
  realRows.value = rows
  realParsedSnapshotText.value = realImportText.value
  if (errors.length) {
    toast(`已解析 ${rows.length} 行，${errors.length} 行异常已跳过（${errors[0]}）`, 'warn')
  } else {
    toast(`已解析 ${rows.length} 行持仓，确认无误后保存记录`, 'success')
  }
}

function importFromText(): void {
  try {
    applyRealImport()
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

async function onRealFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  realFileBusy.value = true
  try {
    realImportText.value = decodeFileText(await file.arrayBuffer())
    applyRealImport()
  } catch (err) {
    toast((err as Error).message, 'error')
  } finally {
    realFileBusy.value = false
    input.value = ''
  }
}

async function saveReal(): Promise<void> {
  if (savingReal.value || !accountId.value) return
  try {
    if (realImportText.value.trim() && realImportText.value !== realParsedSnapshotText.value) {
      throw new Error('上方粘贴文本已修改但尚未重新解析，请先点击「解析持仓」后再保存')
    }
    const holdings: { code: string; name: string; quantity: number; avgCost: number; price: number }[] = []
    let missingPriceCount = 0
    for (const [i, r] of realRows.value.entries()) {
      const code = normHoldingCode(String(r.code || '').trim())
      const quantity = Number(r.quantity)
      const avgCost = Number(r.avgCost)
      const price = Number(r.price)
      if (!code && !quantity && !avgCost && !price) continue
      if (!code) throw new Error(`第 ${i + 1} 行缺少代码`)
      if (!Number.isFinite(quantity) || quantity <= 0) throw new Error(`第 ${i + 1} 行数量必须大于 0`)
      if (!Number.isInteger(quantity)) throw new Error(`第 ${i + 1} 行数量必须是整数（不允许小数股数）：${quantity}`)
      if (!Number.isFinite(avgCost) || avgCost <= 0) throw new Error(`第 ${i + 1} 行成本必须大于 0`)
      if (!Number.isFinite(price) || price < 0) throw new Error(`第 ${i + 1} 行现价无效`)
      if (price === 0) missingPriceCount += 1
      holdings.push({ code, name: String(r.name || ''), quantity, avgCost, price: price > 0 ? price : avgCost })
    }
    const cashRaw = realCash.value
    const cash = cashRaw == null || String(cashRaw).trim() === '' ? null : Number(cashRaw)
    if (cash != null && (!Number.isFinite(cash) || cash < 0)) throw new Error('可用现金格式无效')
    const initRaw = realInitialCapital.value
    const initialCapital = initRaw == null || String(initRaw).trim() === '' ? undefined : Number(initRaw)
    if (initialCapital !== undefined && (!Number.isFinite(initialCapital) || initialCapital <= 0)) {
      throw new Error('参考初始本金必须大于 0')
    }
    const prevCount = (account.value?.positions || []).length
    const isClearAll = holdings.length === 0
    const missingHint = missingPriceCount ? `（注意：${missingPriceCount} 只标的现价留空，暂按成本价估值）` : ''
    const yes = await confirmDialog({
      title: isClearAll ? '清空持仓并仅保留现金？' : '替换真实持仓快照？',
      message: isClearAll
        ? `将清空当前 ${prevCount} 只持仓，仅保留可用现金 ${cash != null ? cash.toFixed(2) : '不变'} 元。历史快照将保留。`
        : `持仓数量将由 ${prevCount} 只变更为 ${holdings.length} 只${missingHint}。该账户只读、不参与自动交易，仅用于与Kairoden对比。`,
      confirmText: isClearAll ? '确认空仓保存' : '确认替换',
      danger: isClearAll
    })
    if (!yes) return
    savingReal.value = true
    await put(`/accounts/${accountId.value}/real-positions`, { holdings, cash, initialCapital })
    realParsedSnapshotText.value = realImportText.value
    toast(
      isClearAll
        ? '个人记录盘已更新为空仓（仅保留现金）'
        : `个人持仓记录已更新（只读，仅用于与Kairoden对比）${missingHint}`,
      missingPriceCount ? 'warn' : 'success'
    )
    realOpen.value = false
    await load()
    await refreshOverview()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    savingReal.value = false
  }
}

async function backfillCurve(): Promise<void> {
  if (backfillBusy.value || !accountId.value) return
  backfillBusy.value = true
  try {
    const r = await post<{ snapshotsCount: number }>(`/accounts/${accountId.value}/backfill-snapshots`)
    toast(`净值曲线已刷新：${r?.snapshotsCount ?? 0} 个快照`, 'success')
    await load()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    backfillBusy.value = false
  }
}

function goTrades(): void {
  void router.push(`/trades?account=${accountId.value}`)
}

function addRealRow(): void {
  realRows.value.push({ code: '', name: '', quantity: 100, avgCost: 0, price: 0 })
}

async function createRealAccountQuick(): Promise<void> {
  try {
    const created = await post<any>('/accounts', { type: 'real_record', name: '个人记录盘', capital: 0 })
    toast('已创建个人记录盘，现在可以录入持仓与成交', 'success')
    accountId.value = Number(created?.id || 0)
    await refreshOverview()
    await load()
    openRealEditor()
  } catch (e) {
    toast((e as Error).message || '创建个人记录盘失败', 'error')
  }
}

function removeRealRow(i: number): void {
  realRows.value.splice(i, 1)
}

watch(accountId, (v) => {
  if (!v) return
  localStorage.setItem('kairoden.account.positions', String(v))
  void saveUi({ positionsAccountId: v })
})

watch(
  () => route.query.account,
  (v) => {
    if (!initialized) return
    const id = Number(v || 0)
    if (!id || id === accountId.value || !accounts.value.some((a) => a.id === id)) return
    accountId.value = id
    void load()
  }
)

onMounted(() => {
  const saved = (state.settings?.ui as Record<string, unknown> | undefined)?.positionColsV2
  if (Array.isArray(saved) && saved.length) {
    const valid = saved.map(String).filter((k) => COLS.some((c) => c.key === k))
    if (valid.length) visible.value = valid
  }
  void load()
})
</script>

<template>
  <div class="ws-frame pos-ws">
    <WorkspaceSubnav title="资产组合" :tabs="portfolioTabs(route, { positions: positions.length })">
      <template #actions>
        <select v-model.number="accountId" class="select account-select" :disabled="!accounts.length" @change="onAccountChange">
          <option v-for="a in accounts" :key="a.id" :value="a.id">
            {{ a.name }}{{ a.type === 'real_record' ? '（个人记录）' : '' }}
          </option>
        </select>
        <button type="button" class="btn btn-sm" @click="colsOpen = true"><Columns3 :size="13" /> 列设置</button>
        <button v-if="!accounts.some((a) => a.type === 'real_record')" type="button" class="btn btn-sm btn-primary" @click="createRealAccountQuick">
          <Plus :size="13" /> 新建个人记录盘
        </button>
        <button v-if="!isReal && accountId" type="button" class="btn btn-sm" :disabled="recomputing" @click="recompute">
          <RefreshCw :size="13" :class="{ spin: recomputing }" /> {{ recomputing ? '重算中…' : '重算' }}
        </button>
        <template v-if="isReal">
          <button type="button" class="btn btn-sm" :disabled="backfillBusy" @click="backfillCurve">
            <RefreshCw :size="13" :class="{ spin: backfillBusy }" />
            {{ backfillBusy ? '刷新中…' : '刷新净值曲线' }}
          </button>
          <button type="button" class="btn btn-sm btn-primary" @click="openRealEditor"><Settings2 :size="13" /> 记录持仓</button>
        </template>
      </template>
    </WorkspaceSubnav>

    <div v-if="accountsError" class="notice danger">
      账户列表加载失败：{{ accountsError }}
      <button type="button" class="btn btn-xs" style="margin-left: 8px" @click="load">重试</button>
    </div>

    <div v-else-if="loading && !account" class="loading"><span class="spinner"></span> 加载持仓…</div>

    <template v-else-if="account">
      <div v-if="positionsError" class="notice danger">
        持仓数据刷新失败：{{ positionsError }}
        <button type="button" class="btn btn-xs" style="margin-left: 8px" @click="load">重试</button>
      </div>

      <div class="ws-kpi-strip">
        <div class="ws-kpi">
          <div class="k-label"><Wallet :size="12" /> 总资产</div>
          <div class="k-value num"><span class="currency-prefix">¥</span>{{ fmtMoney(account.totalAssets) }}</div>
          <div class="k-sub ellipsis">{{ account.name }}</div>
        </div>
        <div class="ws-kpi">
          <div class="k-label">可用现金</div>
          <div class="k-value num"><span class="currency-prefix">¥</span>{{ fmtMoney(account.cash) }}</div>
          <div class="k-sub">现金占比 {{ fmtPct(cashPct, 1, false) }}</div>
        </div>
        <div class="ws-kpi">
          <div class="k-label">持仓市值</div>
          <div class="k-value num"><span class="currency-prefix">¥</span>{{ fmtMoney(account.marketValue) }}</div>
          <div class="k-sub">
            {{ positions.length }} 只 ·
            <MetricLabel label="股票仓位" tip="持仓市值占账户总资产的比例。" />
            <span class="num">{{ fmtPct(exposurePct, 1, false) }}</span>
          </div>
        </div>
        <div class="ws-kpi">
          <div class="k-label">
            <MetricLabel label="当日盈亏" tip="账户今日账面总盈亏金额与涨跌幅。" />
          </div>
          <div class="k-value num" :class="pnlClass(account.todayPnl)">
            <span class="currency-prefix">¥</span>{{ fmtSigned(account.todayPnl) }}
          </div>
          <div class="k-sub"><span class="num" :class="pnlClass(account.todayPnlPct)">{{ fmtPct(account.todayPnlPct) }}</span></div>
        </div>
        <div class="ws-kpi">
          <div class="k-label">累计盈亏</div>
          <div class="k-value num" :class="pnlClass(account.totalPnl)">
            <span class="currency-prefix">¥</span>{{ fmtSigned(account.totalPnl) }}
          </div>
          <div class="k-sub">
            <span class="num" :class="pnlClass(account.totalPnlPct)">{{ fmtPct(account.totalPnlPct) }}</span>
            <span class="faint">·</span>
            <MetricLabel label="累计已实现" tip="历史全部卖出成交已落袋的累计盈亏。" />
            <span class="num" :class="pnlClass(account.realizedPnl)">{{ fmtSigned(account.realizedPnl) }}</span>
          </div>
        </div>
      </div>

      <div class="split-shell pos-split">
        <div class="ws-pane split-main">
          <div class="ws-pane-head">
            <div class="seg">
              <button type="button" :class="{ on: effectiveLeftTab === 'holdings' }" @click="leftTab = 'holdings'">
                当前持仓 · {{ positions.length }}
              </button>
              <button
                v-if="hasBothAccounts"
                type="button"
                :class="{ on: effectiveLeftTab === 'duel' }"
                @click="leftTab = 'duel'"
              >
                策略对比
              </button>
            </div>
            <span class="spacer"></span>
            <span class="alloc-pill" :title="`股票仓位 ${fmtPct(exposurePct, 1, false)} · 现金 ${fmtPct(cashPct, 1, false)}`">
              <span class="tiny nowrap">仓位 <b class="num">{{ fmtPct(exposurePct, 1, false) }}</b></span>
              <span class="alloc-track"><i :style="{ width: `${Math.max(0, Math.min(100, exposurePct))}%` }"></i></span>
              <span class="tiny faint nowrap">现金 {{ fmtPct(cashPct, 1, false) }}</span>
            </span>
            <span v-if="isReal" class="badge warn">只读</span>
          </div>

          <div class="ws-pane-scroll pos-scroll">
            <template v-if="effectiveLeftTab === 'holdings'">
              <table v-if="positions.length" class="tbl pos-tbl">
                <thead>
                  <tr>
                    <th
                      v-for="c in visibleCols"
                      :key="c.key"
                      :class="[c.numeric ? 'right' : '', 'sortable']"
                      @click="sortBy(c.key)"
                    >
                      <span class="th-inner" :class="{ right: c.numeric }">
                        <MetricLabel :label="c.label" :tip="c.tip" />
                        <ChevronUp v-if="sortKey === c.key && sortDir === 'asc'" :size="12" class="sort-icon active" />
                        <ChevronDown v-else-if="sortKey === c.key && sortDir === 'desc'" :size="12" class="sort-icon active" />
                        <ArrowUpDown v-else :size="11" class="sort-icon" />
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="p in positions"
                    :key="p.code"
                    class="clickable"
                    :class="{ selected: selectedCode === String(p.code) }"
                    tabindex="0"
                    @click="selectHoldingRow(p.code)"
                    @keydown.enter.self="selectHoldingRow(p.code)"
                    @keydown.space.self.prevent="selectHoldingRow(p.code)"
                  >
                    <template v-for="c in visibleCols" :key="c.key">
                      <td v-if="c.key === 'name'">
                        <button type="button" class="stock-link-btn" @click.stop="openChart(p.code)">
                          <span class="stock-name">{{ p.name || p.code }}</span>
                          <span class="stock-code">{{ p.code }}</span>
                        </button>
                      </td>
                      <td v-else-if="c.key === 'quantity'" class="right num">{{ fmtQty(p.quantity) }}</td>
                      <td v-else-if="c.key === 'available_qty'" class="right num">{{ fmtQty(p.available_qty) }}</td>
                      <td v-else-if="c.key === 'avg_cost'" class="right num">{{ fmtCost(p.avg_cost, p.code) }}</td>
                      <td v-else-if="c.key === 'price'" class="right num">{{ fmtPrice(p.price, p.code) }}</td>
                      <td v-else-if="c.key === 'changePct'" class="right num" :class="pnlClass(p.today_pnl_pct)">{{ fmtPct(p.today_pnl_pct) }}</td>
                      <td v-else-if="c.key === 'today_pnl'" class="right num" :class="pnlClass(p.today_pnl)">{{ fmtSigned(p.today_pnl) }}</td>
                      <td v-else-if="c.key === 'market_value'" class="right num">{{ fmtMoney(p.market_value) }}</td>
                      <td v-else-if="c.key === 'weight'" class="right num">{{ fmtPct(naturalWeightOf(p), 1, false) }}</td>
                      <td v-else-if="c.key === 'unrealized_pnl'" class="right num" :class="pnlClass(p.unrealized_pnl)">{{ fmtSigned(p.unrealized_pnl) }}</td>
                      <td v-else-if="c.key === 'unrealized_pnl_pct'" class="right num" :class="pnlClass(p.unrealized_pnl_pct)">{{ fmtPct(p.unrealized_pnl_pct) }}</td>
                      <td v-else-if="c.key === 'cumulative'" class="right num" :class="pnlClass(realizedByCode[p.code] || 0)">
                        {{ fmtSigned(realizedByCode[p.code] || 0) }}
                      </td>
                    </template>
                  </tr>
                </tbody>
                <tfoot>
                  <tr class="total-row">
                    <td :colspan="visibleCols.filter((x) => x.key === 'name').length">合计</td>
                    <td
                      v-for="c in visibleCols.filter((x) => x.key !== 'name')"
                      :key="c.key"
                      class="right num"
                      :class="footerCellClass(c.key)"
                    >
                      <template v-if="c.key === 'market_value'">{{ fmtMoney(totalMv) }}</template>
                      <template v-else-if="c.key === 'today_pnl'">{{ fmtSigned(totalTodayPnl) }}</template>
                      <template v-else-if="c.key === 'changePct'">{{ fmtPct(account.todayPnlPct) }}</template>
                      <template v-else-if="c.key === 'weight'">{{ fmtPct(exposurePct, 1, false) }}</template>
                      <template v-else-if="c.key === 'unrealized_pnl'">{{ fmtSigned(totalUnrealizedPnl) }}</template>
                      <template v-else-if="c.key === 'unrealized_pnl_pct'">{{ fmtPct(totalUnrealizedPct) }}</template>
                    </td>
                  </tr>
                </tfoot>
              </table>
              <EmptyState
                v-else
                :icon="Briefcase"
                title="当前无持仓"
                :description="isReal ? '个人记录账户可在右上角点击「记录持仓」录入或导入持仓快照。' : 'Kairoden模拟盘当前空仓，等待后续研究机会。'"
              />
            </template>

            <div v-else class="duel-wrap">
              <div v-if="duelError" class="sub-error-bar">
                <AlertTriangle :size="13" />
                <span>策略对比数据加载失败</span>
                <button type="button" class="btn btn-xs" @click="load">重试</button>
              </div>
              <template v-else>
                <div class="duel-headline">
                  <Target :size="14" class="accent" />
                  <b>Kairoden vs 实盘持仓交叉</b>
                  <span class="badge accent">同口径</span>
                  <span class="spacer"></span>
                  <span class="tiny faint">共同 {{ duelOverlap.length }} · Kairoden独有 {{ duelAiOnly.length }} · 实盘独有 {{ duelUserOnly.length }}</span>
                  <button type="button" class="btn btn-sm btn-primary" @click="router.push('/performance?view=compare')">
                    完整能力对比 <ChevronRight :size="13" />
                  </button>
                </div>
                <div class="duel-section-title">共同持仓 <span class="badge">{{ duelOverlap.length }}</span></div>
                <div class="table-wrap">
                  <table v-if="duelOverlap.length" class="tbl duel-tbl">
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
                        v-for="h in duelOverlap"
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
                        <td class="right num">{{ fmtPct(h.aiWeight, 1, false) }}</td>
                        <td class="right num">{{ fmtPct(h.userWeight, 1, false) }}</td>
                        <td class="right num" :class="pnlClass(h.aiPnlPct)">{{ fmtPct(h.aiPnlPct) }}</td>
                        <td class="right num" :class="pnlClass(h.userPnlPct)">{{ fmtPct(h.userPnlPct) }}</td>
                      </tr>
                    </tbody>
                  </table>
                  <EmptyState v-else :icon="Target" title="暂无共同持仓" description="Kairoden模拟盘与实盘当前没有重叠持仓。" compact />
                </div>
                <div class="duel-only-grid">
                  <div class="duel-section">
                    <div class="duel-section-title">Kairoden独有 <span class="badge accent">{{ duelAiOnly.length }}</span></div>
                    <button
                      v-for="h in duelAiOnly"
                      :key="h.code"
                      type="button"
                      class="duel-chip"
                      :title="`打开 ${h.name || h.code} 个股研判`"
                      @click="openChart(h.code)"
                    >
                      <span class="stock-name">{{ h.name || h.code }}</span>
                      <span class="stock-code">{{ h.code }}</span>
                      <span class="spacer"></span>
                      <span class="tiny num">{{ fmtPct(h.weight, 1, false) }}</span>
                      <span class="tiny num" :class="pnlClass(h.pnlPct)">{{ fmtPct(h.pnlPct) }}</span>
                    </button>
                    <div v-if="!duelAiOnly.length" class="tiny faint">暂无</div>
                  </div>
                  <div class="duel-section">
                    <div class="duel-section-title">实盘独有 <span class="badge info">{{ duelUserOnly.length }}</span></div>
                    <button
                      v-for="h in duelUserOnly"
                      :key="h.code"
                      type="button"
                      class="duel-chip"
                      :title="`打开 ${h.name || h.code} 个股研判`"
                      @click="openChart(h.code)"
                    >
                      <span class="stock-name">{{ h.name || h.code }}</span>
                      <span class="stock-code">{{ h.code }}</span>
                      <span class="spacer"></span>
                      <span class="tiny num">{{ fmtPct(h.weight, 1, false) }}</span>
                      <span class="tiny num" :class="pnlClass(h.pnlPct)">{{ fmtPct(h.pnlPct) }}</span>
                    </button>
                    <div v-if="!duelUserOnly.length" class="tiny faint">暂无</div>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </div>

        <SplitHandle
          v-if="!inspector.collapsed.value"
          :dragging="inspector.dragging.value"
          :collapsed="inspector.collapsed.value"
          side="right"
          @dragstart="inspector.startDrag"
          @reset="inspector.reset"
          @keydown="inspector.onKeydown"
        />

        <div
          class="ws-pane split-pane"
          :class="{
            animating: !inspector.dragging.value,
            'is-collapsed': inspector.collapsed.value
          }"
          :style="{ width: inspector.styleWidth.value }"
          :aria-hidden="inspector.collapsed.value || undefined"
        >
          <div class="ws-pane-head insp-head">
            <div class="insp-head-row">
              <template v-if="inspectorTab === 'selected' && selectedPosition">
                <b class="stock-name ellipsis">{{ selectedPosition.name || selectedPosition.code }}</b>
                <span class="stock-code nowrap">{{ selectedPosition.code }}</span>
              </template>
              <template v-else>
                <Target :size="13" class="accent" />
                <b class="stock-name ellipsis">组合思路与标的详情</b>
              </template>
              <span class="spacer"></span>
              <button
                type="button"
                class="icon-btn pane-collapse-btn"
                title="折叠右侧面板"
                aria-label="折叠右侧面板"
                @click="inspector.collapse()"
              >
                <PanelRightClose :size="13" />
              </button>
            </div>
            <div class="seg insp-seg">
              <button type="button" :class="{ on: inspectorTab === 'plan' }" @click="inspectorTab = 'plan'">Kairoden仓位规划</button>
              <button type="button" :class="{ on: inspectorTab === 'selected' }" @click="inspectorTab = 'selected'">选中标的</button>
            </div>
          </div>

          <div class="ws-pane-scroll inspector">
            <template v-if="inspectorTab === 'plan'">
              <div class="insp-block first-block">
                <div class="insp-title">当前组合自然结构</div>
                <div class="exposure-bar" :title="`股票仓位 ${fmtPct(exposurePct, 1, false)} · 现金 ${fmtPct(cashPct, 1, false)}`">
                  <span class="exposure-eq" :style="{ width: `${Math.max(0, Math.min(100, exposurePct))}%` }"></span>
                  <span class="exposure-cash" :style="{ width: `${Math.max(0, Math.min(100, cashPct))}%` }"></span>
                </div>
                <div class="exposure-legend">
                  <span><i class="dot eq"></i>股票仓位 <b class="num">{{ fmtPct(exposurePct, 1, false) }}</b></span>
                  <span><i class="dot cash"></i>现金储备 <b class="num">{{ fmtPct(cashPct, 1, false) }}</b></span>
                </div>
                <div class="exposure-sub tiny faint">
                  可用现金 ¥{{ fmtMoney(account.cash) }} · 持仓市值 ¥{{ fmtMoney(account.marketValue) }}
                </div>
              </div>

              <div class="insp-block">
                <div class="insp-title">标的持仓权重 <span class="badge">{{ naturalWeights.length }}</span></div>
                <button
                  v-for="w in naturalWeights"
                  :key="w.code"
                  type="button"
                  class="weight-row"
                  @click="selectHoldingRow(w.code)"
                >
                  <RatingBadge :rating="w.rating" compact />
                  <span class="stock-cell grow">
                    <span class="stock-name">{{ w.name }}</span>
                    <span class="stock-code">{{ w.code }}</span>
                  </span>
                  <span class="weight-track"><i :style="{ width: `${Math.max(0, Math.min(100, w.weight))}%` }"></i></span>
                  <span class="tiny num nowrap">{{ w.weight.toFixed(1) }}%</span>
                </button>
                <div v-if="!naturalWeights.length" class="tiny faint" style="padding: 10px 0">当前无持仓。</div>
              </div>

              <div class="insp-block plan-notes">
                <div class="insp-title">
                  Kairoden仓位思路
                  <span v-if="plan?.updatedBy" class="badge">{{ plan.updatedBy === 'agent' ? 'Kairoden维护' : '手动更新' }}</span>
                </div>
                <div v-if="planError && !plan" class="sub-error-bar">
                  <AlertTriangle :size="12" />
                  <span>仓位规划加载失败</span>
                  <button type="button" class="btn btn-xs" @click="load">重试</button>
                </div>
                <template v-else-if="plan">
                  <div class="plan-item">
                    <span class="plan-label">整体仓位态度</span>
                    <p>{{ plan.stance || '—' }}</p>
                  </div>
                  <div class="plan-item">
                    <span class="plan-label">现金预留思路</span>
                    <p>{{ plan.cashGuidance || '—' }}</p>
                  </div>
                  <div class="plan-item">
                    <span class="plan-label">关注方向与换仓备选</span>
                    <p>{{ plan.sectorFocus || '—' }}</p>
                  </div>
                  <div class="plan-item">
                    <span class="plan-label">仓位管理原则</span>
                    <p>{{ plan.sizingPhilosophy || DEFAULT_SIZING }}</p>
                  </div>
                  <div class="plan-item">
                    <span class="plan-label">近期仓位手记</span>
                    <p>{{ plan.notes || '—' }}</p>
                  </div>
                  <div v-if="plan.updatedAt" class="tiny faint plan-updated">
                    更新于 {{ fmtDateTime(plan.updatedAt) }}
                  </div>
                </template>
                <div v-else class="tiny faint plan-empty">Kairoden尚未生成仓位规划，会在自主复盘与对话中自动沉淀。</div>
                <p class="tiny faint plan-hint">
                  Kairoden会在自主复盘与深度思辨中自动维护这份仓位思路，你也可以随时探讨调整方向。
                </p>
                <button type="button" class="btn btn-sm btn-primary plan-discuss" @click="goAgentPlan">
                  <MessageSquare :size="12" /> 和Kairoden讨论仓位思路
                </button>
              </div>
            </template>

            <template v-else>
              <div v-if="cognitiveLoading && !selectedEntry" class="tiny faint inspector-loading">
                <span class="spinner mini-spinner"></span> 读取认知台账…
              </div>
              <template v-else-if="selectedPosition">
                <div class="snap-grid">
                  <div>
                    <span class="tiny faint"><MetricLabel label="持仓成本" tip="含交易费用后的加权平均持仓成本价" /></span>
                    <b class="num">{{ fmtCost(selectedPosition.avg_cost, selectedPosition.code) }}</b>
                  </div>
                  <div>
                    <span class="tiny faint">现价</span>
                    <b class="num">{{ fmtPrice(selectedPosition.price, selectedPosition.code) }}</b>
                  </div>
                  <div>
                    <span class="tiny faint"><MetricLabel label="持仓权重" tip="持仓市值占账户总资产比例" /></span>
                    <b class="num">{{ fmtPct(selectedNaturalWeight, 1, false) }}</b>
                  </div>
                  <div>
                    <span class="tiny faint"><MetricLabel label="数量 / 可卖" tip="当前持有股数与可卖股数（T+1）" /></span>
                    <b class="num">{{ fmtQty(selectedPosition.quantity) }} / {{ fmtQty(selectedPosition.available_qty) }}</b>
                  </div>
                  <div>
                    <span class="tiny faint"><MetricLabel label="当日盈亏" tip="持仓今日账面盈亏金额" /></span>
                    <b class="num" :class="pnlClass(selectedPosition.today_pnl)">{{ fmtSigned(selectedPosition.today_pnl) }}</b>
                  </div>
                  <div>
                    <span class="tiny faint"><MetricLabel label="累计已实现" tip="该标的历史卖出累计已实现盈亏" /></span>
                    <b class="num" :class="pnlClass(realizedByCode[selectedPosition.code] || 0)">
                      {{ fmtSigned(realizedByCode[selectedPosition.code] || 0) }}
                    </b>
                  </div>
                  <div>
                    <span class="tiny faint"><MetricLabel label="浮动盈亏" tip="按最新价估算的未实现浮动盈亏" /></span>
                    <b class="num" :class="pnlClass(selectedPosition.unrealized_pnl)">{{ fmtSigned(selectedPosition.unrealized_pnl) }}</b>
                  </div>
                  <div>
                    <span class="tiny faint"><MetricLabel label="浮动盈亏率" tip="相对持仓成本的浮动盈亏比例" /></span>
                    <b class="num" :class="pnlClass(selectedPosition.unrealized_pnl_pct)">{{ fmtPct(selectedPosition.unrealized_pnl_pct) }}</b>
                  </div>
                </div>

                <div class="insp-block">
                  <div class="insp-title">
                    认知评级
                    <RatingBadge :rating="selectedThesis?.rating || ''" compact />
                  </div>
                  <div v-if="cognitiveError" class="sub-error-bar">
                    <AlertTriangle :size="12" />
                    <span>认知台账读取失败</span>
                    <button type="button" class="btn btn-xs" @click="load">重试</button>
                  </div>
                  <template v-else-if="selectedThesis">
                    <div class="thesis-core">{{ selectedThesis.moat_alpha || '暂无核心观点' }}</div>
                    <div class="thesis-falsifier">
                      <span class="tiny faint">关注 / 证伪条件</span>
                      <p>{{ selectedThesis.falsifiers || selectedThesis.key_catalysts || '未登记' }}</p>
                    </div>
                  </template>
                  <div v-else class="tiny faint">该持仓尚未纳入 L2 认知台账。</div>
                </div>

                <div class="insp-block">
                  <div class="insp-title">最新 A 级信号</div>
                  <div v-if="cognitiveError" class="tiny faint">认知台账读取失败，暂无法显示信号。</div>
                  <button
                    v-else-if="selectedSignal"
                    type="button"
                    class="cog-signal full"
                    :title="selectedSignal.title"
                    @click="router.push(`/intel?id=${selectedSignal.id}`)"
                  >
                    <SignalGradeBadge grade="A" />
                    <span class="ellipsis grow">{{ selectedSignal.title }}</span>
                    <span class="tiny faint nowrap">{{ fmtDate(selectedSignal.published_at) }}</span>
                  </button>
                  <div v-else class="tiny faint">暂无 A 级信号</div>
                </div>

                <div class="insp-actions">
                  <button type="button" class="btn btn-sm btn-primary" @click="openChart(selectedPosition.code)">
                    <CandlestickChart :size="12" /> 打开 K 线与深研
                  </button>
                  <button type="button" class="btn btn-sm btn-ghost" @click="goAgentStock(selectedPosition.code)">
                    <MessageSquare :size="12" /> 跟Kairoden聊这只票
                  </button>
                </div>
              </template>
              <EmptyState v-else :icon="Briefcase" title="未选中持仓标的" description="点击左侧表格任意一行查看详情与评级。" compact />
            </template>
          </div>
        </div>

        <PaneRestoreRail
          v-if="inspector.collapsed.value"
          side="right"
          label="组合思路与详情"
          class="restore-rail-right"
          @restore="inspector.expand()"
        />
      </div>
    </template>

    <div v-else class="ws-pane empty-accounts-pane">
      <EmptyState
        :icon="Wallet"
        title="暂无可用账户"
        description="请到「用户管理」或联系管理员检查账户状态。"
      >
        <button type="button" class="btn btn-sm" @click="load"><RefreshCw :size="13" /> 重新加载</button>
      </EmptyState>
    </div>

    <Modal :open="colsOpen" title="列设置" @close="colsOpen = false">
      <div class="col" style="gap: 8px">
        <label v-for="c in COLS" :key="c.key" class="check">
          <input type="checkbox" :checked="visible.includes(c.key)" :disabled="c.always" @change="toggleCol(c.key)" />
          {{ c.label }} <span v-if="c.always" class="faint tiny">（固定）</span>
        </label>
      </div>
      <template #footer>
        <button type="button" class="btn btn-primary" @click="colsOpen = false">完成</button>
      </template>
    </Modal>

    <Modal :open="realOpen" title="记录我的真实持仓（只读）" wide @close="realOpen = false">
      <div class="notice mb12">
        个人真实记录：只读、不自动下单。这里维护的是你的持仓快照，用于个人复盘，并与Kairoden的自主交易能力在同一口径下对比。
      </div>
      <div class="real-quick-actions mb12">
        <button type="button" class="btn btn-sm" @click="goTrades"><ArrowUpRight :size="13" /> 完整交易流水导入</button>
        <button type="button" class="btn btn-sm" :disabled="backfillBusy" @click="backfillCurve">
          <RefreshCw :size="13" :class="{ spin: backfillBusy }" /> 刷新净值曲线
        </button>
        <span class="spacer"></span>
        <span class="tiny faint">CSV 列：code,name,quantity,avgCost,price</span>
      </div>
      <div class="real-cash-grid mb12">
        <label class="field">
          <span class="field-label">可用现金（可选，元）</span>
          <input v-model.number="realCash" class="input num" type="number" step="0.01" placeholder="留空则由持仓成本估算" />
        </label>
        <label class="field">
          <span class="field-label">参考初始本金（可选，元）</span>
          <input v-model.number="realInitialCapital" class="input num" type="number" step="1000" placeholder="用于计算个人累计收益率" />
        </label>
      </div>
      <div class="real-import mb12">
        <div class="row wrap">
          <label class="btn btn-sm file-btn">
            <FileUp :size="13" /> 选择 CSV / JSON 文件
            <input type="file" accept=".csv,.txt,.json" hidden @change="onRealFile" />
          </label>
          <span v-if="realFileBusy" class="tiny faint"><span class="spinner mini-spinner" style="display: inline-block"></span> 读取中…</span>
          <span class="spacer"></span>
          <span class="tiny faint">也支持直接粘贴后解析，UTF-8 / GB18030 / GBK 自动识别</span>
        </div>
        <textarea
          v-model="realImportText"
          class="textarea mt8"
          rows="4"
          placeholder="code,name,quantity,avgCost,price&#10;sh600000,浦发银行,1000,9.80,10.12&#10;或 JSON：[{&quot;code&quot;:&quot;sh600000&quot;,&quot;name&quot;:&quot;浦发银行&quot;,&quot;quantity&quot;:1000,&quot;avgCost&quot;:9.8,&quot;price&quot;:10.12}]"
        ></textarea>
        <div class="row mt8">
          <button type="button" class="btn btn-sm" @click="importFromText">解析持仓</button>
          <button type="button" class="btn btn-sm btn-ghost" @click="realImportText = ''; realRows = []">清空</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="tbl">
          <thead>
            <tr>
              <th>代码</th>
              <th>名称</th>
              <th class="right">数量（股）</th>
              <th class="right">持仓成本</th>
              <th class="right">现价</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in realRows" :key="i">
              <td><input v-model="r.code" class="input" style="width: 110px" placeholder="sh600000" /></td>
              <td><input v-model="r.name" class="input" style="width: 110px" /></td>
              <td><input v-model.number="r.quantity" class="input num right" style="width: 96px" type="number" /></td>
              <td><input v-model.number="r.avgCost" class="input num right" style="width: 100px" type="number" step="0.01" /></td>
              <td><input v-model.number="r.price" class="input num right" style="width: 100px" type="number" step="0.01" /></td>
              <td class="right"><button type="button" class="icon-btn" aria-label="删除行" @click="removeRealRow(i)"><Trash2 :size="14" /></button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <button type="button" class="btn btn-sm mt8" @click="addRealRow"><Plus :size="13" /> 添加一行</button>
      <template #footer>
        <button type="button" class="btn" @click="realOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="realFileBusy || savingReal" @click="saveReal">
          {{ savingReal ? '保存中…' : '保存记录' }}
        </button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.pos-ws {
  overflow: hidden !important;
}
.account-select {
  width: 204px;
}
.pos-split {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  gap: 0;
  overflow: hidden;
}
.pos-split > .split-pane.is-collapsed {
  border-width: 0 !important;
}
.restore-rail-right {
  margin-left: 8px;
}
.insp-head {
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  padding: 9px 12px;
}
.insp-head-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.insp-seg {
  align-self: flex-start;
  max-width: 100%;
  flex-wrap: wrap;
}
.pane-collapse-btn {
  width: 24px;
  height: 24px;
  flex: none;
  color: var(--faint);
}
.pane-collapse-btn:hover {
  color: var(--text);
}
.empty-accounts-pane {
  flex: 1;
  justify-content: center;
}
.k-label {
  font-size: 11px;
  color: var(--muted);
  display: flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}
.k-value {
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.25;
  white-space: nowrap;
}
.k-sub {
  font-size: 11px;
  color: var(--faint);
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.alloc-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 25px;
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: rgba(255, 255, 255, 0.02);
}
.alloc-track {
  width: 74px;
  height: 5px;
  border-radius: var(--r-xs);
  background: var(--panel-3);
  overflow: hidden;
  display: inline-block;
}
.alloc-track > i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
}
.pos-tbl th,
.pos-tbl td {
  padding: 6px 6px;
  font-size: 11px;
  white-space: nowrap;
}
.th-inner {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.th-inner.right {
  justify-content: flex-end;
}
.sort-icon {
  color: var(--faint);
  opacity: 0.55;
}
.sort-icon.active {
  color: var(--accent);
  opacity: 1;
}
.stock-link-btn {
  display: flex;
  flex-direction: column;
  gap: 1px;
  align-items: flex-start;
  padding: 0;
  margin: 0;
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
}
.stock-link-btn:hover .stock-name {
  color: var(--accent-2);
}
.pos-scroll {
  overflow: auto;
}
.pos-tbl tbody tr.selected td:first-child {
  box-shadow: inset 2px 0 0 var(--accent);
}
.total-row td {
  border-top: 1px solid var(--line-strong);
  background: var(--bg-soft);
  font-weight: 600;
  color: var(--text-2);
}
.sub-error-bar {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--status-warn) 32%, transparent);
  border-radius: var(--r-sm);
  background: var(--status-warn-soft);
  color: var(--status-warn-text);
  font-size: 11.5px;
}
.duel-wrap {
  padding: 10px 12px 14px;
}
.duel-headline {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.duel-section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 10px 0 6px;
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--muted);
}
.duel-tbl th,
.duel-tbl td {
  padding-top: 6px;
  padding-bottom: 6px;
}
.duel-only-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-top: 14px;
}
.duel-section {
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  padding: 8px 12px;
  background: rgba(255, 255, 255, 0.012);
  min-width: 0;
}
.duel-section .duel-section-title {
  margin-top: 0;
}
.duel-chip {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 7px 2px;
  border: none;
  border-bottom: 1px solid var(--line-subtle);
  background: transparent;
  color: var(--text-2);
  text-align: left;
  cursor: pointer;
  font-size: 11.5px;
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
.inspector {
  padding: 12px;
}
.inspector-loading {
  display: flex;
  align-items: center;
  gap: 7px;
}
.mini-spinner {
  width: 11px;
  height: 11px;
  border-width: 1.5px;
}
.insp-block {
  border-top: 1px solid var(--line);
  padding-top: 11px;
  margin-top: 11px;
}
.insp-block.first-block {
  border-top: none;
  padding-top: 0;
  margin-top: 0;
}
.insp-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-2);
  margin-bottom: 8px;
}
.exposure-bar {
  display: flex;
  height: 10px;
  border-radius: var(--r-xs);
  overflow: hidden;
  background: var(--panel-3);
  border: 1px solid var(--line);
}
.exposure-eq {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transition: width 0.3s ease;
}
.exposure-cash {
  display: block;
  height: 100%;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--status-info) 50%, transparent),
    color-mix(in srgb, var(--status-info) 85%, transparent)
  );
  transition: width 0.3s ease;
}
.exposure-legend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 7px;
  font-size: 11px;
  color: var(--muted);
}
.exposure-legend b {
  color: var(--text);
  font-weight: 600;
  margin-left: 2px;
}
.exposure-legend .dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: var(--r-pill);
  margin-right: 4px;
  vertical-align: middle;
}
.exposure-legend .dot.eq {
  background: var(--accent-2);
}
.exposure-legend .dot.cash {
  background: var(--status-info);
}
.exposure-sub {
  margin-top: 5px;
  line-height: 1.5;
}
.weight-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 4px;
  border: none;
  border-bottom: 1px solid var(--line-subtle);
  background: transparent;
  color: var(--text-2);
  text-align: left;
  cursor: pointer;
  font-size: 12px;
}
.weight-row:last-child {
  border-bottom: none;
}
.weight-row:hover {
  background: rgba(255, 255, 255, 0.025);
}
.weight-row:hover .stock-name {
  color: var(--accent-2);
}
.weight-track {
  width: 48px;
  height: 5px;
  border-radius: var(--r-xs);
  background: var(--panel-3);
  overflow: hidden;
  display: inline-block;
  flex: none;
}
.weight-track > i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
}
.plan-item {
  margin-top: 8px;
}
.plan-label {
  font-size: 11px;
  color: var(--faint);
}
.plan-item p {
  margin: 3px 0 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-2);
  white-space: pre-wrap;
}
.plan-updated {
  margin-top: 9px;
}
.plan-empty {
  margin-top: 6px;
}
.plan-hint {
  margin: 8px 0 0;
  line-height: 1.6;
}
.plan-discuss {
  margin-top: 9px;
  width: 100%;
  justify-content: center;
}
.snap-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  background: var(--line);
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  overflow: hidden;
}
.snap-grid > div {
  background: var(--panel-2);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.snap-grid b {
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.thesis-core {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-2);
}
.thesis-falsifier {
  margin-top: 8px;
  padding: 7px 9px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: rgba(255, 255, 255, 0.018);
}
.thesis-falsifier p {
  margin: 4px 0 0;
  font-size: 11.5px;
  color: var(--muted);
  line-height: 1.6;
}
.cog-signal {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 29px;
  padding: 4px 8px;
  border-radius: var(--r-sm);
  border: 1px solid var(--accent-line);
  background: var(--accent-soft);
  color: var(--text-2);
  font-size: 11px;
  cursor: pointer;
  text-align: left;
}
.cog-signal:hover {
  color: var(--accent-2);
  border-color: var(--accent);
}
.insp-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 12px;
}
.real-quick-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.real-cash-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.file-btn {
  position: relative;
  cursor: pointer;
}
@media (max-width: 1360px) {
  .pos-tbl th,
  .pos-tbl td {
    padding: 6px 5px;
  }
}
@media (max-width: 1040px) {
  .pos-split {
    flex-direction: column;
    gap: 12px;
  }
  .pos-split > .split-handle,
  .pos-split > .pane-restore-rail,
  .pane-collapse-btn {
    display: none !important;
  }
  .pos-split > .split-main,
  .pos-split > .split-pane {
    flex: 1 1 0 !important;
    width: 100% !important;
    min-width: 0 !important;
    opacity: 1 !important;
    border-width: 1px !important;
    border-color: var(--line) !important;
    pointer-events: auto !important;
  }
}
@media (max-width: 960px) {
  .duel-only-grid,
  .real-cash-grid {
    grid-template-columns: 1fr;
  }
}
</style>
