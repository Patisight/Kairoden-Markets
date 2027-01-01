<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  Edit3,
  PanelRightClose,
  Plus,
  RefreshCw,
  Search,
  Star,
  Trash2
} from 'lucide-vue-next'
import Modal from '../components/Modal.vue'
import StockSearchInput from '../components/StockSearchInput.vue'
import WorkspaceSubnav from '../components/WorkspaceSubnav.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import RatingBadge from '../components/ui/RatingBadge.vue'
import SplitHandle from '@/components/ui/SplitHandle.vue'
import PaneRestoreRail from '@/components/ui/PaneRestoreRail.vue'
import { useSplitPane } from '@/composables/useSplitPane'
import { marketTabs } from '../components/workspaceTabs'
import { del, get, post, put } from '../api'
import { confirmDialog, state, toast } from '../store'
import { fmtCompact, fmtPct, fmtPrice, num, pnlClass } from '../utils/format'

const route = useRoute()
const router = useRouter()

type SortKey = '' | 'name' | 'price' | 'changePct' | 'amount' | 'turnover' | 'pe' | 'rating'
type SortDir = 'desc' | 'asc'

const RATING_RANK: Record<string, number> = {
  核心: 5,
  持有: 4,
  观察: 3,
  警惕: 2,
  回避: 1
}

const items = ref<any[]>([])
const groups = ref<any[]>([])
const quotes = ref<Record<string, any>>({})
const ratingMap = ref<Record<string, string>>({})
const loading = ref(false)
const group = ref('')
const q = ref('')
const selected = ref<number[]>([])
const selectAllRef = ref<HTMLInputElement | null>(null)
const sortKey = ref<SortKey>('')
const sortDir = ref<SortDir>('desc')

const addOpen = ref(false)
const adding = ref(false)
const editOpen = ref(false)
const savingEdit = ref(false)
const removing = ref(false)
const editItem = ref<any>(null)
const addMode = ref<'one' | 'batch'>('one')
const addCode = ref('')
const addCodes = ref('')
const addGroup = ref('默认')
const addNote = ref('')
const editForm = ref({ group: '默认', note: '' })
const industries = ref<any[]>([])
const distPane = useSplitPane({
  storageKey: 'watchlist.dist',
  defaultSize: 244,
  min: 190,
  max: 380,
  side: 'right'
})

let timer: number | null = null
let poll: number | null = null
let loadSeq = 0
let quotesSeq = 0

const heldCodes = computed(() => {
  const set = new Set<string>()
  const accounts = (state.overview?.accounts as any[]) || []
  for (const account of accounts) {
    for (const p of (account.positions || []) as any[]) {
      if (p?.code && num(p.quantity) > 0) set.add(String(p.code))
    }
  }
  return set
})

const filtered = computed(() => {
  const query = q.value.trim().toLowerCase()
  return items.value.filter((i) => {
    if (group.value && i.group_name !== group.value) return false
    if (query && !`${i.code}${i.name || ''}${i.note || ''}`.toLowerCase().includes(query)) return false
    return true
  })
})

function sortValueOf(item: any, key: SortKey): number | string | null {
  const qt = quotes.value[item.code]
  switch (key) {
    case 'name':
      return String(item.name || qt?.name || item.code || '')
    case 'price':
      return qt?.price != null && Number.isFinite(Number(qt.price)) ? Number(qt.price) : null
    case 'changePct':
      return qt?.changePct != null && Number.isFinite(Number(qt.changePct)) ? Number(qt.changePct) : null
    case 'amount':
      return qt?.amount != null && Number.isFinite(Number(qt.amount)) ? Number(qt.amount) : null
    case 'turnover':
      return qt?.turnover != null && Number.isFinite(Number(qt.turnover)) ? Number(qt.turnover) : null
    case 'pe':
      return qt?.pe != null && Number.isFinite(Number(qt.pe)) && Number(qt.pe) !== 0 ? Number(qt.pe) : null
    case 'rating': {
      const r = ratingMap.value[item.code] || ''
      return r ? RATING_RANK[r] ?? 0 : null
    }
    default:
      return null
  }
}

