<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  ArrowRight,
  ArrowUpRight,
  Brain,
  FlaskConical,
  Gauge,
  History,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Target
} from 'lucide-vue-next'
import EmptyState from '../ui/EmptyState.vue'
import RatingBadge from '../ui/RatingBadge.vue'
import { get, post } from '../../api'
import { confirmDialog, toast } from '../../store'
import { bjToday, fmtBytes, fmtDateTime, fmtPct, pnlClass, truncate } from '../../utils/format'
import type {
  CaseMemory,
  DriftAudit,
  MemoryHealthReport,
  MentorDialogue,
  MonthlyScorecard,
  PhilosophyEvolutionRecord,
  PredictionItem,
  PredictionStats,
  PredictionStatus,
  ReflectionCandidate,
  ThesisRevision
} from '../../types/cognitive'

const router = useRouter()

type EvoTab = 'philosophy' | 'mentor' | 'reflections' | 'revisions' | 'predictions' | 'cases'

const month = ref(bjToday().slice(0, 7))
const scorecard = ref<MonthlyScorecard | null>(null)
const scoreError = ref('')
const drift = ref<DriftAudit | null>(null)
const revisions = ref<ThesisRevision[]>([])
const cases = ref<CaseMemory[]>([])
const caseQuery = ref('')
const caseLoading = ref(false)
const predictions = ref<PredictionItem[]>([])
const predStats = ref<PredictionStats | null>(null)
const predStatus = ref<'' | PredictionStatus>('')
const philosophy = ref<PhilosophyEvolutionRecord[]>([])
const mentorDialogues = ref<MentorDialogue[]>([])
const reflections = ref<ReflectionCandidate[]>([])
const memoryHealth = ref<MemoryHealthReport | null>(null)
const innerTab = ref<EvoTab>('philosophy')
const loading = ref(false)
const hasLoaded = ref(false)
const loadError = ref('')
const busyKey = ref('')

let caseTimer: number | null = null
let allReqSeq = 0
let scoreReqSeq = 0
let predReqSeq = 0
let caseReqSeq = 0

const predFilters: { key: '' | PredictionStatus; label: string }[] = [
  { key: '', label: '全部' },
  { key: 'pending', label: '待验证' },
  { key: 'hit', label: '命中' },
  { key: 'miss', label: '失误' },
  { key: 'expired', label: '过期' },
  { key: 'void', label: '作废' }
]

const driftRisk = computed(() => drift.value?.driftRisk === 'elevated')

const TRIGGER_META: Record<string, { label: string; tone: string }> = {
  mentor_debate: { label: '导师辩论', tone: 'accent' },
  empirical_synthesis: { label: '实证沉淀', tone: 'info' },
  self_audit: { label: '自我审计', tone: 'warn' }
}

function triggerMeta(type: string): { label: string; tone: string } {
  return TRIGGER_META[type] || { label: type || '自主演进', tone: 'flat' }
}

function philosophyStatus(status: string): { label: string; tone: string } {
  if (status === 'active') return { label: '生效中', tone: 'ok' }
  if (status === 'rolled_back') return { label: '已回滚', tone: 'flat' }
  if (status === 'superseded') return { label: '已替代', tone: 'flat' }
  return { label: status || '未知', tone: 'flat' }
}

function stanceMeta(stance: string): { label: string; tone: string } {
  if (stance === 'agree') return { label: '赞同', tone: 'ok' }
  if (stance === 'challenge') return { label: '独立反驳', tone: 'accent' }
  return { label: '部分吸收', tone: 'warn' }
}

function dialogueStatus(status: string): { label: string; tone: string } {
  if (status === 'adopted') return { label: '已内化共识', tone: 'ok' }
  if (status === 'rejected') return { label: '已忽略', tone: 'flat' }
  return { label: '暂存', tone: 'warn' }
}

function changeLabel(type: string): string {
  return (
    ({
      init: '初始建账',
      fact: '事实修订',
      earnings: '财报驱动',
      peer: '同业对照',
      omission: '遗漏补录',
      mentor: '导师碰撞',
      cleanse: '清洗迁移'
    }) as Record<string, string>
  )[type] || type
}

function predTone(status: string): string {
  if (status === 'hit') return 'ok'
  if (status === 'miss') return 'danger'
  if (status === 'pending') return 'warn'
  return 'flat'
}

function predLabel(status: string): string {
  return ({ pending: '待验证', hit: '命中', miss: '失误', expired: '已过期', void: '已作废' } as Record<string, string>)[status] || status
}

function reflectionStatus(status: string): { label: string; tone: string } {
  if (status === 'promoted') return { label: '已自主晋升', tone: 'accent' }
  if (status === 'validated') return { label: '已实证', tone: 'ok' }
  if (status === 'rejected') return { label: '已否决', tone: 'flat' }
  if (status === 'superseded') return { label: '已替代', tone: 'flat' }
  return { label: '观察中', tone: 'warn' }
}

function attributionLabel(type: string | null): string {
  return (
    ({
      entry_execution: '建仓执行',
      thesis_realized_or_trim: '认知兑现 / 减持',
      thesis_falsified: '证伪离场',
      timing_or_discipline_exit: '时机 / 纪律退出'
    }) as Record<string, string>
  )[type || ''] || type || '未归因'
}

function tagsOf(raw: string | null): string[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.map(String) : []
  } catch {
    return []
  }
}

function shortDate(value: unknown): string {
  const s = String(value || '')
  return s ? s.slice(0, 10) : '—'
}

function caseDirectionMeta(dir: unknown): { text: string; cls: string } {
  if (dir === 'buy') return { text: 'B', cls: 'buy' }
  if (dir === 'sell') return { text: 'S', cls: 'sell' }
  return { text: '—', cls: 'unknown' }
}

