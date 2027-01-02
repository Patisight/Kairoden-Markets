<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowUpRight,
  ExternalLink,
  FileText,
  FlaskConical,
  FolderOpen,
  List,
  Maximize2,
  MessageSquare,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Search,
  Sparkles
} from 'lucide-vue-next'
import DeepReportModal from '../components/DeepReportModal.vue'
import MarkdownView from '../components/MarkdownView.vue'
import Modal from '../components/Modal.vue'
import ReportToc, { type TocHeading } from '../components/ReportToc.vue'
import WorkspaceSubnav from '../components/WorkspaceSubnav.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import PaneRestoreRail from '@/components/ui/PaneRestoreRail.vue'
import RatingBadge from '../components/ui/RatingBadge.vue'
import SplitHandle from '@/components/ui/SplitHandle.vue'
import { useSplitPane } from '@/composables/useSplitPane'
import { researchTabs } from '../components/workspaceTabs'
import { get, post } from '../api'
import { toast } from '../store'
import { openExternalUrl, openLocalPath } from '../utils/desktop'
import { fmtDateTime } from '../utils/format'
import type { DeepReportDetail, DeepReportSummary } from '../types/cognitive'

const route = useRoute()
const router = useRouter()
const listPane = useSplitPane({ storageKey: 'research.list', defaultSize: 330, min: 240, max: 480, side: 'left' })

type Scope = 'all' | 'stock' | 'industry'

const mode = ref<'reports' | 'drafts'>('reports')
const scope = ref<Scope>('all')
const q = ref('')
const reports = ref<DeepReportSummary[]>([])
const counts = ref({ all: 0, stock: 0, industry: 0 })
const loading = ref(false)
const selected = ref<DeepReportDetail | null>(null)
const modalOpen = ref(false)

const editOpen = ref(false)
const saving = ref(false)
const form = reactive({
  category: 'macro',
  title: '',
  summary: '',
  content: '',
  conclusions: '',
  risks: '',
  related_codes: '',
  tags: '',
  importance: 3,
  source_name: '',
  source_url: ''
})

const drafts = ref<any[]>([])
const draftsLoading = ref(false)
const draftSelected = ref<any>(null)
const draftDoc = ref<any>(null)
const draftLoading = ref(false)

// Inline reading pane TOC + responsive width tracking
const TOC_PREF_KEY = 'kairoden.research.tocOpen'
const readingHostRef = ref<HTMLElement | null>(null)
const readingScrollRef = ref<HTMLElement | null>(null)
const draftScrollRef = ref<HTMLElement | null>(null)
const toc = ref<TocHeading[]>([])
const tocActiveId = ref('')
const tocOpen = ref<boolean>((() => {
  try {
    return localStorage.getItem(TOC_PREF_KEY) !== 'false'
  } catch {
    return true
  }
})())
const readingWidth = ref(1000)
const tocDocked = computed(() => readingWidth.value >= 960)
const showToc = computed(() => toc.value.length >= 2 && tocOpen.value)
let resizeObserver: ResizeObserver | null = null

function toggleToc(): void {
  tocOpen.value = !tocOpen.value
  try {
    localStorage.setItem(TOC_PREF_KEY, String(tocOpen.value))
  } catch {
    /* ignore */
  }
}

function activeScrollEl(): HTMLElement | null {
  return mode.value === 'drafts' ? draftScrollRef.value : readingScrollRef.value
}

async function buildToc(): Promise<void> {
  await nextTick()
  const pane = activeScrollEl()
  const root = pane?.querySelector('.md') as HTMLElement | null
  if (!root) {
    toc.value = []
    tocActiveId.value = ''
    return
  }
  const prefix = mode.value === 'drafts' ? 'rv-draft' : 'rv-rep'
  const headings = Array.from(root.querySelectorAll<HTMLElement>('h1, h2, h3'))
  toc.value = headings
    .map((el, index) => {
      const id = `${prefix}-sec-${index}`
      el.id = id
      return {
        id,
        level: Number(el.tagName.substring(1)),
        text: (el.textContent || '').replace(/\s+/g, ' ').trim()
      }
    })
    .filter((h) => h.text.length > 0)
  tocActiveId.value = toc.value[0]?.id || ''
}

