<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  HeartPulse,
  History,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SkipForward,
  Sparkles,
  Square,
  Trash2,
  XCircle
} from 'lucide-vue-next'
import Modal from '../components/Modal.vue'
import ScheduleTimeline from '../components/ScheduleTimeline.vue'
import StockSearchInput from '../components/StockSearchInput.vue'
import WorkspaceSubnav from '../components/WorkspaceSubnav.vue'
import { mindTabs } from '../components/workspaceTabs'
import EmptyState from '../components/ui/EmptyState.vue'
import MetricLabel from '../components/ui/MetricLabel.vue'
import { del, get, patch, post, put } from '../api'
import { confirmDialog, refreshOverview, state as appState, syncHeartbeatEnabled, toast } from '../store'
import { isProviderReady } from '../utils/desktop'
import { bjToday, countdown, fmtDateTime, timeAgo, truncate } from '../utils/format'
import type {
  AgentTaskItem,
  AgentTaskStats,
  AgentTaskStatus,
  AgentTaskType,
  HeartbeatHealthDiagnostics,
  RhythmHeartbeatState,
  RhythmPhase,
  RhythmPhaseMeta,
  RhythmRun,
  ScheduleTimeline as ScheduleTimelineData
} from '../types/cognitive'

const router = useRouter()
const route = useRoute()
const hb = ref<any>(null)
const loadError = ref('')
const history = ref<any[]>([])
const loading = ref(false)
const running = ref(false)
const stopping = ref(false)
const savingConfig = ref(false)
const cancelingNext = ref(false)
const scheduling = ref(false)
const scheduleOpen = ref(false)
const scheduleAt = ref('')
const scheduleReason = ref('')
const now = ref(Date.now())
const backfill = ref<any>(null)
const backfillBusy = ref(false)
const rhythm = ref<{
  state: RhythmHeartbeatState
  phases: RhythmPhaseMeta[]
  runs: RhythmRun[]
  agenda?: AgentTaskItem[]
  agendaStats?: AgentTaskStats
  scheduleTimeline?: ScheduleTimelineData | null
} | null>(null)
const phaseRunning = ref<RhythmPhase | ''>('')

let loadReqSeq = 0
let reloadTimer: number | null = null
let clockTimer: number | null = null
let backfillTimer: number | null = null
const phaseFollowTimers = new Set<number>()

type HbTab = 'schedule' | 'agenda' | 'audit' | 'backfill' | 'config'
const HB_TABS: HbTab[] = ['schedule', 'agenda', 'audit', 'backfill', 'config']
function tabFromQuery(): HbTab {
  const tab = String(route.query.tab || '')
  return (HB_TABS as string[]).includes(tab) ? (tab as HbTab) : 'schedule'
}
const hbTab = ref<HbTab>(tabFromQuery())
const agendaItems = ref<AgentTaskItem[]>([])
const agendaStats = ref<AgentTaskStats | null>(null)
const agendaFilter = ref<'open' | 'done' | 'all'>('open')
const agendaModalOpen = ref(false)
const agendaBusy = ref(false)
const replenishBusy = ref(false)
const agendaForm = reactive({
  title: '',
  taskType: 'deep_stock_eval' as AgentTaskType,
  targetCode: '',
  targetName: '',
  priority: 60,
  rationale: ''
})

const taskTypeOptions: { key: AgentTaskType; label: string }[] = [
  { key: 'macro_news', label: '宏观主线' },
  { key: 'discover_targets', label: '标的发掘' },
  { key: 'deep_stock_eval', label: '深度评价' },
  { key: 'kline_technical', label: 'K线诊断' },
  { key: 'thesis_refresh', label: '台账重检' },
  { key: 'prediction_audit', label: '预判复核' },
  { key: 'sector_chain', label: '板块跟踪' },
  { key: 'follow_up', label: '后续跟踪' }
]
const TASK_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  taskTypeOptions.map((t) => [t.key, t.label])
)

const TRIGGER_LABELS: Record<string, string> = {
  schedule: '定时触发',
  scheduled: '定时触发',
  manual: '手动触发',
  agenda: '议程驱动',
  wake: '唤醒触发',
  auto: '自动触发',
  startup: '启动触发',
  recovery: '恢复触发'
}

const configPresets = [
  { label: '完全自主', hint: '不限次 · 20 分间隔', intervalMin: 20, dailyLimit: 0, maxSteps: 24 },
  { label: '全天均衡', hint: '不限次 · 30 分间隔', intervalMin: 30, dailyLimit: 0, maxSteps: 24 },
  { label: '轻度巡检', hint: '12 次/日 · 60 分间隔', intervalMin: 60, dailyLimit: 12, maxSteps: 20 }
]

const tabs = computed(() => mindTabs(route))

const config = reactive({
  enabled: false,
  intervalMin: 30,
  quietStart: '23:00',
  quietEnd: '07:30',
  dailyLimit: 24,
  maxSteps: 24
})

const nextLabel = computed(() => {
  void now.value
  if (!hb.value?.nextWakeAt) return '未安排'
  const sec = Math.round((new Date(hb.value.nextWakeAt).getTime() - now.value) / 1000)
  return countdown(sec)
})

const activeProvider = computed(() =>
  (appState.settings?.providers || []).find((p: any) => p.id === appState.settings?.activeProviderId) || null
)
const providerReady = computed(() => isProviderReady(activeProvider.value))
const hbRunning = computed(() => running.value || !!hb.value?.running)
const phases = computed<RhythmPhaseMeta[]>(() => rhythm.value?.phases || [])
const rhythmState = computed<RhythmHeartbeatState>(() => rhythm.value?.state || {})
const rhythmRuns = computed<RhythmRun[]>(() => rhythm.value?.runs || [])
const health = computed<HeartbeatHealthDiagnostics | null>(() => {
  return rhythmState.value.health || hb.value?.health || null
})
const suspendedNow = computed(() =>
  !!(rhythmState.value.suspended || hb.value?.suspended || health.value?.suspended)
)
const healthRateTone = computed(() => {
  const h = health.value
  if (!h || h.total7d <= 0) return 'flat'
  if (h.successRatePct >= 80) return 'success'
  if (h.successRatePct >= 50) return 'warn'
  return 'danger'
})
const scheduleTimeline = computed<ScheduleTimelineData | null>(
  () => rhythm.value?.scheduleTimeline || hb.value?.scheduleTimeline || null
)
const unlimited = computed({
  get: () => Number(config.dailyLimit ?? 0) <= 0,
  set: (on: boolean) => {
    config.dailyLimit = on ? 0 : config.dailyLimit > 0 ? config.dailyLimit : 24
  }
})
const runsTodayText = computed(() =>
  hb.value?.dailyLimit <= 0 || hb.value?.unlimited
    ? `${hb.value?.runsToday ?? 0} 次 · 不限上限`
    : `${hb.value?.runsToday ?? 0} / ${hb.value?.dailyLimit ?? 0} 次`
)
const currentPhase = computed<RhythmPhase>(() => rhythmState.value.currentPhase || 'pre_market')
const openAgendaCount = computed(() =>
  agendaStats.value
    ? agendaStats.value.pending + agendaStats.value.inProgress
    : agendaItems.value.filter((t) => t.status === 'pending' || t.status === 'in_progress').length
)
const filteredAgenda = computed(() => {
  if (agendaFilter.value === 'done') return agendaItems.value.filter((t) => t.status === 'done')
  if (agendaFilter.value === 'all') return agendaItems.value
  return agendaItems.value.filter((t) => t.status === 'pending' || t.status === 'in_progress')
})

