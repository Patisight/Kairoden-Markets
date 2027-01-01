<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Briefcase,
  CalendarClock,
  FileText,
  HeartPulse,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelRightClose,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wallet
} from 'lucide-vue-next'
import DeepReportModal from '../components/DeepReportModal.vue'
import ScheduleTimeline from '../components/ScheduleTimeline.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import MetricLabel from '../components/ui/MetricLabel.vue'
import PaneRestoreRail from '../components/ui/PaneRestoreRail.vue'
import RatingBadge from '../components/ui/RatingBadge.vue'
import SplitHandle from '../components/ui/SplitHandle.vue'
import { useSplitPane } from '../composables/useSplitPane'
import { get, post } from '../api'
import { refreshOverview, state, syncHeartbeatEnabled, toast } from '../store'
import { t } from '../i18n'
import { bjToday, fmtDateTime, fmtMoney, fmtPct, fmtPp, fmtQty, fmtSigned, pnlClass, timeAgo, truncate } from '../utils/format'
import type { CockpitData, DeepReportSummary, RhythmHeartbeatState, RhythmRun } from '../types/cognitive'

const router = useRouter()

const data = ref<CockpitData | null>(null)
const loading = ref(false)
const error = ref('')
const pollError = ref('')
const rhythmToggling = ref(false)
const leftTab = ref<'schedule' | 'holdings'>('schedule')
const rightTab = ref<'reports' | 'review'>('reports')
const scope = ref<'all' | 'stock' | 'industry'>('all')
const readingReport = ref<DeepReportSummary | null>(null)
const splitRef = ref<HTMLElement | null>(null)
const leftPane = useSplitPane({
  storageKey: 'cockpit.left',
  defaultSize: 48,
  min: 30,
  max: 70,
  side: 'left',
  unit: '%',
  containerRef: splitRef
})

const RIGHT_COLLAPSED_KEY = 'kairoden.split.cockpit.rightCollapsed'

function loadRightCollapsed(): boolean {
  try {
    return localStorage.getItem(RIGHT_COLLAPSED_KEY) === 'true'
  } catch {
    return false
  }
}

const rightCollapsed = ref(loadRightCollapsed())
if (leftPane.collapsed.value && rightCollapsed.value) {
  rightCollapsed.value = false
  try {
    localStorage.setItem(RIGHT_COLLAPSED_KEY, 'false')
  } catch {
    /* ignore storage errors */
  }
}

function setRightCollapsed(next: boolean): void {
  rightCollapsed.value = next
  try {
    localStorage.setItem(RIGHT_COLLAPSED_KEY, String(next))
  } catch {
    /* ignore storage errors */
  }
}

function collapseLeft(): void {
  if (rightCollapsed.value) setRightCollapsed(false)
  leftPane.collapse()
}

function expandLeft(): void {
  leftPane.expand()
}

function collapseRight(): void {
  if (leftPane.collapsed.value) leftPane.expand()
  setRightCollapsed(true)
}

function expandRight(): void {
  setRightCollapsed(false)
}

let pollTimer: number | null = null
let loadSeq = 0

const rhythm = computed<RhythmHeartbeatState>(() => data.value?.rhythm || {})
const account = computed(() => data.value?.account || null)
const stats = computed(() => data.value?.predictionStats || { total: 0, pending: 0, hit: 0, miss: 0, expired: 0, hitRatePct: null })
const reflections = computed(() => data.value?.reflections || [])
const recentCases = computed(() => data.value?.recentCases || [])
const reports = computed<DeepReportSummary[]>(() => data.value?.latestReports || [])
const recentRuns = computed<RhythmRun[]>(() => (data.value?.rhythmRuns || []).slice(0, 4))

const overviewAccounts = computed<any[]>(() => (state.overview?.accounts as any[]) || [])
const aiAccount = computed<any>(() => overviewAccounts.value.find((a) => a.type === 'simulated') || null)
const realAccount = computed<any>(() => overviewAccounts.value.find((a) => a.type === 'real_record') || null)
const aiHoldings = computed<any[]>(() => [...((aiAccount.value?.positions as any[]) || [])].slice(0, 12))
const realDiffPct = computed<number | null>(() => {
  if (!realAccount.value || !aiAccount.value) return null
  if (realAccount.value.totalPnlPct == null || aiAccount.value.totalPnlPct == null) return null
  return Number(realAccount.value.totalPnlPct) - Number(aiAccount.value.totalPnlPct)
})