function onReadingScroll(): void {
  const pane = activeScrollEl()
  if (!pane || !toc.value.length) return
  const paneTop = pane.getBoundingClientRect().top
  let current = toc.value[0]?.id || ''
  for (const h of toc.value) {
    const el = document.getElementById(h.id)
    if (!el) continue
    if (el.getBoundingClientRect().top - paneTop <= 84) current = h.id
    else break
  }
  tocActiveId.value = current
}

function jumpToHeading(id: string): void {
  const pane = activeScrollEl()
  const el = document.getElementById(id)
  if (!pane || !el) return
  const offset = el.getBoundingClientRect().top - pane.getBoundingClientRect().top
  pane.scrollTo({ top: pane.scrollTop + offset - 20, behavior: 'smooth' })
  tocActiveId.value = id
}

function bindResizeObserver(): void {
  resizeObserver?.disconnect()
  const el = readingHostRef.value
  if (!el || typeof ResizeObserver === 'undefined') return
  readingWidth.value = el.getBoundingClientRect().width || readingWidth.value
  resizeObserver = new ResizeObserver((entries) => {
    const w = entries[0]?.contentRect?.width
    if (w && Number.isFinite(w)) readingWidth.value = w
  })
  resizeObserver.observe(el)
}

let timer: number | null = null
let reportsSeq = 0
let detailSeq = 0
let draftSeq = 0

const subnavTabs = computed(() => researchTabs(route, { research: counts.value.all }))

const fiveSteps = computed(() => selected.value?.fiveSteps || null)
const overall = computed(() => String(fiveSteps.value?.overall || '').trim())
const stepCards = computed(() =>
  [
    { label: '财务排雷', value: String(fiveSteps.value?.fundamental || '').trim() },
    { label: '行业板块', value: String(fiveSteps.value?.sector || '').trim() },
    { label: '供需 / 产业链', value: String(fiveSteps.value?.supplyChain || '').trim() },
    { label: '链上位置', value: String(fiveSteps.value?.chainPosition || '').trim() }
  ].filter((c) => c.value.length > 0)
)
const hasFive = computed(() => overall.value.length > 0 || stepCards.value.length > 0)
const conclusions = computed(() => String(selected.value?.conclusions || '').trim())
const risks = computed(() => String(selected.value?.risks || '').trim())
const hasSummaryBoxes = computed(() => conclusions.value.length > 0 || risks.value.length > 0)

function isMacro(item: DeepReportSummary | DeepReportDetail | null | undefined): boolean {
  const sub = String(item?.subCategory || '').toLowerCase()
  return item?.scope === 'industry' && (sub.includes('macro') || sub.includes('strategy') || sub.includes('宏观') || sub.includes('策略'))
}

function scopeLabel(item: DeepReportSummary | DeepReportDetail | null | undefined): string {
  if (item?.scope === 'stock') return '个股深研'
  return isMacro(item) ? '宏观策略' : '行业研报'
}

function charLabel(n: number | null | undefined): string {
  const value = Number(n || 0)
  if (!value) return ''
  const k = value / 1000
  return k >= 1 ? `${k.toFixed(1)} 千字` : `${value} 字`
}

function summaryOf(item: DeepReportSummary): string {
  return String(item.summary || item.conclusions || '暂无摘要，点击阅读完整研报。')
}

function pickScope(next: Scope): void {
  mode.value = 'reports'
  scope.value = next
}

function showDrafts(): void {
  mode.value = 'drafts'
  void loadDrafts()
}

function syncQuery(item: DeepReportSummary | DeepReportDetail): void {
  if (
    String(route.query.uid || '') === item.uid &&
    Number(route.query.id || 0) === Number(item.id) &&
    String(route.query.sourceType || '') === item.sourceType
  ) {
    return
  }
  void router.replace({
    path: '/research',
    query: { ...route.query, id: String(item.id), sourceType: item.sourceType, uid: item.uid }
  })
}

async function loadReports(autoOpen = true): Promise<void> {
  const seq = ++reportsSeq
  loading.value = true
  try {
    const r = await get<{ items: DeepReportSummary[]; counts: { all: number; stock: number; industry: number } }>(
      `/deep-reports?scope=${scope.value}&q=${encodeURIComponent(q.value)}&limit=150`
    )
    if (seq !== reportsSeq) return
    reports.value = r.items
    counts.value = r.counts
    if (autoOpen && reports.value.length) {
      const current = selected.value
      const stillVisible = !!current && r.items.some((i) => i.uid === current.uid)
      if (!stillVisible) await openReport(r.items[0])
    }
    if (autoOpen && !reports.value.length) selected.value = null
  } catch (e) {
    if (seq === reportsSeq) toast((e as Error).message || '加载深度研报失败', 'error')
  } finally {
    if (seq === reportsSeq) loading.value = false
  }
}

