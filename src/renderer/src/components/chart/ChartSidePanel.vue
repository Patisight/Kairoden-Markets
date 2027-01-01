<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowRight, BookOpen, ExternalLink, MessageSquare, Newspaper, Sparkles } from 'lucide-vue-next'
import DeepReportModal from '../DeepReportModal.vue'
import MarkdownView from '../MarkdownView.vue'
import Modal from '../Modal.vue'
import EmptyState from '../ui/EmptyState.vue'
import RatingBadge from '../ui/RatingBadge.vue'
import SignalGradeBadge from '../ui/SignalGradeBadge.vue'
import { openExternalUrl } from '../../utils/desktop'
import type { DeepReportSummary } from '../../types/cognitive'

const props = withDefaults(
  defineProps<{
    code: string
    stockName?: string
    evaluation?: any
    intel?: any[]
    deepReports?: DeepReportSummary[]
    cognitive?: any
  }>(),
  {
    stockName: '',
    evaluation: null,
    intel: () => [],
    deepReports: () => [],
    cognitive: null
  }
)

const router = useRouter()

type SideTab = 'reports' | 'intel'
const sideTab = ref<SideTab>('reports')

const reports = computed<DeepReportSummary[]>(() => props.deepReports || [])
const intel = computed<any[]>(() => props.intel || [])
const thesis = computed<any>(() => props.cognitive?.thesis || null)

const rating = computed(() => String(thesis.value?.rating || props.evaluation?.rating || '').trim())
const hasSummary = computed(() => !!thesis.value || !!props.evaluation)
const coreView = computed(() => String(thesis.value?.moat_alpha || props.evaluation?.overall_eval || '').trim())
const watchpoint = computed(() => String(thesis.value?.falsifiers || thesis.value?.key_catalysts || '').trim())
const updatedDate = computed(() =>
  String(thesis.value?.updated_at || props.evaluation?.eval_date || '').slice(0, 10)
)

const reportOpen = ref(false)
const activeReport = ref<DeepReportSummary | null>(null)

const newsOpen = ref(false)
const activeNews = ref<any>(null)

const coreExpanded = ref(false)
const watchExpanded = ref(false)

watch(
  () => props.code,
  () => {
    reportOpen.value = false
    activeReport.value = null
    newsOpen.value = false
    activeNews.value = null
    coreExpanded.value = false
    watchExpanded.value = false
  }
)

function charLabel(n: number | null | undefined): string {
  const count = Number(n) || 0
  if (!count) return ''
  if (count >= 10000) return `约 ${(count / 10000).toFixed(1)} 万字`
  if (count >= 1000) return `约 ${(count / 1000).toFixed(1)} 千字`
  return `${count} 字`
}

function reportSummary(r: DeepReportSummary): string {
  return String(r.summary || r.conclusions || r.risks || '').trim()
}

function openReport(r: DeepReportSummary): void {
  activeReport.value = r
  reportOpen.value = true
}

function openNews(item: any): void {
  activeNews.value = item
  newsOpen.value = true
}

function openBrain(target: string): void {
  const raw = String(target || '').trim()
  if (!raw) return
  newsOpen.value = false
  if (/^(sh|sz|bj|hk)\d{5,6}$/i.test(raw)) {
    void router.push(`/chart/${raw.toLowerCase()}`)
    return
  }
  void router.push('/brain?path=' + encodeURIComponent(raw))
}

function researchStock(): void {
  const label = `${props.stockName || props.code}（${props.code}）`
  void router.push({
    path: '/agent',
    query: {
      mode: 'mentor',
      stock: props.code,
      prompt: `请对 ${label} 做一份完整的深度研究：覆盖商业模式与护城河、财务质量与排雷、行业景气与供需格局、产业链位置、估值锚与关键催化，以及可验证的证伪线，并输出结构化的 Markdown 研报。`
    }
  })
}

function discussStock(): void {
  void router.push({ path: '/agent', query: { mode: 'mentor', stock: props.code } })
}
</script>