async function loadScorecard(): Promise<string | null> {
  const seq = ++scoreReqSeq
  scoreError.value = ''
  try {
    const res = await get<MonthlyScorecard>(`/cognitive/scorecard?month=${encodeURIComponent(month.value)}`)
    if (seq === scoreReqSeq) scorecard.value = res
    return null
  } catch (e) {
    if (seq === scoreReqSeq) {
      scorecard.value = null
      scoreError.value = (e as Error).message
    }
    return null // displayed inline in scorecard panel
  }
}

async function loadDrift(): Promise<string | null> {
  try {
    drift.value = await get<DriftAudit>('/cognitive/drift-audit?days=30')
    return null
  } catch (e) {
    return `漂移审计：${(e as Error).message}`
  }
}

async function loadRevisions(): Promise<string | null> {
  try {
    const res = await get<ThesisRevision[]>('/cognitive/revisions?limit=80')
    revisions.value = Array.isArray(res) ? res : []
    return null
  } catch (e) {
    return `标的修订：${(e as Error).message}`
  }
}

async function loadCases(): Promise<string | null> {
  const seq = ++caseReqSeq
  caseLoading.value = true
  try {
    const res = await get<CaseMemory[]>(`/cognitive/cases?q=${encodeURIComponent(caseQuery.value.trim())}&limit=40`)
    if (seq === caseReqSeq) cases.value = Array.isArray(res) ? res : []
    return null
  } catch (e) {
    return `实盘病例：${(e as Error).message}`
  } finally {
    if (seq === caseReqSeq) caseLoading.value = false
  }
}

async function loadPredictions(): Promise<string | null> {
  const seq = ++predReqSeq
  try {
    const r = await get<{ items: PredictionItem[]; stats: PredictionStats }>(
      `/cognitive/predictions?status=${encodeURIComponent(predStatus.value)}&limit=120`
    )
    if (seq === predReqSeq) {
      predictions.value = Array.isArray(r?.items) ? r.items : []
      predStats.value = r?.stats || null
    }
    return null
  } catch (e) {
    return `预判记分：${(e as Error).message}`
  }
}

async function loadPhilosophy(): Promise<string | null> {
  try {
    const res = await get<PhilosophyEvolutionRecord[]>('/cognitive/philosophy-evolutions?limit=50')
    philosophy.value = Array.isArray(res) ? res : []
    return null
  } catch (e) {
    return `思想演进：${(e as Error).message}`
  }
}

async function loadMentor(): Promise<string | null> {
  try {
    const res = await get<MentorDialogue[]>('/mentor/dialogues?limit=30')
    mentorDialogues.value = Array.isArray(res) ? res : []
    return null
  } catch (e) {
    return `导师共识：${(e as Error).message}`
  }
}

async function loadReflections(): Promise<string | null> {
  try {
    const res = await get<ReflectionCandidate[]>('/cognitive/reflections?limit=60')
    reflections.value = Array.isArray(res) ? res : []
    return null
  } catch (e) {
    return `规则晋升：${(e as Error).message}`
  }
}

async function loadMemoryHealth(): Promise<string | null> {
  try {
    memoryHealth.value = await get<MemoryHealthReport>('/cognitive/memory-health')
    return null
  } catch (e) {
    return `记忆代谢：${(e as Error).message}`
  }
}

async function rotateOversized(path?: string): Promise<void> {
  const key = `rotate-${path || 'all'}`
  if (busyKey.value) return
  busyKey.value = key
  try {
    const r = await post<{ results: { path: string; rotated: boolean; archivedBytes: number; archivePath: string | null }[]; health: MemoryHealthReport }>(
      '/cognitive/memory-rotate',
      path ? { path } : {}
    )
    memoryHealth.value = r.health
    const rotated = r.results.filter((x) => x.rotated)
    toast(
      rotated.length
        ? `已完成 ${rotated.length} 份活文档无损冷档轮转，原文完整保留在归档目录`
        : '当前没有需要轮转的超体积白名单文档',
      rotated.length ? 'success' : 'info',
      5000
    )
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    busyKey.value = ''
  }
}

async function mergeCluster(primaryId: number, duplicateIds: number[]): Promise<void> {
  const key = `merge-${primaryId}`
  if (busyKey.value) return
  const yes = await confirmDialog({
    title: '合并相似反思候选？',
    message: `将把 #${duplicateIds.join('、#')} 的独立实证引用无损并入 #${primaryId}，旧条目仅标记为「已替代」，不删除历史记录。`,
    confirmText: '确认合并'
  })
  if (!yes) return
  busyKey.value = key
  try {
    const r = await post<{ health: MemoryHealthReport }>('/cognitive/reflections/merge', { primaryId, duplicateIds })
    memoryHealth.value = r.health
    await loadReflections()
    toast(`已合并相似反思簇到 #${primaryId}，实证数已自动重算去重`, 'success', 5000)
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    busyKey.value = ''
  }
}

async function loadAll(): Promise<void> {
  const seq = ++allReqSeq
  loading.value = true
  loadError.value = ''
  const results = await Promise.all([
    loadScorecard(),
    loadDrift(),
    loadPhilosophy(),
    loadMentor(),
    loadRevisions(),
    loadCases(),
    loadPredictions(),
    loadReflections(),
    loadMemoryHealth()
  ])
  if (seq !== allReqSeq) return
  const errs = results.filter((x): x is string => Boolean(x))
  if (errs.length) {
    loadError.value = errs.length === 1 ? errs[0] : `${errs.length} 项审计数据加载失败（${errs[0]} 等）`
  }
  hasLoaded.value = true
  loading.value = false
}