async function openReportByRef(sourceType: 'stock_eval' | 'research', id: number, updateQuery = true): Promise<boolean> {
  const seq = ++detailSeq
  try {
    const fetched = await get<DeepReportDetail>(`/deep-reports/${sourceType}/${id}`)
    if (seq !== detailSeq) return false
    selected.value = fetched
    if (updateQuery) syncQuery(fetched)
    return true
  } catch (e) {
    if (seq === detailSeq) toast((e as Error).message || '加载研报详情失败', 'error')
    return false
  }
}

async function openReport(item: DeepReportSummary): Promise<void> {
  await openReportByRef(item.sourceType, item.id, true)
}

function parseUid(uid: string): { sourceType: 'stock_eval' | 'research'; id: number } | null {
  const m = uid.match(/^(eval|stock_eval|research):(\d+)$/)
  if (!m) return null
  const st = m[1] === 'research' ? 'research' : 'stock_eval'
  return { sourceType: st, id: Number(m[2]) }
}

async function resolveDeepLink(): Promise<boolean> {
  const uid = String(route.query.uid || '').trim()
  const rawSourceType = String(route.query.sourceType || '').trim()
  const sourceTypeHint: 'stock_eval' | 'research' | null =
    rawSourceType === 'stock_eval' || rawSourceType === 'research' ? rawSourceType : null
  const id = Number(route.query.id || 0)

  // 1) Exact match in loaded list
  let target = uid ? reports.value.find((i) => i.uid === uid) : undefined
  if (!target && sourceTypeHint && id) {
    target = reports.value.find((i) => i.sourceType === sourceTypeHint && Number(i.id) === id)
  }
  if (!target && !sourceTypeHint && id) {
    target = reports.value.find((i) => Number(i.id) === id)
  }
  if (target) {
    return openReportByRef(target.sourceType, target.id, false)
  }

  // 2) Fallback direct fetch for reports beyond limit=150
  const parsed = uid ? parseUid(uid) : null
  if (parsed) {
    return openReportByRef(parsed.sourceType, parsed.id, false)
  }
  if (sourceTypeHint && id) {
    return openReportByRef(sourceTypeHint, id, false)
  }
  if (id) {
    // Avoid blind collision: try research then stock_eval silently.
    const seq = ++detailSeq
    for (const st of ['research', 'stock_eval'] as const) {
      try {
        const fetched = await get<DeepReportDetail>(`/deep-reports/${st}/${id}`)
        if (seq !== detailSeq) return false
        selected.value = fetched
        return true
      } catch {
        /* try next source type */
      }
    }
  }
  return false
}

async function restoreFromQuery(): Promise<void> {
  const resolved = await resolveDeepLink()
  if (!resolved && reports.value.length) await openReport(reports.value[0])
}

function openNew(): void {
  form.category = scope.value === 'stock' ? 'stock' : 'macro'
  form.title = ''
  form.summary = ''
  form.content = ''
  form.conclusions = ''
  form.risks = ''
  form.related_codes = ''
  form.tags = ''
  form.importance = 3
  form.source_name = ''
  form.source_url = ''
  editOpen.value = true
}

async function save(): Promise<void> {
  if (saving.value) return
  if (!form.title.trim()) {
    toast('请填写研报标题', 'warn')
    return
  }
  if (form.content.trim().length < 50) {
    toast('正文至少 50 字', 'warn')
    return
  }
  if (form.conclusions.trim().length < 10) {
    toast('请写清核心结论', 'warn')
    return
  }
  if (form.risks.trim().length < 5) {
    toast('请写清风险提示', 'warn')
    return
  }
  saving.value = true
  try {
    const r = await post<{ id: number }>('/research', { ...form })
    toast('研报已入库', 'success')
    editOpen.value = false
    mode.value = 'reports'
    scope.value = 'all'
    q.value = ''
    await loadReports(false)
    await openReportByRef('research', r.id, true)
  } catch (e) {
    toast((e as Error).message || '保存研报失败', 'error')
  } finally {
    saving.value = false
  }
}