const displayRows = computed(() => {
  const rows = [...filtered.value]
  if (!sortKey.value) return rows
  const key = sortKey.value
  const dir = sortDir.value === 'asc' ? 1 : -1
  rows.sort((a, b) => {
    const va = sortValueOf(a, key)
    const vb = sortValueOf(b, key)
    if (va == null && vb == null) return 0
    if (va == null) return 1
    if (vb == null) return -1
    if (typeof va === 'string' && typeof vb === 'string') return va.localeCompare(vb, 'zh-CN') * dir
    return (Number(va) - Number(vb)) * dir
  })
  return rows
})

const allSelected = computed(() => displayRows.value.length > 0 && selected.value.length === displayRows.value.length)
const someSelected = computed(() => selected.value.length > 0 && selected.value.length < displayRows.value.length)

watchEffect(() => {
  if (selectAllRef.value) selectAllRef.value.indeterminate = someSelected.value
})

const allCodes = computed(() => items.value.map((i) => i.code))

function toggleSort(key: Exclude<SortKey, ''>): void {
  if (sortKey.value !== key) {
    sortKey.value = key
    sortDir.value = key === 'name' ? 'asc' : 'desc'
  } else if (key === 'name') {
    if (sortDir.value === 'asc') sortDir.value = 'desc'
    else {
      sortKey.value = ''
      sortDir.value = 'asc'
    }
  } else if (sortDir.value === 'desc') {
    sortDir.value = 'asc'
  } else {
    sortKey.value = ''
    sortDir.value = 'desc'
  }
}

function fmtTurnoverRate(v: unknown): string {
  if (v == null || v === '') return '—'
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0) return '—'
  return fmtPct(n, 2, false)
}

function fmtPe(v: unknown): string {
  if (v == null || v === '') return '—'
  const n = Number(v)
  if (!Number.isFinite(n) || n === 0) return '—'
  return n.toFixed(1)
}

async function load(opts: { silent?: boolean } = {}): Promise<void> {
  const seq = ++loadSeq
  if (!opts.silent) loading.value = true
  try {
    const [r, ind, theses] = await Promise.all([
      get<any>('/watchlist'),
      get<any[]>('/watchlist/industries'),
      get<any[]>('/cognitive/theses').catch(() => [] as any[])
    ])
    if (seq !== loadSeq) return
    items.value = r.items || []
    groups.value = r.groups || []
    industries.value = ind || []
    const rMap: Record<string, string> = {}
    for (const t of Array.isArray(theses) ? theses : []) {
      if (t?.code && t?.rating) rMap[String(t.code)] = String(t.rating)
    }
    ratingMap.value = rMap
    // Drop stale selections for items that no longer exist.
    const validIds = new Set(items.value.map((i) => i.id))
    selected.value = selected.value.filter((id) => validIds.has(id))
    await loadQuotes()
  } catch (e) {
    if (seq === loadSeq) toast((e as Error).message || '加载自选失败', 'error')
  } finally {
    if (seq === loadSeq && !opts.silent) loading.value = false
  }
}

async function loadQuotes(): Promise<void> {
  const codes = allCodes.value
  if (!codes.length) return
  const seq = ++quotesSeq
  const chunks: string[][] = []
  for (let i = 0; i < codes.length; i += 40) chunks.push(codes.slice(i, i + 40))
  const settled = await Promise.allSettled(
    chunks.map((c) => get<any[]>(`/market/quotes?codes=${c.join(',')}`))
  )
  if (seq !== quotesSeq) return
  const map: Record<string, any> = { ...quotes.value }
  let failedChunks = 0
  settled.forEach((res, idx) => {
    if (res.status === 'fulfilled' && Array.isArray(res.value)) {
      for (const qt of res.value) map[qt.code] = { ...qt, stale: !!qt.stale }
    } else {
      failedChunks += 1
      for (const c of chunks[idx]) {
        if (map[c]) map[c] = { ...map[c], stale: true, refreshFailed: true }
      }
    }
  })
  quotes.value = map
  if (failedChunks > 0) {
    toast(
      failedChunks === chunks.length
        ? '行情刷新失败，当前显示为上次缓存报价'
        : `部分行情刷新失败（${failedChunks}/${chunks.length} 组），已标为缓存报价`,
      'warn'
    )
  }
}

function toggleAll(): void {
  if (allSelected.value) selected.value = []
  else selected.value = displayRows.value.map((i) => i.id)
}

function toggleOne(id: number): void {
  if (selected.value.includes(id)) selected.value = selected.value.filter((x) => x !== id)
  else selected.value = [...selected.value, id]
}

