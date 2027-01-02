<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  List,
  Loader2,
  MessageSquare,
  Sparkles,
  X
} from 'lucide-vue-next'
import MarkdownView from './MarkdownView.vue'
import RatingBadge from './ui/RatingBadge.vue'
import { get } from '../api'
import { pushOverlay, removeOverlay } from '../store'
import { openExternalUrl } from '../utils/desktop'
import type { DeepReportDetail, DeepReportSummary } from '../types/cognitive'

const props = defineProps<{
  open: boolean
  sourceType?: 'stock_eval' | 'research' | null
  reportId?: number | null
  initialReport?: DeepReportSummary | DeepReportDetail | null
}>()

const emit = defineEmits<{ close: []; discuss: [report: DeepReportDetail] }>()

const router = useRouter()
const instanceUid = Math.random().toString(36).slice(2, 8)
const overlayId = `deep-report-${instanceUid}`

const detail = ref<DeepReportDetail | null>(null)
const loading = ref(false)
const error = ref('')
const resolvedKey = ref('')
const readingRef = ref<HTMLElement | null>(null)
const toc = ref<{ id: string; text: string; level: number }[]>([])
const tocOpen = ref(true)
const activeId = ref('')
const fiveOpen = ref(true)
let loadSeq = 0

const sourceTypeEff = computed<'stock_eval' | 'research' | null>(
  () => props.sourceType ?? props.initialReport?.sourceType ?? null
)
const reportIdEff = computed<number | null>(() => props.reportId ?? props.initialReport?.id ?? null)

const fiveSteps = computed(() => detail.value?.fiveSteps ?? null)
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

const conclusions = computed(() => String(detail.value?.conclusions || '').trim())
const risks = computed(() => String(detail.value?.risks || '').trim())
const hasSummaryCards = computed(() => conclusions.value.length > 0 || risks.value.length > 0)

const isMacro = computed(() => {
  const sub = String(detail.value?.subCategory || '').toLowerCase()
  return (
    detail.value?.scope === 'industry' &&
    (sub.includes('macro') || sub.includes('strategy') || sub.includes('宏观') || sub.includes('策略'))
  )
})
const scopeLabel = computed(() => {
  if (detail.value?.scope === 'stock') return '个股深研'
  return isMacro.value ? '宏观策略' : '行业研报'
})
const scopeClass = computed(() => {
  if (detail.value?.scope === 'stock') return 'scope-stock'
  return isMacro.value ? 'scope-macro' : 'scope-industry'
})

const charCount = computed(() => {
  const d = detail.value
  if (!d) return 0
  return d.charCount || d.content.length
})
const charLabel = computed(() => {
  const n = charCount.value
  if (!n) return ''
  const k = n / 1000
  const size = k >= 1 ? `${k.toFixed(1)} 千字` : `${n} 字`
  const minutes = Math.max(1, Math.round(n / 400))
  return `约 ${size} · 阅读约 ${minutes} 分钟`
})

function hasContent(report: DeepReportSummary | DeepReportDetail | null | undefined): report is DeepReportDetail {
  return (
    !!report &&
    typeof (report as DeepReportDetail).content === 'string' &&
    (report as DeepReportDetail).content.trim().length > 0
  )
}

function asDraft(report: DeepReportSummary | DeepReportDetail): DeepReportDetail {
  return { ...report, content: hasContent(report) ? report.content : '' }
}

function clearClosedState(): void {
  if (props.open) return
  detail.value = null
  toc.value = []
  activeId.value = ''
  error.value = ''
  loading.value = false
  resolvedKey.value = ''
  fiveOpen.value = true
}