function discussSelected(): void {
  const item = selected.value
  if (!item) return
  const target = item.stockName ? `，标的 ${item.stockName}${item.stockCode ? ` ${item.stockCode}` : ''}` : ''
  const prompt = `我刚读完这篇${scopeLabel(item)}《${item.title}》（${item.date}）${target}，想和你交流几个看法：\n1. `
  void router.push({
    path: '/agent',
    query: {
      mode: 'mentor',
      stock: item.stockCode || undefined,
      prompt
    }
  })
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

async function loadDrafts(): Promise<void> {
  draftsLoading.value = true
  try {
    drafts.value = await get<any[]>('/aide/drafts')
    if (mode.value === 'drafts' && !draftSelected.value && drafts.value.length) await openDraft(drafts.value[0])
  } catch (e) {
    toast((e as Error).message || '加载研究草稿失败', 'error')
  } finally {
    draftsLoading.value = false
  }
}

async function readDocByPath(path: string): Promise<any> {
  try {
    const r = await get<any>(`/brain/doc?path=${encodeURIComponent(path)}`)
    return r.doc || r
  } catch {
    const resolved = await get<any>(`/brain/resolve?path=${encodeURIComponent(path)}`)
    const doc = await get<any>(`/brain/doc?id=${encodeURIComponent(resolved.id)}`)
    return doc.doc || doc
  }
}

async function openDraft(draft: any): Promise<void> {
  const seq = ++draftSeq
  const path = draft.path
  draftSelected.value = draft
  draftDoc.value = null
  draftLoading.value = true
  try {
    const doc = await readDocByPath(path)
    if (seq === draftSeq && draftSelected.value?.path === path) draftDoc.value = doc
  } catch (e) {
    if (seq === draftSeq) toast((e as Error).message || '读取草稿失败', 'error', 5000)
  } finally {
    if (seq === draftSeq && draftSelected.value?.path === path) draftLoading.value = false
  }
}

function openDraftInBrain(): void {
  if (!draftSelected.value?.path) return
  void router.push('/brain?path=' + encodeURIComponent(draftSelected.value.path))
}

watch(scope, () => void loadReports(true))
watch(q, () => {
  if (timer) window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    timer = null
    void loadReports(true)
  }, 260)
})
watch(
  () => [route.query.uid, route.query.sourceType, route.query.id] as const,
  async () => {
    const uid = String(route.query.uid || '')
    const st = String(route.query.sourceType || '')
    const id = Number(route.query.id || 0)
    if (uid && selected.value?.uid === uid) return
    if (st && id && selected.value?.sourceType === st && Number(selected.value?.id) === id) return
    if (!uid && !st && !id) return
    await resolveDeepLink()
  }
)

watch(
  () => [mode.value, selected.value?.uid, selected.value?.content, draftSelected.value?.path, draftDoc.value?.content] as const,
  () => {
    if (mode.value === 'reports' && readingScrollRef.value) readingScrollRef.value.scrollTop = 0
    if (mode.value === 'drafts' && draftScrollRef.value) draftScrollRef.value.scrollTop = 0
    void buildToc()
  }
)
watch(readingHostRef, () => bindResizeObserver())

onMounted(async () => {
  bindResizeObserver()
  await loadReports(false)
  await restoreFromQuery()
  void buildToc()
  void loadDrafts()
})

onBeforeUnmount(() => {
  reportsSeq++
  detailSeq++
  draftSeq++
  resizeObserver?.disconnect()
  resizeObserver = null
  if (timer) window.clearTimeout(timer)
  timer = null
})
</script>