async function removeOne(item: any): Promise<void> {
  if (removing.value) return
  const yes = await confirmDialog({
    title: '移出自选？',
    message: `${item.name || item.code} 将从自选池移除。`,
    confirmText: '移除',
    danger: true
  })
  if (!yes) return
  removing.value = true
  try {
    await del(`/watchlist/${item.id}`)
    toast('已移出自选', 'success')
    await load({ silent: true })
  } catch (e) {
    toast((e as Error).message || '移出自选失败', 'error')
  } finally {
    removing.value = false
  }
}

async function batchRemove(): Promise<void> {
  if (!selected.value.length || removing.value) return
  const targets = [...selected.value]
  const yes = await confirmDialog({
    title: `移除 ${targets.length} 个自选？`,
    message: '只影响自选池，不删除股票元数据或持仓。',
    confirmText: '移除',
    danger: true
  })
  if (!yes) return
  removing.value = true
  try {
    for (const id of targets) await del(`/watchlist/${id}`)
    selected.value = []
    toast(`已批量移除 ${targets.length} 个自选`, 'success')
    await load({ silent: true })
  } catch (e) {
    toast((e as Error).message || '批量移除失败', 'error')
    await load({ silent: true })
  } finally {
    removing.value = false
  }
}

function openAdd(): void {
  addCode.value = ''
  addCodes.value = ''
  addGroup.value = group.value || groups.value[0]?.group_name || '默认'
  addNote.value = ''
  addMode.value = 'one'
  addOpen.value = true
}

async function add(): Promise<void> {
  if (adding.value) return
  adding.value = true
  try {
    let resp: any
    if (addMode.value === 'one') {
      if (!addCode.value) throw new Error('请选择标的')
      resp = await post<any>('/watchlist', { codes: [addCode.value], group: addGroup.value, note: addNote.value })
    } else {
      const codes = addCodes.value
        .split(/[,，\s\n]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      if (!codes.length) throw new Error('请输入至少一个代码')
      resp = await post<any>('/watchlist', { codes, group: addGroup.value, note: addNote.value })
    }
    const added = Number(resp?.added ?? 0)
    const dups = Array.isArray(resp?.duplicates) ? resp.duplicates.length : 0
    const inv = Array.isArray(resp?.invalid) ? resp.invalid : []
    const parts: string[] = []
    if (added > 0) parts.push(`新增 ${added} 只`)
    if (dups > 0) parts.push(`保留已有 ${dups} 只（未覆盖原分组与备注）`)
    if (inv.length > 0) parts.push(`未识别 ${inv.length} 项：${inv.map((x: any) => x.raw).slice(0, 4).join('、')}`)
    toast(parts.join('，') || '已加入自选', inv.length > 0 || (added === 0 && dups > 0) ? 'warn' : 'success')
    addOpen.value = false
    await load({ silent: true })
  } catch (e) {
    toast((e as Error).message || '添加自选失败', 'error')
  } finally {
    adding.value = false
  }
}

function openEdit(item: any): void {
  editItem.value = item
  editForm.value = { group: item.group_name || '默认', note: item.note || '' }
  editOpen.value = true
}

async function saveEdit(): Promise<void> {
  if (!editItem.value || savingEdit.value) return
  savingEdit.value = true
  try {
    await put(`/watchlist/${editItem.value.id}`, editForm.value)
    toast('已更新', 'success')
    editOpen.value = false
    await load({ silent: true })
  } catch (e) {
    toast((e as Error).message || '保存失败', 'error')
  } finally {
    savingEdit.value = false
  }
}

async function move(item: any, dir: -1 | 1): Promise<void> {
  if (sortKey.value) return
  const list = [...filtered.value]
  const idx = list.findIndex((i) => i.id === item.id)
  const to = idx + dir
  if (to < 0 || to >= list.length) return
  ;[list[idx], list[to]] = [list[to], list[idx]]
  const visible = new Set(list.map((i) => i.id))
  let cursor = 0
  const merged = items.value.map((i) => (visible.has(i.id) ? list[cursor++] : i))
  const prevItems = items.value
  items.value = merged
  try {
    await post('/watchlist/reorder', { ids: merged.map((i) => i.id) })
  } catch (e) {
    items.value = prevItems
    toast((e as Error).message || '调整排序失败', 'error')
  }
}

watch(group, () => (selected.value = []))
watch(q, () => {
  if (timer) window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    selected.value = []
    timer = null
  }, 100)
})