const rhythmEnabled = computed(() => !!rhythm.value.enabled)
const rhythmQuiet = computed(() => !!rhythm.value.quiet)
const rhythmRunning = computed(() => !!rhythm.value.running)
const rhythmStatusLabel = computed(() => {
  if (rhythmRunning.value) return t('cockpit.statusRunning')
  if (!rhythmEnabled.value) return t('cockpit.statusPaused')
  if (rhythmQuiet.value) return t('cockpit.statusQuiet')
  return t('cockpit.statusActive')
})
const rhythmStatusTone = computed(() => {
  if (rhythmRunning.value) return 'accent'
  if (!rhythmEnabled.value) return 'flat'
  if (rhythmQuiet.value) return 'info'
  return 'accent'
})
const unlimited = computed(() => Number(rhythm.value.dailyLimit ?? 0) <= 0)
const runsTodayText = computed(() =>
  unlimited.value
    ? t('cockpit.kpiUnlimited', { n: rhythm.value.runsToday ?? 0 })
    : t('cockpit.kpiLimited', { n: rhythm.value.runsToday ?? 0, limit: rhythm.value.dailyLimit ?? 0 })
)
const nextWakeText = computed(() => {
  const raw = rhythm.value.nextWakeAt
  if (!raw) return t('cockpit.nextAuto')
  const dt = fmtDateTime(raw)
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(dt)) return t('cockpit.nextAuto')
  const today = bjToday()
  return dt.slice(0, 10) === today ? t('cockpit.nextAt', { time: dt.slice(11, 16) }) : t('cockpit.nextAt', { time: dt.slice(5, 16) })
})

const reportCounts = computed(() => {
  const list = reports.value
  return {
    all: list.length,
    stock: list.filter((r) => r.scope === 'stock').length,
    industry: list.filter((r) => r.scope === 'industry').length
  }
})
const filteredReports = computed(() => {
  if (scope.value === 'all') return reports.value
  return reports.value.filter((r) => r.scope === scope.value)
})

function phaseLabel(id: string): string {
  if (id === 'research_pulse') return '深度投研脉冲'
  return data.value?.phases?.find((p) => p.id === id)?.label || id
}

function runTone(status: string): string {
  if (status === 'done') return 'ok'
  if (status === 'error') return 'danger'
  if (status === 'running') return 'warn'
  if (status === 'quiet_ok') return 'info'
  return 'flat'
}

function runStatusLabel(status: string): string {
  return ({ done: '完成', running: '运行中', error: '失败', stopped: '已停止', quiet_ok: '静默巡检' } as Record<string, string>)[status] || status
}

function reflectionLabel(status: string): string {
  if (status === 'promoted') return '已沉淀为规则'
  if (status === 'validated') return '已追加采信'
  if (status === 'rejected') return '已否决'
  return '候选观察中'
}

function reflectionTone(status: string): string {
  if (status === 'promoted') return 'accent'
  if (status === 'validated') return 'ok'
  if (status === 'rejected') return 'danger'
  return 'flat'
}

function reportSummary(item: DeepReportSummary): string {
  return truncate(item.summary || item.conclusions || '点击阅读完整深度研报', 160)
}

async function load(silent = false): Promise<void> {
  const seq = ++loadSeq
  if (!silent) loading.value = true
  if (!silent) error.value = ''
  try {
    const r = await get<CockpitData>('/cockpit')
    if (seq !== loadSeq) return
    data.value = r
    error.value = ''
    pollError.value = ''
    if (!silent) void refreshOverview()
    if (r.rhythm?.running) startPoll()
    else stopPoll()
  } catch (e) {
    if (seq !== loadSeq) return
    const msg = (e as Error).message || '请求失败'
    if (data.value) {
      pollError.value = msg
    } else {
      error.value = msg
    }
    if (!silent) toast(msg, 'error')
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

function stopPoll(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer)
    pollTimer = null
  }
}

function startPoll(): void {
  if (pollTimer !== null) return
  pollTimer = window.setInterval(async () => {
    if (document.hidden) return
    await load(true)
    if (!rhythm.value.running) stopPoll()
  }, 6000)
}

function refreshOnVisible(): void {
  if (document.hidden) return
  void load(true)
  if (rhythm.value.running) startPoll()
}

