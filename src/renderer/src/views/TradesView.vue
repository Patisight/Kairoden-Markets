<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  Download,
  FileUp,
  PanelRightClose,
  Plus,
  RefreshCw,
  Trash2
} from 'lucide-vue-next'
import Modal from '../components/Modal.vue'
import StockSearchInput from '../components/StockSearchInput.vue'
import WorkspaceSubnav from '../components/WorkspaceSubnav.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import MetricLabel from '../components/ui/MetricLabel.vue'
import PaneRestoreRail from '../components/ui/PaneRestoreRail.vue'
import SplitHandle from '../components/ui/SplitHandle.vue'
import { useSplitPane } from '../composables/useSplitPane'
import { portfolioTabs } from '../components/workspaceTabs'
import { del, get, post } from '../api'
import { confirmDialog, refreshOverview, toast } from '../store'
import { decodeFileText } from '../utils/desktop'
import { bjToday, fmtCost, fmtDateTime, fmtMoney, fmtPct, fmtPrice, fmtQty, fmtSigned, num, pnlClass } from '../utils/format'

interface TradeForm {
  code: string
  name: string
  direction: 'buy' | 'sell'
  quantity: number
  price: number
  tradedAt: string
  commission: number
  stampTax: number
  transferFee: number
  reason: string
}

interface ImportPreviewRow {
  code: string
  name: string
  direction: 'buy' | 'sell'
  quantity: number
  price: number
  tradedAt: string
  commission: number
  stampTax: number
  transferFee: number
  reason: string
  isDuplicate?: boolean
}

interface ImportSkippedRow {
  line: number
  reason: string
  raw: string
}

interface ImportResult {
  inserted: number
  skippedDuplicates?: number
  skipped: unknown
  tradesCount: number
  snapshotsCreated: number
  warnings?: string[]
  account?: unknown
}

const RECON_TIP = '会计恒等式校验：初始本金 + 净出入金 + 累计卖出净收 − 累计买入净付 = 账户现金；账户现金 + 持仓市值 = 总资产。'

const router = useRouter()
const route = useRoute()
const accounts = ref<any[]>([])
const accountId = ref(0)
const tab = ref<'orders' | 'trades'>('trades')
const orders = ref<any[]>([])
const trades = ref<any[]>([])
const loading = ref(false)
const loadError = ref('')
const exporting = ref(false)
const detail = ref<any>(null)
const detailKind = ref<'trade' | 'order'>('trade')
const inspector = useSplitPane({
  storageKey: 'trades.inspector',
  defaultSize: 350,
  min: 270,
  max: 520,
  side: 'right'
})
const filterDirection = ref('')
const codeQuery = ref('')
const summary = ref<any>(null)
const addOpen = ref(false)
const addSaving = ref(false)
const importOpen = ref(false)
const importText = ref('')
const importMode = ref<'append' | 'replace'>('append')
const importInitialCapital = ref<number | null>(null)
const importPreview = ref<ImportPreviewRow[]>([])
const importSkipped = ref<ImportSkippedRow[]>([])
const importDuplicateCount = ref(0)
const importAllowDuplicates = ref(false)
const importPreviewHash = ref('')
const importPreviewSource = ref('')
const importPreviewMode = ref<'append' | 'replace'>('append')
const importPreviewAccountId = ref(0)
const importBusy = ref(false)
const importFileBusy = ref(false)
const importResult = ref<ImportResult | null>(null)
const addAnchorMode = ref<'incremental' | 'rebuild'>('incremental')

let initialized = false
let loadSeq = 0
let previewSeq = 0

const selectedAccount = computed(() => accounts.value.find((a) => a.id === accountId.value) || null)
const isReal = computed(() => selectedAccount.value?.type === 'real_record')
const hasManualSnapshotWithoutTrades = computed(
  () =>
    isReal.value &&
    trades.value.length === 0 &&
    (selectedAccount.value?.positions || []).length > 0
)

