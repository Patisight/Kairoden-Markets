<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import type { Component } from 'vue'
import { useRouter } from 'vue-router'
import {
  BookOpen,
  Brain,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Compass,
  ExternalLink,
  FileText,
  FolderOpen,
  GitCompare,
  LoaderCircle,
  Megaphone,
  RefreshCw,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Target,
  Users,
  Wrench
} from 'lucide-vue-next'
import MarkdownView from '../MarkdownView.vue'
import Modal from '../Modal.vue'
import { get } from '../../api'
import { state, toast } from '../../store'
import { openExternalUrl, openLocalPath } from '../../utils/desktop'
import { fmtDate } from '../../utils/format'
import { modeMeta } from './modes'
import type { AgentMode, SubagentRun } from '../../types/cognitive'

const props = defineProps<{
  todos: any[]
  subagents: SubagentRun[]
  contextTokens: number
  contextPct: number
  usage: { input: number; output: number } | null
  contextInfo: any
  mode: AgentMode
  mentorSaving: boolean
}>()
const emit = defineEmits<{ saveMentor: []; openMentorModal: [] }>()
const mentorText = defineModel<string>('mentorText', { required: true })

interface SubagentRoleMeta {
  label: string
  icon: Component
}

const ROLE_META: Record<string, SubagentRoleMeta> = {
  industry_beta: { label: '行业景气', icon: Building2 },
  company_alpha: { label: '企业护城河', icon: Target },
  catalyst_notice: { label: '公告催化', icon: Megaphone },
  redteam: { label: '反向证伪', icon: ShieldAlert },
  verify: { label: '交叉核验', icon: Search },
  memory: { label: '历史记忆', icon: BookOpen },
  research: { label: '综合研究', icon: Compass }
}

function roleInfo(role: string): SubagentRoleMeta {
  return ROLE_META[role] || { label: role || '专家取证', icon: Compass }
}

const router = useRouter()
const drafts = ref<any[]>([])
const draftsLoading = ref(false)
const draftsError = ref('')
const draftsOpen = ref(true)
const previewOpen = ref(false)
const previewLoading = ref(false)
const previewDoc = ref<any>(null)
const previewPath = ref('')
const previewTitle = ref('')

const completedTodos = computed(() => props.todos.filter((t) => t.status === 'completed' || t.status === 'done').length)
const runningSubagents = computed(() => props.subagents.filter((s) => s.status === 'running').length)
const meta = computed(() => modeMeta(props.mode))
const maxContext = computed(() => Number(state.settings?.agent?.maxContextTokens || 300000))
const memoryBudget = computed(() => Number(state.settings?.agent?.memoryBudgetTokens || 60000))
const capabilityText = computed(() =>
  props.mode === 'aide'
    ? '隔离只读模式：行情/K线 · 财务/公告/新闻 · 板块资金 · 研报检索 · 联网检索 · 写入研究草稿（禁止改写核心记忆、自选池与模拟盘）'
    : '行情/K线 · 持仓/成交 · 自主交易 · 财务/公告/新闻 · 板块资金 · 仓位测算 · 研报/五步评估 · 记忆库读写 · 复盘风格 · 联网检索 · 并行专家（行业景气 / 企业护城河 / 公告催化 / 反向证伪）'
)

const nowTick = ref(Date.now())
const subagentStartedAt = new Map<string, number>()
let tickTimer: number | null = null

function syncTickTimer(): void {
  if (runningSubagents.value > 0) {
    if (tickTimer === null) {
      nowTick.value = Date.now()
      tickTimer = window.setInterval(() => {
        nowTick.value = Date.now()
      }, 1000)
    }
  } else if (tickTimer !== null) {
    window.clearInterval(tickTimer)
    tickTimer = null
  }
}

function stopTickTimer(): void {
  if (tickTimer !== null) {
    window.clearInterval(tickTimer)
    tickTimer = null
  }
}

watch(
  () => props.subagents,
  (list) => {
    const alive = new Set<string>()
    for (const s of list) {
      alive.add(s.id)
      if (s.status === 'running' && !subagentStartedAt.has(s.id)) {
        subagentStartedAt.set(s.id, Date.now())
      }
    }
    for (const id of Array.from(subagentStartedAt.keys())) {
      if (!alive.has(id)) subagentStartedAt.delete(id)
    }
    syncTickTimer()
  },
  { immediate: true, deep: true }
)