async function toggleRhythm(): Promise<void> {
  if (rhythmToggling.value) return
  rhythmToggling.value = true
  try {
    const next = await post<RhythmHeartbeatState>('/rhythm/toggle', { enabled: !rhythm.value.enabled })
    if (data.value) data.value.rhythm = { ...(data.value.rhythm || {}), ...next }
    syncHeartbeatEnabled(!!next.enabled, next as Record<string, unknown>)
    toast(
      next.enabled ? '自主运行已开启，Kairoden会按日程与休眠时段自主研究' : '自主运行已暂停，已安排的任务不会再自动唤醒',
      next.enabled ? 'success' : 'info',
      5000
    )
    await load(true)
  } catch (e) {
    toast((e as Error).message, 'error', 7000)
  } finally {
    rhythmToggling.value = false
  }
}

function openChart(code: string | null | undefined): void {
  if (code) void router.push(`/chart/${code}`)
}

function openRun(run: RhythmRun): void {
  if (run.session_id) void router.push(`/agent?session=${run.session_id}`)
}

function openReport(item: DeepReportSummary): void {
  readingReport.value = item
}

function onReportCardKeydown(e: KeyboardEvent, item: DeepReportSummary): void {
  if (e.target !== e.currentTarget) return
  e.preventDefault()
  openReport(item)
}

function discussReport(item: DeepReportSummary): void {
  const target = item.stockName ? `，标的 ${item.stockName}${item.stockCode ? ` ${item.stockCode}` : ''}` : ''
  const prompt = `我刚读完你的深度研报《${item.title}》（${item.date}）${target}，想和你交流几个看法：\n1. `
  void router.push({
    path: '/agent',
    query: {
      mode: 'mentor',
      stock: item.stockCode || undefined,
      prompt
    }
  })
}

function goCompare(): void {
  void router.push('/performance?view=compare')
}

onMounted(async () => {
  document.addEventListener('visibilitychange', refreshOnVisible)
  await load()
})
onUnmounted(() => {
  document.removeEventListener('visibilitychange', refreshOnVisible)
  stopPoll()
})
</script>