function nowLocal(): string {
  const d = new Date()
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

function emptyTrade(): TradeForm {
  return {
    code: '',
    name: '',
    direction: 'buy',
    quantity: 100,
    price: 0,
    tradedAt: nowLocal(),
    commission: 0,
    stampTax: 0,
    transferFee: 0,
    reason: ''
  }
}

const tradeForm = reactive<TradeForm>(emptyTrade())

function onPickTradeStock(item: { code: string; name: string }): void {
  tradeForm.code = item.code || ''
  if (item.name) tradeForm.name = item.name
}

async function onAccountChange(): Promise<void> {
  if (accountId.value) {
    await router.replace({ query: { ...route.query, account: String(accountId.value) } })
  }
  await load()
}

function setTab(next: 'trades' | 'orders'): void {
  if (tab.value === next) return
  tab.value = next
  const expectedKind = next === 'orders' ? 'order' : 'trade'
  if (detailKind.value !== expectedKind) {
    detail.value = null
    detailKind.value = expectedKind
  }
}

async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  loadError.value = ''
  try {
    const accountList = await get<any[]>('/accounts')
    if (seq !== loadSeq) return
    accounts.value = accountList

    if (!initialized) {
      const queryId = Number(route.query.account || 0)
      const saved = Number(localStorage.getItem('kairoden.account.trades') || 0)
      if (queryId && accounts.value.some((a) => a.id === queryId)) accountId.value = queryId
      else if (saved && accounts.value.some((a) => a.id === saved)) accountId.value = saved
      else accountId.value = accounts.value.find((a) => a.type === 'simulated')?.id || accounts.value[0]?.id || 0
      initialized = true
    } else if (!accountId.value || !accounts.value.some((a) => a.id === accountId.value)) {
      accountId.value = accounts.value.find((a) => a.type === 'simulated')?.id || accounts.value[0]?.id || 0
    }

    if (!accountId.value) {
      orders.value = []
      trades.value = []
      summary.value = null
      detail.value = null
      return
    }

    const q = `accountId=${accountId.value}`
    const [o, t, s] = await Promise.all([
      get<any[]>(`/orders?${q}&limit=300`),
      get<any[]>(`/trades?${q}&limit=500`),
      get<any>(`/trades/summary?${q}`)
    ])
    if (seq !== loadSeq) return
    orders.value = o
    trades.value = t
    summary.value = s
    if (tab.value === 'trades') {
      detail.value = t[0] || null
      detailKind.value = 'trade'
    } else {
      detail.value = o[0] || null
      detailKind.value = 'order'
    }
  } catch (e) {
    if (seq !== loadSeq) return
    loadError.value = (e as Error).message || '加载交易记录失败'
    toast(loadError.value, 'error')
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

function matchFilters(row: any): boolean {
  if (filterDirection.value && row.direction !== filterDirection.value) return false
  if (codeQuery.value && !`${row.code || ''}${row.name || ''}`.toLowerCase().includes(codeQuery.value.toLowerCase())) return false
  return true
}

const filteredTrades = computed(() => trades.value.filter(matchFilters))
const filteredOrders = computed(() => orders.value.filter(matchFilters))

watch([filteredTrades, filteredOrders, tab], () => {
  if (!detail.value) return
  const list = tab.value === 'trades' ? filteredTrades.value : filteredOrders.value
  if (!list.some((x) => x.id === detail.value?.id)) {
    detail.value = list[0] || null
  }
})

const stats = computed(() => {
  const all = summary.value
  if (all) {
    const total = Number(all.count || 0)
    const sells = Number(all.sellCount || 0)
    return {
      total,
      buys: Math.max(0, total - sells),
      sells,
      fees: Number(all.fees || 0),
      realized: Number(all.realized || 0),
      winRate: all.winRate != null ? Number(all.winRate) : null
    }
  }
  const buys = trades.value.filter((t) => t.direction === 'buy')
  const sells = trades.value.filter((t) => t.direction === 'sell')
  const fees = trades.value.reduce((s, t) => s + tradeFees(t), 0)
  const realized = sells.reduce((s, t) => s + num(t.pnl), 0)
  const wins = sells.filter((t) => num(t.pnl) > 0).length
  return {
    total: trades.value.length,
    buys: buys.length,
    sells: sells.length,
    fees,
    realized,
    winRate: sells.length ? (wins / sells.length) * 100 : null
  }
})
const truncated = computed(() => Number(summary.value?.count || 0) > trades.value.length)
const recon = computed<any>(() => summary.value?.reconciliation || null)

function tradeFees(t: any): number {
  if (t?.total_fees != null) return num(t.total_fees)
  return num(t?.commission) + num(t?.stamp_tax) + num(t?.transfer_fee)
}

function tradeCashDelta(t: any): number {
  if (t?.cash_delta != null) return num(t.cash_delta)
  return t?.direction === 'buy' ? -num(t?.net_amount) : num(t?.net_amount)
}

function csvCell(v: unknown): string {
  if (v == null) return '""'
  if (typeof v === 'number') return `"${Number.isFinite(v) ? String(v) : ''}"`
  let s = String(v)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}

async function downloadCsv(): Promise<void> {
  if (exporting.value || !accountId.value) return
  exporting.value = true
  try {
    let source = trades.value
    const totalCount = Number(summary.value?.count || trades.value.length)
    let hitCap = false
    if (truncated.value) {
      try {
        const full = await get<any[]>(`/trades?accountId=${accountId.value}&limit=10000`)
        if (Array.isArray(full)) {
          source = full
          hitCap = full.length < totalCount
        } else {
          hitCap = true
        }
      } catch {
        hitCap = true
      }
    }
    const rows = source.filter(matchFilters)
    if (!rows.length) {
      toast('当前筛选条件下没有可导出的成交记录', 'warn')
      return
    }
    const header = [
      '成交时间',
      '代码',
      '名称',
      '方向',
      '数量（股）',
      '价格',
      '成交金额',
      '佣金',
      '印花税',
      '过户费',
      '手续费合计',
      '交收净额',
      '现金变动',
      '交易后成本',
      '成交后持仓（股）',
      '账户余额',
      '已实现盈亏',
      '理由',
      '证伪条件',
      '仓位计划'
    ]
    const lines = [header.join(',')]
    for (const t of rows) {
      const vals = [
        fmtDateTime(t.traded_at),
        t.code,
        t.name,
        t.direction === 'buy' ? '买入' : '卖出',
        t.quantity,
        t.price,
        t.amount,
        t.commission,
        t.stamp_tax,
        t.transfer_fee,
        tradeFees(t),
        t.net_amount,
        tradeCashDelta(t),
        t.avg_cost_after,
        t.position_qty_after,
        t.cash_after,
        t.pnl,
        t.reason,
        t.falsification,
        t.position_plan
      ].map(csvCell)
      lines.push(vals.join(','))
    }
    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `kairoden-trades-${bjToday()}.csv`
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)

    if (hitCap) {
      toast(`已导出 ${rows.length} 笔成交（受接口单次上限限制，账户共 ${totalCount} 笔）`, 'warn', 5200)
    } else {
      toast(`已导出 ${rows.length} 笔成交记录`, 'success')
    }
  } finally {
    exporting.value = false
  }
}

function statusLabel(s: string): string {
  return ({ filled: '已成交', pending: '未成交', cancelled: '已撤销', rejected: '已拒绝' } as Record<string, string>)[s] || s
}
function statusClass(s: string): string {
  return s === 'filled' ? 'ok' : s === 'pending' ? 'warn' : s === 'cancelled' || s === 'rejected' ? 'danger' : 'flat'
}

function selectTrade(t: any): void {
  detail.value = t
  detailKind.value = 'trade'
  if (inspector.collapsed.value) inspector.expand()
}
function selectOrder(o: any): void {
  detail.value = o
  detailKind.value = 'order'
  if (inspector.collapsed.value) inspector.expand()
}

function openChart(code: string | null | undefined): void {
  if (code) void router.push(`/chart/${code}`)
}

function openAddTrade(): void {
  Object.assign(tradeForm, emptyTrade())
  addAnchorMode.value = hasManualSnapshotWithoutTrades.value ? 'incremental' : 'rebuild'
  addOpen.value = true
}

watch(
  () => tradeForm.direction,
  (dir) => {
    if (dir === 'buy') tradeForm.stampTax = 0
  }
)

function parseOptionalFee(raw: unknown, label: string): number | undefined {
  if (raw == null || String(raw).trim() === '') return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) throw new Error(`${label}必须是非负数字`)
  return n
}