async function resolveReport(): Promise<void> {
  const seq = ++loadSeq
  if (!props.open) {
    loading.value = false
    return
  }
  const init = props.initialReport
  const sourceType = sourceTypeEff.value
  const reportId = reportIdEff.value
  const key = `${sourceType || ''}:${reportId ?? ''}:${init?.uid || ''}`

  if (key !== resolvedKey.value) {
    fiveOpen.value = true
    activeId.value = ''
    toc.value = []
    if (readingRef.value) readingRef.value.scrollTop = 0
  }

  if (init && hasContent(init)) {
    detail.value = asDraft(init)
    error.value = ''
    loading.value = false
    resolvedKey.value = key
    return
  }
  if (detail.value && resolvedKey.value === key && hasContent(detail.value)) return

  detail.value = init ? asDraft(init) : null
  error.value = ''

  if (!sourceType || !reportId) {
    loading.value = false
    if (!init) error.value = '未能定位该深度研报，请返回列表重新打开。'
    return
  }

  loading.value = true
  try {
    const fetched = await get<DeepReportDetail>(`/deep-reports/${sourceType}/${reportId}`)
    if (seq !== loadSeq) return
    detail.value = fetched
    resolvedKey.value = key
  } catch (e) {
    if (seq !== loadSeq) return
    error.value = (e as Error).message || '深度研报加载失败，请稍后重试。'
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function buildToc(): Promise<void> {
  await nextTick()
  const root = readingRef.value?.querySelector('.md') as HTMLElement | null
  if (!root) {
    toc.value = []
    return
  }
  const headings = Array.from(root.querySelectorAll<HTMLElement>('h1, h2, h3'))
  toc.value = headings
    .map((el, index) => {
      const id = `dr-${instanceUid}-section-${index}`
      el.id = id
      return {
        id,
        level: Number(el.tagName.substring(1)),
        text: (el.textContent || '').replace(/\s+/g, ' ').trim()
      }
    })
    .filter((h) => h.text.length > 0)
  tocOpen.value = toc.value.length >= 2
  activeId.value = toc.value[0]?.id || ''
}

function onReadingScroll(): void {
  const pane = readingRef.value
  if (!pane || !toc.value.length) return
  const paneTop = pane.getBoundingClientRect().top
  let current = toc.value[0]?.id || ''
  for (const heading of toc.value) {
    const el = document.getElementById(heading.id)
    if (!el) continue
    if (el.getBoundingClientRect().top - paneTop <= 72) current = heading.id
    else break
  }
  activeId.value = current
}

function scrollToHeading(id: string): void {
  const pane = readingRef.value
  const el = document.getElementById(id)
  if (!pane || !el) return
  const offset = el.getBoundingClientRect().top - pane.getBoundingClientRect().top
  pane.scrollTo({ top: pane.scrollTop + offset - 24, behavior: 'smooth' })
  activeId.value = id
}

function handleClose(): void {
  emit('close')
}

function openStock(): void {
  const code = detail.value?.stockCode
  if (!code) return
  emit('close')
  void router.push(`/chart/${code}`)
}

function onOpenLink(target: string): void {
  const raw = String(target || '').trim()
  if (!raw) return
  emit('close')
  if (/^(sh|sz|bj|hk)\d{5,6}$/i.test(raw)) {
    void router.push(`/chart/${raw.toLowerCase()}`)
    return
  }
  void router.push('/brain?path=' + encodeURIComponent(raw))
}

function goDiscuss(): void {
  const d = detail.value
  if (!d) return
  const prompt = `我刚读完你的深度研报《${d.title}》（${d.date}），想就以下几个点和你交流意见：\n1. `
  emit('discuss', d)
  emit('close')
  void router.push({
    path: '/agent',
    query: {
      mode: 'mentor',
      stock: d.stockCode || undefined,
      prompt
    }
  })
}

watch(
  () => props.open,
  (open) => {
    if (open) pushOverlay(overlayId, handleClose, 110)
    else removeOverlay(overlayId)
  },
  { immediate: true }
)

watch(
  () => [props.open, props.sourceType, props.reportId, props.initialReport] as const,
  () => void resolveReport(),
  { immediate: true }
)

watch(
  () => [props.open, detail.value?.content] as const,
  () => {
    if (props.open) void buildToc()
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  loadSeq++
  removeOverlay(overlayId)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-pop" @after-leave="clearClosedState">
      <div v-if="open" class="dr-overlay" @click.self="handleClose">
        <div class="dr-dialog" role="dialog" aria-modal="true" :aria-label="detail?.title || '深度研报'">
          <header class="dr-head">
            <div class="dr-head-main">
              <div class="dr-badges">
                <span class="dr-badge" :class="scopeClass">{{ scopeLabel }}</span>
                <RatingBadge v-if="detail?.rating" :rating="detail.rating" />
                <button v-if="detail?.stockCode" type="button" class="dr-stock" @click="openStock">
                  <span>{{ detail.stockName || detail.stockCode }}</span>
                  <span class="dr-stock-code mono">{{ detail.stockCode }}</span>
                  <ArrowUpRight :size="13" />
                </button>
                <span v-if="detail" class="dr-meta">{{ detail.date }}<template v-if="charLabel"> · {{ charLabel }}</template></span>
              </div>
              <h2 class="dr-title">{{ detail?.title || '深度研报' }}</h2>
            </div>
            <div class="dr-actions">
              <button
                v-if="toc.length >= 2"
                type="button"
                class="dr-icon-btn"
                :class="{ on: tocOpen }"
                :aria-expanded="tocOpen"
                title="目录"
                aria-label="切换目录"
                @click="tocOpen = !tocOpen"
              >
                <List :size="17" />
              </button>
              <button type="button" class="dr-discuss" :disabled="!detail" @click="goDiscuss">
                <MessageSquare :size="15" />
                <span>给 AI 提意见 / 讨论</span>
              </button>
              <button type="button" class="dr-icon-btn" title="关闭" aria-label="关闭" @click="handleClose">
                <X :size="17" />
              </button>
            </div>
          </header>

          <div class="dr-body">
            <aside
              v-if="toc.length >= 2"
              class="dr-toc"
              :class="{ 'is-collapsed': !tocOpen }"
              :aria-hidden="!tocOpen ? 'true' : undefined"
            >
              <div class="dr-toc-inner">
                <div class="dr-toc-title">目录</div>
                <button
                  v-for="heading in toc"
                  :key="heading.id"
                  type="button"
                  class="dr-toc-item"
                  :class="[`lvl-${heading.level}`, { active: activeId === heading.id }]"
                  @click="scrollToHeading(heading.id)"
                >
                  {{ heading.text }}
                </button>
              </div>
            </aside>

            <div ref="readingRef" class="dr-reading" @scroll="onReadingScroll">
              <div class="dr-column">
                <div v-if="loading" class="dr-loading">
                  <Loader2 :size="18" class="spin dr-loader-icon" />
                  <span>正在载入深度研报…</span>
                </div>

                <div v-if="error" class="dr-error">
                  <AlertTriangle :size="17" />
                  <span class="grow">{{ error }}</span>
                  <button type="button" class="btn btn-xs" @click="resolveReport">重试</button>
                </div>

                <template v-if="detail">
                  <section v-if="hasFive" class="five-card">
                    <button type="button" class="five-head" @click="fiveOpen = !fiveOpen">
                      <span class="five-title"><Sparkles :size="15" /> 五步法核心结论速览</span>
                      <ChevronDown :size="16" class="five-chevron" :class="{ open: fiveOpen }" />
                    </button>
                    <div v-show="fiveOpen" class="five-body">
                      <div v-if="overall" class="five-overall">
                        <div class="five-overall-label">综合判断</div>
                        <p>{{ overall }}</p>
                      </div>
                      <div v-if="stepCards.length" class="five-grid">
                        <div v-for="card in stepCards" :key="card.label" class="five-item">
                          <div class="five-item-label">{{ card.label }}</div>
                          <p>{{ card.value }}</p>
                        </div>
                      </div>
                    </div>
                  </section>

                  <section v-if="hasSummaryCards" class="summary-cards">
                    <div v-if="conclusions" class="summary-card conclusion">
                      <div class="summary-card-title">核心结论</div>
                      <p>{{ conclusions }}</p>
                    </div>
                    <div v-if="risks" class="summary-card risk">
                      <div class="summary-card-title">风险提示</div>
                      <p>{{ risks }}</p>
                    </div>
                  </section>

                  <MarkdownView
                    v-if="detail.content"
                    :content="detail.content"
                    class="dr-markdown"
                    @open="onOpenLink"
                    @external="openExternalUrl"
                  />
                  <div v-else-if="!loading && !error" class="dr-empty">该研报暂无正文内容。</div>
                </template>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.dr-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-reader);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2vh 2vw;
  background: color-mix(in srgb, var(--bg) 82%, transparent);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}

.dr-dialog {
  width: min(1600px, 96vw);
  height: min(94vh, 1080px);
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--line-strong);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow);
  overflow: hidden;
}