<template>
  <aside class="chart-side card">
    <div class="tabs chart-side-tabs">
      <button type="button" class="tab" :class="{ on: sideTab === 'reports' }" @click="sideTab = 'reports'">
        深度研报 <span class="count">{{ reports.length }}</span>
      </button>
      <button type="button" class="tab" :class="{ on: sideTab === 'intel' }" @click="sideTab = 'intel'">
        相关资讯 <span class="count">{{ intel.length }}</span>
      </button>
    </div>

    <div class="chart-side-body">
      <template v-if="sideTab === 'reports'">
        <div class="cs-pane">
          <div class="cs-scroll">
            <section v-if="hasSummary" class="thesis-card">
              <div class="thesis-head">
                <RatingBadge :rating="rating || '观察'" compact />
                <span class="spacer"></span>
                <span v-if="updatedDate" class="cs-date">{{ updatedDate }}</span>
              </div>
              <p
                v-if="coreView"
                class="thesis-core"
                :class="{ expanded: coreExpanded }"
                role="button"
                tabindex="0"
                :title="coreExpanded ? '点击收起' : '点击展开全文'"
                @click="coreExpanded = !coreExpanded"
                @keydown.enter.prevent="coreExpanded = !coreExpanded"
                @keydown.space.prevent="coreExpanded = !coreExpanded"
              >
                {{ coreView }}
              </p>
              <p
                v-if="watchpoint"
                class="thesis-watch"
                :class="{ expanded: watchExpanded }"
                role="button"
                tabindex="0"
                :title="watchExpanded ? '点击收起' : '点击展开全文'"
                @click="watchExpanded = !watchExpanded"
                @keydown.enter.prevent="watchExpanded = !watchExpanded"
                @keydown.space.prevent="watchExpanded = !watchExpanded"
              >
                <b>关注</b> {{ watchpoint }}
              </p>
              <p v-if="!coreView && !watchpoint" class="cs-hint-muted">AI 观点摘要整理中…</p>
            </section>

            <div class="section-head">
              <span class="section-label">该标的历次深度研报</span>
              <span class="count">{{ reports.length }}</span>
            </div>

            <button
              v-for="r in reports"
              :key="r.uid || `${r.sourceType}-${r.id}`"
              type="button"
              class="report-card"
              @click="openReport(r)"
            >
              <div class="report-meta">
                <span class="cs-date">{{ String(r.date || '').slice(0, 10) }}</span>
                <RatingBadge v-if="r.rating" :rating="r.rating" compact />
                <span class="spacer"></span>
                <span v-if="r.charCount" class="cs-date">{{ charLabel(r.charCount) }}</span>
              </div>
              <div class="report-title">{{ r.title }}</div>
              <p v-if="reportSummary(r)" class="report-summary">{{ reportSummary(r) }}</p>
              <div class="report-hint">
                <span>阅读完整研报</span>
                <ArrowRight :size="12" />
              </div>
            </button>

            <EmptyState
              v-if="!reports.length"
              compact
              :icon="BookOpen"
              title="还没有深度研报"
              description="让 AI 从商业模式、财务质量、行业供需、产业链位置与估值锚出发，为这只标的建立完整深研。"
            >
              <button type="button" class="btn btn-primary btn-sm" @click="researchStock">
                <Sparkles :size="13" /> 让 AI 深度研究这只标的
              </button>
            </EmptyState>
          </div>

          <div class="cs-foot">
            <button type="button" class="btn btn-sm btn-block cs-discuss" @click="discussStock">
              <MessageSquare :size="13" /> 对这只标的给 AI 提意见 / 聊一聊
            </button>
          </div>
        </div>
      </template>

      <template v-else>
        <div class="cs-pane">
          <div class="cs-scroll">
            <button v-for="i in intel" :key="i.id" type="button" class="intel-item" @click="openNews(i)">
              <div class="intel-meta">
                <SignalGradeBadge :grade="i.signal_grade" />
                <span v-if="i.source_name" class="cs-date ellipsis">{{ i.source_name }}</span>
                <span class="spacer"></span>
                <span class="cs-date nowrap">{{ String(i.published_at || '').slice(0, 10) }}</span>
              </div>
              <div class="intel-title">{{ i.title }}</div>
              <p v-if="i.summary" class="intel-summary">{{ i.summary }}</p>
            </button>
            <EmptyState
              v-if="!intel.length"
              compact
              :icon="Newspaper"
              title="暂无相关资讯"
              description="该标的目前没有已归档的个股资讯。"
            />
          </div>
        </div>
      </template>
    </div>

    <DeepReportModal
      :open="reportOpen"
      :source-type="activeReport?.sourceType"
      :report-id="activeReport?.id"
      :initial-report="activeReport"
      @close="reportOpen = false"
    />

    <Modal :open="newsOpen" :title="activeNews?.title || '资讯详情'" wide @close="newsOpen = false">
      <div v-if="activeNews" class="news-reader">
        <div class="news-meta">
          <SignalGradeBadge :grade="activeNews.signal_grade" />
          <span v-if="activeNews.source_name" class="cs-date">{{ activeNews.source_name }}</span>
          <span class="cs-date num">{{ String(activeNews.published_at || '').slice(0, 16).replace('T', ' ') }}</span>
          <span class="spacer"></span>
          <button v-if="activeNews.source_url" type="button" class="btn btn-sm" @click="openExternalUrl(activeNews.source_url)">
            <ExternalLink :size="12" /> 打开原文链接
          </button>
        </div>
        <div v-if="activeNews.summary" class="news-summary">{{ activeNews.summary }}</div>
        <MarkdownView
          v-if="activeNews.content"
          :content="activeNews.content"
          class="news-content"
          @open="openBrain"
          @external="openExternalUrl"
        />
        <div v-else class="cs-hint-muted mt12">该资讯暂无正文，可打开原文链接查看。</div>
      </div>
    </Modal>
  </aside>