async function rollbackPhilosophy(ev: PhilosophyEvolutionRecord): Promise<void> {
  if (ev.status !== 'active' || !ev.archive_path || busyKey.value) return
  const yes = await confirmDialog({
    title: '回滚此次思想演进？',
    message: `将把 ${ev.target_doc} 恢复到「${ev.title}」演进前的快照，该演进记录将标记为已回滚。`,
    confirmText: '确认回滚',
    danger: true
  })
  if (!yes) return
  busyKey.value = `phil-${ev.id}`
  try {
    const updated = await post<PhilosophyEvolutionRecord>(`/cognitive/philosophy-evolutions/${ev.id}/rollback`)
    const idx = philosophy.value.findIndex((x) => x.id === ev.id)
    if (idx >= 0) philosophy.value[idx] = updated
    toast(`已回滚：${ev.target_doc} 已恢复到演进前版本`, 'success', 5000)
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    busyKey.value = ''
  }
}

async function adoptDialogue(d: MentorDialogue): Promise<void> {
  if (d.status !== 'staged' || busyKey.value) return
  busyKey.value = `mentor-${d.id}`
  try {
    const updated = await post<MentorDialogue>(`/mentor/dialogues/${d.id}/adopt`)
    const idx = mentorDialogues.value.findIndex((x) => x.id === d.id)
    if (idx >= 0) mentorDialogues.value[idx] = updated
    toast(`已采纳为共识：写入 ${updated.principle_path || 'system/mentor-principles.md'}`, 'success', 5000)
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    busyKey.value = ''
  }
}

async function rollbackReflection(r: ReflectionCandidate): Promise<void> {
  if (r.status !== 'promoted' || !r.archive_path || busyKey.value) return
  const yes = await confirmDialog({
    title: '回滚已晋升规则？',
    message: `将把 ${r.target_doc || 'identity/rules.md'} 恢复到规则 #${r.id} 晋升前的快照，该候选会退回「已实证」状态。`,
    confirmText: '确认回滚',
    danger: true
  })
  if (!yes) return
  busyKey.value = `ref-${r.id}`
  try {
    const updated = await post<ReflectionCandidate>(`/cognitive/reflections/${r.id}/rollback`)
    const idx = reflections.value.findIndex((x) => x.id === r.id)
    if (idx >= 0) reflections.value[idx] = updated
    toast(`已回滚规则 #${r.id}：${r.target_doc || 'identity/rules.md'} 已恢复晋升前快照`, 'success', 5000)
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    busyKey.value = ''
  }
}

watch(month, () => void loadScorecard())
watch(predStatus, () => void loadPredictions())
watch(caseQuery, () => {
  if (caseTimer) window.clearTimeout(caseTimer)
  caseTimer = window.setTimeout(async () => {
    const err = await loadCases()
    if (err) toast(err, 'error')
  }, 260)
})

onMounted(() => {
  void loadAll()
})

onBeforeUnmount(() => {
  if (caseTimer) window.clearTimeout(caseTimer)
  allReqSeq++
  scoreReqSeq++
  predReqSeq++
  caseReqSeq++
})
</script>