async function submitTrade(): Promise<void> {
  if (!isReal.value || addSaving.value) return
  try {
    const code = tradeForm.code.trim()
    const quantity = Number(tradeForm.quantity)
    const price = Number(tradeForm.price)
    if (!code) throw new Error('请选择或填写股票代码')
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('数量必须大于 0')
    if (!Number.isInteger(quantity)) throw new Error(`数量必须是整数（不允许小数股数）：${quantity}`)
    if (!Number.isFinite(price) || price <= 0) throw new Error('价格必须大于 0')
    const commission = parseOptionalFee(tradeForm.commission, '佣金')
    const stampTax =
      tradeForm.direction === 'buy'
        ? (() => {
            const v = parseOptionalFee(tradeForm.stampTax, '印花税')
            if (v != null && v > 0) throw new Error('买入不产生印花税（仅卖出收取）')
            return undefined
          })()
        : parseOptionalFee(tradeForm.stampTax, '印花税')
    const transferFee = parseOptionalFee(tradeForm.transferFee, '过户费')
    if (tradeForm.tradedAt) {
      const datePart = String(tradeForm.tradedAt).slice(0, 10)
      if (/^\d{4}-\d{2}-\d{2}$/.test(datePart) && datePart > bjToday()) {
        throw new Error(`成交日期不能晚于今日（${bjToday()}），计划单请勿录入真实成交`)
      }
    }
    const body = {
      trades: [
        {
          code,
          name: tradeForm.name.trim() || undefined,
          direction: tradeForm.direction,
          quantity,
          price,
          tradedAt: tradeForm.tradedAt ? new Date(tradeForm.tradedAt).toISOString() : undefined,
          commission,
          stampTax,
          transferFee,
          reason: tradeForm.reason.trim() || undefined
        }
      ],
      mode: 'append',
      anchorMode: hasManualSnapshotWithoutTrades.value ? addAnchorMode.value : 'rebuild',
      strictSellCheck: true
    }
    addSaving.value = true
    const res = await post<any>(`/accounts/${accountId.value}/real-trades`, body)
    const warnMsg = Array.isArray(res?.warnings) && res.warnings.length ? `（提示：${res.warnings[0]}）` : ''
    toast(`已记录一笔交易，持仓与净值已同步更新${warnMsg}`, warnMsg ? 'warn' : 'success')
    addOpen.value = false
    await load()
    await refreshOverview()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    addSaving.value = false
  }
}

