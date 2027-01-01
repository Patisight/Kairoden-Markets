<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { CandlestickChart, ExternalLink, FlaskConical, Newspaper, PanelLeftClose, Radar, RefreshCw, Search, Trash2, Undo2 } from 'lucide-vue-next'
import MarkdownView from '../components/MarkdownView.vue'
import WorkspaceSubnav from '../components/WorkspaceSubnav.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import PaneRestoreRail from '@/components/ui/PaneRestoreRail.vue'
import SignalGradeBadge from '../components/ui/SignalGradeBadge.vue'
import SplitHandle from '@/components/ui/SplitHandle.vue'
import { useSplitPane } from '@/composables/useSplitPane'
import { researchTabs } from '../components/workspaceTabs'
import { del, get, post } from '../api'
import { confirmDialog, toast } from '../store'
import { openExternalUrl } from '../utils/desktop'
import { fmtDateTime, num } from '../utils/format'
import type { IntelRadarStats } from '../types/cognitive'

const route = useRoute()
const router = useRouter()
const listPane = useSplitPane({ storageKey: 'intel.list', defaultSize: 350, min: 250, max: 500, side: 'left' })
const category = ref('')
const grade = ref<'A' | 'B' | 'C' | ''>('')
const q = ref('')
const items = ref<any[]>([])
const total = ref(0)
const loading = ref(false)
const scanning = ref(false)
const mutating = ref(false)
const selected = ref<any>(null)
const showDeleted = ref(false)
const importanceMin = ref(0)
const gradeCounts = ref<Record<'A' | 'B' | 'C', number>>({ A: 0, B: 0, C: 0 })
const radarStats = ref<IntelRadarStats | null>(null)

let timer: number | null = null
let loadSeq = 0
let countsSeq = 0
let detailSeq = 0

const categories = [
  { key: '', label: '全部' },
  { key: 'stock', label: '个股' },
  { key: 'sector', label: '行业' },
  { key: 'overall', label: '宏观' },
  { key: 'general', label: '综合' }
]

const gradeFilters: { key: 'A' | 'B' | 'C' | ''; label: string; hint: string }[] = [
  { key: '', label: '全部', hint: '不过滤分级' },
  { key: 'A', label: 'A级', hint: 'A级 · 财报、公告、政策与订单等可验证事实' },
  { key: 'B', label: 'B级', hint: 'B级 · 涨跌、资金流与盘面异动，默认降噪' },
  { key: 'C', label: 'C级', hint: 'C级 · 观点、评论与情绪化标题' }
]

function gradeOf(item: any): 'A' | 'B' | 'C' {
  const g = String(item?.signal_grade || 'A').toUpperCase()
  return g === 'B' || g === 'C' ? g : 'A'
}

function gradeHintLabel(g: string): string {
  return g === 'A' ? '核心事实' : g === 'B' ? '行情波动' : '情绪观点'
}

function categoryLabel(c: string): string {
  if (c === 'stock') return '个股'
  if (c === 'sector') return '行业'
  if (c === 'overall') return '宏观'
  return '综合'
}

const filtered = computed(() => items.value.filter((i) => num(i.importance) >= importanceMin.value))

const radarFunnel = computed(() => {
  const s = radarStats.value
  if (!s) return null
  const ls = s.lastScan
  const scannedAt = ls?.scannedAt ?? ls?.lastScanAt ?? s.lastScanAt ?? null
  const macroWires = ls?.macroWires ?? s.macroWires ?? 0
  const scannedCodes = ls?.scannedCodesCount ?? s.scannedCodesCount ?? 0
  const ingestedA = ls?.ingestedA ?? s.ingestedA ?? 0
  const filteredNoise = ls?.filteredNoise ?? s.filteredNoise ?? 0
  const duplicates = ls?.duplicates ?? s.duplicates ?? 0
  if (!scannedAt && !macroWires && !scannedCodes && !ingestedA && !filteredNoise && !duplicates) return null
  return {
    at: scannedAt,
    text: `宏观 ${macroWires} · 扫描 ${scannedCodes} 股 · 入库 A 级 ${ingestedA} · 过滤噪声 ${filteredNoise} · 去重 ${duplicates}`
  }
})