.modal-pop-enter-active .dr-dialog,
.modal-pop-leave-active .dr-dialog {
  transition: transform 200ms var(--ease-out-expo), opacity 200ms var(--ease-out-expo);
}

.modal-pop-enter-from .dr-dialog,
.modal-pop-leave-to .dr-dialog {
  opacity: 0;
  transform: translateY(6px) scale(0.97);
}

.dr-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  padding: 18px 22px 15px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, var(--panel-2), var(--panel));
}

.dr-head-main {
  min-width: 0;
  flex: 1;
}

.dr-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.dr-badge {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding: 0 8px;
  border-radius: var(--r-xs);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  border: 1px solid var(--line);
  white-space: nowrap;
}

.scope-stock {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.scope-industry {
  color: var(--status-info-text);
  border-color: color-mix(in srgb, var(--status-info) 35%, transparent);
  background: var(--status-info-soft);
}

.scope-macro {
  color: var(--status-warn-text);
  border-color: color-mix(in srgb, var(--status-warn) 35%, transparent);
  background: var(--status-warn-soft);
}

.dr-stock {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 21px;
  padding: 0 8px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line-strong);
  background: var(--panel-2);
  color: var(--text-2);
  font-size: 11px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.dr-stock:hover {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.dr-stock-code {
  color: var(--faint);
  font-size: 11px;
}

.dr-stock:hover .dr-stock-code {
  color: var(--accent);
}

.dr-meta {
  font-size: 11px;
  color: var(--faint);
  white-space: nowrap;
}

.dr-title {
  margin: 9px 0 0;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.4;
  color: var(--text);
  letter-spacing: 0.01em;
}

.dr-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.dr-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--panel-2);
  color: var(--muted);
  cursor: pointer;
  transition: all 0.15s ease;
}