<template>
  <div>
    <div class="row wrap mb12 gap6">
      <span class="tiny faint">审计月份</span>
      <input v-model="month" class="input" type="month" style="width: 150px; height: 28px" />
      <button type="button" class="btn btn-sm" :disabled="loading" @click="loadAll">
        <RefreshCw :size="13" :class="{ spin: loading }" /> {{ loading ? '刷新中…' : '刷新复盘' }}
      </button>
      <span class="spacer"></span>
      <span class="tiny faint">计分卡由成交与净值实时计算；漂移审计固定回看 30 日。</span>
    </div>

    <div v-if="loadError" class="notice danger mb12 row wrap gap6">
      <span class="grow">{{ loadError }}</span>
      <button type="button" class="btn btn-xs" :disabled="loading" @click="loadAll">重试</button>
    </div>

    <div class="evo-top">
      <div class="card">
        <div class="card-head">
          <Sparkles :size="14" class="accent" />
          <div class="card-title">月度实盘风格计分卡</div>
          <span class="badge accent num">{{ month }}</span>
          <span v-if="scorecard?.styleWarning" class="badge warn">风格告警</span>
          <span class="spacer"></span>
          <span class="tiny faint">基准对照 · 中长线节奏</span>
        </div>
        <div class="card-body">
          <div v-if="scoreError" class="notice danger" style="line-height: 1.7">
            计分卡不可用：{{ scoreError }}。通常是还没有模拟账户或本月无净值快照。
          </div>
          <template v-else-if="scorecard">
            <div class="evo-metrics">
              <div class="evo-metric">
                <span>月度收益</span>
                <b class="num" :class="pnlClass(scorecard.periodReturnPct)">{{ fmtPct(scorecard.periodReturnPct) }}</b>
                <small>基准 {{ fmtPct(scorecard.benchmarkReturnPct) }}</small>
              </div>
              <div class="evo-metric">
                <span>超额收益</span>
                <b class="num" :class="pnlClass(scorecard.excessReturnPct)">{{ fmtPct(scorecard.excessReturnPct) }}</b>
                <small>相对基准</small>
              </div>
              <div class="evo-metric">
                <span>累计 TWR</span>
                <b class="num" :class="pnlClass(scorecard.cumulativeTwrPct)">{{ fmtPct(scorecard.cumulativeTwrPct) }}</b>
                <small>时间加权</small>
              </div>
              <div class="evo-metric">
                <span>最大回撤</span>
                <b class="num" :class="pnlClass(-Math.abs(scorecard.maxDrawdownPct || 0))">{{ fmtPct(-Math.abs(scorecard.maxDrawdownPct || 0)) }}</b>
                <small>回撤控制</small>
              </div>
              <div class="evo-metric">
                <span>胜率</span>
                <b class="num">{{ scorecard.winRatePct == null ? '—' : `${scorecard.winRatePct}%` }}</b>
                <small>已了结卖出</small>
              </div>
              <div class="evo-metric">
                <span>盈亏比</span>
                <b class="num">{{ scorecard.profitLossRatio == null ? '—' : scorecard.profitLossRatio.toFixed(2) }}</b>
                <small>平均盈利 / 亏损</small>
              </div>
              <div class="evo-metric">
                <span>交易笔数</span>
                <b class="num">{{ scorecard.tradeCount }}</b>
                <small>卖出 {{ scorecard.sellCount }} 笔</small>
              </div>
              <div class="evo-metric">
                <span>最大集中度</span>
                <b class="num">{{ scorecard.maxConcentrationPct == null ? '—' : `${scorecard.maxConcentrationPct}%` }}</b>
                <small>单票仓位</small>
              </div>
            </div>
            <div v-if="scorecard.styleWarning" class="notice warn mt12" style="line-height: 1.7">{{ scorecard.styleWarning }}</div>
          </template>
          <div v-else class="loading" style="padding: 20px"><span class="spinner"></span> 计算计分卡…</div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <Gauge :size="14" class="accent" />
          <div class="card-title">30 日认知漂移审计</div>
          <span class="badge" :class="driftRisk ? 'warn' : 'ok'">{{ driftRisk ? '漂移偏高' : '结构稳定' }}</span>
          <span class="spacer"></span>
        </div>
        <div class="card-body">
          <template v-if="drift">
            <div class="row" style="gap: 14px">
              <div class="drift-big">
                <b class="num">{{ drift.totalThesisRevisions }}</b>
                <span class="tiny faint">30日台账修订</span>
              </div>
              <div class="grow col" style="gap: 6px">
                <div class="row wrap gap4">
                  <span v-for="(count, type) in drift.byChangeType" :key="type" class="badge flat num">
                    {{ changeLabel(String(type)) }} {{ count }}
                  </span>
                </div>
                <div class="tiny faint num">
                  候选规则 {{ drift.pendingReflections }} 条观察中 · {{ drift.validatedReflections }} 条已实证
                </div>
              </div>
            </div>
            <div class="hr"></div>
            <div class="tiny faint mb8">频繁翻转标的（≥3 次）</div>
            <div v-if="!drift.frequentFlippers?.length" class="tiny muted">没有高频翻转，说明核心逻辑没有被短期噪声拖走。</div>
            <button
              v-for="f in drift.frequentFlippers || []"
              :key="f.code"
              type="button"
              class="flipper"
              @click="router.push(`/chart/${f.code}`)"
            >
              <span class="mono small">{{ f.code }}</span>
              <span class="spacer"></span>
              <span class="badge warn num">{{ f.count }} 次修订</span>
              <ArrowUpRight :size="12" class="faint" />
            </button>
          </template>
          <div v-else class="loading" style="padding: 20px"><span class="spinner"></span> 审计修订链…</div>
        </div>
      </div>
    </div>

    <div v-if="memoryHealth" class="card mt12">
      <div class="card-head">
        <Brain :size="14" class="accent" />
        <div class="card-title">记忆新陈代谢（防爆炸 × 保进化）</div>
        <span class="badge" :class="memoryHealth.needsAttention ? 'warn' : 'ok'">
          {{ memoryHealth.needsAttention ? '有待提炼项' : '精炼健康' }}
        </span>
        <span class="spacer"></span>
        <span class="tiny faint num">
          活跃与冷档共 {{ memoryHealth.totalDocs }} 篇 · {{ fmtBytes(memoryHealth.totalBytes) }} · 冷档占比 {{ memoryHealth.archiveSharePct }}%
        </span>
        <button
          v-if="memoryHealth.oversizedLivingDocs.some((d) => d.rotatable)"
          type="button"
          class="btn btn-xs btn-primary"
          :disabled="!!busyKey"
          @click="rotateOversized()"
        >
          {{ busyKey === 'rotate-all' ? '轮转中…' : '一键冷档轮转' }}
        </button>
      </div>
      <div class="card-body">
        <div class="row wrap gap8 mb10">
          <span v-for="t in memoryHealth.tiers" :key="t.tier" class="badge flat num" :title="t.label">
            {{ t.tier }} · {{ t.docs }} 篇 / {{ fmtBytes(t.bytes) }}
          </span>
        </div>
        <div class="row wrap gap8 tiny muted">
          <span>待晋升反思（实证 ≥3）：<b class="num">{{ memoryHealth.readyReflections.length }}</b> 条</span>
          <span>·</span>
          <span>相似待合并簇：<b class="num">{{ memoryHealth.duplicateReflections.length }}</b> 组</span>
          <span>·</span>
          <span>暂存人机交锋：<b class="num">{{ memoryHealth.stagedMentorCount }}</b> 条（已内化 {{ memoryHealth.adoptedMentorCount }}）</span>
          <span>·</span>
          <span>到期待核销预判：<b class="num">{{ memoryHealth.overduePredictionsCount }}</b> 条</span>
          <span>·</span>
          <span>超 36KB 活文档：<b class="num">{{ memoryHealth.oversizedLivingDocs.length }}</b> 份</span>
        </div>
        <div v-if="memoryHealth.oversizedLivingDocs.length" class="row wrap gap6 mt8">
          <span v-for="d in memoryHealth.oversizedLivingDocs" :key="d.path" class="badge warn num">
            {{ d.path }} ({{ fmtBytes(d.bytes) }})
          </span>
        </div>
        <div v-if="memoryHealth.duplicateReflections.length" class="mt8" style="display: grid; gap: 6px">
          <div
            v-for="c in memoryHealth.duplicateReflections.slice(0, 3)"
            :key="c.primaryId"
            class="row wrap gap8 tiny"
            style="padding: 6px 8px; border: 1px solid var(--line); border-radius: var(--r-sm)"
          >
            <span class="grow ellipsis">
              相似簇 #{{ c.primaryId }} ⇄ #{{ c.duplicateIds.join(', #') }}（相似度 {{ Math.round(c.similarity * 100) }}%）：{{ c.sample }}
            </span>
            <button
              type="button"
              class="btn btn-xs"
              :disabled="!!busyKey"
              @click="mergeCluster(c.primaryId, c.duplicateIds)"
            >
              无损合并
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="tabs evo-tabs mt12">
      <button type="button" class="tab" :class="{ on: innerTab === 'philosophy' }" @click="innerTab = 'philosophy'">
        <Sparkles :size="13" /> 思想与人格 <span class="count">{{ philosophy.length }}</span>
      </button>
      <button type="button" class="tab" :class="{ on: innerTab === 'mentor' }" @click="innerTab = 'mentor'">
        <MessageSquare :size="13" /> 导师共识 <span class="count">{{ mentorDialogues.length }}</span>
      </button>
      <button type="button" class="tab" :class="{ on: innerTab === 'reflections' }" @click="innerTab = 'reflections'">
        <FlaskConical :size="13" /> 规则晋升 <span class="count">{{ reflections.length }}</span>
      </button>
      <button type="button" class="tab" :class="{ on: innerTab === 'revisions' }" @click="innerTab = 'revisions'">
        <Brain :size="13" /> 标的修订 <span class="count">{{ revisions.length }}</span>
      </button>
      <button type="button" class="tab" :class="{ on: innerTab === 'predictions' }" @click="innerTab = 'predictions'">
        <Target :size="13" /> 预判记分 <span class="count">{{ predictions.length }}</span>
      </button>
      <button type="button" class="tab" :class="{ on: innerTab === 'cases' }" @click="innerTab = 'cases'">
        <History :size="13" /> 实盘病例 <span class="count">{{ cases.length }}</span>
      </button>
    </div>

    <div v-if="loading && !hasLoaded" class="loading"><span class="spinner"></span> 汇总复盘账本…</div>

    <template v-else-if="innerTab === 'philosophy'">
      <div class="card">
        <div class="card-head">
          <Sparkles :size="14" class="accent" />
          <div class="card-title">思想与人格进化年鉴</div>
          <span class="badge accent num">{{ philosophy.length }} 次演进</span>
          <span class="spacer"></span>
          <span class="tiny faint">核心心法 / 哲学 / 人格 · 自动留存快照，支持一键回滚</span>
        </div>
        <div class="card-body evo-philosophy">
          <div v-for="ev in philosophy" :key="ev.id" class="phil-item" :class="{ rolled: ev.status === 'rolled_back' }">
            <div class="row wrap phil-head">
              <span class="badge" :class="triggerMeta(ev.trigger_type).tone">{{ triggerMeta(ev.trigger_type).label }}</span>
              <span class="badge flat mono">{{ ev.target_doc }}</span>
              <span class="badge" :class="philosophyStatus(ev.status).tone">{{ philosophyStatus(ev.status).label }}</span>
              <span class="spacer"></span>
              <span class="tiny faint num">{{ fmtDateTime(ev.created_at) }}</span>
              <button
                v-if="ev.status === 'active' && ev.archive_path"
                type="button"
                class="btn btn-sm btn-ghost phil-rollback"
                :disabled="busyKey === `phil-${ev.id}`"
                :title="`恢复演进前快照：${ev.archive_path}`"
                @click="rollbackPhilosophy(ev)"
              >
                <span v-if="busyKey === `phil-${ev.id}`" class="spinner" style="width: 11px; height: 11px"></span>
                <RotateCcw v-else :size="12" /> 一键回滚
              </button>
            </div>
            <div class="phil-title">{{ ev.title }}</div>
            <div class="phil-diff">
              <div class="phil-side before">
                <div class="phil-side-label">演化前</div>
                <p>{{ ev.before_belief }}</p>
              </div>
              <div class="phil-arrow"><ArrowRight :size="14" /></div>
              <div class="phil-side after">
                <div class="phil-side-label">演化后</div>
                <p>{{ ev.after_belief }}</p>
              </div>
            </div>
            <div class="phil-checks">
              <div class="phil-check">
                <div class="phil-check-label"><ShieldAlert :size="12" /> 辩证推演</div>
                <p>{{ ev.dialectical_reasoning }}</p>
              </div>
              <div class="phil-check">
                <div class="phil-check-label"><ShieldAlert :size="12" /> 独立反方 / 红队自检</div>
                <p>{{ ev.counterargument }}</p>
              </div>
            </div>
            <div v-if="ev.personality_shift" class="phil-shift">
              <span class="phil-shift-label">人格与偏好变化</span>
              <p>{{ ev.personality_shift }}</p>
            </div>
            <div v-if="tagsOf(ev.evidence_refs).length" class="row wrap mt8 gap4">
              <span class="tiny faint">证据依据</span>
              <span v-for="t in tagsOf(ev.evidence_refs).slice(0, 6)" :key="t" class="tag">{{ truncate(t, 48) }}</span>
            </div>
            <div class="row wrap phil-foot">
              <span v-if="ev.archive_path" class="tiny faint mono ellipsis" :title="ev.archive_path">快照 {{ ev.archive_path }}</span>
              <span v-else class="tiny faint">无历史快照</span>
              <span class="spacer"></span>
              <span v-if="ev.rolled_back_at" class="tiny faint">回滚于 {{ fmtDateTime(ev.rolled_back_at) }}</span>
              <button v-if="ev.session_id" type="button" class="tiny link-btn" @click="router.push('/agent?session=' + ev.session_id)">查看会话</button>
            </div>
          </div>
          <EmptyState
            v-if="!philosophy.length"
            :icon="Sparkles"
            title="暂无思想演进记录"
            description="完成深度思辨或实证自检后，系统会自动留存演化快照并记录于此，支持随时回滚。"
            compact
          />
        </div>
      </div>
    </template>

    <template v-else-if="innerTab === 'mentor'">
      <div class="card">
        <div class="card-head">
          <MessageSquare :size="14" class="accent" />
          <div class="card-title">人机思想交锋与共识沉淀</div>
          <span class="badge accent num">{{ mentorDialogues.length }} 条</span>
          <span class="spacer"></span>
          <span class="tiny faint">独立裁决：赞同 / 部分吸收 / 独立反驳 · 长期共识自动沉淀入档案</span>
        </div>
        <div class="card-body evo-mentor">
          <div v-for="d in mentorDialogues" :key="d.id" class="mentor-item">
            <div class="row wrap gap6">
              <span class="badge" :class="stanceMeta(d.ai_stance).tone">{{ stanceMeta(d.ai_stance).label }}</span>
              <span class="badge" :class="dialogueStatus(d.status).tone">{{ dialogueStatus(d.status).label }}</span>
              <span class="spacer"></span>
              <span class="tiny faint num">{{ fmtDateTime(d.created_at) }}</span>
              <button
                v-if="d.status === 'staged'"
                type="button"
                class="btn btn-sm btn-ghost"
                :disabled="busyKey === `mentor-${d.id}`"
                @click="adoptDialogue(d)"
              >
                <span v-if="busyKey === `mentor-${d.id}`" class="spinner" style="width: 11px; height: 11px"></span>
                <Sparkles v-else :size="12" /> 采纳为共识
              </button>
            </div>
            <div class="mentor-block insight">
              <div class="mentor-label">你的启发 / 观点</div>
              <p>{{ d.user_insight }}</p>
            </div>
            <div class="mentor-block response">
              <div class="mentor-label">AI 独立回应 <span class="tiny faint">{{ stanceMeta(d.ai_stance).label }}</span></div>
              <p>{{ d.ai_response }}</p>
            </div>
            <div class="row wrap mt8 gap4">
              <template v-if="tagsOf(d.evidence_used).length">
                <span class="tiny faint">证据</span>
                <span v-for="t in tagsOf(d.evidence_used).slice(0, 6)" :key="t" class="tag">{{ truncate(t, 48) }}</span>
              </template>
              <span v-if="d.principle_path" class="tiny faint mono row gap4">
                <ArrowRight :size="12" /> {{ d.principle_path }}
              </span>
            </div>
            <div v-if="d.session_id" class="row wrap phil-foot">
              <span class="spacer"></span>
              <button type="button" class="tiny link-btn" @click="router.push('/agent?session=' + d.session_id)">查看会话</button>
            </div>
          </div>
          <EmptyState
            v-if="!mentorDialogues.length"
            :icon="MessageSquare"
            title="还没有思想交锋记录"
            description="在导师对话中，Kairoden会记录你的启发、独立裁决与证据引用；核验后的长期共识会沉淀于此。"
            compact
          />
        </div>
      </div>
    </template>

    <template v-else-if="innerTab === 'reflections'">
      <div class="card">
        <div class="card-head">
          <div class="card-title">规则演进与晋升历史</div>
          <span class="spacer"></span>
          <span class="tiny faint">晋升需 ≥3 条独立实证支撑，并在晋升前自动留存快照</span>
        </div>
        <div class="card-body evo-reflections">
          <div v-for="r in reflections" :key="r.id" class="evo-reflection">
            <div class="row wrap gap6">
              <span class="badge" :class="reflectionStatus(r.status).tone">{{ reflectionStatus(r.status).label }}</span>
              <span class="tiny faint mono">{{ r.target_doc || 'identity/rules.md' }}</span>
              <span class="badge flat">{{ r.source_type }}</span>
              <span class="spacer"></span>
              <span class="tiny faint num">{{ r.month_bucket }}</span>
              <span class="tiny faint num">{{ shortDate(r.created_at) }}</span>
              <button
                v-if="r.status === 'promoted' && r.archive_path"
                type="button"
                class="btn btn-sm btn-ghost"
                :disabled="busyKey === `ref-${r.id}`"
                :title="`恢复晋升前快照：${r.archive_path}`"
                @click="rollbackReflection(r)"
              >
                <span v-if="busyKey === `ref-${r.id}`" class="spinner" style="width: 11px; height: 11px"></span>
                <RotateCcw v-else :size="12" /> 回滚规则
              </button>
            </div>
            <div class="evo-change">{{ r.proposed_change }}</div>
            <div class="tiny muted evo-why">{{ truncate(r.rationale, 180) }}</div>
            <div class="evidence-row">
              <div class="evidence-bar"><i :style="{ width: Math.min(100, (Number(r.evidence_count || 0) / 3) * 100) + '%' }"></i></div>
              <span class="tiny num" :class="Number(r.evidence_count) >= 3 ? 'success' : 'warn'">实证 {{ r.evidence_count }}/3 条</span>
            </div>
            <div v-if="tagsOf(r.evidence_refs).length" class="row wrap mt8 gap4">
              <span class="tiny faint">实证依据</span>
              <span v-for="t in tagsOf(r.evidence_refs).slice(0, 6)" :key="t" class="tag">{{ truncate(t, 48) }}</span>
            </div>
            <div v-if="r.archive_path || r.session_id" class="row wrap phil-foot">
              <span v-if="r.archive_path" class="tiny faint mono ellipsis" :title="r.archive_path">快照 {{ r.archive_path }}</span>
              <span class="spacer"></span>
              <button v-if="r.session_id" type="button" class="tiny link-btn" @click="router.push('/agent?session=' + r.session_id)">查看会话</button>
            </div>
          </div>
          <EmptyState
            v-if="!reflections.length"
            :icon="FlaskConical"
            title="还没有规则候选历史"
            description="完成实盘复盘后，经过验证的规则改进建议会在此追踪观察与晋升进度。"
            compact
          />
        </div>
      </div>
    </template>

    <template v-else-if="innerTab === 'revisions'">
      <div class="card">
        <div class="card-head">
          <div class="card-title">标的认知修订记录</div>
          <span class="spacer"></span>
          <span class="tiny faint">点击标的打开 K 线；历史记录只读</span>
        </div>
        <div class="table-wrap">
          <table v-if="revisions.length" class="tbl">
            <thead>
              <tr><th>时间</th><th>标的</th><th>变更类型</th><th>评级变化</th><th>原因</th><th>新摘要</th></tr>
            </thead>
            <tbody>
              <tr v-for="r in revisions" :key="r.id" class="clickable" @click="router.push(`/chart/${r.code}`)">
                <td class="num tiny">{{ fmtDateTime(r.created_at) }}</td>
                <td class="mono tiny">{{ r.code }}</td>
                <td><span class="badge flat">{{ changeLabel(r.change_type) }}</span></td>
                <td>
                  <div class="row gap4">
                    <template v-if="r.prev_rating !== r.next_rating">
                      <RatingBadge v-if="r.prev_rating" :rating="r.prev_rating" compact />
                      <span v-else class="tiny faint">—</span>
                      <ArrowRight :size="12" class="faint" />
                    </template>
                    <RatingBadge :rating="r.next_rating" compact />
                  </div>
                </td>
                <td class="small" style="max-width: 320px">{{ truncate(r.reason, 120) }}</td>
                <td class="tiny muted" style="max-width: 300px">{{ truncate(r.next_summary || '—', 100) }}</td>
              </tr>
            </tbody>
          </table>
          <EmptyState v-else :icon="Brain" title="还没有台账修订记录" compact />
        </div>
      </div>
    </template>

    <template v-else-if="innerTab === 'predictions'">
      <div class="card">
        <div class="card-head">
          <div class="card-title">全量预测记分卡</div>
          <span class="spacer"></span>
          <div class="seg">
            <button
              v-for="f in predFilters"
              :key="f.key"
              type="button"
              :class="{ on: predStatus === f.key }"
              @click="predStatus = f.key"
            >
              {{ f.label }}
            </button>
          </div>
        </div>
        <div v-if="predStats" class="pred-stats">
          <div class="pred-stat"><b class="num">{{ predStats.hitRatePct == null ? '—' : `${predStats.hitRatePct}%` }}</b><span>命中率</span></div>
          <div class="pred-stat"><b class="num success">{{ predStats.hit }}</b><span>命中</span></div>
          <div class="pred-stat"><b class="num danger">{{ predStats.miss }}</b><span>失误</span></div>
          <div class="pred-stat"><b class="num warn">{{ predStats.pending }}</b><span>待验证</span></div>
          <div class="pred-stat"><b class="num">{{ predStats.expired }}</b><span>过期</span></div>
          <div class="pred-stat"><b class="num">{{ predStats.total }}</b><span>总预判</span></div>
        </div>
        <div class="table-wrap">
          <table v-if="predictions.length" class="tbl">
            <thead>
              <tr><th>状态</th><th>标的</th><th>预判命题</th><th>验证指标</th><th>到期</th><th>结算备注</th></tr>
            </thead>
            <tbody>
              <tr
                v-for="p in predictions"
                :key="p.id"
                :class="{ clickable: !!p.target_code }"
                @click="p.target_code && router.push(`/chart/${p.target_code}`)"
              >
                <td><span class="badge" :class="predTone(p.status)">{{ predLabel(p.status) }}</span></td>
                <td>
                  <div class="stock-cell">
                    <span class="stock-name">{{ p.target_name || '通用' }}</span>
                    <span v-if="p.target_code" class="stock-code">{{ p.target_code }}</span>
                  </div>
                </td>
                <td class="small" style="max-width: 360px">{{ truncate(p.claim, 140) }}</td>
                <td class="tiny muted">{{ truncate(p.verify_metric || '—', 50) }}</td>
                <td class="tiny faint num">{{ shortDate(p.verify_by) }}</td>
                <td class="tiny muted" style="max-width: 240px">{{ truncate(p.outcome_note || '—', 90) }}</td>
              </tr>
            </tbody>
          </table>
          <EmptyState v-else :icon="Target" title="该状态下没有预判记录" compact />
        </div>
      </div>
    </template>

    <template v-else>
      <div class="card">
        <div class="card-head">
          <Search :size="14" class="muted" />
          <input v-model="caseQuery" class="input grow" style="height: 28px" placeholder="搜索代码、名称、情境、教训或标签…" />
          <span v-if="caseLoading" class="spinner" style="width: 12px; height: 12px"></span>
          <span class="tiny faint num">{{ cases.length }} 条病例</span>
        </div>
        <div class="card-body evo-cases">
          <div v-for="c in cases" :key="c.id" class="evo-case">
            <div class="row wrap gap6">
              <span class="case-side" :class="caseDirectionMeta(c.direction).cls">{{ caseDirectionMeta(c.direction).text }}</span>
              <b class="small">{{ c.name || c.code }}</b>
              <span class="mono tiny faint">{{ c.code }}</span>
              <span class="badge flat">{{ attributionLabel(c.attribution_type) }}</span>
              <span v-if="c.pnl_pct != null" class="num small" :class="pnlClass(c.pnl_pct)">{{ fmtPct(c.pnl_pct) }}</span>
              <span class="spacer"></span>
              <span class="tiny faint num">{{ shortDate(c.created_at) }}</span>
            </div>
            <div class="tiny muted evo-case-line">{{ truncate(c.context_summary, 150) }}</div>
            <div class="tiny evo-case-line"><span class="faint">入场认知：</span>{{ truncate(c.thesis_at_entry, 140) }}</div>
            <div v-if="c.outcome_summary" class="tiny evo-case-line"><span class="faint">结果：</span>{{ truncate(c.outcome_summary, 120) }}</div>
            <div class="tiny evo-case-line lesson"><span class="faint">教训：</span>{{ truncate(c.lesson, 160) }}</div>
            <div v-if="tagsOf(c.tags).length" class="row wrap mt8 gap4">
              <span v-for="t in tagsOf(c.tags).slice(0, 6)" :key="t" class="tag">{{ t }}</span>
            </div>
          </div>
          <EmptyState v-if="!cases.length && !caseLoading" :icon="History" title="没有匹配的实盘病例" compact />
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.evo-top {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 12px;
  align-items: start;
}
.evo-metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.evo-metric {
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-soft);
  padding: 9px 11px;
}
.evo-metric span {
  display: block;
  font-size: 11px;
  color: var(--faint);
}
.evo-metric b {
  display: block;
  font-size: 17px;
  font-weight: 600;
  line-height: 1.35;
  margin-top: 2px;
}
.evo-metric small {
  display: block;
  font-size: 11px;
  color: var(--muted);
}
.drift-big {
  display: flex;
  flex-direction: column;
  min-width: 92px;
}
.drift-big b {
  font-size: 30px;
  font-weight: 600;
  line-height: 1.1;
  color: var(--accent-2);
}
.flipper {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 0;
  border: none;
  border-bottom: 1px solid var(--line-subtle);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  text-align: left;
}
.flipper:last-child {
  border-bottom: none;
}
.flipper:hover {
  color: var(--accent-2);
}
.evo-tabs {
  flex-wrap: wrap;
  gap: 2px;
}
.evo-tabs .tab {
  height: 32px;
  padding: 0 10px;
  flex: none;
  white-space: nowrap;
}
.evo-cases {
  max-height: 580px;
  overflow-y: auto;
}
.evo-case {
  border-bottom: 1px solid var(--line-subtle);
  padding: 11px 0;
}
.evo-case:last-child {
  border-bottom: none;
}
.case-side {
  min-width: 20px;
  height: 20px;
  padding: 0 4px;
  border-radius: var(--r-xs);
  display: inline-flex;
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
.case-side.unknown {
  background: rgba(255, 255, 255, 0.04);
  color: var(--faint);
  border: 1px solid var(--line);
}
.evo-case-line {
  margin-top: 4px;
  line-height: 1.65;
}
.evo-case-line.lesson {
  color: var(--accent-2);
}
.pred-stats {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  border-bottom: 1px solid var(--line);
}
.pred-stat {
  padding: 10px 14px;
  border-right: 1px solid var(--line);
}
.pred-stat:last-child {
  border-right: none;
}
.pred-stat b {
  display: block;
  font-size: 18px;
  font-weight: 600;
}
.pred-stat span {
  font-size: 11px;
  color: var(--faint);
}
.evo-philosophy,
.evo-mentor,
.evo-reflections {
  max-height: 640px;
  overflow-y: auto;
}
.phil-item,
.mentor-item {
  border-bottom: 1px solid var(--line-subtle);
  padding: 12px 0;
}
.phil-item:last-child,
.mentor-item:last-child {
  border-bottom: none;
}
.phil-item.rolled {
  opacity: 0.72;
}
.phil-head {
  align-items: center;
  gap: 6px;
}
.phil-rollback {
  flex: none;
}
.phil-title {
  margin-top: 7px;
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.5;
  color: var(--text);
}
.phil-diff {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  gap: 8px;
  align-items: stretch;
  margin-top: 9px;
}
.phil-side {
  min-width: 0;
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-soft);
}
.phil-side.before {
  border-left: 2px solid var(--line-strong);
  background: rgba(255, 255, 255, 0.015);
}
.phil-side.after {
  border-left: 2px solid var(--accent);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.phil-side-label {
  margin-bottom: 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--faint);
}
.phil-side.before .phil-side-label {
  color: var(--muted);
}
.phil-side.after .phil-side-label {
  color: var(--accent-2);
}
.phil-side p,
.phil-check p,
.phil-shift p,
.mentor-block p {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}
.phil-side p {
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-2);
}
.phil-arrow {
  display: flex;
  align-items: center;
  color: var(--faint);
}
.phil-checks {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 8px;
}
.phil-check {
  min-width: 0;
  padding: 8px 11px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, 0.018);
}
.phil-check-label {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 4px;
  font-size: 11px;
  color: var(--muted);
}
.phil-check p {
  font-size: 11.5px;
  line-height: 1.68;
  color: var(--muted);
}
.phil-shift {
  margin-top: 8px;
  padding: 8px 11px;
  border: 1px solid var(--accent-line);
  border-radius: var(--r-md);
  background: var(--accent-soft);
}
.phil-shift-label {
  display: block;
  margin-bottom: 3px;
  font-size: 11px;
  color: var(--accent-2);
}
.phil-shift p {
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-2);
}
.phil-foot {
  margin-top: 8px;
  gap: 6px;
  align-items: center;
}
.mentor-block {
  margin-top: 8px;
  padding: 8px 11px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-soft);
}
.mentor-block.response {
  background: rgba(255, 255, 255, 0.018);
}
.mentor-label {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  font-size: 11px;
  color: var(--faint);
}
.mentor-block p {
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-2);
}
.evo-reflection {
  border-bottom: 1px solid var(--line-subtle);
  padding: 11px 0;
}
.evo-reflection:last-child {
  border-bottom: none;
}
.evo-change {
  margin-top: 6px;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text);
}
.evo-why {
  margin-top: 3px;
  line-height: 1.65;
}
.evidence-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 7px;
}
.evidence-bar {
  height: 4px;
  flex: 1;
  border-radius: var(--r-pill);
  background: rgba(255, 255, 255, 0.06);
  overflow: hidden;
}
.evidence-bar i {
  display: block;
  height: 100%;
  border-radius: var(--r-pill);
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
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
@media (max-width: 1400px) {
  .evo-top {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 1100px) {
  .evo-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .pred-stats {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .pred-stat:nth-child(3) {
    border-right: none;
  }
}
@media (max-width: 1000px) {
  .phil-diff {
    grid-template-columns: 1fr;
  }
  .phil-arrow {
    display: none;
  }
  .phil-checks {
    grid-template-columns: 1fr;
  }
  .evo-tabs .tab {
    height: 30px;
    padding: 0 8px;
    font-size: 11px;
  }
}
</style>