<template>
  <div class="ws-frame cockpit-ws">
    <div class="cockpit-top">
      <div class="cockpit-title">
        <span class="cockpit-eyebrow">{{ t('cockpit.heroTitle') }}</span>
        <span class="badge" :class="rhythmStatusTone">
          <span v-if="rhythmRunning" class="spinner mini-spinner"></span>
          <Moon v-else-if="rhythmQuiet && rhythmEnabled" :size="12" />
          <HeartPulse v-else :size="12" />
          {{ rhythmStatusLabel }}
        </span>
        <span class="next-pill"><CalendarClock :size="12" /> {{ nextWakeText }}</span>
        <button
          v-if="pollError && data"
          type="button"
          class="badge warn poll-warn-pill"
          :title="`${pollError}`"
          @click="load()"
        >
          <AlertTriangle :size="11" /> {{ t('common.retry') }}
        </button>
      </div>
      <div class="cockpit-actions">
        <button
          type="button"
          class="pill-toggle"
          :class="{ on: rhythm.enabled }"
          role="switch"
          :aria-checked="!!rhythm.enabled"
          :disabled="rhythmToggling"
          @click="toggleRhythm"
        >
          <span class="pill-switch"><i></i></span>
          <span>{{ rhythm.enabled ? t('cockpit.toggleOn') : t('cockpit.toggleOff') }}</span>
          <span v-if="rhythmToggling" class="spinner mini-spinner"></span>
        </button>
        <button type="button" class="btn btn-sm btn-primary" @click="router.push('/agent?mode=mentor')">
          <Sparkles :size="13" /> {{ t('cockpit.askBtn') }}
        </button>
        <button type="button" class="btn btn-sm" @click="router.push('/research')">
          <FileText :size="13" /> {{ t('cockpit.reportsBtn') }}
        </button>
        <button type="button" class="btn btn-sm btn-ghost" :disabled="loading" :title="t('common.refresh')" @click="load()">
          <RefreshCw :size="13" :class="{ spin: loading }" />
        </button>
      </div>
    </div>

    <div v-if="error && !data" class="notice danger">
      驾驶舱加载失败：{{ error }}。请确认本地数据服务已启动。
      <button type="button" class="btn btn-xs" style="margin-left: 8px" @click="load()">重试</button>
    </div>

    <div v-if="loading && !data" class="loading"><span class="spinner"></span> 汇总Kairoden自主投资进度…</div>

    <template v-else-if="data">
      <div class="ws-kpi-strip">
        <button class="ws-kpi" type="button" @click="router.push('/positions')">
          <div class="ws-kpi-label"><Wallet :size="12" /> {{ t('cockpit.kpiSim') }}</div>
          <div class="ws-kpi-value num">
            <span class="currency-prefix">¥</span>{{ fmtMoney(account?.totalAssets) }}
          </div>
          <div class="ws-kpi-foot">
            <span :class="pnlClass(account?.totalPnl)">
              {{ t('cockpit.kpiTotalPnl', { val: fmtSigned(account?.totalPnl), pct: fmtPct(account?.totalPnlPct) }) }}
            </span>
            <span :class="pnlClass(account?.todayPnlPct)">{{ t('cockpit.kpiToday', { pct: fmtPct(account?.todayPnlPct) }) }}</span>
          </div>
        </button>

        <button class="ws-kpi" type="button" @click="goCompare">
          <div class="ws-kpi-label"><ShieldCheck :size="12" /> {{ t('cockpit.kpiReal') }}</div>
          <template v-if="realAccount">
            <div class="ws-kpi-value num">
              <span class="currency-prefix">¥</span>{{ fmtMoney(realAccount.totalAssets) }}
            </div>
            <div class="ws-kpi-foot">
              <template v-if="realDiffPct != null">
                <span class="foot-alpha">
                  <MetricLabel :label="t('cockpit.kpiAlpha')" :tip="t('cockpit.alphaTip')" />
                  <b class="num" :class="pnlClass(realDiffPct)">{{ fmtPp(realDiffPct) }}</b>
                </span>
              </template>
              <span v-else class="faint">—</span>
              <span class="muted">{{ t('cockpit.kpiPositions', { n: realAccount.positionCount || 0 }) }}</span>
            </div>
          </template>
          <template v-else>
            <div class="ws-kpi-value cta">—</div>
            <div class="ws-kpi-foot"><span class="muted">{{ t('common.empty') }}</span></div>
          </template>
        </button>

        <button class="ws-kpi" type="button" @click="router.push('/heartbeat')">
          <div class="ws-kpi-label"><Activity :size="12" /> {{ t('cockpit.kpiRhythm') }}</div>
          <div class="ws-kpi-value">{{ rhythmStatusLabel }}</div>
          <div class="ws-kpi-foot">
            <span>{{ t('cockpit.kpiRunsToday', { text: runsTodayText }) }}</span>
            <span class="muted">{{ nextWakeText }}</span>
          </div>
        </button>

        <button class="ws-kpi" type="button" @click="router.push('/research')">
          <div class="ws-kpi-label"><FileText :size="12" /> {{ t('cockpit.kpiReports') }}</div>
          <div class="ws-kpi-value num">{{ reportCounts.all }}</div>
          <div class="ws-kpi-foot">
            <span>{{ t('cockpit.kpiStockReports', { n: reportCounts.stock }) }}</span>
            <span class="muted">{{ t('cockpit.kpiIndustryReports', { n: reportCounts.industry }) }}</span>
          </div>
        </button>
      </div>

      <div ref="splitRef" class="split-shell cockpit-split">
        <PaneRestoreRail
          v-if="leftPane.collapsed.value"
          side="left"
          label="日程与持仓"
          class="restore-rail-left"
          @restore="expandLeft"
        />

        <section
          class="ws-pane split-pane"
          :class="{
            animating: !leftPane.dragging.value,
            'is-collapsed': leftPane.collapsed.value,
            'is-expanded-full': rightCollapsed
          }"
          :style="rightCollapsed ? undefined : { width: leftPane.styleWidth.value }"
          :aria-hidden="leftPane.collapsed.value || undefined"
        >
          <div class="ws-pane-head cockpit-pane-head">
            <div class="pane-title">{{ t('cockpit.leftSchedule') }}</div>
            <span class="spacer"></span>
            <div class="seg">
              <button type="button" :class="{ on: leftTab === 'schedule' }" @click="leftTab = 'schedule'">{{ t('cockpit.leftSchedule') }}</button>
              <button type="button" :class="{ on: leftTab === 'holdings' }" @click="leftTab = 'holdings'">
                {{ t('cockpit.leftHoldings', { n: aiHoldings.length }) }}
              </button>
            </div>
            <button
              type="button"
              class="icon-btn pane-collapse-btn"
              :title="t('cockpit.collapseLeft')"
              :aria-label="t('cockpit.collapseLeft')"
              @click="collapseLeft"
            >
              <PanelLeftClose :size="13" />
            </button>
          </div>

          <div class="ws-pane-scroll pane-body">
            <template v-if="leftTab === 'schedule'">
              <ScheduleTimeline :timeline="data.scheduleTimeline" compact @open-stock="openChart" />

              <div class="sub-head">
                <Activity :size="12" class="accent" /> {{ t('cockpit.recentTitle') }}
                <span class="spacer"></span>
                <button type="button" class="link-btn" @click="router.push('/heartbeat')">
                  {{ t('cockpit.viewTimeline') }} <ArrowUpRight :size="12" />
                </button>
              </div>
              <div
                v-for="run in recentRuns"
                :key="run.id"
                class="run-item"
                :class="{ clickable: !!run.session_id }"
                :role="run.session_id ? 'button' : undefined"
                :tabindex="run.session_id ? 0 : undefined"
                @click="openRun(run)"
                @keydown.enter.prevent="openRun(run)"
                @keydown.space.prevent="openRun(run)"
              >
                <div class="run-top">
                  <span class="badge" :class="runTone(run.status)">{{ runStatusLabel(run.status) }}</span>
                  <span class="run-phase">{{ phaseLabel(run.phase) }}</span>
                  <span class="spacer"></span>
                  <span class="tiny faint">{{ timeAgo(run.started_at) }}</span>
                </div>
                <div class="run-summary">{{ truncate(run.summary || run.error || '本轮没有留下文字摘要', 110) }}</div>
              </div>
              <EmptyState
                v-if="!recentRuns.length"
                :icon="Activity"
                title="暂无运行记录"
                description="开启自主运行后，Kairoden会按日程巡检市场并沉淀记录。"
                compact
              />
            </template>

            <template v-else>
              <button v-for="h in aiHoldings" :key="h.code" type="button" class="holding-row" @click="openChart(h.code)">
                <div class="grow">
                  <div class="row" style="gap: 6px">
                    <b class="small">{{ h.name || h.code }}</b>
                    <span class="mono tiny faint">{{ h.code }}</span>
                    <span class="spacer"></span>
                    <span class="num small" :class="pnlClass(h.unrealized_pnl_pct)">{{ fmtPct(h.unrealized_pnl_pct) }}</span>
                  </div>
                  <div class="tiny faint num-line">
                    市值 {{ fmtMoney(h.market_value, 0) }} 元 · 持仓 {{ fmtQty(h.quantity) }} 股<span v-if="h.weight != null"> · 仓位 {{ Number(h.weight).toFixed(1) }}%</span>
                  </div>
                </div>
                <ArrowUpRight :size="13" class="faint" />
              </button>
              <EmptyState
                v-if="!aiHoldings.length"
                :icon="Briefcase"
                :title="aiAccount ? 'Kairoden模拟盘暂无持仓' : '未配置模拟账户'"
                :description="aiAccount ? '当前模拟盘处于空仓等待状态。' : '请先在模拟盘完成初始化后再查看持仓。'"
                compact
              />
            </template>
          </div>
        </section>

        <SplitHandle
          v-if="!leftPane.collapsed.value && !rightCollapsed"
          :dragging="leftPane.dragging.value"
          :collapsed="leftPane.collapsed.value"
          side="left"
          @dragstart="leftPane.startDrag"
          @reset="leftPane.reset"
          @keydown="leftPane.onKeydown"
        />

        <section
          class="ws-pane split-main right-pane"
          :class="{
            animating: !leftPane.dragging.value,
            'is-collapsed': rightCollapsed
          }"
          :aria-hidden="rightCollapsed || undefined"
        >
          <div class="ws-pane-head cockpit-pane-head">
            <div class="pane-title">{{ t('cockpit.rightReports') }}</div>
            <span class="spacer"></span>
            <div class="seg">
              <button type="button" :class="{ on: rightTab === 'reports' }" @click="rightTab = 'reports'">{{ t('cockpit.rightReports') }}</button>
              <button type="button" :class="{ on: rightTab === 'review' }" @click="rightTab = 'review'">{{ t('cockpit.rightReview') }}</button>
            </div>
            <button
              type="button"
              class="icon-btn pane-collapse-btn"
              :title="t('cockpit.collapseRight')"
              :aria-label="t('cockpit.collapseRight')"
              @click="collapseRight"
            >
              <PanelRightClose :size="13" />
            </button>
          </div>

          <div class="ws-pane-scroll pane-body">
            <template v-if="rightTab === 'reports'">
              <div class="scope-chips">
                <button type="button" class="chip" :class="{ on: scope === 'all' }" @click="scope = 'all'">{{ t('cockpit.scopeAll', { n: reportCounts.all }) }}</button>
                <button type="button" class="chip" :class="{ on: scope === 'stock' }" @click="scope = 'stock'">{{ t('cockpit.scopeStock', { n: reportCounts.stock }) }}</button>
                <button type="button" class="chip" :class="{ on: scope === 'industry' }" @click="scope = 'industry'">{{ t('cockpit.scopeIndustry', { n: reportCounts.industry }) }}</button>
              </div>

              <div
                v-for="item in filteredReports"
                :key="item.uid"
                class="report-card"
                role="button"
                tabindex="0"
                @click="openReport(item)"
                @keydown.enter="onReportCardKeydown($event, item)"
                @keydown.space="onReportCardKeydown($event, item)"
              >
                <div class="report-top">
                  <span class="badge" :class="item.scope === 'stock' ? 'accent' : 'info'">{{ item.scope === 'stock' ? t('cockpit.badgeStock') : t('cockpit.badgeIndustry') }}</span>
                  <RatingBadge v-if="item.rating" :rating="item.rating" />
                  <button v-if="item.stockCode" type="button" class="stock-chip" @click.stop="openChart(item.stockCode)">
                    {{ item.stockName || item.stockCode }}
                    <ArrowUpRight :size="11" />
                  </button>
                  <span class="spacer"></span>
                  <span class="tiny faint">{{ String(item.date || '').slice(0, 10) }}</span>
                </div>
                <div class="report-title">{{ item.title }}</div>
                <div class="report-summary">{{ reportSummary(item) }}</div>
                <div class="report-actions">
                  <button type="button" class="btn btn-xs btn-ghost" @click.stop="openReport(item)"><FileText :size="12" /> {{ t('cockpit.readReport') }}</button>
                  <button type="button" class="btn btn-xs btn-ghost" @click.stop="discussReport(item)"><MessageSquare :size="12" /> {{ t('cockpit.giveFeedback') }}</button>
                </div>
              </div>
              <EmptyState
                v-if="!filteredReports.length"
                :icon="FileText"
                title="暂无深度研报"
                description="这一分类下还没有深度研报，Kairoden深研完成后会出现在这里。"
                compact
              />
            </template>

            <template v-else>
              <div class="review-summary">
                <div class="review-line">
                  自主校验：命中 <b class="success">{{ stats.hit }}</b> · 失误 <b class="danger">{{ stats.miss }}</b> · 待到期跟踪
                  <b>{{ stats.pending }}</b>
                </div>
                <div class="tiny faint">
                  命中率 {{ stats.hitRatePct == null ? '—' : `${stats.hitRatePct}%` }} · 全部由Kairoden自行结算，无需手动打分
                </div>
              </div>

              <div class="sub-head">
                <Activity :size="12" class="accent" /> 实盘复盘心得
                <span class="badge">{{ recentCases.length }}</span>
              </div>
              <div
                v-for="c in recentCases"
                :key="c.id"
                class="case-row"
                :class="{ clickable: !!c.code }"
                :role="c.code ? 'button' : undefined"
                :tabindex="c.code ? 0 : undefined"
                @click="openChart(c.code)"
                @keydown.enter.prevent="openChart(c.code)"
                @keydown.space.prevent="openChart(c.code)"
              >
                <div class="case-side" :class="c.direction === 'buy' ? 'buy' : 'sell'">
                  {{ c.direction === 'buy' ? '买' : '卖' }}
                </div>
                <div class="grow">
                  <div class="row" style="gap: 6px">
                    <b class="small">{{ c.name || c.code }}</b>
                    <span class="mono tiny faint">{{ c.code }}</span>
                    <span class="spacer"></span>
                    <span v-if="c.pnl_pct != null" class="num small" :class="pnlClass(c.pnl_pct)">{{ fmtPct(c.pnl_pct) }}</span>
                  </div>
                  <div class="case-lesson">{{ truncate(c.lesson, 120) }}</div>
                </div>
              </div>
              <EmptyState
                v-if="!recentCases.length"
                :icon="ShieldCheck"
                title="暂无实盘复盘心得"
                description="完成交易闭环复盘后，经验教训会沉淀在这里。"
                compact
              />

              <div class="sub-head">
                <Sparkles :size="12" class="accent" /> 策略进化记录
                <span class="badge">{{ reflections.length }}</span>
              </div>
              <div v-for="r in reflections" :key="r.id" class="reflection">
                <div class="row" style="gap: 6px">
                  <span class="badge" :class="reflectionTone(r.status)">{{ reflectionLabel(r.status) }}</span>
                  <span class="spacer"></span>
                  <span class="tiny faint">{{ String(r.created_at || '').slice(0, 10) }}</span>
                </div>
                <div class="reflection-change">{{ r.proposed_change }}</div>
                <div class="tiny muted reflection-why">{{ truncate(r.rationale, 120) }}</div>
              </div>
              <EmptyState
                v-if="!reflections.length"
                :icon="Sparkles"
                title="暂无策略进化记录"
                description="Kairoden在周期复盘中提炼的新规则候选会显示在这里。"
                compact
              />
            </template>
          </div>
        </section>

        <PaneRestoreRail
          v-if="rightCollapsed"
          side="right"
          label="研报与观点"
          class="restore-rail-right"
          @restore="expandRight"
        />
      </div>
    </template>

    <DeepReportModal
      :open="!!readingReport"
      :source-type="readingReport?.sourceType"
      :report-id="readingReport?.id"
      :initial-report="readingReport"
      @close="readingReport = null"
    />
  </div>