async function deleteTrade(t: any): Promise<void> {
  if (!isReal.value) return
  const yes = await confirmDialog({
    title: '删除这笔交易？',
    message: `将删除 ${t.code} ${t.direction === 'buy' ? '买入' : '卖出'} ${fmtQty(t.quantity)} 股 @ ${fmtPrice(t.price, t.code)}，并同步重算持仓与净值曲线。`,
    confirmText: '删除',
    danger: true
  })
  if (!yes) return
  try {
    await del(`/accounts/${accountId.value}/real-trades/${t.id}`)
    if (detail.value?.id === t.id) detail.value = null
    toast('交易已删除，持仓与净值已同步重算', 'success')
    await load()
    await refreshOverview()
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

function resetImportPreview(): void {
  previewSeq += 1
  importPreview.value = []
  importSkipped.value = []
  importDuplicateCount.value = 0
  importAllowDuplicates.value = false
  importPreviewHash.value = ''
  importPreviewSource.value = ''
  importPreviewMode.value = importMode.value
  importPreviewAccountId.value = accountId.value
  importResult.value = null
}

function openImport(): void {
  importText.value = ''
  importMode.value = 'append'
  importInitialCapital.value = null
  resetImportPreview()
  importOpen.value = true
}

async function onImportFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  importFileBusy.value = true
  try {
    importText.value = decodeFileText(await file.arrayBuffer())
    resetImportPreview()
    toast(`已读取 ${file.name}，请先解析预览`, 'info')
  } catch (err) {
    toast((err as Error).message, 'error')
  } finally {
    importFileBusy.value = false
    input.value = ''
  }
}

function importBody(dryRun: boolean): Record<string, unknown> {
  const initialCapital =
    importInitialCapital.value != null && Number(importInitialCapital.value) > 0
      ? Number(importInitialCapital.value)
      : undefined
  return {
    rawText: dryRun ? importText.value : importPreviewSource.value,
    dryRun,
    mode: dryRun ? importMode.value : importPreviewMode.value,
    initialCapital,
    ...(dryRun
      ? {}
      : {
          previewHash: importPreviewHash.value || undefined,
          expectedCount: importPreview.value.length,
          skipDuplicates: importPreviewMode.value === 'append' ? !importAllowDuplicates.value : false
        })
  }
}

async function previewImport(): Promise<void> {
  if (importBusy.value) return
  if (!importText.value.trim()) {
    toast('请先粘贴或上传交易流水', 'warn')
    return
  }
  const seq = ++previewSeq
  const snapshotText = importText.value
  const snapshotMode = importMode.value
  const snapshotAccount = accountId.value
  importBusy.value = true
  try {
    const r = await post<{
      preview: ImportPreviewRow[]
      skipped: ImportSkippedRow[]
      duplicateCount?: number
      previewHash?: string
    }>(`/accounts/${snapshotAccount}/real-trades/import-text`, {
      ...importBody(true),
      rawText: snapshotText,
      mode: snapshotMode
    })
    // Discard stale preview responses if text, mode, or account changed while waiting.
    if (
      seq !== previewSeq ||
      importText.value !== snapshotText ||
      importMode.value !== snapshotMode ||
      accountId.value !== snapshotAccount
    ) {
      return
    }
    importPreview.value = r.preview || []
    importSkipped.value = r.skipped || []
    importDuplicateCount.value = Number(r.duplicateCount || 0)
    importAllowDuplicates.value = false
    importPreviewHash.value = String(r.previewHash || '')
    importPreviewSource.value = snapshotText
    importPreviewMode.value = snapshotMode
    importPreviewAccountId.value = snapshotAccount
    importResult.value = null
    const dupNote = importDuplicateCount.value > 0 ? `（含疑似重复 ${importDuplicateCount.value} 笔，默认跳过）` : ''
    toast(`解析完成：识别 ${importPreview.value.length} 笔，跳过 ${importSkipped.value.length} 行${dupNote}`, importDuplicateCount.value > 0 ? 'warn' : 'success')
  } catch (e) {
    if (seq === previewSeq) toast((e as Error).message, 'error')
  } finally {
    if (seq === previewSeq) importBusy.value = false
  }
}

async function confirmImport(): Promise<void> {
  if (importBusy.value) return
  if (!importPreview.value.length) {
    toast('请先解析预览，确认无误后再导入', 'warn')
    return
  }
  if (
    importText.value !== importPreviewSource.value ||
    importMode.value !== importPreviewMode.value ||
    accountId.value !== importPreviewAccountId.value
  ) {
    resetImportPreview()
    toast('导入内容、模式或账户已变化，请重新点击「先解析预览」', 'warn')
    return
  }
  const isReplace = importPreviewMode.value === 'replace'
  const dupHint =
    !isReplace && importDuplicateCount.value > 0
      ? importAllowDuplicates.value
        ? `（包含 ${importDuplicateCount.value} 笔与历史相同的记录，已选择保留）`
        : `（其中 ${importDuplicateCount.value} 笔疑似重复将自动跳过）`
      : ''
  const yes = await confirmDialog({
    title: isReplace ? '覆盖历史交易记录？' : '导入这些交易？',
    message: isReplace
      ? `将用 ${importPreview.value.length} 笔交易覆盖该个人记录账户的全部历史成交流水，并重算持仓与净值。此操作不可撤销。`
      : `将向个人记录账户追加 ${importPreview.value.length} 笔交易${dupHint}，并重算持仓与净值。`,
    confirmText: isReplace ? '确认覆盖' : '确认导入',
    danger: isReplace
  })
  if (!yes) return
  importBusy.value = true
  try {
    const r = await post<ImportResult>(`/accounts/${importPreviewAccountId.value}/real-trades/import-text`, importBody(false))
    importResult.value = r
    const skippedCount = Array.isArray(r.skipped) ? r.skipped.length : Number(r.skipped || 0)
    const dupSkip = Number(r.skippedDuplicates || 0)
    toast(
      `导入完成：新增 ${Number(r.inserted || 0)} 笔${dupSkip ? `，去重跳过 ${dupSkip} 笔` : ''}，跳过无效 ${skippedCount} 行，生成 ${Number(r.snapshotsCreated || 0)} 个快照`,
      'success'
    )
    importOpen.value = false
    await load()
    await refreshOverview()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    importBusy.value = false
  }
}

watch([importText, importMode, accountId], () => {
  if (
    importPreview.value.length ||
    importSkipped.value.length ||
    importResult.value ||
    importPreviewSource.value ||
    importBusy.value
  ) {
    importBusy.value = false
    resetImportPreview()
  }
})

watch(accountId, (v) => {
  if (v) localStorage.setItem('kairoden.account.trades', String(v))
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

onMounted(async () => {
  await load()
})
</script>

<template>
  <div class="ws-frame trades-ws">
    <WorkspaceSubnav title="资产组合" :tabs="portfolioTabs(route, { trades: filteredTrades.length })">
      <template #actions>
        <select v-model.number="accountId" class="select account-select" :disabled="!accounts.length" @change="onAccountChange">
          <option v-for="a in accounts" :key="a.id" :value="a.id">
            {{ a.name }}{{ a.type === 'real_record' ? '（个人记录）' : '' }}
          </option>
        </select>
        <button v-if="isReal" type="button" class="btn btn-sm btn-primary" @click="openAddTrade"><Plus :size="13" /> 记一笔交易</button>
        <button v-if="isReal" type="button" class="btn btn-sm" @click="openImport"><FileUp :size="13" /> 批量导入 CSV/JSON</button>
        <button type="button" class="btn btn-sm" :disabled="exporting || !trades.length" @click="downloadCsv">
          <Download :size="13" /> {{ exporting ? '导出中…' : '导出 CSV' }}
        </button>
      </template>
    </WorkspaceSubnav>

    <div v-if="loadError" class="notice danger">
      <AlertTriangle :size="13" style="vertical-align: -2px; margin-right: 4px" />
      交易数据加载失败：{{ loadError }}
      <button type="button" class="btn btn-xs" style="margin-left: 8px" @click="load">
        <RefreshCw :size="11" /> 重试
      </button>
    </div>

    <div class="ws-kpi-strip">
      <div class="ws-kpi">
        <div class="k-label">成交笔数</div>
        <div class="k-value num">{{ fmtQty(stats.total) }}</div>
        <div class="k-sub">
          买 {{ fmtQty(stats.buys) }} · 卖 {{ fmtQty(stats.sells) }}
          <span v-if="truncated" class="warn">（展示最近 500 笔）</span>
        </div>
      </div>
      <div class="ws-kpi">
        <div class="k-label">
          <MetricLabel label="累计费用" tip="佣金、印花税与过户费之和。" />
        </div>
        <div class="k-value num"><span class="currency-prefix">¥</span>{{ fmtMoney(stats.fees) }}</div>
        <div class="k-sub">佣金 + 印花税 + 过户费</div>
      </div>
      <div class="ws-kpi">
        <div class="k-label">
          <MetricLabel label="已实现盈亏" tip="历史全部卖出成交已落袋的累计净盈亏。" />
        </div>
        <div class="k-value num" :class="pnlClass(stats.realized)">
          <span class="currency-prefix">¥</span>{{ fmtSigned(stats.realized) }}
        </div>
        <div class="k-sub">由卖出流水计算</div>
      </div>
      <div class="ws-kpi">
        <div class="k-label">
          <MetricLabel label="卖出胜率" tip="盈利卖出笔数占全部卖出笔数的比例。" />
        </div>
        <div class="k-value num">{{ stats.winRate != null ? fmtPct(stats.winRate, 1, false) : '—' }}</div>
        <div class="k-sub">盈利卖出 / 全部卖出</div>
      </div>
    </div>

    <div v-if="recon" class="recon-banner">
      <div class="recon-line">
        <span class="recon-item"><i class="recon-k">初始本金</i><b class="num">{{ fmtMoney(recon.initialCapital) }}</b></span>
        <span class="recon-op">+</span>
        <span class="recon-item"><i class="recon-k">净出入金</i><b class="num" :class="pnlClass(recon.netCashFlows)">{{ fmtSigned(recon.netCashFlows) }}</b></span>
        <span class="recon-op">+</span>
        <span class="recon-item"><i class="recon-k">累计卖出净收</i><b class="num">{{ fmtMoney(recon.totalSellAmount) }}</b></span>
        <span class="recon-op">−</span>
        <span class="recon-item"><i class="recon-k">累计买入净付</i><b class="num">{{ fmtMoney(recon.totalBuyAmount) }}</b></span>
        <span class="recon-op">=</span>
        <span class="recon-item recon-strong"><i class="recon-k">账户余额</i><b class="num">{{ fmtMoney(recon.cash) }}</b></span>
      </div>
      <div class="recon-line recon-line-2">
        <span class="recon-item"><i class="recon-k">当前持仓市值</i><b class="num">{{ fmtMoney(recon.marketValue) }}</b></span>
        <span class="recon-op"><ArrowRight :size="12" /></span>
        <span class="recon-item recon-strong"><i class="recon-k">总资产</i><b class="num">{{ fmtMoney(recon.totalAssets) }}</b></span>
        <span class="recon-sep"></span>
        <span class="recon-item">
          <i class="recon-k">手续费合计</i>
          <b class="num">{{ fmtMoney(recon.totalFees) }}</b>
          <em class="recon-em">佣金 {{ fmtMoney(recon.totalCommission) }} · 印花税 {{ fmtMoney(recon.totalStampTax) }} · 过户费 {{ fmtMoney(recon.totalTransferFee) }}</em>
        </span>
        <span class="spacer"></span>
        <span v-if="recon.balanced" class="badge ok recon-badge">
          <CheckCircle2 :size="12" />
          <MetricLabel label="账实平衡" :tip="RECON_TIP" />
        </span>
        <span
          v-else
          class="badge warn recon-badge"
          :title="`账面差额 ${fmtSigned(recon.discrepancy)}（应计盈亏 ${fmtSigned(recon.expectedTotalPnl)} vs 账面 ${fmtSigned(recon.totalPnl)}）`"
        >
          <AlertTriangle :size="12" />
          <MetricLabel :label="`差额 ${fmtSigned(recon.discrepancy)}`" :tip="RECON_TIP" />
        </span>
      </div>
    </div>

    <div class="split-shell trades-split">
      <div class="ws-pane split-main">
        <div class="ws-pane-head">
          <div class="seg">
            <button type="button" :class="{ on: tab === 'trades' }" @click="setTab('trades')">成交 ({{ filteredTrades.length }})</button>
            <button type="button" :class="{ on: tab === 'orders' }" @click="setTab('orders')">委托 ({{ filteredOrders.length }})</button>
          </div>
          <span class="spacer"></span>
          <input v-model="codeQuery" class="input query-input" placeholder="筛选代码 / 名称" />
          <div class="seg">
            <button type="button" :class="{ on: filterDirection === '' }" @click="filterDirection = ''">全部</button>
            <button type="button" :class="{ on: filterDirection === 'buy' }" @click="filterDirection = 'buy'">买</button>
            <button type="button" :class="{ on: filterDirection === 'sell' }" @click="filterDirection = 'sell'">卖</button>
          </div>
        </div>

        <div class="ws-pane-scroll ledger-scroll">
          <div v-if="loading && !trades.length && !orders.length" class="loading"><span class="spinner"></span> 加载交易…</div>
          <template v-else-if="tab === 'trades'">
            <table v-if="filteredTrades.length" class="tbl trades-tbl">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>标的</th>
                  <th>方向</th>
                  <th class="right">价格</th>
                  <th class="right">数量（股）</th>
                  <th class="right"><MetricLabel label="成交金额" tip="成交价 × 成交股数，不含税费" /></th>
                  <th class="right"><MetricLabel label="手续费" tip="佣金 + 印花税 + 过户费（元）" /></th>
                  <th class="right"><MetricLabel label="现金变动" tip="本笔交易导致的账户现金增减，买入为负、卖出为正" /></th>
                  <th class="right col-secondary"><MetricLabel label="交易后成本" tip="按移动加权平均法更新后的持仓成本价" /></th>
                  <th class="right col-secondary"><MetricLabel label="账户余额" tip="本笔交收完成后的可用现金余额" /></th>
                  <th class="right">已实现盈亏</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="t in filteredTrades"
                  :key="t.id"
                  class="clickable"
                  :class="{ selected: detailKind === 'trade' && detail?.id === t.id }"
                  tabindex="0"
                  @click="selectTrade(t)"
                  @keydown.enter.self="selectTrade(t)"
                  @keydown.space.self.prevent="selectTrade(t)"
                >
                  <td class="num tiny nowrap" :title="fmtDateTime(t.traded_at)">{{ fmtDateTime(t.traded_at).replace(/^20/, '') }}</td>
                  <td>
                    <button type="button" class="stock-link-btn" @click.stop="openChart(t.code)">
                      <span class="stock-name">{{ t.name || t.code }}</span>
                      <span class="stock-code">{{ t.code }}</span>
                    </button>
                  </td>
                  <td><span class="badge" :class="t.direction === 'buy' ? 'up' : 'down'">{{ t.direction === 'buy' ? '买入' : '卖出' }}</span></td>
                  <td class="right num">{{ fmtPrice(t.price, t.code) }}</td>
                  <td class="right num">{{ fmtQty(t.quantity) }}</td>
                  <td class="right num">{{ fmtMoney(t.amount) }}</td>
                  <td class="right num">{{ fmtMoney(tradeFees(t)) }}</td>
                  <td class="right num" :class="pnlClass(tradeCashDelta(t))">{{ fmtSigned(tradeCashDelta(t)) }}</td>
                  <td class="right num mono col-secondary">{{ fmtCost(t.avg_cost_after, t.code) }}</td>
                  <td class="right num col-secondary">{{ t.cash_after != null ? fmtMoney(t.cash_after) : '—' }}</td>
                  <td class="right num" :class="t.direction === 'sell' ? pnlClass(t.pnl) : 'flat'">
                    {{ t.direction === 'sell' ? fmtSigned(t.pnl) : '—' }}
                  </td>
                </tr>
              </tbody>
            </table>
            <EmptyState
              v-else
              :icon="ArrowLeftRight"
              :title="isReal ? '暂无个人交易记录' : '没有符合条件的成交'"
              :description="isReal ? '可点击右上角「记一笔交易」或「批量导入 CSV/JSON」补录流水。' : '请尝试调整筛选条件或切换账户。'"
            />
          </template>

          <template v-else>
            <table v-if="filteredOrders.length" class="tbl trades-tbl">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>标的</th>
                  <th>方向</th>
                  <th class="right">数量（股）</th>
                  <th class="right">委托价</th>
                  <th class="right">成交价</th>
                  <th>状态</th>
                  <th>理由</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="o in filteredOrders"
                  :key="o.id"
                  class="clickable"
                  :class="{ selected: detailKind === 'order' && detail?.id === o.id }"
                  tabindex="0"
                  @click="selectOrder(o)"
                  @keydown.enter.self="selectOrder(o)"
                  @keydown.space.self.prevent="selectOrder(o)"
                >
                  <td class="num tiny">{{ fmtDateTime(o.created_at) }}</td>
                  <td>
                    <button type="button" class="stock-link-btn" @click.stop="openChart(o.code)">
                      <span class="stock-name">{{ o.name || o.code }}</span>
                      <span class="stock-code">{{ o.code }}</span>
                    </button>
                  </td>
                  <td><span class="badge" :class="o.direction === 'buy' ? 'up' : 'down'">{{ o.direction === 'buy' ? '买入' : '卖出' }}</span></td>
                  <td class="right num">{{ fmtQty(o.quantity) }}</td>
                  <td class="right num">{{ o.order_type === 'limit' ? fmtPrice(o.price, o.code) : '市价' }}</td>
                  <td class="right num">{{ fmtPrice(o.filled_price, o.code) }}</td>
                  <td><span class="badge" :class="statusClass(o.status)">{{ statusLabel(o.status) }}</span></td>
                  <td class="ellipsis reason-cell">{{ o.reason || '—' }}</td>
                </tr>
              </tbody>
            </table>
            <EmptyState
              v-else
              :icon="ArrowLeftRight"
              title="没有符合条件的委托"
              description="请尝试调整筛选条件或切换账户。"
            />
          </template>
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
          <div class="insp-head-top">
            <b class="ellipsis">{{ detailKind === 'order' ? '委托记录与详情' : '成交流水逻辑与详情' }}</b>
            <span v-if="detail" class="badge" :class="detailKind === 'order' ? 'warn' : 'flat'">
              {{ detailKind === 'order' ? '委托' : '成交' }}
            </span>
            <span class="spacer"></span>
            <button
              type="button"
              class="icon-btn pane-collapse-btn"
              title="折叠右侧详情"
              aria-label="折叠右侧详情"
              @click="inspector.collapse()"
            >
              <PanelRightClose :size="13" />
            </button>
          </div>
          <div v-if="detail" class="tiny faint insp-time">{{ fmtDateTime(detail.traded_at || detail.created_at) }}</div>
        </div>
        <div class="ws-pane-scroll trade-inspector">
          <template v-if="detail">
            <div class="trade-head">
              <span class="badge" :class="detail.direction === 'buy' ? 'up' : 'down'">
                {{ detail.direction === 'buy' ? '买入' : '卖出' }}
              </span>
              <div class="stock-cell grow">
                <span class="stock-name">{{ detail.name || detail.code }}</span>
                <span class="stock-code">{{ detail.code }}</span>
              </div>
              <span v-if="detailKind === 'order'" class="badge" :class="statusClass(detail.status)">
                {{ statusLabel(detail.status) }}
              </span>
            </div>

            <div class="detail-grid">
              <div>
                <span class="tiny faint">数量（股）</span>
                <b class="num">{{ fmtQty(detail.quantity) }}</b>
              </div>
              <div>
                <span class="tiny faint">成交价</span>
                <b class="num">{{ fmtPrice(detail.price ?? detail.filled_price, detail.code) }}</b>
              </div>
              <div>
                <span class="tiny faint"><MetricLabel label="成交金额" tip="成交价 × 成交股数，不含税费" /></span>
                <b class="num">{{ detail.amount != null ? fmtMoney(detail.amount) : '—' }}</b>
              </div>
              <div>
                <span class="tiny faint"><MetricLabel label="手续费（元）" tip="佣金 + 印花税 + 过户费" /></span>
                <b class="num">{{ fmtMoney(tradeFees(detail)) }}</b>
              </div>
              <div><span class="tiny faint">佣金</span><b class="num">{{ detail.commission != null ? fmtMoney(detail.commission) : '—' }}</b></div>
              <div><span class="tiny faint">印花税</span><b class="num">{{ detail.stamp_tax != null ? fmtMoney(detail.stamp_tax) : '—' }}</b></div>
              <div><span class="tiny faint">过户费</span><b class="num">{{ detail.transfer_fee != null ? fmtMoney(detail.transfer_fee) : '—' }}</b></div>
              <div>
                <span class="tiny faint"><MetricLabel label="交收净额" tip="含手续费与税费后的实际交收金额" /></span>
                <b class="num">{{ detail.net_amount != null ? fmtMoney(detail.net_amount) : '—' }}</b>
              </div>
              <div>
                <span class="tiny faint"><MetricLabel label="现金变动" tip="本笔交易导致的账户现金增减" /></span>
                <b class="num" :class="detail.cash_delta != null ? pnlClass(detail.cash_delta) : 'flat'">
                  {{ detail.cash_delta != null ? fmtSigned(detail.cash_delta) : '—' }}
                </b>
              </div>
              <div>
                <span class="tiny faint"><MetricLabel label="账户余额" tip="本笔交收完成后的可用现金余额" /></span>
                <b class="num">{{ detail.cash_after != null ? fmtMoney(detail.cash_after) : '—' }}</b>
              </div>
              <div>
                <span class="tiny faint">成交后持仓（股）</span>
                <b class="num">{{ detail.position_qty_after != null ? fmtQty(detail.position_qty_after) : '—' }}</b>
              </div>
              <div>
                <span class="tiny faint"><MetricLabel label="交易后成本" tip="按移动加权平均法更新后的持仓成本价" /></span>
                <b class="num mono">{{ detail.avg_cost_after != null ? fmtCost(detail.avg_cost_after, detail.code) : '—' }}</b>
              </div>
              <div>
                <span class="tiny faint">已实现盈亏</span>
                <b class="num" :class="detail.pnl != null ? pnlClass(detail.pnl) : 'flat'">
                  {{ detail.pnl != null ? fmtSigned(detail.pnl) : '—' }}
                </b>
              </div>
              <div>
                <span class="tiny faint">已实现盈亏率</span>
                <b class="num" :class="detail.pnl_pct != null ? pnlClass(detail.pnl_pct) : 'flat'">
                  {{ detail.pnl_pct != null ? fmtPct(detail.pnl_pct) : '—' }}
                </b>
              </div>
            </div>

            <div class="detail-block"><b>交易理由 / 逻辑</b><p>{{ detail.reason || '—' }}</p></div>
            <div class="detail-block"><b>证伪条件</b><p>{{ detail.falsification || '（旧数据未记录）' }}</p></div>
            <div class="detail-block"><b>仓位计划</b><p>{{ detail.position_plan || '（旧数据未记录）' }}</p></div>

            <div class="detail-actions">
              <button type="button" class="btn btn-sm" @click="openChart(detail.code)">查看 K 线</button>
              <button
                v-if="isReal && detailKind === 'trade'"
                type="button"
                class="btn btn-sm btn-danger"
                @click="deleteTrade(detail)"
              >
                <Trash2 :size="12" /> 删除记录
              </button>
            </div>
          </template>
          <EmptyState
            v-else
            :icon="ArrowLeftRight"
            :title="tab === 'orders' ? '未选中委托记录' : '未选中成交记录'"
            description="点击左侧表格任意一行查看费用拆分、资金变动与交易逻辑。"
            compact
          />
        </div>
      </div>

      <PaneRestoreRail
        v-if="inspector.collapsed.value"
        side="right"
        label="成交详情"
        class="restore-rail-right"
        @restore="inspector.expand()"
      />
    </div>

    <Modal :open="addOpen" title="记一笔个人交易" wide @close="addOpen = false">
      <div class="notice mb12">
        手工补录一笔真实成交。保存后会同步重算持仓、现金与净值快照，仅用于个人记录与Kairoden对比。
      </div>
      <div class="form-grid">
        <div class="field">
          <span class="field-label">标的搜索 / 代码 *</span>
          <StockSearchInput
            v-model="tradeForm.code"
            width="100%"
            placeholder="搜索代码或名称（如 600000 / 浦发）"
            @select="onPickTradeStock"
          />
        </div>
        <label class="field">
          <span class="field-label">名称（自动带出，可修改）</span>
          <input v-model="tradeForm.name" class="input" placeholder="浦发银行" />
        </label>
        <label class="field">
          <span class="field-label">方向 *</span>
          <select v-model="tradeForm.direction" class="select">
            <option value="buy">买入</option>
            <option value="sell">卖出</option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">成交时间</span>
          <input v-model="tradeForm.tradedAt" class="input" type="datetime-local" />
        </label>
        <label class="field">
          <span class="field-label">数量（股）*</span>
          <input v-model.number="tradeForm.quantity" class="input num" type="number" min="1" step="1" />
          <span class="field-hint">支持零股卖出，填写任意大于 0 的数量</span>
        </label>
        <label class="field">
          <span class="field-label">成交价（元）*</span>
          <input v-model.number="tradeForm.price" class="input num" type="number" min="0" step="0.001" />
        </label>
        <label class="field">
          <span class="field-label">佣金（元）</span>
          <input v-model.number="tradeForm.commission" class="input num" type="number" min="0" step="0.01" />
        </label>
        <label class="field">
          <span class="field-label">印花税（元）</span>
          <input
            v-model.number="tradeForm.stampTax"
            class="input num"
            type="number"
            min="0"
            step="0.01"
            :disabled="tradeForm.direction === 'buy'"
          />
          <span v-if="tradeForm.direction === 'buy'" class="field-hint">A 股买入不收取印花税</span>
        </label>
        <label v-if="hasManualSnapshotWithoutTrades" class="field full">
          <span class="field-label">记账基准（检测到已有手工持仓快照）</span>
          <select v-model="addAnchorMode" class="select">
            <option value="incremental">在当前快照基础上增量记账（推荐：保留现有持仓并扣减/增加现金）</option>
            <option value="rebuild">仅按成交流水从头重建（将清空未录入成交的手工快照持仓）</option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">过户费（元）</span>
          <input v-model.number="tradeForm.transferFee" class="input num" type="number" min="0" step="0.01" />
        </label>
        <label class="field full">
          <span class="field-label">理由 / 备注</span>
          <textarea v-model="tradeForm.reason" class="textarea" rows="2" placeholder="记录这笔交易的逻辑或备注"></textarea>
        </label>
      </div>
      <template #footer>
        <button type="button" class="btn" @click="addOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="addSaving" @click="submitTrade">
          {{ addSaving ? '保存中…' : '保存交易' }}
        </button>
      </template>
    </Modal>

    <Modal :open="importOpen" title="批量导入个人交易（CSV / JSON）" wide @close="importOpen = false">
      <div class="notice mb12">
        支持 CSV / TSV / TXT / JSON，UTF-8 / GB18030 / GBK 自动识别。先解析预览，确认后再写入个人交易账本；修改文本或切换模式后需重新预览。
      </div>
      <div class="import-toolbar mb12">
        <label class="btn btn-sm file-btn">
          <FileUp :size="13" /> 选择文件
          <input type="file" accept=".csv,.tsv,.txt,.json" hidden @change="onImportFile" />
        </label>
        <span v-if="importFileBusy" class="tiny faint"><span class="spinner mini-spinner" style="display: inline-block"></span> 读取中…</span>
        <span class="spacer"></span>
        <div class="seg">
          <button type="button" :class="{ on: importMode === 'append' }" @click="importMode = 'append'">追加导入</button>
          <button type="button" :class="{ on: importMode === 'replace' }" @click="importMode = 'replace'">覆盖历史记录</button>
        </div>
      </div>
      <div class="form-grid">
        <label class="field">
          <span class="field-label">初始本金（可选，元）</span>
          <input v-model.number="importInitialCapital" class="input num" type="number" min="0" step="1000" placeholder="用于计算个人累计收益率" />
        </label>
        <div class="field">
          <span class="field-label">导入模式</span>
          <div class="tiny" :class="importMode === 'replace' ? 'danger' : 'faint'" style="padding-top: 7px">
            {{ importMode === 'append' ? '保留历史成交，追加本次流水。' : '覆盖该账户全部历史成交，仅保留本次导入（不可撤销）。' }}
          </div>
        </div>
        <label class="field full">
          <span class="field-label">粘贴交易流水</span>
          <textarea
            v-model="importText"
            class="textarea"
            rows="7"
            placeholder="tradedAt,code,name,direction,quantity,price,commission,stampTax,transferFee,reason&#10;2026-01-05 09:35,sh600000,浦发银行,buy,1000,9.80,5,0,0,首仓&#10;也支持 JSON 数组或 {&quot;trades&quot;:[...]}"
          ></textarea>
        </label>
      </div>
      <div class="row mt8 mb8">
        <button type="button" class="btn" :disabled="importBusy" @click="previewImport">{{ importBusy ? '解析中…' : '先解析预览' }}</button>
        <span class="spacer"></span>
        <span v-if="importPreview.length" class="badge accent">可导入 {{ importPreview.length }} 笔</span>
        <span v-if="importDuplicateCount > 0 && importMode === 'append'" class="badge warn">疑似重复 {{ importDuplicateCount }} 笔</span>
        <span v-if="importSkipped.length" class="badge warn">跳过 {{ importSkipped.length }} 行</span>
      </div>
      <label v-if="importDuplicateCount > 0 && importMode === 'append'" class="row tiny faint mb8" style="gap: 6px">
        <input v-model="importAllowDuplicates" type="checkbox" />
        <span>允许保留与已有记录完全相同的重复分笔（默认跳过）</span>
      </label>
      <div v-if="importPreview.length" class="table-wrap import-preview">
        <table class="tbl">
          <thead>
            <tr>
              <th>成交时间</th>
              <th>代码</th>
              <th>名称</th>
              <th>方向</th>
              <th class="right">数量（股）</th>
              <th class="right">价格</th>
              <th class="right">佣金</th>
              <th class="right">印花税</th>
              <th class="right">过户费</th>
              <th>理由</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(p, i) in importPreview" :key="i">
              <td class="num tiny">{{ fmtDateTime(p.tradedAt) }}</td>
              <td class="num">{{ p.code }}</td>
              <td>{{ p.name || '—' }}</td>
              <td><span class="badge" :class="p.direction === 'buy' ? 'up' : 'down'">{{ p.direction === 'buy' ? '买入' : '卖出' }}</span></td>
              <td class="right num">{{ fmtQty(p.quantity) }}</td>
              <td class="right num">{{ fmtPrice(p.price, p.code) }}</td>
              <td class="right num">{{ fmtMoney(p.commission) }}</td>
              <td class="right num">{{ fmtMoney(p.stampTax) }}</td>
              <td class="right num">{{ fmtMoney(p.transferFee) }}</td>
              <td class="ellipsis" style="max-width: 180px">{{ p.reason || '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="importSkipped.length" class="import-skipped mt12">
        <div class="skipped-title">跳过的行</div>
        <div v-for="(s, i) in importSkipped.slice(0, 12)" :key="i" class="tiny">
          <span class="warn">第 {{ s.line }} 行</span>
          <span class="faint"> · {{ s.reason }}</span>
          <span class="mono faint ellipsis"> {{ s.raw }}</span>
        </div>
        <div v-if="importSkipped.length > 12" class="tiny faint">还有 {{ importSkipped.length - 12 }} 行未展示…</div>
      </div>
      <template #footer>
        <button type="button" class="btn" @click="importOpen = false">取消</button>
        <button
          type="button"
          class="btn"
          :class="importMode === 'replace' ? 'btn-danger' : 'btn-primary'"
          :disabled="importBusy || !importPreview.length"
          @click="confirmImport"
        >
          {{ importBusy ? '导入中…' : importMode === 'replace' ? '确认覆盖导入' : '确认导入' }}
        </button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.trades-ws {
  overflow: hidden !important;
}
.account-select {
  width: 200px;
}
.trades-split {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  gap: 0;
  overflow: hidden;
}
.trades-split > .split-pane.is-collapsed {
  border-width: 0 !important;
}
.restore-rail-right {
  margin-left: 8px;
}
.insp-head {
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  padding: 9px 12px;
}
.insp-head-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.insp-time {
  font-size: 11px;
  line-height: 1.3;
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
.k-sub {
  font-size: 11px;
  color: var(--faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.query-input {
  width: 142px;
  height: 26px;
}
.recon-banner {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px 14px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--panel-2);
  font-size: 11px;
  color: var(--faint);
}
.recon-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  white-space: nowrap;
}
.recon-line-2 {
  gap: 8px;
}
.recon-item {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
}
.recon-item b {
  color: var(--text-2);
  font-weight: 600;
}
.recon-item.recon-strong b {
  color: var(--text);
}
.recon-k {
  font-style: normal;
  color: var(--faint);
  font-size: 11px;
}
.recon-op {
  color: var(--muted);
  display: inline-flex;
  align-items: center;
  font-weight: 600;
}
.recon-em {
  font-style: normal;
  color: var(--faint);
  font-size: 11px;
}
.recon-sep {
  width: 1px;
  height: 14px;
  background: var(--line);
  display: inline-block;
}
.recon-badge {
  height: 22px;
  font-size: 11px;
}
.ledger-scroll {
  overflow: auto;
}
.trades-tbl th,
.trades-tbl td {
  padding: 6px 6px;
  font-size: 11px;
  white-space: nowrap;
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
.trades-tbl tbody tr.selected td:first-child {
  box-shadow: inset 2px 0 0 var(--accent);
}
.reason-cell {
  max-width: 220px;
  color: var(--muted);
}
.trades-tbl tbody tr.selected .reason-cell {
  color: var(--text-2);
}
.trade-inspector {
  padding: 12px;
}
.trade-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.trade-head .stock-name {
  font-size: 13px;
}
.detail-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  margin-top: 12px;
  background: var(--line);
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  overflow: visible;
}
.detail-grid > div {
  background: var(--panel-2);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.detail-grid > div:nth-child(1) {
  border-top-left-radius: calc(var(--r-md) - 1px);
}
.detail-grid > div:nth-child(2) {
  border-top-right-radius: calc(var(--r-md) - 1px);
}
.detail-grid > div:nth-last-child(2) {
  border-bottom-left-radius: calc(var(--r-md) - 1px);
}
.detail-grid > div:nth-last-child(1) {
  border-bottom-right-radius: calc(var(--r-md) - 1px);
}
.detail-grid b {
  font-size: 12.5px;
}
.detail-block {
  border-top: 1px solid var(--line);
  padding: 10px 0 0;
  margin-top: 12px;
  font-size: 12px;
}
.detail-block b {
  color: var(--text-2);
  font-size: 11px;
}
.detail-block p {
  margin: 5px 0 0;
  color: var(--muted);
  line-height: 1.7;
  white-space: pre-wrap;
}
.detail-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
.import-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.file-btn {
  position: relative;
  cursor: pointer;
}
.mini-spinner {
  width: 11px;
  height: 11px;
  border-width: 1.5px;
}
.import-preview {
  max-height: 280px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
}
.import-skipped {
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--status-warn) 32%, transparent);
  border-radius: var(--r-md);
  background: var(--status-warn-soft);
}
.skipped-title {
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--status-warn-text);
  font-weight: 600;
  margin-bottom: 4px;
}
@media (max-width: 1360px) {
  .trades-tbl .col-secondary {
    display: none;
  }
  .trades-tbl th,
  .trades-tbl td {
    padding: 6px 5px;
  }
}
@media (max-width: 1040px) {
  .trades-split {
    flex-direction: column;
    gap: 12px;
  }
  .trades-split > .split-handle,
  .trades-split > .pane-restore-rail,
  .pane-collapse-btn {
    display: none !important;
  }
  .trades-split > .split-main,
  .trades-split > .split-pane {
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