async function loadCounts(): Promise<void> {
  const seq = ++countsSeq
  try {
    const r = await get<{ A?: number; B?: number; C?: number; lastScan?: IntelRadarStats | null }>('/intel/stats')
    if (seq !== countsSeq) return
    gradeCounts.value = {
      A: Number(r?.A || 0),
      B: Number(r?.B || 0),
      C: Number(r?.C || 0)
    }
    if (r?.lastScan) radarStats.value = r.lastScan
  } catch {
    /* grade counts are advisory */
  }
}

async function load(append = false): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  void loadCounts()
  const offset = append ? items.value.length : 0
  try {
    const r = await get<any>(
      `/intel?category=${encodeURIComponent(category.value)}&grade=${encodeURIComponent(grade.value)}&importanceMin=${importanceMin.value || 0}&q=${encodeURIComponent(q.value)}&deleted=${showDeleted.value ? 1 : 0}&limit=120&offset=${offset}`
    )
    if (seq !== loadSeq) return
    const nextRows = r.items || []
    items.value = append ? [...items.value, ...nextRows] : nextRows
    total.value = Number(r.total || 0)
    if (r.stats) radarStats.value = r.stats as IntelRadarStats
    if (selected.value && !items.value.some((i) => i.id === selected.value?.id)) {
      selected.value = null
    } else if (!selected.value && items.value.length && !Number(route.query.id || 0)) {
      await open(items.value[0])
    }
  } catch (e) {
    if (seq === loadSeq) toast((e as Error).message || '加载资讯失败', 'error')
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function scanRadar(): Promise<void> {
  if (scanning.value) return
  scanning.value = true
  try {
    const r = await post<{ scannedCodes?: string[]; ingestedA?: number; filteredNoise?: number }>('/intel/scan')
    toast(
      `信号雷达：扫描 ${r.scannedCodes?.length || 0} 只核心标的 · 入库 A 级 ${r.ingestedA || 0} 条 · 过滤噪音 ${r.filteredNoise || 0} 条`,
      'success',
      6000
    )
    await load()
  } catch (e) {
    toast((e as Error).message || '信号雷达扫描失败', 'error', 7000)
  } finally {
    scanning.value = false
  }
}

async function open(item: any): Promise<void> {
  const seq = ++detailSeq
  try {
    const fetched = await get<any>(`/intel/${item.id}`)
    if (seq !== detailSeq) return
    selected.value = fetched
    void router.replace({ path: '/intel', query: { id: String(item.id) } })
  } catch (e) {
    if (seq === detailSeq) toast((e as Error).message || '读取资讯失败', 'error')
  }
}

async function openById(id: number): Promise<void> {
  const seq = ++detailSeq
  try {
    const fetched = await get<any>(`/intel/${id}`)
    if (seq !== detailSeq) return
    selected.value = fetched
  } catch {
    /* keep current selection when the deep link no longer exists */
  }
}

async function remove(): Promise<void> {
  if (!selected.value || mutating.value) return
  const yes = await confirmDialog({
    title: '删除这条资讯？',
    message: '软删除后可在“已删除”中恢复，不会物理清除。',
    confirmText: '删除',
    danger: true
  })
  if (!yes) return
  mutating.value = true
  try {
    await del(`/intel/${selected.value.id}`)
    toast('已软删除', 'success')
    selected.value = null
    await load()
  } catch (e) {
    toast((e as Error).message || '删除资讯失败', 'error')
  } finally {
    mutating.value = false
  }
}

async function restore(): Promise<void> {
  if (!selected.value || mutating.value) return
  mutating.value = true
  try {
    const id = selected.value.id
    await post(`/intel/${id}/restore`)
    toast('已恢复', 'success')
    selected.value = null
    await load()
  } catch (e) {
    toast((e as Error).message || '恢复资讯失败', 'error')
  } finally {
    mutating.value = false
  }
}

function onOpenLink(target: string): void {
  const raw = String(target || '').trim()
  if (!raw) return
  if (/^(sh|sz|bj|hk)\d{5,6}$/i.test(raw)) {
    void router.push(`/chart/${raw.toLowerCase()}`)
    return
  }
  void router.push('/brain?path=' + encodeURIComponent(raw))
}

function goStock(): void {
  if (selected.value?.stock_code) void router.push(`/chart/${selected.value.stock_code}`)
}

function goResearchAnalyze(): void {
  const item = selected.value
  if (!item?.stock_code) return
  void router.push({
    path: '/agent',
    query: {
      mode: 'aide',
      stock: item.stock_code,
      prompt: `请以独立研参视角评估这条资讯对 ${item.stock_name || item.stock_code}（${item.stock_code}）的影响：${item.title}。请核对来源与事实级别，判断是否触及基本面假设，并给出对认知台账的潜在修订方向与证伪条件。`
    }
  })
}

watch(q, () => {
  if (timer) window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    timer = null
    void load()
  }, 260)
})
watch(category, () => void load())
watch(grade, () => void load())
watch(importanceMin, () => void load())
watch(showDeleted, () => void load())
watch(
  () => route.query.id,
  async (value) => {
    const id = Number(value || 0)
    if (!id || id === selected.value?.id) return
    await openById(id)
  }
)