.dr-icon-btn:hover,
.dr-icon-btn.on {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.dr-discuss {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 13px;
  border-radius: var(--r-sm);
  border: 1px solid var(--accent);
  background: linear-gradient(180deg, var(--accent-2), var(--accent));
  color: var(--on-accent);
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.15s ease;
}

.dr-discuss:hover {
  filter: brightness(1.05);
  box-shadow: 0 6px 18px var(--accent-glow);
}

.dr-discuss:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  box-shadow: none;
}

.dr-body {
  flex: 1;
  min-height: 0;
  display: flex;
}

.dr-toc {
  flex: none;
  width: 210px;
  border-right: 1px solid var(--line);
  background: var(--bg-soft);
  overflow: hidden;
  transition:
    width var(--dur-mid) var(--ease-out-expo),
    opacity var(--dur-fast) var(--ease-out-expo),
    border-color var(--dur-fast) var(--ease-out-expo);
}

.dr-toc.is-collapsed {
  width: 0;
  opacity: 0;
  border-right-color: transparent;
  pointer-events: none;
}

.dr-toc-inner {
  width: 210px;
  height: 100%;
  padding: 16px 10px 24px;
  overflow-y: auto;
}

.dr-toc-title {
  padding: 0 10px 10px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--faint);
}

.dr-toc-item {
  display: block;
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-left: 2px solid transparent;
  border-radius: 0 var(--r-sm) var(--r-sm) 0;
  background: none;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
  text-align: left;
  cursor: pointer;
  transition: all 0.13s ease;
}