</template>

<style scoped>
.chart-side {
  display: flex;
  flex-direction: column;
  height: 100%;
  max-height: none;
  min-height: 0;
  overflow: hidden;
}
.chart-side-tabs {
  padding: 0 12px;
  margin-bottom: 0;
  flex-wrap: nowrap;
  flex: none;
}
.chart-side-tabs .tab {
  height: 34px;
  padding: 0 8px;
  font-size: 12px;
}
.chart-side-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.cs-pane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.cs-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 12px 13px 10px;
}
.cs-foot {
  flex: none;
  padding: 9px 13px 11px;
  border-top: 1px solid var(--line);
  background: var(--panel);
}
.cs-discuss {
  justify-content: center;
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.cs-discuss:hover {
  background: color-mix(in srgb, var(--accent) 20%, transparent);
  color: var(--accent-2);
}
.cs-date {
  font-size: 11px;
  color: var(--faint);
}
.cs-hint-muted {
  margin: 8px 0 0;
  font-size: 11px;
  color: var(--faint);
}

/* ---- AI 观点摘要 ---- */
.thesis-card {
  padding: 11px 12px 10px;
  border: 1px solid var(--accent-line);
  border-radius: var(--r-md);
  background: linear-gradient(180deg, var(--accent-soft), var(--panel-2));
}
.thesis-head {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.thesis-core {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-2);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  cursor: pointer;
}
.thesis-core.expanded,
.thesis-watch.expanded {
  display: block;
  -webkit-line-clamp: unset;
  overflow: visible;
}
.thesis-core:hover,
.thesis-watch:hover {
  color: var(--text);
}
.thesis-watch {
  margin: 7px 0 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--muted);
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
  cursor: pointer;
}
.thesis-watch b {
  color: var(--status-warn-text);
  font-weight: 600;
  margin-right: 3px;
}

/* ---- deep report list ---- */
.section-head {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 15px 2px 8px;
}
.section-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--faint);
}
.section-head .count {
  font-size: 11px;
  font-family: var(--mono);
  color: var(--faint);
}
.report-card {
  display: block;
  width: 100%;
  text-align: left;
  padding: 11px 12px 10px;
  margin-bottom: 9px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--panel-2);
  color: var(--text-2);
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, transform 0.1s ease;
}
.report-card:hover {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.report-card:active {
  transform: translateY(1px);
}
.report-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.report-title {
  margin-top: 6px;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.report-summary {
  margin: 5px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.report-hint {
  margin-top: 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--accent);
  opacity: 0.88;
}
.report-card:hover .report-hint {
  opacity: 1;
}

/* ---- intel feed ---- */
.intel-item {
  display: block;
  width: 100%;
  text-align: left;
  padding: 10px 4px;
  border: none;
  border-bottom: 1px solid var(--line);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}
.intel-item:hover {
  color: var(--text);
  background: var(--panel-2);
}
.intel-item:last-child {
  border-bottom: none;
}
.intel-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.intel-title {
  margin-top: 5px;
  font-size: 12px;
  font-weight: 550;
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.intel-summary {
  margin: 4px 0 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* ---- news reader (scrolls via Modal's .modal-body) ---- */
.news-reader {
  min-width: 0;
}
.news-meta {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
  padding-bottom: 10px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--line);
}
.news-summary {
  padding: 10px 12px;
  margin-bottom: 14px;
  border-left: 3px solid var(--accent);
  border-radius: 0 var(--r-sm) var(--r-sm) 0;
  background: var(--accent-soft);
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-2);
}
.news-content {
  font-size: 13px;
  line-height: 1.8;
}
.news-content :deep(.md) {
  color: var(--text-2);
}
</style>