onMounted(async () => {
  const initialId = Number(route.query.id || 0)
  await load()
  if (initialId) await openById(initialId)
})

onBeforeUnmount(() => {
  loadSeq++
  countsSeq++
  detailSeq++
  if (timer) window.clearTimeout(timer)
  timer = null
})
</script>

<template>
  <div class="ws-frame intel-ws">
    <WorkspaceSubnav title="投研情报" :tabs="researchTabs(route)">
      <template #actions>
        <label class="check"><input v-model="showDeleted" type="checkbox" /> 已删除</label>
        <div class="seg">
          <button
            v-for="c in categories"
            :key="c.key"
            type="button"
            :class="{ on: category === c.key, accent: category === c.key }"
            @click="category = c.key"
          >
            {{ c.label }}
          </button>
        </div>
        <button type="button" class="btn btn-sm" :disabled="scanning" @click="scanRadar">
          <span v-if="scanning" class="spinner" style="width: 11px; height: 11px"></span>
          <Radar v-else :size="13" /> 扫描信号雷达
        </button>
        <button type="button" class="btn btn-sm" :disabled="loading" @click="load()">
          <RefreshCw :size="13" :class="{ spin: loading }" /> 刷新
        </button>
      </template>
    </WorkspaceSubnav>

    <div class="grade-bar">
      <span class="tiny faint">信号分级</span>
      <div class="seg">
        <button
          v-for="g in gradeFilters"
          :key="g.key"
          type="button"
          :class="{ on: grade === g.key, accent: grade === g.key }"
          :title="g.hint"
          @click="grade = g.key"
        >
          {{ g.label }}
          <span v-if="g.key" class="grade-count">{{ gradeCounts[g.key] }}</span>
        </button>
      </div>
      <span class="tiny faint">{{ gradeFilters.find((g) => g.key === grade)?.hint }}</span>
      <span class="spacer"></span>
      <span v-if="radarFunnel" class="radar-pill" :title="radarFunnel.at ? `上次扫描 ${fmtDateTime(radarFunnel.at)}` : '信号雷达漏斗'">
        <Radar :size="11" /> 防噪雷达
        <span class="radar-sep">·</span>
        {{ radarFunnel.text }}
      </span>
      <span v-else class="tiny faint">防噪雷达待命 · 尚未扫描</span>
    </div>

    <div class="split-page split-shell">
      <PaneRestoreRail
        v-if="listPane.collapsed.value"
        side="left"
        label="信号列表"
        :badge="total"
        class="restore-rail-left"
        @restore="listPane.expand()"
      />
      <div
        class="card list-pane split-pane"
        :class="{ 'is-collapsed': listPane.collapsed.value, animating: !listPane.dragging.value }"
        :style="{ width: listPane.styleWidth.value }"
      >
        <div class="card-head list-head">
          <Search :size="14" class="muted" />
          <input v-model="q" class="input grow min0" style="height: 28px" placeholder="搜索标题、摘要、正文、标签…" />
          <button
            type="button"
            class="icon-btn pane-collapse-btn"
            title="收起信号列表"
            aria-label="收起信号列表"
            @click="listPane.collapse()"
          >
            <PanelLeftClose :size="13" />
          </button>
        </div>
        <div class="list-meta">
          <span class="nowrap">共 {{ total }} 条（已载 {{ items.length }}）</span>
          <span class="tiny faint ellipsis">· 本地全文索引</span>
          <span class="spacer"></span>
          <select v-model.number="importanceMin" class="select importance-select" aria-label="重要度筛选">
            <option :value="0">全部重要度</option>
            <option :value="4">≥4</option>
            <option :value="5">5</option>
          </select>
        </div>
        <div v-if="loading && !items.length" class="loading"><span class="spinner"></span> 加载资讯…</div>
        <div v-else class="list-scroll">
          <button
            v-for="i in filtered"
            :key="i.id"
            type="button"
            class="list-item"
            :class="{ active: selected?.id === i.id }"
            @click="open(i)"
          >
            <div class="list-meta-row">
              <SignalGradeBadge :grade="gradeOf(i)" />
              <span v-if="i.deleted_at" class="badge danger" style="font-size: 10px; padding: 1px 4px">已删</span>
              <span class="list-cat">{{ categoryLabel(i.category) }}</span>
              <span v-if="i.stock_name" class="list-cat muted ellipsis">· {{ i.stock_name }}</span>
              <span v-if="i.sector" class="list-cat muted ellipsis">· {{ i.sector }}</span>
              <span class="spacer"></span>
              <span class="tiny faint nowrap">{{ (i.published_at || '').slice(0, 10) }}</span>
            </div>
            <div class="list-title">{{ i.title }}</div>
            <div class="list-summary">{{ i.summary }}</div>
          </button>
          <div v-if="items.length < total" class="row" style="justify-content: center; padding: 10px">
            <button type="button" class="btn btn-sm" :disabled="loading" @click="load(true)">
              {{ loading ? '加载中…' : `加载更多（剩 ${total - items.length} 条）` }}
            </button>
          </div>
          <EmptyState
            v-if="!filtered.length"
            compact
            :icon="Newspaper"
            title="没有符合条件的资讯"
            description="尝试放宽分类、分级或重要度筛选。"
          />
        </div>
      </div>

      <SplitHandle
        v-show="!listPane.collapsed.value"
        :dragging="listPane.dragging.value"
        :collapsed="listPane.collapsed.value"
        side="left"
        @dragstart="listPane.startDrag"
        @reset="listPane.reset"
        @keydown="listPane.onKeydown"
      />

      <div class="card detail-pane split-main">
        <template v-if="selected">
          <div class="card-head detail-head">
            <div class="grow min0">
              <div class="row wrap">
                <SignalGradeBadge :grade="gradeOf(selected)" />
                <span class="tiny muted">{{ gradeHintLabel(gradeOf(selected)) }}</span>
                <span class="badge accent">{{ categoryLabel(selected.category) }}</span>
                <button v-if="selected.stock_name" type="button" class="stock-cell-btn" @click="goStock">
                  <span class="stock-name">{{ selected.stock_name }}</span>
                  <span class="stock-code">{{ selected.stock_code }}</span>
                </button>
                <span class="spacer"></span>
                <span class="tiny faint">{{ fmtDateTime(selected.published_at || selected.created_at) }}</span>
              </div>
              <div class="detail-title">{{ selected.title }}</div>
            </div>
          </div>
          <div class="detail-body">
            <div class="detail-inner">
              <div class="row mb12 wrap">
                <span class="badge">重要度 {{ selected.importance }}</span>
                <span v-for="t in (selected.tags || '').split(/[,，]/).filter(Boolean)" :key="t" class="tag">{{ t }}</span>
                <span class="spacer"></span>
                <template v-if="selected.stock_code">
                  <button type="button" class="btn btn-sm" @click="goStock"><CandlestickChart :size="13" /> 个股研判台</button>
                  <button type="button" class="btn btn-sm" @click="goResearchAnalyze"><FlaskConical :size="13" /> 独立研参分析</button>
                </template>
                <button v-if="selected.source_url" type="button" class="btn btn-sm" @click="openExternalUrl(selected.source_url)">
                  <ExternalLink :size="13" /> 原文
                </button>
                <button v-if="selected.deleted_at" type="button" class="btn btn-sm" :disabled="mutating" @click="restore">
                  <Undo2 :size="13" /> 恢复
                </button>
                <button v-else type="button" class="btn btn-sm btn-danger" :disabled="mutating" @click="remove">
                  <Trash2 :size="13" /> 删除
                </button>
              </div>
              <div v-if="selected.deleted_at" class="notice danger mb12">
                已于 {{ selected.deleted_at }} 软删除：{{ selected.deleted_reason }}
              </div>
              <div v-if="selected.summary" class="notice mb12" style="line-height: 1.8">{{ selected.summary }}</div>
              <MarkdownView
                :content="selected.content || ''"
                @open="onOpenLink"
                @external="openExternalUrl"
              />
              <template v-if="selected.extended">
                <div class="section-title">延伸</div>
                <MarkdownView
                  :content="selected.extended"
                  @open="onOpenLink"
                  @external="openExternalUrl"
                />
              </template>
              <div class="tiny faint mt16">
                来源：{{ selected.source_name || '—' }} · 内容哈希 {{ String(selected.content_hash || '').slice(0, 12) }}
              </div>
            </div>
          </div>
        </template>
        <EmptyState
          v-else
          :icon="Newspaper"
          title="选择一条资讯"
          description="左侧列表支持全文搜索、分类与信号分级筛选。"
          class="pane-empty"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.intel-ws {
  height: 100%;
  min-height: 0;
  overflow: hidden !important;
}
.grade-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
  padding: 6px 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--panel);
}
.grade-count {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--faint);
  margin-left: 4px;
}
.radar-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border-radius: var(--r-pill);
  border: 1px solid var(--line);
  background: var(--bg-soft);
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
.radar-pill svg {
  color: var(--accent);
  flex: none;
}
.radar-sep {
  color: var(--faint);
}
.seg button.on .grade-count {
  color: var(--accent-2);
}
.split-page {
  flex: 1;
  min-height: 0;
  min-width: 0;
  height: auto;
  max-height: none;
  display: flex;
  align-items: stretch;
  gap: 0;
  overflow: hidden;
}
.list-pane {
  flex: none;
  max-width: 65%;
  height: 100%;
  min-height: 0;
  max-height: none;
  overflow: hidden;
}
.list-pane.is-collapsed {
  border-width: 0 !important;
  padding: 0 !important;
}
.detail-pane {
  flex: 1;
  min-width: 0;
  height: 100%;
  min-height: 0;
  max-height: none;
  overflow: hidden;
}
.list-head {
  padding: 8px 10px;
  gap: 6px;
  flex-wrap: nowrap;
}
.min0 {
  min-width: 0;
}
.pane-collapse-btn {
  width: 24px;
  height: 24px;
  flex: none;
}
.restore-rail-left {
  margin-right: 8px;
}
.list-meta {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--line);
  color: var(--faint);
  font-size: 11px;
  min-width: 0;
}
.importance-select {
  height: 22px;
  width: auto;
  min-width: 0;
  padding: 0 22px 0 7px;
  background-position: calc(100% - 12px) 9px, calc(100% - 7px) 9px;
  font-size: 11px;
  flex: none;
}
.list-scroll {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
}
.list-item {
  display: block;
  width: 100%;
  text-align: left;
  background: transparent;
  border: none;
  border-bottom: 1px solid var(--line);
  padding: 12px 16px;
  cursor: pointer;
  color: var(--text-2);
}
.list-item:hover {
  background: var(--panel-2);
}
.list-item.active {
  background: var(--accent-soft);
  box-shadow: inset 2px 0 0 var(--accent);
}
.list-meta-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.list-cat {
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
}
.list-cat.muted {
  color: var(--faint);
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
}
.list-title {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text);
  margin-top: 6px;
  line-height: 1.5;
}
.list-summary {
  font-size: 11px;
  color: var(--muted);
  margin: 4px 0 0;
  line-height: 1.55;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.detail-head {
  align-items: flex-start;
}
.stock-cell-btn {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  padding: 2px 7px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  background: var(--panel-2);
  color: var(--text);
  cursor: pointer;
}
.stock-cell-btn:hover {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-2);
}
.detail-title {
  font-size: 18px;
  font-weight: 650;
  line-height: 1.45;
  margin-top: 8px;
  color: var(--text);
}
.detail-body {
  flex: 1;
  min-height: 0;
  width: 100%;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.detail-inner {
  width: 100%;
  max-width: 76ch;
  margin: 0 auto;
  padding: 20px 26px 32px;
  line-height: 1.72;
}
.pane-empty {
  flex: 1;
}
</style>