.dr-toc-item:hover {
  color: var(--text);
  background: var(--panel-2);
}

.dr-toc-item.active {
  color: var(--accent-2);
  border-left-color: var(--accent);
  background: var(--accent-soft);
  font-weight: 600;
}

.dr-toc-item.lvl-2 {
  padding-left: 12px;
}

.dr-toc-item.lvl-3 {
  padding-left: 22px;
  font-size: 11.5px;
}

.dr-reading {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scroll-behavior: smooth;
}

.dr-column {
  width: 100%;
  max-width: min(1280px, 100%);
  margin: 0 auto;
  padding: 24px clamp(24px, 3.5vw, 52px) 48px;
}

.dr-loading {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 18px 0;
  color: var(--muted);
  font-size: 12.5px;
}

.dr-loader-icon {
  color: var(--accent);
}

.dr-error {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 18px;
  padding: 12px 14px;
  border-radius: var(--r-md);
  border: 1px solid color-mix(in srgb, var(--status-warn) 32%, transparent);
  background: var(--status-warn-soft);
  color: var(--status-warn-text);
  font-size: 12.5px;
  line-height: 1.55;
}

.dr-error svg {
  flex: none;
}

.five-card {
  margin-bottom: 20px;
  border: 1px solid var(--accent-line);
  border-radius: var(--r-lg);
  background: linear-gradient(180deg, var(--accent-soft), var(--panel-2));
  overflow: hidden;
}

.five-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 13px 16px;
  border: none;
  background: none;
  color: var(--text);
  cursor: pointer;
}

.five-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.five-title svg {
  color: var(--accent);
}

.five-chevron {
  color: var(--muted);
  transition: transform 0.16s ease;
}

.five-chevron.open {
  transform: rotate(180deg);
}

.five-body {
  padding: 0 16px 16px;
}

.five-overall {
  padding: 12px 14px;
  margin-bottom: 12px;
  border-left: 3px solid var(--accent);
  border-radius: 0 var(--r-md) var(--r-md) 0;
  background: var(--accent-soft);
}

.five-overall-label {
  margin-bottom: 4px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--accent);
}

.five-overall p,
.five-item p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text-2);
  white-space: pre-wrap;
}

.five-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.five-item {
  padding: 11px 13px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--panel);
}

.five-item-label {
  margin-bottom: 4px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.summary-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 12px;
  margin-bottom: 20px;
}

.summary-card {
  padding: 13px 15px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--panel-2);
}

.summary-card.conclusion {
  border-color: color-mix(in srgb, var(--status-ok) 30%, transparent);
  background: var(--status-ok-soft);
}

.summary-card.risk {
  border-color: color-mix(in srgb, var(--status-err) 30%, transparent);
  background: var(--status-err-soft);
}

.summary-card-title {
  margin-bottom: 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.summary-card.conclusion .summary-card-title {
  color: var(--status-ok-text);
}

.summary-card.risk .summary-card-title {
  color: var(--status-err-text);
}

.summary-card p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text-2);
  white-space: pre-wrap;
}

.dr-empty {
  padding: 28px 0;
  text-align: center;
  color: var(--faint);
  font-size: 13px;
}

.dr-markdown :deep(.md) {
  font-size: 14.5px;
  line-height: 1.85;
  color: var(--text-2);
  word-break: break-word;
}

.dr-markdown :deep(.md) > *:first-child {
  margin-top: 0;
}