function refreshOnVisible(): void {
  if (document.hidden) return
  void loadQuotes()
}

function quotePollMs(): number {
  const sec = Number(state.settings?.app?.quoteRefreshSec ?? 10)
  if (!Number.isFinite(sec) || sec <= 0) return 10_000
  return Math.max(3, Math.min(120, sec)) * 1000
}

function startQuotePoll(): void {
  if (poll) window.clearInterval(poll)
  poll = window.setInterval(() => {
    if (!document.hidden) void loadQuotes()
  }, quotePollMs())
}

watch(
  () => state.settings?.app?.quoteRefreshSec,
  () => {
    if (poll != null) startQuotePoll()
  }
)

onMounted(async () => {
  await load()
  startQuotePoll()
  document.addEventListener('visibilitychange', refreshOnVisible)
})

onBeforeUnmount(() => {
  loadSeq++
  quotesSeq++
  if (timer) window.clearTimeout(timer)
  timer = null
  if (poll) window.clearInterval(poll)
  poll = null
  document.removeEventListener('visibilitychange', refreshOnVisible)
})
</script>

<template>
  <div class="ws-frame watch-ws">
    <WorkspaceSubnav title="行情研判" :tabs="marketTabs(route, items.length)">
      <template #actions>
        <div class="row watch-search">
          <Search :size="13" class="muted" />
          <input v-model="q" class="input" style="width: 170px; height: 28px" placeholder="筛选自选…" />
        </div>
        <select v-model="group" class="select" style="width: 130px; height: 28px">
          <option value="">全部 {{ items.length }}</option>
          <option v-for="g in groups" :key="g.group_name" :value="g.group_name">{{ g.group_name }} {{ g.count }}</option>
        </select>
        <button v-if="selected.length" type="button" class="btn btn-sm btn-danger" :disabled="removing" @click="batchRemove">
          <Trash2 :size="13" /> 批量移除 {{ selected.length }}
        </button>
        <button type="button" class="btn btn-sm" :disabled="loading" @click="load()">
          <RefreshCw :size="13" :class="{ spin: loading }" /> 刷新
        </button>
        <button type="button" class="btn btn-sm btn-primary" @click="openAdd"><Plus :size="13" /> 添加自选</button>
      </template>
    </WorkspaceSubnav>

    <div class="split-shell watch-layout">
      <div class="ws-pane split-main">
        <div class="ws-pane-head">
          <div class="card-title">自选池</div>
          <span class="badge flat">{{ displayRows.length }}</span>
          <span v-if="sortKey" class="tiny faint">· 点击表头可恢复手动排序</span>
          <span class="spacer"></span>
          <span class="tiny faint">点击标的进入研判台</span>
        </div>
        <div v-if="loading && !items.length" class="loading"><span class="spinner"></span> 加载自选…</div>
        <div v-else class="ws-pane-scroll">
          <table v-if="displayRows.length" class="tbl watch-tbl">
            <thead>
              <tr>
                <th style="width: 30px">
                  <input
                    ref="selectAllRef"
                    type="checkbox"
                    aria-label="全选"
                    :checked="allSelected"
                    @change="toggleAll"
                  />
                </th>
                <th>
                  <button type="button" class="sort-btn" :class="{ on: sortKey === 'name' }" @click="toggleSort('name')">
                    <span>名称/代码</span>
                    <ChevronUp v-if="sortKey === 'name' && sortDir === 'asc'" :size="12" />
                    <ChevronDown v-else-if="sortKey === 'name'" :size="12" />
                    <ArrowUpDown v-else :size="11" class="sort-idle" />
                  </button>
                </th>
                <th>分组</th>
                <th class="right">
                  <button type="button" class="sort-btn right" :class="{ on: sortKey === 'price' }" @click="toggleSort('price')">
                    <span>最新价</span>
                    <ChevronUp v-if="sortKey === 'price' && sortDir === 'asc'" :size="12" />
                    <ChevronDown v-else-if="sortKey === 'price'" :size="12" />
                    <ArrowUpDown v-else :size="11" class="sort-idle" />
                  </button>
                </th>
                <th class="right">
                  <button type="button" class="sort-btn right" :class="{ on: sortKey === 'changePct' }" @click="toggleSort('changePct')">
                    <span>涨跌幅</span>
                    <ChevronUp v-if="sortKey === 'changePct' && sortDir === 'asc'" :size="12" />
                    <ChevronDown v-else-if="sortKey === 'changePct'" :size="12" />
                    <ArrowUpDown v-else :size="11" class="sort-idle" />
                  </button>
                </th>
                <th class="right">
                  <button type="button" class="sort-btn right" :class="{ on: sortKey === 'amount' }" @click="toggleSort('amount')">
                    <span>成交额</span>
                    <ChevronUp v-if="sortKey === 'amount' && sortDir === 'asc'" :size="12" />
                    <ChevronDown v-else-if="sortKey === 'amount'" :size="12" />
                    <ArrowUpDown v-else :size="11" class="sort-idle" />
                  </button>
                </th>
                <th class="right">
                  <button type="button" class="sort-btn right" :class="{ on: sortKey === 'turnover' }" @click="toggleSort('turnover')">
                    <span>换手率</span>
                    <ChevronUp v-if="sortKey === 'turnover' && sortDir === 'asc'" :size="12" />
                    <ChevronDown v-else-if="sortKey === 'turnover'" :size="12" />
                    <ArrowUpDown v-else :size="11" class="sort-idle" />
                  </button>
                </th>
                <th class="right">
                  <button type="button" class="sort-btn right" :class="{ on: sortKey === 'pe' }" @click="toggleSort('pe')">
                    <span>PE(TTM)</span>
                    <ChevronUp v-if="sortKey === 'pe' && sortDir === 'asc'" :size="12" />
                    <ChevronDown v-else-if="sortKey === 'pe'" :size="12" />
                    <ArrowUpDown v-else :size="11" class="sort-idle" />
                  </button>
                </th>
                <th class="center">
                  <button type="button" class="sort-btn center" :class="{ on: sortKey === 'rating' }" @click="toggleSort('rating')">
                    <span>AI评级</span>
                    <ChevronUp v-if="sortKey === 'rating' && sortDir === 'asc'" :size="12" />
                    <ChevronDown v-else-if="sortKey === 'rating'" :size="12" />
                    <ArrowUpDown v-else :size="11" class="sort-idle" />
                  </button>
                </th>
                <th class="col-note">备注</th>
                <th class="right">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(item, idx) in displayRows" :key="item.id">
                <td>
                  <input
                    type="checkbox"
                    :aria-label="`选择 ${item.name || item.code}`"
                    :checked="selected.includes(item.id)"
                    @change="toggleOne(item.id)"
                  />
                </td>
                <td>
                  <button type="button" class="stock-btn" @click="router.push('/chart/' + item.code)">
                    <span class="stock-name-row">
                      <span class="stock-name">{{ item.name || quotes[item.code]?.name || item.code }}</span>
                      <span v-if="heldCodes.has(item.code)" class="held-pill">持仓</span>
                      <i v-if="quotes[item.code]?.stale" class="dot amber" title="缓存行情"></i>
                    </span>
                    <span class="stock-code">{{ item.code }}</span>
                  </button>
                </td>
                <td><span class="tag nowrap">{{ item.group_name }}</span></td>
                <td class="right num">{{ quotes[item.code] ? fmtPrice(quotes[item.code].price, item.code) : '—' }}</td>
                <td class="right num" :class="quotes[item.code] ? pnlClass(quotes[item.code].changePct) : 'flat'">
                  {{ quotes[item.code] ? fmtPct(quotes[item.code].changePct) : '—' }}
                </td>
                <td class="right num muted nowrap">{{ quotes[item.code]?.amount ? fmtCompact(quotes[item.code].amount) : '—' }}</td>
                <td class="right num muted nowrap">{{ fmtTurnoverRate(quotes[item.code]?.turnover) }}</td>
                <td class="right num muted nowrap">{{ fmtPe(quotes[item.code]?.pe) }}</td>
                <td class="center nowrap">
                  <RatingBadge v-if="ratingMap[item.code]" :rating="ratingMap[item.code]" compact />
                  <span v-else class="faint tiny">—</span>
                </td>
                <td class="muted small note-cell col-note" :title="item.note || ''">{{ item.note || '—' }}</td>
                <td class="right nowrap">
                  <button
                    type="button"
                    class="icon-btn"
                    :disabled="!!sortKey || idx === 0"
                    :title="sortKey ? '按自定义排序时不可调整手动顺序' : '上移'"
                    aria-label="上移"
                    @click="move(item, -1)"
                  >
                    <ArrowUp :size="13" />
                  </button>
                  <button
                    type="button"
                    class="icon-btn"
                    :disabled="!!sortKey || idx === displayRows.length - 1"
                    :title="sortKey ? '按自定义排序时不可调整手动顺序' : '下移'"
                    aria-label="下移"
                    @click="move(item, 1)"
                  >
                    <ArrowDown :size="13" />
                  </button>
                  <button type="button" class="icon-btn" title="编辑" aria-label="编辑" @click="openEdit(item)">
                    <Edit3 :size="13" />
                  </button>
                  <button type="button" class="icon-btn" :disabled="removing" title="移除" aria-label="移除" @click="removeOne(item)">
                    <Trash2 :size="13" />
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
          <EmptyState
            v-else
            :icon="Star"
            :title="items.length ? '没有匹配的自选标的' : '自选池为空'"
            :description="items.length ? '请调整筛选词或分组条件。' : '添加关注股票、ETF 或指数，实时追踪行情与 AI 评级。'"
          >
            <button v-if="!items.length" type="button" class="btn btn-primary btn-sm" @click="openAdd">
              <Plus :size="13" /> 添加自选
            </button>
          </EmptyState>
        </div>
      </div>

      <SplitHandle
        v-if="!distPane.collapsed.value"
        side="right"
        :dragging="distPane.dragging.value"
        title="拖动调整行业分布栏宽度 · 双击重置 · 方向键微调"
        @dragstart="distPane.startDrag"
        @reset="distPane.reset"
        @keydown="distPane.onKeydown"
      />

      <aside
        class="ws-pane split-pane watch-dist-pane"
        :class="{
          animating: !distPane.dragging.value,
          'is-collapsed': distPane.collapsed.value
        }"
        :style="{ width: distPane.styleWidth.value }"
        :aria-hidden="distPane.collapsed.value ? 'true' : undefined"
      >
        <div class="watch-dist-inner" :style="{ width: distPane.size.value + 'px' }">
          <div class="ws-pane-head dist-head">
            <div class="card-title ellipsis">行业与分组分布</div>
            <span class="spacer"></span>
            <button
              type="button"
              class="icon-btn pane-collapse-btn"
              title="收起行业分布"
              aria-label="收起行业分布"
              @click="distPane.collapse()"
            >
              <PanelRightClose :size="13" />
            </button>
          </div>
          <div class="ws-pane-scroll dist-scroll">
            <div class="dist-section">
              <div class="dist-title">行业分布</div>
              <div v-for="ind in industries" :key="ind.industry" class="watch-mini">
                <span class="grow small ellipsis">{{ ind.industry }}</span>
                <span class="num small faint">{{ ind.count }}</span>
                <div class="mini-bar"><i :style="{ width: Math.min(100, (ind.count / Math.max(1, industries[0]?.count || 1)) * 100) + '%' }"></i></div>
              </div>
              <EmptyState v-if="!industries.length" compact title="暂无行业数据" />
            </div>
            <div class="dist-section">
              <div class="dist-title">分组统计</div>
              <div v-for="g in groups" :key="g.group_name" class="watch-mini">
                <Star :size="12" class="faint" />
                <span class="grow small ellipsis">{{ g.group_name }}</span>
                <span class="num small faint">{{ g.count }}</span>
              </div>
              <EmptyState v-if="!groups.length" compact title="暂无分组" />
            </div>
          </div>
        </div>
      </aside>

      <PaneRestoreRail
        v-if="distPane.collapsed.value"
        class="watch-restore-rail"
        side="right"
        label="行业分布"
        @restore="distPane.expand()"
      />
    </div>

    <Modal :open="addOpen" title="添加自选" @close="addOpen = false">
      <div class="seg mb12">
        <button type="button" :class="{ on: addMode === 'one' }" @click="addMode = 'one'">单个添加</button>
        <button type="button" :class="{ on: addMode === 'batch' }" @click="addMode = 'batch'">批量添加</button>
      </div>
      <div class="col" style="gap: 12px">
        <div v-if="addMode === 'one'" class="field">
          <span class="field-label">标的</span>
          <StockSearchInput v-model="addCode" width="100%" @select="(s) => (addCode = s.code)" />
        </div>
        <div v-else class="field">
          <span class="field-label">代码列表（逗号 / 空格 / 换行分隔）</span>
          <textarea v-model="addCodes" class="textarea" rows="4" placeholder="如 sh600519、sz002179 或 600519"></textarea>
        </div>
        <div class="field">
          <span class="field-label">分组</span>
          <input v-model="addGroup" class="input" list="watch-groups" />
          <datalist id="watch-groups"><option v-for="g in groups" :key="g.group_name" :value="g.group_name" /></datalist>
        </div>
        <div class="field">
          <span class="field-label">备注</span>
          <input v-model="addNote" class="input" placeholder="观察逻辑、触发条件…" />
        </div>
      </div>
      <template #footer>
        <button type="button" class="btn" @click="addOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="adding" @click="add">
          {{ adding ? '添加中…' : '加入自选' }}
        </button>
      </template>
    </Modal>

    <Modal :open="editOpen" title="编辑自选" @close="editOpen = false">
      <div class="col" style="gap: 12px">
        <div class="field">
          <span class="field-label">分组</span>
          <input v-model="editForm.group" class="input" list="watch-groups" />
        </div>
        <div class="field">
          <span class="field-label">备注</span>
          <textarea v-model="editForm.note" class="textarea" rows="3"></textarea>
        </div>
      </div>
      <template #footer>
        <button type="button" class="btn" @click="editOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="savingEdit" @click="saveEdit">
          {{ savingEdit ? '保存中…' : '保存' }}
        </button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.watch-ws {
  height: 100%;
  min-height: 0;
  overflow: hidden !important;
}
.watch-layout {
  gap: 0;
}
.watch-dist-inner {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}
.dist-head {
  flex-wrap: nowrap;
  padding: 10px 12px;
  gap: 6px;
}
.pane-collapse-btn {
  width: 24px;
  height: 24px;
  flex: none;
  color: var(--faint);
}
.pane-collapse-btn:hover {
  color: var(--accent-2);
}
.watch-restore-rail {
  margin-left: 8px;
}
.watch-tbl th,
.watch-tbl td {
  padding-left: 7px;
  padding-right: 7px;
}
.watch-tbl th {
  white-space: nowrap;
}
.stock-name {
  white-space: nowrap;
}
.sort-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}
.sort-btn.right {
  justify-content: flex-end;
  width: 100%;
}
.sort-btn.center {
  justify-content: center;
  width: 100%;
}
.sort-btn:hover,
.sort-btn.on {
  color: var(--accent-2);
}
.sort-idle {
  opacity: 0.45;
}
.stock-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  padding: 2px 0;
  border: none;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.stock-btn:hover .stock-name {
  color: var(--accent-2);
}
.stock-name-row {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.held-pill {
  display: inline-flex;
  align-items: center;
  height: 16px;
  padding: 0 5px;
  border-radius: var(--r-xs);
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  color: var(--accent-2);
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;
}
.watch-search {
  gap: 6px;
}
.note-cell {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (max-width: 1480px) {
  .col-note {
    display: none;
  }
}
.dist-scroll {
  padding: 10px 12px;
}
.dist-section + .dist-section {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
.dist-title {
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--faint);
  margin-bottom: 7px;
}
.mini-bar {
  width: 66px;
  height: 4px;
  border-radius: 2px;
  background: var(--panel-3);
  overflow: hidden;
  flex: none;
}
.mini-bar i {
  display: block;
  height: 100%;
  background: var(--accent);
  border-radius: 2px;
}
@media (max-width: 1100px) {
  .watch-layout {
    flex-direction: column;
    gap: 10px;
  }
  .watch-layout :deep(.split-handle) {
    display: none;
  }
  .watch-dist-pane:not(.is-collapsed) {
    width: 100% !important;
    max-height: 220px;
  }
  .watch-dist-pane .watch-dist-inner {
    width: 100% !important;
  }
  .watch-dist-pane.is-collapsed {
    height: 0;
    border-width: 0;
  }
  .watch-restore-rail {
    margin-left: 0;
    width: 100%;
    height: 30px;
    flex-direction: row;
    justify-content: center;
    padding: 0 12px;
  }
  .watch-restore-rail :deep(.pane-restore-label) {
    writing-mode: horizontal-tb;
    letter-spacing: 0.08em;
  }
}
</style>