function elapsedLabel(s: SubagentRun): string {
  const started = subagentStartedAt.get(s.id)
  if (!started) return '执行中'
  const sec = Math.max(0, Math.floor((nowTick.value - started) / 1000))
  return sec >= 60 ? `${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, '0')}s` : `${sec}s`
}

function todoStatus(t: any): 'done' | 'active' | 'pending' {
  if (t?.status === 'completed' || t?.status === 'done') return 'done'
  if (t?.status === 'in_progress') return 'active'
  return 'pending'
}

async function loadDrafts(): Promise<void> {
  draftsLoading.value = true
  draftsError.value = ''
  try {
    drafts.value = await get<any[]>('/aide/drafts')
  } catch (e) {
    draftsError.value = (e as Error).message || '读取研究草稿失败'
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

async function previewDraft(draft: any): Promise<void> {
  const path = draft.path
  previewPath.value = path
  previewTitle.value = draft.title || String(draft.path || '').split('/').pop() || '研究草稿'
  previewDoc.value = null
  previewOpen.value = true
  previewLoading.value = true
  try {
    const doc = await readDocByPath(path)
    if (previewPath.value === path) previewDoc.value = doc
  } catch (e) {
    toast((e as Error).message, 'error', 5000)
    if (previewPath.value === path) previewOpen.value = false
  } finally {
    if (previewPath.value === path) previewLoading.value = false
  }
}

function openInBrain(): void {
  if (!previewPath.value) return
  const target = previewPath.value
  previewOpen.value = false
  router.push('/brain?path=' + encodeURIComponent(target))
}

function openPreviewTarget(target: string): void {
  previewOpen.value = false
  if (/^file:\/\//i.test(target) || /^\//.test(target)) {
    openLocalPath(target.replace(/^file:\/\//i, ''))
    return
  }
  router.push('/brain?path=' + encodeURIComponent(target))
}

function openExternal(url: string): void {
  openExternalUrl(url)
}

function openMentorPrinciples(): void {
  router.push('/brain?path=' + encodeURIComponent('system/mentor-principles.md'))
}

function openPerformanceCompare(): void {
  router.push('/performance?view=compare')
}

function durationLabel(ms?: number): string {
  if (!ms) return '—'
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`
}

let skipInitialActivate = true

onMounted(() => {
  void loadDrafts()
})

onActivated(() => {
  if (skipInitialActivate) {
    skipInitialActivate = false
    return
  }
  void loadDrafts()
  syncTickTimer()
})

onDeactivated(() => {
  skipInitialActivate = false
  stopTickTimer()
})

onBeforeUnmount(() => {
  stopTickTimer()
})

watch(
  () => props.mode,
  (mode) => {
    if (mode === 'aide') void loadDrafts()
  }
)

defineExpose({ refreshDrafts: loadDrafts })
</script>

<template>
  <aside class="agent-side" :class="`mode-${props.mode}`">
    <div class="card mode-card" :class="`tone-${meta.tone}`">
      <div class="mode-note">
        <span class="mode-icon"><component :is="meta.icon" :size="16" /></span>
        <div class="grow">
          <div class="mode-title-row">
            <b class="small">{{ meta.label }}</b>
            <span class="badge" :class="meta.tone">{{ meta.badge || meta.tagline }}</span>
          </div>
          <div class="mode-desc">{{ meta.desc }}</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head side-card-head">
        <CheckCircle2 :size="14" class="success" />
        <div class="card-title">当前任务</div>
        <span class="spacer"></span>
        <span class="side-count num">{{ completedTodos }}/{{ todos.length }}</span>
      </div>
      <div class="card-body side-card-body">
        <div v-if="!todos.length" class="side-empty">多步研究会自动建立 3–8 项任务清单。</div>
        <div v-for="t in todos" :key="t.id" class="todo-side" :class="todoStatus(t)">
          <CheckCircle2 v-if="todoStatus(t) === 'done'" :size="13" class="todo-side-icon" />
          <LoaderCircle v-else-if="todoStatus(t) === 'active'" :size="13" class="todo-side-icon spin" />
          <Circle v-else :size="13" class="todo-side-icon" />
          <span class="todo-side-text">{{ t.content }}</span>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head side-card-head">
        <Users :size="14" class="accent" />
        <div class="card-title">工作流与子代理</div>
        <span class="spacer"></span>
        <span v-if="runningSubagents" class="badge info">
          <span class="spinner" style="width: 10px; height: 10px"></span> {{ runningSubagents }} 取证中
        </span>
        <span v-else-if="subagents.length" class="badge ok">{{ subagents.length }} 已返回</span>
      </div>
      <div class="card-body side-card-body">
        <div v-if="!subagents.length" class="side-empty">
          主脑独立裁决 · 7 专员只读并行取证（行业景气 / 企业护城河 / 公告催化 / 反向证伪 / 交叉核验 / 历史记忆 / 综合研究）· 核心认知统一进化。
        </div>
        <div v-for="s in subagents" :key="s.id" class="subagent" :class="s.status">
          <div class="subagent-head">
            <span class="subagent-role" :title="s.role">
              <component :is="roleInfo(s.role).icon" :size="12" />
              <span>{{ roleInfo(s.role).label }}</span>
            </span>
            <span class="spacer"></span>
            <span v-if="s.status === 'running'" class="subagent-elapsed num">{{ elapsedLabel(s) }}</span>
            <span v-else-if="s.status === 'done'" class="badge ok">完成 · {{ durationLabel(s.durationMs) }}</span>
            <span v-else class="badge danger">失败</span>
          </div>
          <div class="subagent-task">{{ s.task || '取证任务' }}</div>
          <div v-if="s.status === 'running'" class="subagent-bar" aria-hidden="true"><i></i></div>
          <div v-if="s.error" class="subagent-error">{{ s.error }}</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head side-card-head">
        <Brain :size="14" class="accent" />
        <div class="card-title">上下文</div>
      </div>
      <div class="card-body side-card-body">
        <div class="row" style="justify-content: space-between">
          <span class="side-meta num">≈{{ contextTokens.toLocaleString('zh-CN') }} tokens</span>
          <span class="side-meta num">{{ contextPct.toFixed(0) }}%</span>
        </div>
        <div class="progress mt8"><i :style="{ width: contextPct + '%' }"></i></div>
        <div class="side-meta mt8">
          上限 {{ maxContext.toLocaleString('zh-CN') }} · 记忆预算 {{ memoryBudget.toLocaleString('zh-CN') }} · 压缩阈值
          {{ ((state.settings?.agent?.compactThreshold || 0.78) * 100).toFixed(0) }}%
        </div>
        <div v-if="contextInfo" class="side-meta mt8 num">
          最近一次：系统 {{ Number(contextInfo.systemTokens || 0).toLocaleString('zh-CN') }} · 历史
          {{ Number(contextInfo.messageTokens || 0).toLocaleString('zh-CN') }} tokens
        </div>
        <div class="hr side-hr"></div>
        <div class="side-meta">最近一次用量</div>
        <div class="num small" style="margin-top: 3px">
          {{ usage ? `${usage.input.toLocaleString('zh-CN')} in / ${usage.output.toLocaleString('zh-CN')} out` : '—' }}
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head side-card-head">
        <Sparkles :size="14" class="accent" />
        <div class="card-title">导师思辨</div>
      </div>
      <div class="card-body side-card-body">
        <div class="side-empty">
          你只能影响Kairoden的理念，不能替它交易。写入的长期指引会被对话、自主节律与复盘读取。
        </div>
        <div class="mentor-guard">
          <ShieldCheck :size="12" />
          <span>不直接干预交易，AI 独立核验</span>
        </div>
        <details class="mentor-drawer mt8">
          <summary>
            <Wrench :size="12" /> 快速写入 / 修改
          </summary>
          <textarea
            v-model="mentorText"
            class="textarea mentor-input mt8"
            rows="6"
            placeholder="例如：更重视现金流与回撤控制；不追高拥挤赛道；每笔交易必须写清证伪条件…"
          ></textarea>
          <div class="row mt8">
            <button type="button" class="btn btn-xs btn-primary" :disabled="mentorSaving" @click="emit('saveMentor')">
              {{ mentorSaving ? '保存中…' : '写入长期指引' }}
            </button>
            <button type="button" class="btn btn-xs btn-ghost" @click="emit('openMentorModal')">放大编辑</button>
          </div>
        </details>
        <div class="mentor-links">
          <button type="button" class="mentor-link" @click="openMentorPrinciples">
            <Scale :size="12" />
            <span class="grow">查看已采纳共识原则</span>
            <ChevronRight :size="12" />
          </button>
          <button type="button" class="mentor-link" @click="openPerformanceCompare">
            <GitCompare :size="12" />
            <span class="grow">独立核验流水 · Kairoden vs 实盘业绩对比</span>
            <ChevronRight :size="12" />
          </button>
        </div>
      </div>
    </div>

    <div class="card aide-shelf">
      <div class="card-head side-card-head shelf-head" @click="draftsOpen = !draftsOpen">
        <FolderOpen :size="14" class="success" />
        <div class="card-title">研究草稿</div>
        <span class="spacer"></span>
        <span v-if="drafts.length" class="badge ok num">{{ drafts.length }}</span>
        <button
          type="button"
          class="icon-btn"
          title="刷新研究草稿"
          aria-label="刷新研究草稿"
          @click.stop="loadDrafts"
        >
          <RefreshCw :size="12" :class="{ spin: draftsLoading }" />
        </button>
        <component :is="draftsOpen ? ChevronDown : ChevronRight" :size="13" class="muted" />
      </div>
      <div v-if="draftsOpen" class="card-body side-card-body">
        <div v-if="draftsLoading && !drafts.length" class="side-empty">读取研究草稿…</div>
        <div v-else-if="draftsError" class="drafts-error">
          <span>{{ draftsError }}</span>
          <button type="button" class="btn btn-xs" @click="loadDrafts">重试</button>
        </div>
        <div v-else-if="!drafts.length" class="side-empty">
          独立研参产出的草稿会自动归档至研究草稿库，按时间展示。
        </div>
        <button
          v-for="d in drafts.slice(0, 6)"
          :key="d.doc_id || d.path"
          type="button"
          class="draft-item"
          @click="previewDraft(d)"
        >
          <div class="row" style="gap: 5px; min-width: 0">
            <FileText :size="12" class="muted" />
            <b class="small grow draft-title">{{ d.title || d.path }}</b>
            <span class="side-meta num" style="flex: none">{{ fmtDate(d.mtime) }}</span>
          </div>
          <div class="draft-excerpt">{{ d.excerpt }}</div>
        </button>
        <div v-if="drafts.length > 6" class="side-meta mt8">
          另有 {{ drafts.length - 6 }} 份，可在「投研情报 → 深度研报 · 研究草稿」查看全部。
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head side-card-head">
        <Wrench :size="14" class="muted" />
        <div class="card-title">当前能力</div>
      </div>
      <div class="card-body side-card-body capability-body">
        {{ capabilityText }}
      </div>
    </div>

    <Modal :open="previewOpen" :title="previewTitle" wide @close="previewOpen = false">
      <div v-if="previewLoading" class="loading" style="height: 120px"><span class="spinner"></span> 读取草稿…</div>
      <template v-else>
        <div class="row wrap" style="gap: 8px; margin-bottom: 10px">
          <span class="side-meta grow" style="word-break: break-all">{{ previewPath }}</span>
          <button type="button" class="btn btn-sm" @click="openInBrain">
            <ExternalLink :size="12" /> 在记忆库打开
          </button>
        </div>
        <MarkdownView
          :content="previewDoc?.content || previewDoc?.raw || ''"
          @open="openPreviewTarget"
          @external="openExternal"
        />
      </template>
    </Modal>
  </aside>
</template>

<style scoped>
.agent-side {
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  overflow-x: hidden;
  min-height: 0;
  padding-bottom: 8px;
}
.agent-side > .card {
  flex: none;
}
.side-card-head {
  padding: 10px 12px;
  gap: 7px;
}
.side-card-body {
  padding: 11px 12px;
}
.side-count,
.side-meta {
  font-size: 11px;
  color: var(--faint);
  line-height: 1.5;
}
.side-empty {
  font-size: 11px;
  color: var(--faint);
  line-height: 1.65;
}
.side-hr {
  margin: 10px 0;
}
.mode-card {
  padding: 11px 12px;
  border-left: 2px solid var(--line-strong);
  order: -2;
}
.mode-aide .aide-shelf {
  order: -1;
}
.mode-card.tone-accent {
  border-left-color: var(--accent);
  background-image: linear-gradient(135deg, var(--accent-soft), transparent 65%);
}
.mode-card.tone-info {
  border-left-color: var(--status-info);
  background-image: linear-gradient(135deg, var(--status-info-soft), transparent 65%);
}
.mode-card.tone-ok {
  border-left-color: var(--status-ok);
  background-image: linear-gradient(135deg, var(--status-ok-soft), transparent 65%);
}
.mode-note {
  display: flex;
  gap: 9px;
  align-items: flex-start;
}
.mode-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.mode-desc {
  margin-top: 5px;
  font-size: 11px;
  color: var(--muted);
  line-height: 1.6;
}
.mode-icon {
  width: 28px;
  height: 28px;
  flex: none;
  border-radius: var(--r-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-soft);
  border: 1px solid var(--line);
  color: var(--accent);
}
.mode-card.tone-info .mode-icon {
  color: var(--status-info);
}
.mode-card.tone-ok .mode-icon {
  color: var(--status-ok);
}
.todo-side {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 4px 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--muted);
}
.todo-side-icon {
  flex: none;
  margin-top: 2px;
  color: var(--faint);
}
.todo-side.active {
  color: var(--status-info-text);
}
.todo-side.active .todo-side-icon {
  color: var(--status-info);
}
.todo-side.done {
  color: var(--faint);
}
.todo-side.done .todo-side-icon {
  color: var(--status-ok);
}
.todo-side.done .todo-side-text {
  text-decoration: line-through;
}
.subagent {
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  padding: 8px 9px;
  margin-bottom: 6px;
  background: var(--bg-soft);
}
.subagent:last-child {
  margin-bottom: 0;
}
.subagent.running {
  border-color: color-mix(in srgb, var(--status-info) 40%, transparent);
}
.subagent.error {
  border-color: color-mix(in srgb, var(--status-err) 36%, transparent);
}
.subagent-head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.subagent-role {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 550;
  color: var(--accent-2);
}
.subagent.running .subagent-role {
  color: var(--status-info-text);
}
.subagent-elapsed {
  font-size: 11px;
  color: var(--status-info-text);
}
.subagent-task {
  margin-top: 4px;
  font-size: 11px;
  color: var(--muted);
  line-height: 1.55;
  word-break: break-word;
}
.subagent-error {
  margin-top: 4px;
  font-size: 11px;
  color: var(--status-err-text);
  line-height: 1.5;
}
.subagent-bar {
  position: relative;
  height: 3px;
  border-radius: var(--r-pill);
  background: var(--status-info-soft);
  overflow: hidden;
  margin-top: 7px;
}
.subagent-bar i {
  display: block;
  position: absolute;
  top: 0;
  bottom: 0;
  width: 42%;
  border-radius: var(--r-pill);
  background: linear-gradient(90deg, transparent, var(--status-info), transparent);
  animation: subagent-shimmer 1.5s ease-in-out infinite;
}
@keyframes subagent-shimmer {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(260%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .subagent-bar i {
    width: 100%;
    animation: none;
    background: var(--status-info);
    opacity: 0.65;
  }
}
.mentor-guard {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 8px;
  padding: 5px 8px;
  border: 1px solid color-mix(in srgb, var(--status-ok) 30%, transparent);
  border-radius: var(--r-sm);
  background: var(--status-ok-soft);
  color: var(--status-ok-text);
  font-size: 11px;
}
.mentor-links {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 9px;
}
.mentor-link {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--muted);
  padding: 6px 8px;
  font-size: 11px;
  text-align: left;
  cursor: pointer;
  transition: color 0.14s ease, border-color 0.14s ease, background 0.14s ease;
}
.mentor-link:hover {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.mentor-drawer summary {
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--muted);
  padding: 5px 8px;
  border: 1px dashed var(--line);
  border-radius: var(--r-sm);
}
.mentor-drawer summary:hover {
  color: var(--accent-2);
  border-color: var(--accent-line);
}
.mentor-input {
  width: 100%;
  resize: vertical;
  min-height: 92px;
  padding: 8px 9px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-2);
}
.shelf-head {
  cursor: pointer;
  user-select: none;
}
.shelf-head .icon-btn {
  width: 24px;
  height: 24px;
}
.drafts-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid color-mix(in srgb, var(--status-err) 32%, transparent);
  border-radius: var(--r-sm);
  background: var(--status-err-soft);
  color: var(--status-err-text);
  font-size: 11px;
}
.draft-item {
  display: block;
  width: 100%;
  text-align: left;
  border: none;
  border-bottom: 1px solid var(--line-subtle);
  background: transparent;
  color: var(--text-2);
  padding: 7px 0;
  cursor: pointer;
}
.draft-item:hover {
  color: var(--accent-2);
}
.draft-item:last-child {
  border-bottom: none;
}
.draft-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 550;
}
.draft-excerpt {
  margin-top: 3px;
  font-size: 11px;
  color: var(--muted);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.capability-body {
  font-size: 11px;
  color: var(--muted);
  line-height: 1.85;
}
</style>