.dr-markdown :deep(.md h1),
.dr-markdown :deep(.md h2),
.dr-markdown :deep(.md h3),
.dr-markdown :deep(.md h4) {
  color: var(--text);
  line-height: 1.4;
  font-weight: 700;
  letter-spacing: 0.01em;
  scroll-margin-top: 24px;
}

.dr-markdown :deep(.md h1) {
  margin: 34px 0 16px;
  font-size: 22px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--line);
}

.dr-markdown :deep(.md h2) {
  margin: 30px 0 13px;
  font-size: 18px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line-subtle);
}

.dr-markdown :deep(.md h3) {
  margin: 24px 0 10px;
  font-size: 15.5px;
}

.dr-markdown :deep(.md h4) {
  margin: 20px 0 9px;
  font-size: 14px;
}

.dr-markdown :deep(.md p) {
  margin: 0.8em 0;
}

.dr-markdown :deep(.md a) {
  color: var(--accent);
  text-decoration: none;
  border-bottom: 1px solid var(--accent-line);
}

.dr-markdown :deep(.md a:hover) {
  color: var(--accent-2);
}

.dr-markdown :deep(.md ul),
.dr-markdown :deep(.md ol) {
  margin: 0.8em 0;
  padding-left: 1.5em;
}

.dr-markdown :deep(.md li) {
  margin: 0.32em 0;
}

.dr-markdown :deep(.md li::marker) {
  color: var(--accent);
}

.dr-markdown :deep(.md blockquote) {
  margin: 18px 0;
  padding: 11px 16px;
  border-left: 3px solid var(--accent);
  border-radius: 0 var(--r-md) var(--r-md) 0;
  background: var(--accent-soft);
  color: var(--text-2);
}

.dr-markdown :deep(.md blockquote p) {
  margin: 0;
}

.dr-markdown :deep(.md table) {
  display: block;
  width: 100%;
  margin: 18px 0;
  overflow-x: auto;
  border-collapse: collapse;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  font-size: 13px;
}

.dr-markdown :deep(.md thead th) {
  background: var(--panel-2);
  color: var(--text);
  font-weight: 600;
}

.dr-markdown :deep(.md th),
.dr-markdown :deep(.md td) {
  padding: 8px 12px;
  border-bottom: 1px solid var(--line-subtle);
  text-align: left;
  white-space: nowrap;
}

.dr-markdown :deep(.md tbody tr:nth-child(even)) {
  background: var(--panel-2);
}

.dr-markdown :deep(.md tbody tr:hover) {
  background: var(--accent-soft);
}

.dr-markdown :deep(.md code) {
  font-family: var(--mono);
  font-size: 0.88em;
  padding: 2px 5px;
  border-radius: var(--r-xs);
  background: var(--panel-3);
  color: var(--accent-2);
}

.dr-markdown :deep(.md pre) {
  margin: 16px 0;
  padding: 14px 16px;
  overflow-x: auto;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--code-bg);
}

.dr-markdown :deep(.md pre code) {
  padding: 0;
  background: none;
  color: var(--text-2);
}

.dr-markdown :deep(.md hr) {
  margin: 26px 0;
  border: none;
  border-top: 1px solid var(--line);
}

.dr-markdown :deep(.md img) {
  max-width: 100%;
  border-radius: var(--r-md);
}

.dr-markdown :deep(.md strong) {
  color: var(--text);
}

@media (max-width: 900px) {
  .dr-discuss span {
    display: none;
  }
  .dr-discuss {
    width: 32px;
    padding: 0;
    justify-content: center;
  }
}

@media (max-width: 760px) {
  .dr-overlay {
    padding: 0;
  }
  .dr-dialog {
    width: 100vw;
    height: 100vh;
    max-height: none;
    border-radius: 0;
    border: none;
  }
  .dr-toc {
    display: none;
  }
  .dr-column {
    padding: 18px 18px 40px;
  }
  .five-grid {
    grid-template-columns: 1fr;
  }
  .dr-meta {
    white-space: normal;
  }
}
</style>