</template>

<style scoped>
.cockpit-ws {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow: hidden !important;
}
.cockpit-top {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 12px;
  min-height: 38px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line);
  min-width: 0;
}
.cockpit-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.cockpit-eyebrow {
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-2);
  white-space: nowrap;
}
.mini-spinner {
  width: 9px;
  height: 9px;
  border-width: 1.5px;
}
.next-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 23px;
  padding: 0 9px;
  border-radius: var(--r-pill);
  border: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.02);
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
}
.poll-warn-pill {
  cursor: pointer;
}
.cockpit-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.cockpit-actions .btn {
  white-space: nowrap;
  flex: none;
}
.ws-kpi-strip {
  flex: none;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.ws-kpi {
  min-width: 0;
  overflow: hidden;
  text-align: left;
  cursor: pointer;
  font: inherit;
  color: inherit;
  border: none;
  transition: background 0.15s ease;
}
.ws-kpi:hover {
  background: var(--accent-soft);
}
.ws-kpi-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--faint);
  white-space: nowrap;
}
.ws-kpi-value {
  font-size: 18px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ws-kpi-value.cta {
  font-size: 13.5px;
  color: var(--accent-2);
}
.ws-kpi-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
}
.foot-alpha {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.foot-alpha b {
  font-weight: 600;
}
.cockpit-split {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  gap: 0;
  overflow: hidden;
}
.cockpit-split > .split-pane.is-expanded-full {
  flex: 1;
  width: auto !important;
}
.cockpit-split > .split-pane.is-collapsed,
.cockpit-split > .right-pane.is-collapsed {
  flex: none !important;
  width: 0 !important;
  min-width: 0 !important;
  border-width: 0 !important;
  opacity: 0;
  pointer-events: none;
}
.cockpit-split > .right-pane.animating {
  transition: width var(--dur-mid) var(--ease-out-expo), opacity var(--dur-fast) var(--ease-out-expo);
}
.restore-rail-left {
  margin-right: 8px;
}
.restore-rail-right {
  margin-left: 8px;
}
.ws-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--panel);
}
.cockpit-pane-head {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-height: 44px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--line);
  min-width: 0;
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
.pane-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
}
.ws-pane-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.pane-body {
  padding: 14px 18px 16px;
}
.sub-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 14px 0 7px;
  font-size: 11.5px;
  color: var(--text-2);
  border-bottom: 1px solid var(--line);
}
.link-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: none;
  background: none;
  color: var(--accent);
  cursor: pointer;
  font-size: 11px;
  padding: 0;
}
.link-btn:hover {
  text-decoration: underline;
}
.run-item {
  padding: 10px 4px;
  border-bottom: 1px solid var(--line-subtle);
  border-radius: var(--r-xs);
}
.run-item.clickable {
  cursor: pointer;
}
.run-item.clickable:hover,
.run-item.clickable:focus-visible {
  background: rgba(255, 255, 255, 0.025);
}
.run-item:last-child {
  border-bottom: none;
}
.run-top {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.run-phase {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
}
.run-summary {
  margin-top: 4px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.holding-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 10px 4px;
  border: none;
  border-bottom: 1px solid var(--line-subtle);
  background: transparent;
  color: var(--text-2);
  text-align: left;
  cursor: pointer;
}
.holding-row:last-child {
  border-bottom: none;
}
.holding-row:hover,
.holding-row:focus-visible {
  background: rgba(255, 255, 255, 0.025);
}
.num-line {
  margin-top: 2px;
}
.scope-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.chip {
  height: 26px;
  padding: 0 11px;
  border-radius: var(--r-pill);
  border: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.02);
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}
.chip:hover {
  border-color: var(--line-strong);
  color: var(--text-2);
}
.chip.on {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-2);
}
.report-card {
  padding: 14px 4px 15px;
  border-bottom: 1px solid var(--line-subtle);
  border-radius: var(--r-xs);
  cursor: pointer;
  outline-offset: -2px;
}
.report-card:last-child {
  border-bottom: none;
}
.report-card:hover .report-title,
.report-card:focus-visible .report-title {
  color: var(--accent-2);
}
.report-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.stock-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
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
.stock-chip:hover {
  color: var(--text);
  background: color-mix(in srgb, var(--accent) 22%, transparent);
}
.report-title {
  margin-top: 7px;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.5;
  color: var(--text);
  transition: color 0.14s ease;
}
.report-summary {
  margin-top: 4px;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.report-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 9px;
}
.review-summary {
  padding: 4px 0 14px;
  border-bottom: 1px solid var(--line);
}
.review-line {
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text-2);
}
.review-line b {
  font-family: var(--mono);
  font-weight: 600;
}
.case-row {
  display: flex;
  gap: 9px;
  align-items: center;
  padding: 10px 4px;
  border-bottom: 1px solid var(--line-subtle);
  border-radius: var(--r-xs);
}
.case-row.clickable {
  cursor: pointer;
}
.case-row:last-child {
  border-bottom: none;
}
.case-row.clickable:hover,
.case-row.clickable:focus-visible {
  background: rgba(255, 255, 255, 0.025);
}
.case-side {
  width: 22px;
  height: 22px;
  flex: none;
  border-radius: var(--r-xs);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
}
.case-side.buy {
  background: var(--mkt-up-soft);
  color: var(--mkt-up-text);
  border: 1px solid color-mix(in srgb, var(--mkt-up) 32%, transparent);
}
.case-side.sell {
  background: var(--mkt-down-soft);
  color: var(--mkt-down-text);
  border: 1px solid color-mix(in srgb, var(--mkt-down) 32%, transparent);
}
.case-lesson {
  margin-top: 4px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.reflection {
  padding: 10px 0;
  border-bottom: 1px solid var(--line-subtle);
}
.reflection:last-child {
  border-bottom: none;
}
.reflection-change {
  margin-top: 5px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text);
}
.reflection-why {
  margin-top: 2px;
  line-height: 1.6;
}
@media (max-width: 1240px) {
  .cockpit-title .next-pill {
    display: none;
  }
}
@media (max-width: 1100px) {
  .cockpit-actions {
    margin-left: 0;
    width: 100%;
  }
}
@media (max-width: 1040px) {
  .cockpit-split {
    flex-direction: column;
    gap: 12px;
  }
  .cockpit-split > .split-handle,
  .cockpit-split > .pane-restore-rail,
  .pane-collapse-btn {
    display: none !important;
  }
  .cockpit-split > .split-pane,
  .cockpit-split > .right-pane {
    flex: 1 1 0 !important;
    width: 100% !important;
    min-width: 0 !important;
    opacity: 1 !important;
    border-width: 1px !important;
    border-color: var(--line) !important;
    pointer-events: auto !important;
  }
}
@media (max-width: 820px) {
  .ws-kpi-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