<template>
  <div class="ws-frame research-ws">
    <WorkspaceSubnav title="投研情报" :tabs="subnavTabs">
      <template #actions>
        <div class="seg">
          <button type="button" :class="{ on: mode === 'reports' && scope === 'all' }" @click="pickScope('all')">全部 · {{ counts.all }}</button>
          <button type="button" :class="{ on: mode === 'reports' && scope === 'stock' }" @click="pickScope('stock')">个股深研 · {{ counts.stock }}</button>
          <button type="button" :class="{ on: mode === 'reports' && scope === 'industry' }" @click="pickScope('industry')">
            行业与宏观 · {{ counts.industry }}
          </button>
          <button
            type="button"
            :class="{ on: mode === 'drafts' }"
            title="独立研参模式生成的只读草稿，不直接影响自主交易"
            @click="showDrafts"
          >
            研究草稿
          </button>
        </div>
        <button
          type="button"
          class="btn btn-sm"
          :disabled="loading || (mode === 'drafts' && draftsLoading)"
          @click="mode === 'drafts' ? loadDrafts() : loadReports(true)"
        >
          <RefreshCw :size="13" :class="{ spin: loading || (mode === 'drafts' && draftsLoading) }" /> 刷新
        </button>
        <button type="button" class="btn btn-sm btn-primary" @click="openNew"><Plus :size="13" /> 新建研报</button>
      </template>
    </WorkspaceSubnav>

    <div v-if="mode === 'reports'" class="split-page split-shell">
      <PaneRestoreRail
        v-if="listPane.collapsed.value"
        side="left"
        label="研报列表"
        :badge="reports.length"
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
          <input v-model="q" class="input grow min0" style="height: 28px" placeholder="搜索标题、个股、结论…" />
          <button
            type="button"
            class="icon-btn pane-collapse-btn"
            title="收起研报列表"
            aria-label="收起研报列表"
            @click="listPane.collapse()"
          >
            <PanelLeftClose :size="13" />
          </button>
        </div>
        <div v-if="loading && !reports.length" class="loading"><span class="spinner"></span> 加载深度研报…</div>
        <div v-else class="list-scroll">
          <button
            v-for="i in reports"
            :key="i.uid"
            type="button"
            class="list-item"
            :class="{ active: selected?.uid === i.uid }"
            @click="openReport(i)"
          >
            <div class="list-meta-row">
              <span class="badge" :class="i.scope === 'stock' ? 'accent' : 'info'">{{ scopeLabel(i) }}</span>
              <RatingBadge v-if="i.rating" :rating="i.rating" compact />
              <span v-if="i.stockCode" class="mono tiny faint ellipsis">{{ i.stockName || i.stockCode }}</span>
              <span class="spacer"></span>
              <span class="tiny faint nowrap">{{ i.date }}</span>
            </div>
            <div class="list-title">{{ i.title }}</div>
            <div class="list-summary">{{ summaryOf(i) }}</div>
            <div class="list-foot">
              <span v-if="i.charCount" class="tiny faint">{{ charLabel(i.charCount) }}</span>
              <span class="spacer"></span>
              <span class="tiny faint">{{ i.sourceType === 'stock_eval' ? '五步深度评估' : '研究文摘' }}</span>
            </div>
          </button>
          <EmptyState
            v-if="!reports.length"
            compact
            :icon="FileText"
            title="没有找到深研报告"
            description="换个筛选关键词，或点击右上角新建一篇研报。"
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

      <div ref="readingHostRef" class="card detail-pane split-main">
        <template v-if="selected">
          <div class="card-head reading-head">
            <div class="grow min0">
              <div class="row wrap">
                <span class="badge" :class="selected.scope === 'stock' ? 'accent' : 'info'">{{ scopeLabel(selected) }}</span>
                <RatingBadge v-if="selected.rating" :rating="selected.rating" />
                <button v-if="selected.stockCode" type="button" class="stock-link" @click="router.push('/chart/' + selected.stockCode)">
                  <span>{{ selected.stockName || selected.stockCode }}</span>
                  <ArrowUpRight :size="12" />
                </button>
                <span class="spacer"></span>
                <span class="tiny faint">{{ selected.date }}</span>
                <span v-if="selected.charCount" class="tiny faint">· {{ charLabel(selected.charCount) }}</span>
              </div>
              <div class="detail-title">{{ selected.title }}</div>
            </div>
            <div class="reading-actions">
              <button
                v-if="toc.length >= 2"
                type="button"
                class="btn btn-sm"
                :class="{ 'btn-toc-on': tocOpen }"
                :aria-expanded="tocOpen"
                title="显示或收起目录导航"
                @click="toggleToc"
              >
                <List :size="13" /> 目录 <span class="tiny faint num">{{ toc.length }}</span>
              </button>
              <button type="button" class="btn btn-sm btn-primary" @click="modalOpen = true"><Maximize2 :size="13" /> 专注阅读</button>
              <button type="button" class="btn btn-sm" @click="discussSelected"><MessageSquare :size="13" /> 讨论研报</button>
              <button v-if="selected.stockCode" type="button" class="btn btn-sm btn-ghost" @click="router.push('/chart/' + selected.stockCode)">
                K 线 <ArrowUpRight :size="13" />
              </button>
            </div>
          </div>

          <div class="detail-layout" :class="{ 'has-docked-toc': showToc && tocDocked }">
            <aside v-if="showToc && tocDocked" class="detail-toc-rail">
              <ReportToc :items="toc" :active-id="tocActiveId" variant="sidebar" @select="jumpToHeading" />
            </aside>

            <div ref="readingScrollRef" class="detail-body" @scroll="onReadingScroll">
              <div class="detail-inner">
                <ReportToc
                  v-if="showToc && !tocDocked"
                  :items="toc"
                  :active-id="tocActiveId"
                  variant="inline"
                  @select="jumpToHeading"
                />
                <section v-if="hasFive" class="five-card">
                <div class="five-title"><Sparkles :size="15" /> 五步法核心结论</div>
                <div v-if="overall" class="five-overall">
                  <div class="five-label">综合判断</div>
                  <p>{{ overall }}</p>
                </div>
                <div v-if="stepCards.length" class="five-grid">
                  <div v-for="card in stepCards" :key="card.label" class="five-item">
                    <div class="five-label">{{ card.label }}</div>
                    <p>{{ card.value }}</p>
                  </div>
                </div>
              </section>

              <section v-if="hasSummaryBoxes" class="summary-boxes">
                <div v-if="conclusions" class="summary-box conclusion">
                  <div class="summary-label">核心结论</div>
                  <p>{{ conclusions }}</p>
                </div>
                <div v-if="risks" class="summary-box risk">
                  <div class="summary-label">风险提示</div>
                  <p>{{ risks }}</p>
                </div>
              </section>

              <div v-if="selected.summary" class="detail-lead">{{ selected.summary }}</div>

              <MarkdownView
                :content="selected.content || ''"
                @open="onOpenLink"
                @external="openExternalUrl"
              />

              <div class="tiny faint mt16">
                来源：{{ selected.sourceName || '—' }}
                <template v-if="selected.sourceUrl">
                  ·
                  <button type="button" class="source-link" @click="openExternalUrl(selected.sourceUrl)">
                    原文链接 <ExternalLink :size="11" />
                  </button>
                </template>
              </div>
              </div>
            </div>
          </div>
        </template>
        <EmptyState
          v-else
          :icon="FileText"
          title="选择一篇深度研报"
          description="左侧汇总了 AI 的个股五步深研与行业 / 宏观研究。"
          class="pane-empty"
        />
      </div>
    </div>

    <div v-else class="split-page split-shell">
      <PaneRestoreRail
        v-if="listPane.collapsed.value"
        side="left"
        label="研究草稿"
        :badge="drafts.length"
        class="restore-rail-left"
        @restore="listPane.expand()"
      />
      <div
        class="card list-pane split-pane"
        :class="{ 'is-collapsed': listPane.collapsed.value, animating: !listPane.dragging.value }"
        :style="{ width: listPane.styleWidth.value }"
      >
        <div class="card-head list-head">
          <FlaskConical :size="14" class="info" />
          <div class="card-title" title="独立研参模式生成的只读草稿，不直接影响自主交易">研究草稿</div>
          <span class="spacer"></span>
          <span class="tiny faint nowrap">{{ drafts.length }} 份</span>
          <button
            type="button"
            class="icon-btn pane-collapse-btn"
            title="收起研究草稿"
            aria-label="收起研究草稿"
            @click="listPane.collapse()"
          >
            <PanelLeftClose :size="13" />
          </button>
        </div>
        <div v-if="draftsLoading && !drafts.length" class="loading"><span class="spinner"></span> 加载草稿…</div>
        <div v-else class="list-scroll">
          <button
            v-for="d in drafts"
            :key="d.doc_id || d.path"
            type="button"
            class="list-item"
            :class="{ active: draftSelected?.doc_id === d.doc_id && draftSelected?.path === d.path }"
            @click="openDraft(d)"
          >
            <div class="list-meta-row">
              <span class="badge info" title="独立研参模式生成的只读草稿，不直接影响自主交易">研究草稿</span>
              <span class="list-cat muted ellipsis">{{ d.path }}</span>
              <span class="spacer"></span>
              <span class="tiny faint nowrap">{{ fmtDateTime(d.mtime) }}</span>
            </div>
            <div class="list-title">{{ d.title || d.path }}</div>
            <div class="list-summary">{{ d.excerpt }}</div>
          </button>
          <EmptyState
            v-if="!drafts.length"
            compact
            :icon="FlaskConical"
            title="还没有研究草稿"
            description="可在「Kairoden对话 · 独立研参」中让 AI 协助起草，生成的草稿只读存放，不直接影响自主交易。"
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

      <div ref="readingHostRef" class="card detail-pane split-main">
        <template v-if="draftSelected">
          <div class="card-head reading-head">
            <div class="grow min0">
              <div class="row wrap">
                <span class="badge info" title="独立研参模式生成的只读草稿，不直接影响自主交易">研究草稿</span>
                <span class="tiny faint">{{ draftSelected.path }}</span>
                <span class="spacer"></span>
                <span class="tiny faint">{{ fmtDateTime(draftSelected.mtime) }}</span>
              </div>
              <div class="detail-title">{{ draftSelected.title || draftSelected.path }}</div>
            </div>
            <div class="reading-actions">
              <button
                v-if="toc.length >= 2"
                type="button"
                class="btn btn-sm"
                :class="{ 'btn-toc-on': tocOpen }"
                :aria-expanded="tocOpen"
                title="显示或收起目录导航"
                @click="toggleToc"
              >
                <List :size="13" /> 目录 <span class="tiny faint num">{{ toc.length }}</span>
              </button>
              <button v-if="draftSelected.fullPath || draftSelected.absPath" type="button" class="btn btn-sm" @click="openLocalPath(draftSelected.fullPath || draftSelected.absPath)">
                <FolderOpen :size="13" /> 打开本地文件
              </button>
              <button type="button" class="btn btn-sm" @click="openDraftInBrain">
                <ExternalLink :size="13" /> 在认知档案中打开
              </button>
            </div>
          </div>
          <div class="detail-layout" :class="{ 'has-docked-toc': showToc && tocDocked }">
            <aside v-if="showToc && tocDocked" class="detail-toc-rail">
              <ReportToc :items="toc" :active-id="tocActiveId" variant="sidebar" @select="jumpToHeading" />
            </aside>
            <div ref="draftScrollRef" class="detail-body" @scroll="onReadingScroll">
              <div class="detail-inner">
                <ReportToc
                  v-if="showToc && !tocDocked"
                  :items="toc"
                  :active-id="tocActiveId"
                  variant="inline"
                  @select="jumpToHeading"
                />
                <div v-if="draftLoading" class="loading" style="height: 140px"><span class="spinner"></span> 读取完整 Markdown…</div>
                <MarkdownView
                  v-else
                  :content="draftDoc?.content || draftDoc?.raw || ''"
                  @open="onOpenLink"
                  @external="openExternalUrl"
                />
                <div class="tiny faint mt16">
                  来源：{{ draftSelected.path }} · {{ draftSelected.bytes ? `${draftSelected.bytes} bytes` : '认知档案文档' }}
                </div>
              </div>
            </div>
          </div>
        </template>
        <EmptyState
          v-else
          :icon="FlaskConical"
          title="选择一份研究草稿"
          description="左侧列出独立研参模式生成的只读草稿，不直接影响自主交易。"
          class="pane-empty"
        />
      </div>
    </div>

    <Modal :open="editOpen" title="新建深度研报" wide @close="editOpen = false">
      <div class="form-grid">
        <div class="field">
          <span class="field-label">分类</span>
          <select v-model="form.category" class="select">
            <option value="stock">个股深研</option>
            <option value="industry">行业</option>
            <option value="macro">宏观</option>
            <option value="strategy">策略</option>
            <option value="scan">扫描</option>
          </select>
        </div>
        <div class="field">
          <span class="field-label">重要度</span>
          <select v-model.number="form.importance" class="select">
            <option :value="1">1</option><option :value="2">2</option><option :value="3">3</option><option :value="4">4</option><option :value="5">5</option>
          </select>
        </div>
        <div class="field full">
          <span class="field-label">标题</span>
          <input v-model="form.title" class="input" />
        </div>
        <div class="field full">
          <span class="field-label">摘要</span>
          <textarea v-model="form.summary" class="textarea" rows="2"></textarea>
        </div>
        <div class="field">
          <span class="field-label">核心结论（必填）</span>
          <textarea v-model="form.conclusions" class="textarea" rows="4"></textarea>
        </div>
        <div class="field">
          <span class="field-label">风险提示（必填）</span>
          <textarea v-model="form.risks" class="textarea" rows="4"></textarea>
        </div>
        <div class="field full">
          <span class="field-label">正文（Markdown）</span>
          <textarea v-model="form.content" class="textarea" rows="9"></textarea>
        </div>
        <div class="field">
          <span class="field-label">关联标的（逗号分隔）</span>
          <input v-model="form.related_codes" class="input" placeholder="sh603893, sz002179" />
        </div>
        <div class="field">
          <span class="field-label">标签</span>
          <input v-model="form.tags" class="input" placeholder="主线, 验证中" />
        </div>
        <div class="field">
          <span class="field-label">来源名称</span>
          <input v-model="form.source_name" class="input" />
        </div>
        <div class="field">
          <span class="field-label">来源链接</span>
          <input v-model="form.source_url" class="input" />
        </div>
      </div>
      <template #footer>
        <button type="button" class="btn" @click="editOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存研报' }}</button>
      </template>
    </Modal>

    <DeepReportModal
      :open="modalOpen"
      :source-type="selected?.sourceType"
      :report-id="selected?.id"
      :initial-report="selected"
      @close="modalOpen = false"
    />
  </div>