/** True ISO-8601 week string for the current Beijing calendar date. */
function isoWeekOfNow(): string {
  const [y, m, d] = bjToday().split('-').map(Number)
  const utc = new Date(Date.UTC(y, m - 1, d))
  const day = utc.getUTCDay() || 7
  utc.setUTCDate(utc.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1))
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`
}

function phaseDone(id: RhythmPhase): boolean {
  const value = (rhythmState.value.lastPhaseDates || {})[id]
  if (!value) return false
  return id === 'weekly_monthly' ? value === isoWeekOfNow() : value === bjToday()
}

function phaseLabel(id: string): string {
  if (id === 'research_pulse') return '深度投研脉冲'
  return phases.value.find((p) => p.id === id)?.label || id
}

function triggerLabel(raw: string | undefined): string {
  if (!raw) return '—'
  return TRIGGER_LABELS[raw] || raw
}

function taskTypeLabel(type: string): string {
  return TASK_TYPE_LABELS[type] || type
}

function taskStatusMeta(status: AgentTaskStatus): { label: string; tone: string } {
  if (status === 'in_progress') return { label: '进行中', tone: 'warn' }
  if (status === 'done') return { label: '已完成', tone: 'ok' }
  if (status === 'skipped') return { label: '已跳过', tone: 'flat' }
  return { label: '待处理', tone: 'flat' }
}

function artifactsOfTask(task: AgentTaskItem): string[] {
  try {
    const parsed = JSON.parse(task.artifact_paths || '[]')
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    return []
  }
}

function setHbTab(tab: HbTab): void {
  hbTab.value = tab
  const query = { ...route.query }
  if (tab === 'schedule') delete query.tab
  else query.tab = tab
  void router.replace({ query })
}

function quietOf(run: RhythmRun): boolean {
  if (run.quiet_ok) return true
  try {
    const d = JSON.parse(run.decisions_json || '{}') as { quietOk?: boolean }
    return !!d.quietOk
  } catch {
    return false
  }
}

function failureKindOf(run: RhythmRun): 'rate_limit' | 'timeout' | 'network' | 'other' {
  try {
    const d = JSON.parse(run.decisions_json || '{}') as { failureKind?: string }
    if (d.failureKind && ['rate_limit', 'timeout', 'network', 'other'].includes(d.failureKind)) {
      return d.failureKind as 'rate_limit' | 'timeout' | 'network' | 'other'
    }
  } catch {
    /* fall through */
  }
  const text = String(run.error || '')
  if (/429|GoUsageLimitError|usage limit|rate limit|限流/i.test(text)) return 'rate_limit'
  if (/超时|timeout|timed out|abort/i.test(text)) return 'timeout'
  if (/fetch failed|econn|enotfound|socket|network|terminated|premature|网络/i.test(text)) return 'network'
  return 'other'
}

const FAILURE_KIND_META: Record<string, { label: string; tone: string }> = {
  rate_limit: { label: '限流退避', tone: 'warn' },
  timeout: { label: '执行超时', tone: 'warn' },
  network: { label: '网络波动', tone: 'warn' },
  other: { label: '其他异常', tone: 'danger' }
}

function runStatusMeta(run: RhythmRun): { label: string; tone: string; hint?: string } {
  const status = String(run.status || '')
  if (status === 'done') return { label: '正常完成', tone: 'ok' }
  if (status === 'running') return { label: '运行中', tone: 'info' }
  if (status === 'stopped') return { label: '手动中止', tone: 'flat' }
  if (status === 'low_quality') return { label: '质量未达标', tone: 'warn' }
  if (status === 'error') {
    const meta = FAILURE_KIND_META[failureKindOf(run)] || FAILURE_KIND_META.other
    return { ...meta, hint: run.error || undefined }
  }
  return { label: status || '未知', tone: 'flat' }
}

function scheduleFollowLoad(delayMs: number): void {
  const id = window.setTimeout(() => {
    phaseFollowTimers.delete(id)
    void load()
  }, delayMs)
  phaseFollowTimers.add(id)
}

async function runPhase(phase: RhythmPhase): Promise<void> {
  if (phaseRunning.value || rhythmState.value.running || hbRunning.value) return
  if (!providerReady.value) {
    toast('请先在设置中配置模型供应商', 'warn')
    return
  }
  const yes = await confirmDialog({
    title: `立即运行「${phaseLabel(phase)}」？`,
    message: '将发起一次模型自主巡检，完成后结果与决策摘要会写入运行记录。',
    confirmText: '立即运行'
  })
  if (!yes) return
  phaseRunning.value = phase
  try {
    await post('/rhythm/run?async=1', { phase })
    toast(`${phaseLabel(phase)} 已启动，过程与摘要将写入运行记录`, 'info', 5000)
    scheduleFollowLoad(2500)
    scheduleFollowLoad(8000)
  } catch (e) {
    toast((e as Error).message, 'error', 7000)
  } finally {
    phaseRunning.value = ''
  }
}

function applyConfig(): void {
  if (!hb.value) return
  config.enabled = !!hb.value.enabled
  config.intervalMin = hb.value.intervalMin
  config.quietStart = hb.value.quietStart || '23:00'
  config.quietEnd = hb.value.quietEnd || '07:30'
  config.dailyLimit = hb.value.dailyLimit
  config.maxSteps = hb.value.maxSteps
}

function isConfigDirty(): boolean {
  if (!hb.value) return false
  return (
    !!config.enabled !== !!hb.value.enabled ||
    Number(config.intervalMin) !== Number(hb.value.intervalMin) ||
    (config.quietStart || '23:00') !== (hb.value.quietStart || '23:00') ||
    (config.quietEnd || '07:30') !== (hb.value.quietEnd || '07:30') ||
    Number(config.dailyLimit) !== Number(hb.value.dailyLimit) ||
    Number(config.maxSteps) !== Number(hb.value.maxSteps)
  )
}

async function load(opts: { preserveDirty?: boolean } = {}): Promise<void> {
  const seq = ++loadReqSeq
  loading.value = true
  try {
    const [state, historyRows, rState, agendaRes] = await Promise.all([
      get<any>('/heartbeat/state'),
      get<any[]>('/heartbeat/history?limit=30'),
      get<any>('/rhythm/state'),
      get<any>('/agenda?limit=200').catch(() => null)
    ])
    if (seq !== loadReqSeq) return
    const keepUserEdits = Boolean(opts.preserveDirty && isConfigDirty())
    hb.value = state
    loadError.value = ''
    history.value = Array.isArray(historyRows) ? historyRows : []
    rhythm.value = rState
    agendaItems.value = agendaRes?.items || rState?.agenda || []
    agendaStats.value = agendaRes?.stats || rState?.agendaStats || null
    if (!keepUserEdits) applyConfig()
    syncHeartbeatEnabled(Boolean(state?.enabled), state)
  } catch (e) {
    if (seq !== loadReqSeq) return
    const msg = (e as Error).message || '读取自主节律状态失败'
    loadError.value = msg
    if (hb.value) toast(msg, 'error')
  } finally {
    if (seq === loadReqSeq) loading.value = false
  }
}

async function saveConfig(silent = false): Promise<boolean> {
  if (savingConfig.value) return false
  savingConfig.value = true
  try {
    const updated = await put<any>('/heartbeat/config', { ...config })
    hb.value = updated
    applyConfig()
    syncHeartbeatEnabled(Boolean(updated?.enabled), updated)
    if (!silent) toast('自主节律配置已保存', 'success')
    return true
  } catch (e) {
    toast((e as Error).message, 'error')
    return false
  } finally {
    savingConfig.value = false
  }
}

async function applyPreset(preset: (typeof configPresets)[number]): Promise<void> {
  if (savingConfig.value) return
  const prev = { ...config }
  config.intervalMin = preset.intervalMin
  config.dailyLimit = preset.dailyLimit
  config.maxSteps = preset.maxSteps
  const ok = await saveConfig(true)
  if (!ok) {
    Object.assign(config, prev)
    return
  }
  toast(`已应用预设：${preset.label}（${preset.hint}）`, 'success')
}

async function toggleEnabled(): Promise<void> {
  if (savingConfig.value) return
  const prev = config.enabled
  config.enabled = !prev
  savingConfig.value = true
  try {
    const updated = await put<any>('/heartbeat/config', { ...config })
    hb.value = updated
    applyConfig()
    syncHeartbeatEnabled(Boolean(updated?.enabled), updated)
    toast(updated?.enabled ? '自主节律已开启' : '自主节律已暂停', 'success')
  } catch (e) {
    config.enabled = prev
    toast((e as Error).message, 'error')
  } finally {
    savingConfig.value = false
  }
}

async function stopRun(): Promise<void> {
  if (stopping.value) return
  stopping.value = true
  try {
    const r = await post<any>('/heartbeat/stop')
    toast(r.stopped ? '已请求停止，当前工具调用结束后退出' : '当前没有运行中的任务', r.stopped ? 'info' : 'warn')
    running.value = false
    await load()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    stopping.value = false
  }
}

async function runNow(phase?: RhythmPhase): Promise<void> {
  if (hbRunning.value || !providerReady.value) return
  running.value = true
  try {
    const r = await post<any>('/heartbeat/run', phase ? { phase } : {})
    toast(
      `${phase ? phaseLabel(phase) : '自主巡检'}完成：${statusLabel(r.status)} · 工具 ${r.tool_count} 次 · 质量 ${r.quality_score}`,
      r.status === 'done' ? 'success' : 'warn',
      6000
    )
    await load()
    await refreshOverview()
  } catch (e) {
    toast((e as Error).message, 'error', 7000)
  } finally {
    running.value = false
  }
}

function resetAgendaForm(): void {
  agendaForm.title = ''
  agendaForm.taskType = 'deep_stock_eval'
  agendaForm.targetCode = ''
  agendaForm.targetName = ''
  agendaForm.priority = 60
  agendaForm.rationale = ''
}

function openAgendaModal(): void {
  resetAgendaForm()
  agendaModalOpen.value = true
}

function onAgendaPick(item: { code: string; name: string }): void {
  agendaForm.targetCode = item.code || ''
  agendaForm.targetName = item.code ? item.name || '' : ''
}

async function submitAgenda(): Promise<void> {
  if (agendaBusy.value) return
  if (!agendaForm.title.trim()) {
    toast('请填写研究选题标题', 'warn')
    return
  }
  agendaBusy.value = true
  try {
    const r = await post<{ task: AgentTaskItem; deduplicated: boolean }>('/agenda', {
      title: agendaForm.title.trim(),
      task_type: agendaForm.taskType,
      target_code: agendaForm.targetCode.trim() || undefined,
      target_name: agendaForm.targetName.trim() || undefined,
      priority: Number(agendaForm.priority) || 60,
      rationale: agendaForm.rationale.trim() || undefined
    })
    toast(
      r.deduplicated ? `议程已有相近选题：${r.task.title}` : `已加入推荐选题：${r.task.title}`,
      r.deduplicated ? 'info' : 'success',
      5000
    )
    agendaModalOpen.value = false
    await load()
  } catch (e) {
    toast((e as Error).message, 'error', 7000)
  } finally {
    agendaBusy.value = false
  }
}

async function replenishAgenda(): Promise<void> {
  if (replenishBusy.value) return
  replenishBusy.value = true
  try {
    const r = await post<{ added: number }>('/agenda/replenish')
    toast(
      r.added ? `智能补齐：新增 ${r.added} 条研究选题` : '队列已充足，本轮无需补齐',
      r.added ? 'success' : 'info',
      5000
    )
    await load()
  } catch (e) {
    toast((e as Error).message, 'error', 7000)
  } finally {
    replenishBusy.value = false
  }
}

async function agendaAction(task: AgentTaskItem, action: 'skip' | 'requeue' | 'done'): Promise<void> {
  if (agendaBusy.value) return
  agendaBusy.value = true
  const status = action === 'skip' ? 'skipped' : action === 'requeue' ? 'pending' : 'done'
  try {
    await patch(`/agenda/${task.id}`, { status })
    toast(
      action === 'skip' ? `已跳过：${task.title}` : action === 'requeue' ? `已重新排队：${task.title}` : `已标记完成：${task.title}`,
      action === 'skip' ? 'info' : 'success',
      4000
    )
    await load()
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    agendaBusy.value = false
  }
}

async function removeAgenda(task: AgentTaskItem): Promise<void> {
  if (agendaBusy.value) return
  const yes = await confirmDialog({ title: '删除研究选题？', message: task.title, confirmText: '删除', danger: true })
  if (!yes) return
  agendaBusy.value = true
  try {
    await del(`/agenda/${task.id}`)
    toast('已删除研究选题', 'success')
    await load()
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    agendaBusy.value = false
  }
}

async function cancelNext(): Promise<void> {
  if (cancelingNext.value) return
  cancelingNext.value = true
  try {
    const updated = await post<any>('/heartbeat/cancel-next')
    hb.value = updated
    syncHeartbeatEnabled(Boolean(updated?.enabled), updated)
    toast('已取消下一次唤醒', 'success')
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    cancelingNext.value = false
  }
}

function openSchedule(): void {
  const t = new Date(Date.now() + 60 * 60000)
  const bj = new Date(t.getTime() + 8 * 3600_000)
  scheduleAt.value = `${bj.toISOString().slice(0, 10)}T${bj.toISOString().slice(11, 16)}`
  scheduleReason.value = ''
  scheduleOpen.value = true
}

async function schedule(): Promise<void> {
  if (scheduling.value) return
  scheduling.value = true
  try {
    const ms = new Date(`${scheduleAt.value}:00+08:00`).getTime()
    if (!Number.isFinite(ms)) throw new Error('请选择有效的北京时间')
    if (ms <= Date.now()) throw new Error('唤醒时间必须是未来时间；如需立刻执行请点击「立即运行」')
    const updated = await post<any>('/heartbeat/schedule', {
      at: new Date(ms).toISOString(),
      reason: scheduleReason.value.trim() || '手动安排'
    })
    hb.value = updated
    syncHeartbeatEnabled(Boolean(updated?.enabled), updated)
    scheduleOpen.value = false
    toast('已安排下一次唤醒', 'success')
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    scheduling.value = false
  }
}

function artifactsOf(run: any): string[] {
  try {
    const a = JSON.parse(run.artifacts || '[]')
    return Array.isArray(a) ? a : []
  } catch {
    return []
  }
}

function statusLabel(s: string): string {
  return (
    ({
      done: '正常完成',
      low_quality: '质量未达标',
      error: '异常',
      running: '运行中',
      stopped: '手动中止'
    } as Record<string, string>)[s] || s || '—'
  )
}

const bfJob = computed(() => backfill.value?.job || null)
const bfItems = computed(() => (backfill.value?.items || []) as any[])
const bfPlan = computed(() => backfill.value?.plan || null)
const bfProgress = computed(() => {
  const j = bfJob.value
  if (!j) return 0
  return j.total ? Math.min(100, Math.round(((Number(j.done) + Number(j.failed)) / Number(j.total)) * 100)) : 0
})
const bfCurrent = computed(() => bfItems.value.find((i) => i.status === 'running') || null)

function bfItemLabel(i: any): string {
  const phase = i.phase === 'pre' ? '盘前' : i.phase === 'post' ? '收盘' : '周末'
  return `${i.date} · ${phase}`
}

function bfStatusLabel(s: string): string {
  return ({ pending: '待运行', running: '运行中', done: '完成', error: '失败', skipped: '跳过' } as Record<string, string>)[s] || s
}

async function loadBackfill(): Promise<void> {
  try {
    backfill.value = await get<any>('/backfill/status')
  } catch {
    /* keep last snapshot */
  }
}

async function startBackfill(): Promise<void> {
  const p = bfPlan.value
  if (!p?.primary?.length || backfillBusy.value) return
  const yes = await confirmDialog({
    title: '开始历史补录？',
    message: `将按时间顺序补录 ${p.primary[0]} 至 ${p.primary[p.primary.length - 1]}，预计 ${p.agentRuns} 次模型调用。补录只读历史、不交易、不编造数据，过程中可随时暂停或取消。`,
    confirmText: '开始补录'
  })
  if (!yes) return
  backfillBusy.value = true
  try {
    backfill.value = await post<any>('/backfill/start', {})
    toast('历史补录已开始，将按日期依次运行', 'success', 5000)
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    backfillBusy.value = false
  }
}

async function backfillAction(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
  if (backfillBusy.value) return
  backfillBusy.value = true
  try {
    if (action === 'cancel') {
      const yes = await confirmDialog({
        title: '取消补录？',
        message: '未运行的步骤会标记为跳过；已写出的日记与记录会完整保留。',
        confirmText: '取消补录',
        danger: true
      })
      if (!yes) return
    }
    backfill.value = await post<any>(`/backfill/${action}`)
    toast(
      action === 'pause' ? '已暂停，当前步骤完成后停止' : action === 'resume' ? '已继续补录' : '补录已取消',
      action === 'cancel' ? 'warn' : 'info',
      4000
    )
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    backfillBusy.value = false
  }
}

function refreshOnVisible(): void {
  if (document.hidden) return
  now.value = Date.now()
  void load({ preserveDirty: true })
  if (bfJob.value?.status === 'running') void loadBackfill()
}

watch(
  () => route.query.tab,
  () => {
    hbTab.value = tabFromQuery()
  }
)

onMounted(async () => {
  await load()
  await loadBackfill()
  clockTimer = window.setInterval(() => {
    if (!document.hidden) now.value = Date.now()
  }, 1_000)
  reloadTimer = window.setInterval(() => {
    if (!document.hidden) void load({ preserveDirty: true })
  }, 60_000)
  backfillTimer = window.setInterval(() => {
    if (!document.hidden && bfJob.value?.status === 'running') void loadBackfill()
  }, 4_000)
  document.addEventListener('visibilitychange', refreshOnVisible)
})

onBeforeUnmount(() => {
  loadReqSeq++
  if (clockTimer) window.clearInterval(clockTimer)
  if (reloadTimer) window.clearInterval(reloadTimer)
  if (backfillTimer) window.clearInterval(backfillTimer)
  for (const id of phaseFollowTimers) window.clearTimeout(id)
  phaseFollowTimers.clear()
  document.removeEventListener('visibilitychange', refreshOnVisible)
})
</script>

<template>
  <div class="ws-frame hb-ws">
    <WorkspaceSubnav title="认知与节律" :tabs="tabs">
      <template #actions>
        <button type="button" class="btn btn-sm btn-ghost" :disabled="loading" @click="load()">
          <RefreshCw :size="13" :class="{ spin: loading }" /> 刷新
        </button>
        <button type="button" class="btn btn-sm btn-ghost" @click="openSchedule">
          <CalendarClock :size="13" /> 安排下次唤醒
        </button>
        <button v-if="hbRunning" type="button" class="btn btn-sm" :disabled="stopping" @click="stopRun">
          <Square :size="13" /> {{ stopping ? '停止中…' : '停止运行' }}
        </button>
        <button
          type="button"
          class="btn btn-sm"
          :disabled="hbRunning || !providerReady"
          title="立即运行一次深度投研脉冲"
          @click="runNow('research_pulse')"
        >
          <Sparkles :size="13" /> 深度脉冲
        </button>
        <button type="button" class="btn btn-sm btn-primary" :disabled="hbRunning || !providerReady" @click="runNow()">
          <span v-if="hbRunning" class="spinner" style="width: 11px; height: 11px"></span>
          <Play v-else :size="13" />
          {{ hbRunning ? '自主运行中…' : '立即运行' }}
        </button>
      </template>
    </WorkspaceSubnav>

    <div v-if="loading && !hb" class="loading"><span class="spinner"></span> 加载自主节律状态…</div>

    <EmptyState
      v-else-if="!hb"
      :icon="AlertTriangle"
      title="无法读取自主节律状态"
      :description="loadError || '本地服务暂未响应，请稍后重试。'"
      class="hb-error-state"
    >
      <button type="button" class="btn btn-sm btn-primary" :disabled="loading" @click="load()">
        <RefreshCw :size="13" :class="{ spin: loading }" /> 重新加载
      </button>
    </EmptyState>

    <template v-else>
      <div class="hb-summary">
        <div class="hb-cell">
          <div class="hb-cell-label"><HeartPulse :size="12" /> 下一次唤醒</div>
          <div class="hb-cell-value num">{{ nextLabel }}</div>
          <div class="hb-cell-sub ellipsis">{{ hb.nextReason || '暂无计划原因' }}</div>
        </div>
        <div class="hb-cell">
          <div class="hb-cell-label"><Activity :size="12" /> 今日已运行</div>
          <div class="hb-cell-value num">{{ runsTodayText }}</div>
          <div class="hb-cell-sub">上次 {{ hb.lastRunAt ? timeAgo(hb.lastRunAt) : '—' }} · {{ statusLabel(hb.lastStatus || '') }}</div>
        </div>
        <div class="hb-cell">
          <div class="hb-cell-label"><ShieldCheck :size="12" /> 运行状态</div>
          <div class="hb-cell-value row gap4">
            <span class="badge" :class="hb.enabled ? 'accent' : 'flat'">{{ hb.enabled ? '已启用' : '已暂停' }}</span>
            <span v-if="hb.running || running" class="badge warn">运行中</span>
            <span v-if="hb.quiet" class="badge info">休眠中</span>
          </div>
          <div class="hb-cell-sub num">休眠时段 {{ hb.quietStart }}–{{ hb.quietEnd }}</div>
        </div>
        <div class="hb-cell">
          <div class="hb-cell-label">
            <CheckCircle2 :size="12" />
            <MetricLabel
              label="模型与评分"
              tip="质量评估由工具调用次数（×8）、产出文件数量（×25）与完整收尾状态（+10）综合计算。"
            />
          </div>
          <div class="hb-cell-value" :class="providerReady ? '' : 'warn'">
            {{ providerReady ? (hb.providerName || activeProvider?.name || '已就绪') : '未配置' }}
          </div>
          <div class="hb-cell-sub">{{ providerReady ? '支持自主调度与深度巡检' : '请先在设置中配置模型' }}</div>
        </div>
        <button
          class="pill-toggle hb-toggle"
          :class="{ on: config.enabled }"
          type="button"
          role="switch"
          :aria-checked="config.enabled"
          :disabled="savingConfig"
          @click="toggleEnabled"
        >
          <span class="pill-switch"><i></i></span>
          <span>自主节律 · {{ config.enabled ? '开' : '关' }}</span>
        </button>
      </div>

      <div v-if="health" class="hb-health" role="status" :title="health.lastError || undefined">
        <span class="hb-health-label"><HeartPulse :size="12" /> 近 7 日健康度</span>
        <span class="hb-health-rate">
          成功率 <b class="num" :class="healthRateTone">{{ health.successRatePct }}%</b>
          <span class="num faint">（成功 {{ health.done7d }} / 共 {{ health.total7d }}）</span>
        </span>
        <span v-if="health.byReason?.rate_limit > 0" class="badge warn num">限流退避 {{ health.byReason.rate_limit }}</span>
        <span v-if="health.byReason?.timeout > 0" class="badge warn num">执行超时 {{ health.byReason.timeout }}</span>
        <span v-if="health.byReason?.network > 0" class="badge warn num">网络波动 {{ health.byReason.network }}</span>
        <span v-if="health.byReason?.other > 0" class="badge danger num">其他异常 {{ health.byReason.other }}</span>
        <span v-if="suspendedNow" class="badge info">休眠暂停中</span>
        <span class="spacer"></span>
        <span v-if="health.consecutiveErrors >= 2" class="hb-health-warn" :title="health.lastError || '最近一次异常详情'">
          <AlertTriangle :size="12" />
          <span class="ellipsis">连续异常 {{ health.consecutiveErrors }} 次，已启用指数退避保护</span>
          <em v-if="health.lastError" class="hb-health-err">{{ truncate(health.lastError, 70) }}</em>
        </span>
      </div>

      <div class="hb-phase-bar">
        <button
          v-for="(p, i) in phases"
          :key="p.id"
          type="button"
          class="hb-phase"
          :class="{ active: p.id === currentPhase, done: phaseDone(p.id) }"
          :title="`${p.windowLabel} · ${p.description}（点击手动触发该阶段）`"
          :disabled="!!phaseRunning || !!rhythmState.running || hbRunning"
          @click="runPhase(p.id)"
        >
          <span class="hb-phase-idx num">{{ i + 1 }}</span>
          <span class="hb-phase-name">{{ p.label }}</span>
          <span v-if="phaseRunning === p.id" class="spinner" style="width: 10px; height: 10px"></span>
          <span v-else-if="p.id === currentPhase" class="dot pulse hb-phase-dot"></span>
          <CheckCircle2 v-else-if="phaseDone(p.id)" :size="11" class="hb-phase-check" />
        </button>
      </div>

      <section class="ws-pane hb-panel">
        <div class="ws-pane-head">
          <div class="seg hb-tabs">
            <button type="button" :class="{ on: hbTab === 'schedule' }" @click="setHbTab('schedule')">日程时间轴</button>
            <button type="button" :class="{ on: hbTab === 'agenda' }" @click="setHbTab('agenda')">自主议程 · {{ openAgendaCount }}</button>
            <button type="button" :class="{ on: hbTab === 'audit' }" @click="setHbTab('audit')">运行记录 · {{ rhythmRuns.length }}</button>
            <button type="button" :class="{ on: hbTab === 'backfill' }" @click="setHbTab('backfill')">历史补录</button>
            <button type="button" :class="{ on: hbTab === 'config' }" @click="setHbTab('config')">节律设置</button>
          </div>
          <span class="spacer"></span>
          <template v-if="hbTab === 'schedule'">
            <span class="tiny faint">24 小时休眠 / 工作节律与后续日程</span>
            <button type="button" class="btn btn-sm btn-ghost" :disabled="!hb.nextWakeAt || cancelingNext" @click="cancelNext">
              {{ cancelingNext ? '取消中…' : '取消下一次' }}
            </button>
          </template>
          <template v-else-if="hbTab === 'audit'">
            <span class="tiny faint">冷静跳过 = 无机会时保持观望</span>
            <button type="button" class="btn btn-sm btn-ghost" @click="router.push({ path: '/brain', query: { tab: 'browse', path: 'journal/heartbeat' } })">
              打开节律日记
            </button>
          </template>
          <template v-else-if="hbTab === 'agenda'">
            <span class="tiny faint num">{{ agendaStats ? `今日完成 ${agendaStats.doneToday} · 累计 ${agendaStats.totalDone}` : '持续多轮投研队列' }}</span>
          </template>
          <template v-else-if="hbTab === 'backfill'">
            <span class="tiny faint">按时间顺序 · 只读历史 · 不交易 · 不编造</span>
          </template>
          <template v-else>
            <span class="tiny faint">休眠时段内不触发，到点自动顺延。</span>
          </template>
        </div>

        <div class="ws-pane-scroll pane-body">
          <template v-if="hbTab === 'schedule'">
            <ScheduleTimeline :timeline="scheduleTimeline" @open-stock="(c) => router.push('/chart/' + c)" />
          </template>

          <template v-else-if="hbTab === 'audit'">
            <div class="section-head">
              <History :size="13" class="accent" />
              <div class="section-title-inline">节律运行记录</div>
              <span class="badge flat num">{{ rhythmRuns.length }}</span>
            </div>
            <div class="table-wrap">
              <table v-if="rhythmRuns.length" class="tbl">
                <thead>
                  <tr><th>阶段</th><th>时间</th><th>触发方式</th><th>状态</th><th>冷静跳过</th><th>决策摘要</th><th class="right">会话</th></tr>
                </thead>
                <tbody>
                  <tr v-for="r in rhythmRuns" :key="r.id">
                    <td><span class="badge flat">{{ phaseLabel(r.phase) }}</span></td>
                    <td class="num tiny">{{ fmtDateTime(r.started_at) }}</td>
                    <td class="tiny">{{ triggerLabel(r.trigger || r.trigger_type) }}</td>
                    <td><span class="badge" :class="runStatusMeta(r).tone" :title="runStatusMeta(r).hint">{{ runStatusMeta(r).label }}</span></td>
                    <td>
                      <span v-if="quietOf(r)" class="badge ok">冷静跳过</span>
                      <span v-else class="tiny faint">—</span>
                    </td>
                    <td class="tiny muted" style="max-width: 420px">{{ truncate(r.summary || r.error || '—', 110) }}</td>
                    <td class="right">
                      <button
                        v-if="r.session_id"
                        type="button"
                        class="tiny link-btn"
                        :title="'打开会话 ' + r.session_id"
                        @click="router.push('/agent?session=' + r.session_id)"
                      >
                        查看会话
                      </button>
                      <span v-else class="tiny faint">—</span>
                    </td>
                  </tr>
                </tbody>
              </table>
              <EmptyState v-else :icon="History" title="还没有自主节律运行记录" compact />
            </div>

            <div class="section-head mt16">
              <HeartPulse :size="13" class="accent" />
              <div class="section-title-inline">执行明细历史</div>
              <span class="badge flat num">{{ history.length }}</span>
            </div>
            <div class="hb-history">
              <div v-for="r in history" :key="r.id" class="run-row">
                <div class="run-dot" :class="r.status"></div>
                <div class="grow">
                  <div class="row wrap gap6">
                    <b class="small num">#{{ r.id }} · {{ statusLabel(r.status) }}</b>
                    <span class="badge num" :class="r.status === 'done' ? 'ok' : r.status === 'low_quality' ? 'warn' : 'danger'">质量 {{ r.quality_score }}</span>
                    <span class="tiny faint num">{{ fmtDateTime(r.started_at) }}</span>
                    <span class="spacer"></span>
                    <span class="tiny faint num">工具 {{ r.tool_count }} 次</span>
                  </div>
                  <div class="tiny muted mt8">{{ r.quality_notes }}</div>
                  <details v-if="artifactsOf(r).length || r.error" class="mt8">
                    <summary class="tiny faint" style="cursor: pointer">产出与异常详情</summary>
                    <div class="tiny muted" style="margin-top: 4px">产出：{{ artifactsOf(r).join('、') || '无' }}</div>
                    <div v-if="r.error" class="tiny danger">错误：{{ r.error }}</div>
                  </details>
                </div>
                <div class="run-side">
                  <div class="tiny faint">下次唤醒</div>
                  <div class="tiny num">{{ r.next_wake_at ? fmtDateTime(r.next_wake_at) : '—' }}</div>
                </div>
              </div>
              <EmptyState v-if="!history.length" :icon="HeartPulse" title="还没有执行明细记录" compact />
            </div>
          </template>

          <template v-else-if="hbTab === 'agenda'">
            <div class="agenda-bar">
              <div class="seg">
                <button type="button" :class="{ on: agendaFilter === 'open' }" @click="agendaFilter = 'open'">待处理</button>
                <button type="button" :class="{ on: agendaFilter === 'done' }" @click="agendaFilter = 'done'">已完成</button>
                <button type="button" :class="{ on: agendaFilter === 'all' }" @click="agendaFilter = 'all'">全部</button>
              </div>
              <span class="spacer"></span>
              <button type="button" class="btn btn-sm btn-ghost" :disabled="replenishBusy" @click="replenishAgenda">
                <span v-if="replenishBusy" class="spinner" style="width: 11px; height: 11px"></span>
                <Sparkles v-else :size="13" /> 智能补齐队列
              </button>
              <button type="button" class="btn btn-sm btn-primary" @click="openAgendaModal">
                <Plus :size="13" /> 推荐研究选题
              </button>
            </div>

            <div class="agenda-list">
              <div
                v-for="t in filteredAgenda"
                :key="t.id"
                class="agenda-row"
                :class="[t.status, { running: t.status === 'in_progress' }]"
              >
                <div class="row wrap agenda-head">
                  <span class="badge" :class="taskStatusMeta(t.status).tone">{{ taskStatusMeta(t.status).label }}</span>
                  <span class="badge flat">{{ taskTypeLabel(t.task_type) }}</span>
                  <span class="badge flat num">P{{ t.priority }}</span>
                  <button
                    v-if="t.target_code"
                    type="button"
                    class="tiny link-btn mono row gap4"
                    :title="`打开 ${t.target_name || t.target_code} 个股研判`"
                    @click="router.push(`/chart/${t.target_code}`)"
                  >
                    {{ t.target_name || t.target_code }}
                    <ArrowUpRight :size="12" />
                  </button>
                  <span v-else-if="t.target_name" class="small">{{ t.target_name }}</span>
                  <span v-if="t.sector" class="tiny faint ellipsis">· {{ t.sector }}</span>
                  <span class="spacer"></span>
                  <span class="tiny faint">{{ timeAgo(t.completed_at || t.updated_at || t.created_at) }}</span>
                </div>
                <div class="agenda-title">{{ t.title }}</div>
                <div v-if="t.rationale" class="tiny muted clamp-2 agenda-note">{{ t.rationale }}</div>
                <div v-if="t.outcome_summary" class="tiny agenda-outcome"><b>成果</b> {{ t.outcome_summary }}</div>
                <div v-if="artifactsOfTask(t).length" class="artifact-chips">
                  <span v-for="a in artifactsOfTask(t)" :key="a" class="chip tiny">{{ truncate(a, 42) }}</span>
                </div>
                <div class="agenda-row-actions">
                  <button
                    v-if="t.status === 'in_progress' || t.status === 'pending'"
                    type="button"
                    class="btn btn-sm btn-ghost"
                    :disabled="agendaBusy"
                    @click="agendaAction(t, 'skip')"
                  >
                    <SkipForward :size="12" /> 跳过
                  </button>
                  <button
                    v-if="t.status === 'in_progress' || t.status === 'pending'"
                    type="button"
                    class="btn btn-sm btn-ghost"
                    :disabled="agendaBusy"
                    @click="agendaAction(t, 'done')"
                  >
                    <CheckCircle2 :size="12" /> 标记完成
                  </button>
                  <button
                    v-if="t.status === 'done' || t.status === 'skipped'"
                    type="button"
                    class="btn btn-sm btn-ghost"
                    :disabled="agendaBusy"
                    @click="agendaAction(t, 'requeue')"
                  >
                    <RotateCcw :size="12" /> 重新排队
                  </button>
                  <span class="spacer"></span>
                  <button type="button" class="tiny link-btn danger row gap4" :disabled="agendaBusy" @click="removeAgenda(t)">
                    <Trash2 :size="11" /> 删除
                  </button>
                </div>
              </div>
              <EmptyState
                v-if="!filteredAgenda.length"
                :icon="Sparkles"
                :title="agendaFilter === 'done' ? '还没有已完成的研究选题' : '自主议程暂时为空'"
                description="点击「智能补齐队列」或「推荐研究选题」，Kairoden会按优先级自主排期推进。"
                compact
              />
            </div>
          </template>

          <template v-else-if="hbTab === 'backfill'">
            <template v-if="bfJob">
              <div class="row wrap">
                <div class="grow">
                  <div class="row wrap gap6">
                    <b class="small num">补录进度 {{ bfJob.done }} / {{ bfJob.total }}</b>
                    <span v-if="Number(bfJob.failed)" class="badge danger num">失败 {{ bfJob.failed }}</span>
                    <span v-if="bfCurrent" class="tiny faint">当前：{{ bfItemLabel(bfCurrent) }}</span>
                    <span v-else-if="bfJob.status === 'done'" class="tiny faint">全部步骤已结束</span>
                  </div>
                  <div class="bf-progress mt8"><i :style="{ width: bfProgress + '%' }"></i></div>
                </div>
                <div class="row gap6">
                  <button v-if="bfJob.status === 'running'" type="button" class="btn btn-sm" :disabled="backfillBusy" @click="backfillAction('pause')">
                    <Pause :size="13" /> 暂停
                  </button>
                  <button v-if="bfJob.status === 'paused'" type="button" class="btn btn-sm btn-primary" :disabled="backfillBusy" @click="backfillAction('resume')">
                    <Play :size="13" /> 继续
                  </button>
                  <button v-if="bfJob.status === 'running' || bfJob.status === 'paused'" type="button" class="btn btn-sm btn-danger" :disabled="backfillBusy" @click="backfillAction('cancel')">
                    <XCircle :size="13" /> 取消
                  </button>
                  <button
                    v-if="bfJob.status !== 'running' && bfJob.status !== 'paused' && bfPlan?.primary?.length"
                    type="button"
                    class="btn btn-sm btn-primary"
                    :disabled="backfillBusy || !providerReady"
                    @click="startBackfill"
                  >
                    <History :size="13" /> 补录新断档
                  </button>
                  <button type="button" class="btn btn-sm" :disabled="backfillBusy" @click="loadBackfill">
                    <RefreshCw :size="13" />
                  </button>
                </div>
              </div>
              <div v-if="bfJob.error" class="tiny warn mt8">{{ bfJob.error }}</div>
              <div class="bf-items mt12">
                <div v-for="i in bfItems" :key="i.id" class="bf-item" :class="i.status">
                  <span class="bf-dot"></span>
                  <span class="grow small">{{ bfItemLabel(i) }}</span>
                  <span v-if="i.error" class="tiny danger ellipsis" style="max-width: 280px" :title="i.error">{{ i.error }}</span>
                  <span class="badge" :class="i.status === 'done' ? 'ok' : i.status === 'error' ? 'danger' : i.status === 'running' ? 'warn' : 'flat'">
                    {{ bfStatusLabel(i.status) }}
                  </span>
                  <button v-if="i.session_id" type="button" class="tiny link-btn" @click="router.push('/agent?session=' + i.session_id)">查看会话</button>
                </div>
              </div>
            </template>
            <template v-else-if="bfPlan">
              <div v-if="bfPlan.primary?.length" class="row wrap" style="gap: 12px">
                <div class="grow">
                  <b class="small">检测到 <span class="num">{{ bfPlan.primary.length }}</span> 天未补录</b>
                  <div class="tiny muted mt8 row wrap gap4">
                    <span class="num">{{ bfPlan.primary[0] }}</span>
                    <ArrowRight :size="12" class="faint" />
                    <span class="num">{{ bfPlan.primary[bfPlan.primary.length - 1] }}</span>
                    <span>· {{ bfPlan.tradingDays }} 个交易日 + {{ bfPlan.weekendDays }} 个周末日 · 预计 {{ bfPlan.agentRuns }} 次模型调用</span>
                  </div>
                  <div class="tiny faint mt8">每个交易日执行盘前与收盘复盘，周末执行周度总结；仅读取当日及之前的历史数据。</div>
                </div>
                <button type="button" class="btn btn-primary" :disabled="!providerReady || backfillBusy" @click="startBackfill">
                  <History :size="14" /> 开始补录
                </button>
              </div>
              <EmptyState
                v-else
                :icon="CheckCircle2"
                title="没有检测到断档"
                :description="`最后一篇日记：${bfPlan.lastDiary || '—'}`"
                compact
              />
              <div v-if="bfPlan.internalGaps?.length" class="tiny faint mt8 row wrap gap4">
                <span>另有较早的内部断档：</span>
                <span v-for="g in bfPlan.internalGaps" :key="g.from" class="row gap4">
                  <span class="num">{{ g.from }}</span>
                  <ArrowRight :size="11" />
                  <span class="num">{{ g.to }}</span>
                  <span>（{{ g.days }} 天）</span>
                </span>
                <span>，暂不自动回补以避免误用当前持仓视角。</span>
              </div>
            </template>
            <div v-else class="tiny faint">正在检测断档…</div>
          </template>

          <template v-else>
            <div v-if="!providerReady" class="notice warn mb12">
              未配置模型供应商，自主节律无法运行。请前往
              <a style="cursor: pointer" @click="router.push('/settings?tab=model')">设置 → 模型服务</a> 配置。
            </div>
            <div class="preset-row">
              <button
                v-for="p in configPresets"
                :key="p.label"
                class="preset-btn"
                type="button"
                :disabled="savingConfig"
                :class="{ on: config.intervalMin === p.intervalMin && config.dailyLimit === p.dailyLimit && config.maxSteps === p.maxSteps }"
                @click="applyPreset(p)"
              >
                <b>{{ p.label }}</b>
                <span>{{ p.hint }}</span>
              </button>
            </div>
            <div class="config-grid">
              <label class="check"><input v-model="config.enabled" type="checkbox" /> 启用自主节律</label>
              <label class="check full">
                <input v-model="unlimited" type="checkbox" />
                不限每日次数（由Kairoden按最小间隔与休眠时段自主运转）
              </label>
              <div class="field">
                <span class="field-label">最小间隔（分钟）</span>
                <input v-model.number="config.intervalMin" class="input num" type="number" min="5" max="1440" />
              </div>
              <div v-if="!unlimited" class="field">
                <span class="field-label">每日上限</span>
                <input v-model.number="config.dailyLimit" class="input num" type="number" min="1" max="96" />
              </div>
              <div class="field">
                <span class="field-label">休眠开始</span>
                <input v-model="config.quietStart" class="input num" type="time" />
              </div>
              <div class="field">
                <span class="field-label">休眠结束</span>
                <input v-model="config.quietEnd" class="input num" type="time" />
              </div>
              <div class="field">
                <span class="field-label">最大步数</span>
                <input v-model.number="config.maxSteps" class="input num" type="number" min="3" max="30" />
              </div>
            </div>
            <div class="row wrap mt12">
              <button type="button" class="btn btn-primary btn-sm" :disabled="savingConfig" @click="saveConfig()">
                {{ savingConfig ? '保存中…' : '保存配置' }}
              </button>
              <span class="tiny faint">休眠时段内Kairoden休息不唤醒，醒后按计划自动续研。</span>
            </div>

            <div class="section-head mt16">
              <CheckCircle2 :size="13" class="accent" />
              <div class="section-title-inline">一次自主巡检做什么</div>
            </div>
            <div class="flow">
              <div class="flow-step"><b>1 · 找回记忆</b><span>检索历史记忆与节律简报，衔接过往判断</span></div>
              <div class="flow-step"><b>2 · 盘点全局</b><span>组合净值、实时行情、待办议程与预测记分卡</span></div>
              <div class="flow-step"><b>3 · 自主选题</b><span>明确研究验收标准，避免空转</span></div>
              <div class="flow-step"><b>4 · 深度执行</b><span>开展研究、五步评价、模拟交易与记忆沉淀</span></div>
              <div class="flow-step"><b>5 · 红队自检</b><span>反方质疑至少 3 个薄弱点与证伪条件</span></div>
              <div class="flow-step"><b>6 · 收尾安排</b><span>写入节律日记并安排下次唤醒时间</span></div>
            </div>
          </template>
        </div>
      </section>
    </template>

    <Modal :open="agendaModalOpen" title="推荐研究选题" @close="agendaModalOpen = false">
      <div class="notice mb12">
        将你关注的线索推荐到研究队列，Kairoden会结合当前持仓与优先级自主调度推进，并在完成后沉淀结论。
      </div>
      <div class="form-grid">
        <label class="field full">
          <span class="field-label">选题标题 *</span>
          <input v-model="agendaForm.title" class="input" placeholder="例如：跟踪示例公司三季度订单与新品放量节奏" />
        </label>
        <label class="field">
          <span class="field-label">研究类型</span>
          <select v-model="agendaForm.taskType" class="select">
            <option v-for="t in taskTypeOptions" :key="t.key" :value="t.key">{{ t.label }}</option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">建议优先级（1–100）</span>
          <input v-model.number="agendaForm.priority" class="input num" type="number" min="1" max="100" />
        </label>
        <label class="field">
          <span class="field-label">关联标的（可选）</span>
          <StockSearchInput
            v-model="agendaForm.targetCode"
            placeholder="搜索代码 / 名称"
            width="100%"
            @select="onAgendaPick"
          />
        </label>
        <label class="field">
          <span class="field-label">标的名称</span>
          <input v-model="agendaForm.targetName" class="input" placeholder="可选 · 随搜索自动填充" />
        </label>
        <label class="field full">
          <span class="field-label">背景线索 / 重点关注</span>
          <textarea
            v-model="agendaForm.rationale"
            class="textarea"
            rows="3"
            placeholder="为什么要关注这个方向、需要验证或证伪哪些假设"
          ></textarea>
        </label>
      </div>
      <template #footer>
        <button type="button" class="btn" :disabled="agendaBusy" @click="agendaModalOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="agendaBusy" @click="submitAgenda">
          <span v-if="agendaBusy" class="spinner" style="width: 11px; height: 11px"></span>
          {{ agendaBusy ? '提交中…' : '加入研究队列' }}
        </button>
      </template>
    </Modal>

    <Modal :open="scheduleOpen" title="安排下次唤醒" narrow @close="scheduleOpen = false">
      <div class="col" style="gap: 12px">
        <div class="field"><span class="field-label">北京时间</span><input v-model="scheduleAt" class="input" type="datetime-local" /></div>
        <div class="field"><span class="field-label">原因 / 计划</span><input v-model="scheduleReason" class="input" placeholder="例如：盘前扫资讯，验证昨日主线" /></div>
        <div class="notice">休眠时段内会自动顺延；若未开启不限次数，每日上限仍然生效。</div>
      </div>
      <template #footer>
        <button type="button" class="btn" :disabled="scheduling" @click="scheduleOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="scheduling" @click="schedule">
          {{ scheduling ? '安排中…' : '确认安排' }}
        </button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.hb-ws {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow: hidden;
}
.hb-error-state {
  flex: 1;
}
.hb-summary {
  flex: none;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr)) auto;
  gap: 8px;
}
.hb-cell {
  min-width: 0;
  overflow: hidden;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--panel);
}
.hb-cell-label {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--faint);
  white-space: nowrap;
}
.hb-cell-value {
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hb-cell-value.warn {
  color: var(--status-warn-text);
}
.hb-cell-sub {
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hb-toggle {
  height: auto;
  min-height: 44px;
  padding: 0 14px;
  border-radius: var(--r-md);
}
.hb-health {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  padding: 4px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-soft);
  font-size: 11px;
  color: var(--muted);
  overflow: hidden;
  white-space: nowrap;
}
.hb-health-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  color: var(--faint);
}
.hb-health-rate {
  flex: none;
  color: var(--text-2);
}
.hb-health-rate b {
  font-size: 12px;
  margin: 0 1px;
}
.hb-health-warn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--status-warn-text);
  font-size: 11px;
  overflow: hidden;
}
.hb-health-warn svg {
  flex: none;
}
.hb-health-err {
  flex: 0 1 auto;
  min-width: 0;
  font-style: normal;
  color: var(--faint);
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hb-phase-bar {
  flex: none;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 5px;
}
.hb-phase {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-soft);
  color: var(--muted);
  font-size: 11.5px;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
}
.hb-phase:hover:not(:disabled) {
  border-color: var(--line-strong);
  color: var(--text);
}
.hb-phase.active {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-2);
}
.hb-phase.done {
  border-color: color-mix(in srgb, var(--status-ok) 28%, transparent);
}
.hb-phase:disabled {
  opacity: 0.72;
  cursor: default;
}
.hb-phase-idx {
  width: 17px;
  height: 17px;
  flex: none;
  border-radius: var(--r-pill);
  border: 1px solid var(--line-strong);
  color: var(--faint);
  font-size: 10.5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.hb-phase.active .hb-phase-idx {
  border-color: var(--accent);
  color: var(--accent-2);
}
.hb-phase-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hb-phase-check {
  margin-left: auto;
  color: var(--status-ok);
  flex: none;
}
.hb-phase-dot {
  margin-left: auto;
  width: 6px;
  height: 6px;
  flex: none;
}
.pane-body {
  padding: 12px 14px 14px;
}
.hb-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-wrap: nowrap;
  overflow-x: auto;
  scrollbar-width: none;
}
.hb-tabs::-webkit-scrollbar {
  display: none;
}
.agenda-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 2px 0 10px;
}
.agenda-list {
  border-top: 1px solid var(--line);
}
.agenda-row {
  padding: 12px 4px;
  border-bottom: 1px solid var(--line-subtle);
}
.agenda-row:last-child {
  border-bottom: none;
}
.agenda-row.running {
  background: linear-gradient(90deg, var(--status-warn-soft), transparent 72%);
}
.agenda-head {
  align-items: center;
  gap: 6px;
}
.agenda-title {
  margin-top: 6px;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text);
}
.agenda-note {
  margin-top: 3px;
  line-height: 1.55;
}
.clamp-2 {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.agenda-outcome {
  margin-top: 5px;
  line-height: 1.6;
  color: var(--text-2);
}
.agenda-outcome b {
  color: var(--accent-2);
  margin-right: 4px;
}
.artifact-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 6px;
}
.chip {
  display: inline-flex;
  align-items: center;
  max-width: 320px;
  padding: 2px 8px;
  border-radius: var(--r-pill);
  border: 1px solid var(--line);
  background: var(--bg-soft);
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.agenda-row-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
}
.preset-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 12px;
}
.preset-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--bg-soft);
  color: var(--text-2);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.preset-btn:hover:not(:disabled) {
  border-color: var(--line-strong);
}
.preset-btn.on {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.preset-btn b {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}
.preset-btn.on b {
  color: var(--accent-2);
}
.preset-btn span {
  font-size: 11px;
  color: var(--faint);
}
.section-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-bottom: 7px;
  border-bottom: 1px solid var(--line);
  margin-bottom: 4px;
}
.section-title-inline {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}
.hb-history {
  margin-top: 2px;
}
.run-row {
  display: flex;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 1px solid var(--line-subtle);
}
.run-row:last-child {
  border-bottom: none;
}
.run-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--r-pill);
  background: var(--status-ok);
  margin-top: 6px;
  flex: none;
}
.run-dot.low_quality {
  background: var(--status-warn);
}
.run-dot.error {
  background: var(--status-err);
}
.run-dot.running {
  background: var(--status-info);
}
.run-dot.stopped {
  background: var(--faint);
}
.run-side {
  text-align: right;
  min-width: 130px;
  flex: none;
}
.flow {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin-top: 10px;
}
.flow-step {
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  padding: 10px 12px;
  background: rgba(255, 255, 255, 0.018);
}
.flow-step b {
  display: block;
  font-size: 12px;
  color: var(--text-2);
  margin-bottom: 3px;
}
.flow-step span {
  font-size: 11px;
  color: var(--muted);
  line-height: 1.55;
}
.config-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.config-grid .check {
  grid-column: 1 / -1;
}
.bf-progress {
  height: 6px;
  border-radius: var(--r-pill);
  background: rgba(255, 255, 255, 0.06);
  overflow: hidden;
}
.bf-progress i {
  display: block;
  height: 100%;
  border-radius: var(--r-pill);
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transition: width 0.35s ease;
}
.bf-items {
  border-top: 1px solid var(--line);
}
.bf-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 2px;
  border-bottom: 1px solid var(--line-subtle);
}
.bf-item:last-child {
  border-bottom: none;
}
.bf-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--r-pill);
  background: var(--faint);
  flex: none;
}
.bf-item.running .bf-dot {
  background: var(--status-warn);
  box-shadow: 0 0 0 3px var(--status-warn-soft);
}
.bf-item.done .bf-dot {
  background: var(--status-ok);
}
.bf-item.error .bf-dot {
  background: var(--status-err);
}
.link-btn {
  border: none;
  background: none;
  color: var(--accent);
  cursor: pointer;
  padding: 0;
}
.link-btn:hover {
  text-decoration: underline;
}
.link-btn.danger {
  color: var(--status-err-text);
}
@media (max-width: 1240px) {
  .hb-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .hb-health {
    flex-wrap: wrap;
    white-space: normal;
  }
  .hb-toggle {
    justify-content: center;
  }
  .hb-phase-bar {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .config-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 900px) {
  .hb-phase-bar {
    grid-template-columns: 1fr 1fr;
  }
  .flow {
    grid-template-columns: 1fr 1fr;
  }
  .preset-row {
    grid-template-columns: 1fr;
  }
}
</style>