</template>

<style scoped>
.research-ws {
  height: 100%;
  min-height: 0;
  overflow: hidden !important;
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
  padding: 10px 14px;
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
}
.list-cat.ellipsis {
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
.list-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 5px;
}
.reading-head {
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 10px 14px;
}
.detail-title {
  font-size: 19px;
  font-weight: 650;
  line-height: 1.45;
  margin-top: 8px;
  color: var(--text);
}
.stock-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 21px;
  padding: 0 7px;
  border-radius: var(--r-xs);
  border: 1px solid var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-2);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}
.stock-link:hover {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
}
.reading-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  flex: none;
}
.btn-toc-on {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.detail-layout {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  overflow: hidden;
}
.detail-toc-rail {
  flex: none;
  width: 224px;
  min-height: 0;
  padding: 14px 10px 20px;
  border-right: 1px solid var(--line);
  background: var(--bg-soft);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.detail-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  width: 100%;
  overflow-y: auto;
  overscroll-behavior: contain;
  scroll-behavior: smooth;
}
.detail-inner {
  width: 100%;
  max-width: min(1320px, 100%);
  margin: 0 auto;
  padding: 18px clamp(20px, 3vw, 44px) 38px;
  line-height: 1.78;
}
.detail-inner :deep(.md h1),
.detail-inner :deep(.md h2),
.detail-inner :deep(.md h3) {
  scroll-margin-top: 20px;
}
.detail-inner :deep(.md table) {
  display: block;
  width: 100%;
  overflow-x: auto;
}
.pane-empty {
  flex: 1;
}
.detail-lead {
  margin-bottom: 14px;
  padding: 11px 13px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--panel-2);
  color: var(--text-2);
  font-size: 12.5px;
  line-height: 1.7;
  white-space: pre-wrap;
}
.five-card {
  margin-bottom: 16px;
  border: 1px solid var(--accent-line);
  border-radius: var(--r-md);
  background: linear-gradient(180deg, var(--accent-soft), var(--panel-2));
  padding: 13px 15px 15px;
}
.five-title {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 11px;
  font-size: 13px;
  font-weight: 650;
  color: var(--text);
}
.five-title svg {
  color: var(--accent);
}
.five-overall {
  padding: 11px 13px;
  margin-bottom: 11px;
  border-left: 3px solid var(--accent);
  border-radius: 0 var(--r-sm) var(--r-sm) 0;
  background: var(--accent-soft);
}
.five-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 10px;
}
.five-item {
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--panel);
}
.five-label {
  margin-bottom: 4px;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.04em;
  color: var(--faint);
}
.five-overall p,
.five-item p {
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-2);
  white-space: pre-wrap;
}
.summary-boxes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 10px;
  margin-bottom: 16px;
}
.summary-box {
  padding: 12px 14px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--panel-2);
}
.summary-box.conclusion {
  border-color: color-mix(in srgb, var(--status-ok) 30%, transparent);
  background: var(--status-ok-soft);
}
.summary-box.risk {
  border-color: color-mix(in srgb, var(--status-err) 30%, transparent);
  background: var(--status-err-soft);
}
.summary-label {
  margin-bottom: 5px;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.05em;
  color: var(--faint);
}
.summary-box.conclusion .summary-label {
  color: var(--status-ok-text);
}
.summary-box.risk .summary-label {
  color: var(--status-err-text);
}
.summary-box p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.72;
  color: var(--text-2);
  white-space: pre-wrap;
}
.source-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: inherit;
  cursor: pointer;
}
.source-link:hover {
  color: var(--accent-2);
}
</style>
