<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { X } from 'lucide-vue-next'
import AgentSessionSidebar from '../components/agent/AgentSessionSidebar.vue'
import AgentChatPanel from '../components/agent/AgentChatPanel.vue'
import AgentSideInspector from '../components/agent/AgentSideInspector.vue'
import AgentSessionDialogs from '../components/agent/AgentSessionDialogs.vue'
import SplitHandle from '@/components/ui/SplitHandle.vue'
import PaneRestoreRail from '@/components/ui/PaneRestoreRail.vue'
import { useSplitPane } from '@/composables/useSplitPane'
import { modeMeta, isAgentMode } from '../components/agent/modes'
import {
  del,
  get,
  patch,
  post,
  put,
  streamGet,
  streamPost,
  type AgentComposerAttachment,
  type AgentStreamEvent,
  type ParsedAgentAttachment
} from '../api'
import { confirmDialog, pushOverlay, removeOverlay, saveUi, state, toast } from '../store'
import { isProviderReady, openExternalUrl } from '../utils/desktop'
import type { AgentMode, AgentSessionRecord, SubagentRun } from '../types/cognitive'

defineOptions({ name: 'AgentView' })

type SessionScope = 'human' | 'heartbeat' | 'backfill'

interface SessionCounts {
  human: number
  heartbeat: number
  backfill: number
  total: number
}

const INSPECTOR_OVERLAY_ID = 'agent-inspector-drawer'

const router = useRouter()
const route = useRoute()

const sessions = ref<AgentSessionRecord[]>([])
const sessionScope = ref<SessionScope>('human')
const sessionCounts = ref<SessionCounts>({ human: 0, heartbeat: 0, backfill: 0, total: 0 })
const currentId = ref('')
const session = ref<any>(null)
const messages = ref<any[]>([])
const todos = ref<any[]>([])
const input = ref('')
const drafts = ref<Record<string, string>>({})
const sendMode = ref<'enter' | 'mod-enter'>(
  ((state.settings?.ui as Record<string, unknown> | undefined)?.sendMode as 'enter' | 'mod-enter') || 'enter'
)
const streaming = ref(false)
const loading = ref(false)
const streamText = ref('')
const streamReasoning = ref('')
const attachments = ref<AgentComposerAttachment[]>([])
const uploadingAttachments = ref(false)
const toolEvents = ref<any[]>([])
const usage = ref<{ input: number; output: number } | null>(null)
const contextInfo = ref<any>(null)
const subagents = ref<SubagentRun[]>([])
const abortCtrl = ref<AbortController | null>(null)
const attachmentDrafts = ref<Record<string, AgentComposerAttachment[]>>({})
let attachRetryTimer: number | null = null
let userStopped = false
const mentorText = ref('')
const mentorSaving = ref(false)
const mentorLoaded = ref(false)
const mentorOpen = ref(false)
const newOpen = ref(false)
const newTitle = ref('')
const newMode = ref<AgentMode>('autonomous')
const renameOpen = ref(false)
const renameText = ref('')
const renameTarget = ref('')
const chatPanelRef = ref<InstanceType<typeof AgentChatPanel> | null>(null)
const inspectorRef = ref<InstanceType<typeof AgentSideInspector> | null>(null)

const isCompactViewport = ref(false)
const inspectorOpen = ref(false)
const sessionsPane = useSplitPane({
  storageKey: 'agent.sessions',
  defaultSize: 256,
  min: 200,
  max: 380,
  side: 'left'
})
const inspectorPane = useSplitPane({
  storageKey: 'agent.inspector',
  defaultSize: 304,
  min: 240,
  max: 430,
  side: 'right'
})
let compactMq: MediaQueryList | null = null

function onCompactMqChange(e: MediaQueryListEvent): void {
  isCompactViewport.value = e.matches
  if (!e.matches && inspectorOpen.value) {
    inspectorOpen.value = false
  }
}

const headerInspectorOpen = computed(() =>
  isCompactViewport.value ? inspectorOpen.value : !inspectorPane.collapsed.value
)

function toggleInspector(): void {
  if (isCompactViewport.value) {
    inspectorOpen.value = !inspectorOpen.value
  } else {
    inspectorPane.toggle()
  }
}

watch(inspectorOpen, (open) => {
  if (open && isCompactViewport.value) {
    pushOverlay(
      INSPECTOR_OVERLAY_ID,
      () => {
        inspectorOpen.value = false
      },
      80
    )
  } else {
    removeOverlay(INSPECTOR_OVERLAY_ID)
  }
})

const provider = computed(() => state.settings?.providers?.find((p: any) => p.id === state.settings?.activeProviderId))
const providerReady = computed(() => isProviderReady(provider.value))
const sessionMode = computed<AgentMode>(() => (isAgentMode(session.value?.mode) ? session.value.mode : 'autonomous'))
const currentMeta = computed(() => modeMeta(sessionMode.value))

// Incremental CJK-aware token estimation: avoids O(N) regex over full history on every streamed delta.
const CJK_CHAR_RE = /[\u3400-\u9fff]/g

function countCjk(text: string): number {
  if (!text) return 0
  let count = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0x3400 && code <= 0x9fff) count++
  }
  return count
}

function estimateTokens(text: string): number {
  if (!text) return 0
  const cjk = (text.match(CJK_CHAR_RE) || []).length
  return Math.ceil(cjk * 0.9 + (text.length - cjk) / 3.6)
}

function messageTokenCost(m: any): number {
  const content = typeof m?.content === 'string' ? m.content : ''
  const reasoning = typeof m?.reasoning === 'string' ? m.reasoning : ''
  const toolCalls =
    typeof m?.tool_calls === 'string' ? m.tool_calls : m?.tool_calls ? JSON.stringify(m.tool_calls) : ''
  return estimateTokens(content) + estimateTokens(reasoning) + estimateTokens(toolCalls)
}

const msgTokenCache = new WeakMap<object, { sig: string; tokens: number }>()

const historicalTokens = computed(() => {
  let total = 0
  for (const m of messages.value) {
    if (!m || typeof m !== 'object') continue
    const sig = `${typeof m.content === 'string' ? m.content.length : 0}:${typeof m.reasoning === 'string' ? m.reasoning.length : 0}:${typeof m.tool_calls === 'string' ? m.tool_calls.length : m.tool_calls ? 1 : 0}`
    const cached = msgTokenCache.get(m)
    if (cached && cached.sig === sig) {
      total += cached.tokens
    } else {
      const tokens = messageTokenCost(m)
      msgTokenCache.set(m, { sig, tokens })
      total += tokens
    }
  }
  return total
})

const liveTextLen = ref(0)
const liveTextCjk = ref(0)
const liveReasoningLen = ref(0)
const liveReasoningCjk = ref(0)

function setLiveText(next: string): void {
  streamText.value = next
  liveTextLen.value = next.length
  liveTextCjk.value = countCjk(next)
}

function appendLiveText(delta: string): void {
  if (!delta) return
  streamText.value += delta
  liveTextLen.value += delta.length
  liveTextCjk.value += countCjk(delta)
}

function trimLiveText(chars: number): void {
  if (chars <= 0 || !streamText.value) return
  const cut = Math.min(chars, streamText.value.length)
  const removed = streamText.value.slice(streamText.value.length - cut)
  streamText.value = streamText.value.slice(0, streamText.value.length - cut)
  liveTextLen.value = Math.max(0, liveTextLen.value - cut)
  liveTextCjk.value = Math.max(0, liveTextCjk.value - countCjk(removed))
}

function setLiveReasoning(next: string): void {
  streamReasoning.value = next
  liveReasoningLen.value = next.length
  liveReasoningCjk.value = countCjk(next)
}

function appendLiveReasoning(delta: string): void {
  if (!delta) return
  streamReasoning.value += delta
  liveReasoningLen.value += delta.length
  liveReasoningCjk.value += countCjk(delta)
}

function trimLiveReasoning(chars: number): void {
  if (chars <= 0 || !streamReasoning.value) return
  const cut = Math.min(chars, streamReasoning.value.length)
  const removed = streamReasoning.value.slice(streamReasoning.value.length - cut)
  streamReasoning.value = streamReasoning.value.slice(0, streamReasoning.value.length - cut)
  liveReasoningLen.value = Math.max(0, liveReasoningLen.value - cut)
  liveReasoningCjk.value = Math.max(0, liveReasoningCjk.value - countCjk(removed))
}

const liveToolTokens = computed(() => {
  let chars = 0
  for (const t of toolEvents.value) {
    if (typeof t?.args === 'string') chars += t.args.length
    else if (t?.args != null) chars += JSON.stringify(t.args).length
    if (typeof t?.result === 'string') chars += t.result.length
  }
  return Math.ceil(chars / 3.6)
})

const contextTokens = computed(() => {
  const liveTextTok = Math.ceil(liveTextCjk.value * 0.9 + (liveTextLen.value - liveTextCjk.value) / 3.6)
  const liveReasonTok = Math.ceil(liveReasoningCjk.value * 0.9 + (liveReasoningLen.value - liveReasoningCjk.value) / 3.6)
  return historicalTokens.value + liveTextTok + liveReasonTok + liveToolTokens.value
})

const contextPct = computed(() => {
  const win = Math.min(
    Number(provider.value?.contextWindow || 128000),
    Number(state.settings?.agent?.maxContextTokens || 300000)
  )
  return win > 0 ? Math.min(100, (contextTokens.value / win) * 100) : 0
})

function clearAttachRetry(): void {
  if (attachRetryTimer !== null) {
    window.clearTimeout(attachRetryTimer)
    attachRetryTimer = null
  }
}

function scrollBottom(): void {
  void chatPanelRef.value?.scrollToBottom()
}

function syncRunningCount(): void {
  const active = sessions.value.filter((s) => s.running || (streaming.value && s.id === currentId.value)).length
  state.agentRunningCount = active
}

function hydrateLiveSnapshot(snap: any): void {
  if (!snap) return
  setLiveText(String(snap.streamText || ''))
  setLiveReasoning(String(snap.reasoningText || ''))
  toolEvents.value = Array.isArray(snap.toolEvents) ? snap.toolEvents : []
  subagents.value = Array.isArray(snap.subagents) ? snap.subagents : []
  if (Array.isArray(snap.todos)) todos.value = snap.todos
  if (snap.contextInfo) contextInfo.value = snap.contextInfo
  if (snap.usage) usage.value = snap.usage
}

function handleAgentEvent(e: AgentStreamEvent): void {
  if (e.type === 'status' && typeof e.meta?.reasoningText === 'string') {
    setLiveReasoning(e.meta.reasoningText)
  }
  if (e.type === 'done' || e.type === 'error') setLiveReasoning('')
  if (e.type === 'snapshot') {
    const snap = e.meta?.liveState
    if (snap) hydrateLiveSnapshot(snap)
    scrollBottom()
  } else if (e.type === 'assistant_start') {
    setLiveText('')
    setLiveReasoning('')
  } else if (e.type === 'delta') {
    appendLiveText(e.text || '')
    scrollBottom()
  } else if (e.type === 'stream_trim') {
    trimLiveText(Math.max(0, Number(e.meta?.chars || 0)))
  } else if (e.type === 'reasoning') {
    appendLiveReasoning(e.delta || '')
    scrollBottom()
  } else if (e.type === 'reasoning_trim') {
    trimLiveReasoning(Math.max(0, Number(e.chars ?? e.meta?.chars ?? 0)))
  } else if (e.type === 'tool_start') {
    toolEvents.value.push({ id: Date.now() + Math.random(), name: e.tool, args: e.args, status: 'running' })
    scrollBottom()
  } else if (e.type === 'tool_result') {
    const t = [...toolEvents.value].reverse().find((x) => x.name === e.tool && x.status === 'running')
    if (t) {
      t.status = e.status || 'ok'
      t.result = e.result
    }
    scrollBottom()
  } else if (e.type === 'todo') {
    todos.value = (e.meta?.todos as any[]) || []
  } else if (e.type === 'status' && e.status === 'context') {
    contextInfo.value = e.meta || null
  } else if (e.type === 'status' && e.status === 'subagent_start') {
    subagents.value.push({
      id: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: String(e.meta?.role || 'research'),
      task: String(e.meta?.task || ''),
      status: 'running'
    })
  } else if (e.type === 'status' && e.status === 'subagent_done') {
    const role = String(e.meta?.role || '')
    const ok = e.meta?.ok !== false
    const durationMs = Number(e.meta?.durationMs || 0)
    const item = [...subagents.value].reverse().find((s) => s.role === role && s.status === 'running')
    if (item) {
      item.status = ok ? 'done' : 'error'
      item.durationMs = durationMs
      if (!ok) item.error = String(e.meta?.error || '子代理中断')
    } else {
      subagents.value.push({
        id: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        role,
        task: '',
        status: ok ? 'done' : 'error',
        durationMs,
        error: ok ? undefined : String(e.meta?.error || '子代理中断')
      })
    }
  } else if (e.type === 'status' && e.status === 'retry') {
    const attempt = Number(e.meta?.attempt || 1)
    toast(`模型连接波动，正在自动重连（第 ${attempt} 次）…`, 'warn', 3500)
  } else if (e.type === 'usage') {
    usage.value = e.usage || null
  } else if (e.type === 'error') {
    toast(e.error || '生成失败', 'error', 7000)
  }
}

async function attachLiveEvents(sessionId: string, retryCount = 0): Promise<void> {
  clearAttachRetry()
  if (abortCtrl.value) {
    abortCtrl.value.abort()
    abortCtrl.value = null
  }
  const ctrl = new AbortController()
  abortCtrl.value = ctrl
  streaming.value = true
  syncRunningCount()
  let sawTerminal = false
  try {
    await streamGet(
      `/agent/sessions/${sessionId}/events`,
      (e) => {
        if (e.type === 'done' || e.type === 'error') sawTerminal = true
        handleAgentEvent(e)
      },
      ctrl.signal
    )
  } catch (e) {
    if ((e as Error).name !== 'AbortError') toast((e as Error).message, 'error', 5000)
  } finally {
    if (abortCtrl.value === ctrl) abortCtrl.value = null
    if (currentId.value === sessionId) {
      if (!sawTerminal && !ctrl.signal.aborted && !userStopped && retryCount < 3) {
        clearAttachRetry()
        attachRetryTimer = window.setTimeout(() => {
          attachRetryTimer = null
          if (currentId.value === sessionId && !userStopped) void openSession(sessionId, false, retryCount + 1)
        }, 1200)
        return
      }
      streaming.value = false
      setLiveText('')
      setLiveReasoning('')
      toolEvents.value = []
      await refreshSessionList()
      await openSession(sessionId, true)
      if (sessionMode.value === 'aide') void inspectorRef.value?.refreshDrafts?.()
    }
    syncRunningCount()
  }
}

function scopeOfSession(s: AgentSessionRecord): SessionScope {
  const mode = String(s.mode || '')
  if (mode === 'heartbeat') return 'heartbeat'
  if (mode === 'backfill' || String(s.title || '').startsWith('历史补录 ·')) return 'backfill'
  return 'human'
}

async function fetchScopeSessions(scope: SessionScope): Promise<AgentSessionRecord[]> {
  return get<AgentSessionRecord[]>(`/agent/sessions?scope=${scope}`)
}

async function fetchSessionCounts(): Promise<SessionCounts> {
  const c = await get<Partial<SessionCounts>>('/agent/sessions/counts')
  return {
    human: Number(c?.human || 0),
    heartbeat: Number(c?.heartbeat || 0),
    backfill: Number(c?.backfill || 0),
    total: Number(c?.total || 0)
  }
}

function resetCurrentSession(): void {
  clearAttachRetry()
  if (abortCtrl.value) {
    abortCtrl.value.abort()
    abortCtrl.value = null
  }
  streaming.value = false
  setLiveText('')
  setLiveReasoning('')
  toolEvents.value = []
  subagents.value = []
  todos.value = []
  messages.value = []
  session.value = null
  currentId.value = ''
  attachments.value = []
  contextInfo.value = null
  usage.value = null
  loading.value = false
}

async function refreshSessionList(): Promise<void> {
  const scope = sessionScope.value
  try {
    const [list, counts] = await Promise.all([fetchScopeSessions(scope), fetchSessionCounts()])
    if (scope !== sessionScope.value) return
    sessions.value = list
    sessionCounts.value = counts
    syncRunningCount()
  } catch {
    /* keep list */
  }
}

async function loadSessions(): Promise<void> {
  const scope = sessionScope.value
  try {
    const [list, counts] = await Promise.all([fetchScopeSessions(scope), fetchSessionCounts()])
    if (scope !== sessionScope.value) return
    sessions.value = list
    sessionCounts.value = counts
    if (scope === 'human' && !sessions.value.length) {
      const s = await post<AgentSessionRecord>('/agent/sessions', { title: '新会话', mode: 'autonomous' })
      sessions.value = [s]
      sessionCounts.value = {
        ...sessionCounts.value,
        human: sessionCounts.value.human + 1,
        total: sessionCounts.value.total + 1
      }
    }
    syncRunningCount()
    if (!sessions.value.length) {
      resetCurrentSession()
      syncRunningCount()
      return
    }
    if (!currentId.value || !sessions.value.some((s) => s.id === currentId.value)) {
      currentId.value = sessions.value[0].id
    }
    await openSession(currentId.value)
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

async function changeScope(next: SessionScope): Promise<void> {
  if (next === sessionScope.value) return
  if (next === 'backfill' && sessionCounts.value.backfill <= 0) return
  const previous = sessionScope.value
  sessionScope.value = next
  try {
    const [list, counts] = await Promise.all([fetchScopeSessions(next), fetchSessionCounts()])
    if (next !== sessionScope.value) return
    let nextList = list
    let nextCounts = counts
    if (next === 'human' && !nextList.length) {
      const s = await post<AgentSessionRecord>('/agent/sessions', { title: '新会话', mode: 'autonomous' })
      nextList = [s]
      nextCounts = { ...nextCounts, human: nextCounts.human + 1, total: nextCounts.total + 1 }
    }
    sessions.value = nextList
    sessionCounts.value = nextCounts
    syncRunningCount()
    if (nextList.some((s) => s.id === currentId.value)) return
    if (nextList.length) {
      await openSession(nextList[0].id)
    } else {
      resetCurrentSession()
      syncRunningCount()
    }
  } catch (e) {
    if (sessionScope.value === next) sessionScope.value = previous
    toast((e as Error).message, 'error')
  }
}

async function openSession(id: string, skipReattach = false, eventRetryCount = 0): Promise<void> {
  // Detach only the local SSE view reader when switching sessions; background server run keeps going.
  if (currentId.value && currentId.value !== id) {
    clearAttachRetry()
    if (abortCtrl.value) {
      abortCtrl.value.abort()
      abortCtrl.value = null
    }
    streaming.value = false
    setLiveText('')
    setLiveReasoning('')
    toolEvents.value = []
    subagents.value = []
    drafts.value[currentId.value] = input.value
    attachmentDrafts.value[currentId.value] = attachments.value.slice()
  } else if (currentId.value === id) {
    drafts.value[id] = input.value
    attachmentDrafts.value[id] = attachments.value.slice()
  }
  currentId.value = id
  input.value = drafts.value[id] || ''
  attachments.value = (attachmentDrafts.value[id] || []).slice()
  loading.value = true
  try {
    const r = await get<any>(`/agent/sessions/${id}/messages`)
    if (currentId.value !== id) return
    session.value = r.session
    messages.value = r.messages
    todos.value = r.todos
    if (r.running) {
      hydrateLiveSnapshot(r.liveState)
      streaming.value = true
      syncRunningCount()
      await nextTick()
      if (!input.value) chatPanelRef.value?.resetComposerHeight()
      scrollBottom()
      if (!skipReattach) void attachLiveEvents(id, eventRetryCount)
    } else {
      streaming.value = false
      setLiveText('')
      setLiveReasoning('')
      toolEvents.value = []
      syncRunningCount()
      await nextTick()
      if (!input.value) chatPanelRef.value?.resetComposerHeight()
      scrollBottom()
    }
  } catch (e) {
    if (currentId.value === id) toast((e as Error).message, 'error')
  } finally {
    if (currentId.value === id) loading.value = false
  }
}

function openNewSession(): void {
  newTitle.value = ''
  newMode.value = sessionMode.value
  newOpen.value = true
}

async function createSession(): Promise<void> {
  try {
    const s = await post<AgentSessionRecord>('/agent/sessions', {
      title: newTitle.value.trim() || `${modeMeta(newMode.value).label} · 新会话`,
      mode: newMode.value
    })
    clearAttachRetry()
    if (abortCtrl.value) {
      abortCtrl.value.abort()
      abortCtrl.value = null
    }
    if (currentId.value) {
      drafts.value[currentId.value] = input.value
      attachmentDrafts.value[currentId.value] = attachments.value.slice()
    }
    streaming.value = false
    setLiveText('')
    setLiveReasoning('')
    attachments.value = []
    toolEvents.value = []
    if (sessionScope.value !== 'human') {
      sessionScope.value = 'human'
      let loaded = false
      try {
        const [list, counts] = await Promise.all([fetchScopeSessions('human'), fetchSessionCounts()])
        sessions.value = list
        sessionCounts.value = counts
        loaded = true
      } catch {
        loaded = false
      }
      if (!loaded) {
        sessions.value = [s]
        sessionCounts.value = {
          ...sessionCounts.value,
          human: sessionCounts.value.human + 1,
          total: sessionCounts.value.total + 1
        }
      } else if (!sessions.value.some((x) => x.id === s.id)) {
        sessions.value = [s, ...sessions.value]
      }
    } else {
      sessions.value = [s, ...sessions.value]
      sessionCounts.value = {
        ...sessionCounts.value,
        human: sessionCounts.value.human + 1,
        total: sessionCounts.value.total + 1
      }
    }
    if (currentId.value) {
      drafts.value[currentId.value] = input.value
    }
    currentId.value = s.id
    session.value = s
    messages.value = []
    todos.value = []
    subagents.value = []
    userStopped = false
    input.value = ''
    attachments.value = []
    newOpen.value = false
    syncRunningCount()
    await nextTick()
    chatPanelRef.value?.resetComposerHeight()
    chatPanelRef.value?.focusComposer()
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

function openRename(s: AgentSessionRecord): void {
  renameTarget.value = s.id
  renameText.value = s.title
  renameOpen.value = true
}

async function doRename(): Promise<void> {
  const nextTitle = renameText.value.trim()
  if (!nextTitle) return
  try {
    const r = await patch<AgentSessionRecord>(`/agent/sessions/${renameTarget.value}`, { title: nextTitle })
    const savedTitle = r?.title || nextTitle
    sessions.value = sessions.value.map((s) => (s.id === renameTarget.value ? { ...s, title: savedTitle } : s))
    if (session.value?.id === renameTarget.value) session.value = { ...session.value, title: savedTitle }
    renameOpen.value = false
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

async function removeSession(s: AgentSessionRecord): Promise<void> {
  const isRunning = !!s.running || (streaming.value && currentId.value === s.id)
  const yes = await confirmDialog({
    title: isRunning ? '停止并删除会话？' : '删除会话？',
    message: isRunning
      ? `“${s.title}”正在生成回复，删除前会先停止当前任务。记忆库中的内容不受影响。`
      : `“${s.title}”会从列表移除。记忆库中的内容不受影响。`,
    confirmText: isRunning ? '停止并删除' : '删除',
    danger: true
  })
  if (!yes) return
  try {
    if (isRunning) {
      if (currentId.value === s.id) {
        userStopped = true
        clearAttachRetry()
        abortCtrl.value?.abort()
        abortCtrl.value = null
      }
      try {
        await post(`/agent/sessions/${s.id}/stop`)
      } catch {
        /* already stopped */
      }
      if (currentId.value === s.id) {
        streaming.value = false
        setLiveText('')
        setLiveReasoning('')
      }
    }
    await del(`/agent/sessions/${s.id}`)
    sessions.value = sessions.value.filter((x) => x.id !== s.id)
    const scope = sessionScope.value
    sessionCounts.value = {
      human: scope === 'human' ? Math.max(0, sessionCounts.value.human - 1) : sessionCounts.value.human,
      heartbeat: scope === 'heartbeat' ? Math.max(0, sessionCounts.value.heartbeat - 1) : sessionCounts.value.heartbeat,
      backfill: scope === 'backfill' ? Math.max(0, sessionCounts.value.backfill - 1) : sessionCounts.value.backfill,
      total: Math.max(0, sessionCounts.value.total - 1)
    }
    delete drafts.value[s.id]
    if (currentId.value === s.id) {
      currentId.value = ''
      await loadSessions()
    } else {
      await refreshSessionList()
    }
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

async function setMode(mode: AgentMode): Promise<void> {
  if (mode === sessionMode.value) return
  if (streaming.value) {
    toast('生成中，请先停止再切换模式', 'warn')
    return
  }
  if (!currentId.value) return
  const previous = sessionMode.value
  session.value = { ...(session.value || {}), mode }
  try {
    const r = await patch<AgentSessionRecord>(`/agent/sessions/${currentId.value}`, { mode })
    if (r?.mode) session.value = { ...session.value, mode: r.mode }
    sessions.value = sessions.value.map((s) => (s.id === currentId.value ? { ...s, mode } : s))
    toast(`已切换为「${modeMeta(mode).label}」：后续回合按新模式注入记忆与权限`, 'success', 4200)
  } catch (e) {
    session.value = { ...(session.value || {}), mode: previous }
    toast((e as Error).message, 'error')
  }
}

function routeIntentKey(): string {
  return [route.query.mode, route.query.stock, route.query.prompt, route.query.session]
    .map((v) => String(v || ''))
    .join('|')
}

let appliedIntent = ''
let applyingIntentKey = ''
let intentReady = false

async function ensureSessionInScope(sid: string): Promise<boolean> {
  let target = sessions.value.find((s) => s.id === sid)
  if (!target) {
    try {
      const all = await get<AgentSessionRecord[]>('/agent/sessions?scope=all')
      target = all.find((s) => s.id === sid)
    } catch {
      target = undefined
    }
  }
  if (!target) return false
  const targetScope = scopeOfSession(target)
  if (targetScope !== sessionScope.value) {
    sessionScope.value = targetScope
    let loaded = false
    try {
      const [list, counts] = await Promise.all([fetchScopeSessions(targetScope), fetchSessionCounts()])
      sessions.value = list
      sessionCounts.value = counts
      loaded = true
    } catch {
      loaded = false
    }
    if (!loaded) {
      sessions.value = [target]
      sessionCounts.value = {
        ...sessionCounts.value,
        [targetScope]: sessionCounts.value[targetScope] + 1,
        total: sessionCounts.value.total + 1
      }
    } else if (!sessions.value.some((s) => s.id === target.id)) {
      sessions.value = [target, ...sessions.value]
    }
  } else if (!sessions.value.some((s) => s.id === sid)) {
    sessions.value = [target, ...sessions.value]
  }
  syncRunningCount()
  return sessions.value.some((s) => s.id === sid)
}

async function applyRouteIntent(): Promise<void> {
  if (!intentReady || route.path !== '/agent') return
  const key = routeIntentKey()
  const sid = String(route.query.session || '')
  if (!key.replace(/\|/g, '')) return
  if (applyingIntentKey === key) return
  if (key === appliedIntent && (!sid || currentId.value === sid)) return
  applyingIntentKey = key
  appliedIntent = key
  try {
    await runRouteIntent(sid)
  } finally {
    if (applyingIntentKey === key) applyingIntentKey = ''
  }
}

async function runRouteIntent(sid: string): Promise<void> {
  if (sid) {
    const found = await ensureSessionInScope(sid)
    if (found) {
      if (currentId.value !== sid) await openSession(sid)
    } else {
      toast('未找到对应会话，可能已被删除或归档', 'warn', 4200)
    }
  }
  const modeRaw = String(route.query.mode || '')
  const stock = String(route.query.stock || '')
  const prompt = String(route.query.prompt || '')
  if (isAgentMode(modeRaw) && modeRaw !== sessionMode.value) {
    if (!messages.value.length) {
      // Reuse an empty session so deep links do not leave orphan sessions behind.
      await setMode(modeRaw)
    } else {
      try {
        const s = await post<AgentSessionRecord>('/agent/sessions', {
          title: `${modeMeta(modeRaw).label}${stock ? ' · ' + stock.toUpperCase() : ' · 新会话'}`,
          mode: modeRaw
        })
        if (currentId.value) drafts.value[currentId.value] = input.value
        if (sessionScope.value !== 'human') {
          sessionScope.value = 'human'
          let loaded = false
          try {
            const [list, counts] = await Promise.all([fetchScopeSessions('human'), fetchSessionCounts()])
            sessions.value = list
            sessionCounts.value = counts
            loaded = true
          } catch {
            loaded = false
          }
          if (!loaded) {
            sessions.value = [s]
            sessionCounts.value = {
              ...sessionCounts.value,
              human: sessionCounts.value.human + 1,
              total: sessionCounts.value.total + 1
            }
          } else if (!sessions.value.some((x) => x.id === s.id)) {
            sessions.value = [s, ...sessions.value]
          }
        } else {
          sessions.value = [s, ...sessions.value]
          sessionCounts.value = {
            ...sessionCounts.value,
            human: sessionCounts.value.human + 1,
            total: sessionCounts.value.total + 1
          }
        }
        currentId.value = s.id
        session.value = s
        messages.value = []
        setLiveText('')
        setLiveReasoning('')
        attachments.value = []
        todos.value = []
        subagents.value = []
        contextInfo.value = null
        usage.value = null
        input.value = drafts.value[s.id] || ''
        await nextTick()
        if (!input.value) chatPanelRef.value?.resetComposerHeight()
      } catch (e) {
        toast((e as Error).message, 'error')
        return
      }
    }
  }
  if (prompt) {
    input.value = prompt
    await nextTick()
    chatPanelRef.value?.focusComposer()
    toast('已把任务填入输入框，确认或补充后发送', 'info', 3200)
  }
}

watch(
  () => routeIntentKey(),
  () => {
    if (route.path !== '/agent') return
    void applyRouteIntent()
  }
)

const ATTACHMENT_ALLOWED = /\.(csv|tsv|txt|md|markdown|json|pdf|log|html?)$/i
const MAX_ATTACHMENTS = 5

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error || new Error(`读取 ${file.name} 失败`))
    reader.readAsDataURL(file)
  })
}

function attachmentMarkers(items: AgentComposerAttachment[]): string {
  return items
    .map((a) => {
      const meta = [a.kind, `${a.chars.toLocaleString('zh-CN')} 字`, a.pages ? `${a.pages} 页` : '', a.encoding || '']
        .filter(Boolean)
        .join(' · ')
      return `[附件：${a.name}（${meta}）]\n\`\`\`\n${a.text}\n\`\`\``
    })
    .join('\n\n')
}

async function handleAttachFiles(files: File[]): Promise<void> {
  if (!files.length || uploadingAttachments.value) return
  const targetSessionId = currentId.value
  let picked = files.filter((f) => ATTACHMENT_ALLOWED.test(f.name))
  if (picked.length !== files.length) {
    toast('已忽略不支持的文件类型（支持 CSV / TSV / TXT / MD / JSON / PDF / LOG / HTML）', 'warn', 4500)
  }
  if (!picked.length) return
  const remaining = MAX_ATTACHMENTS - attachments.value.length
  if (remaining <= 0) {
    toast(`最多同时附加 ${MAX_ATTACHMENTS} 个文件，请先移除部分附件后再添加`, 'warn', 4500)
    return
  }
  if (attachments.value.length + picked.length > MAX_ATTACHMENTS) {
    toast(`当前还可添加 ${remaining} 个附件（上限 ${MAX_ATTACHMENTS} 个），已保留前 ${remaining} 个`, 'warn', 4500)
    picked = picked.slice(0, remaining)
  }
  uploadingAttachments.value = true
  try {
    const payload = await Promise.all(
      picked.map(async (file) => ({
        name: file.name,
        mimeType: file.type || undefined,
        size: file.size,
        contentBase64: await readFileAsBase64(file)
      }))
    )
    const result = await post<{ attachments: ParsedAgentAttachment[] }>('/agent/attachments/parse', {
      files: payload
    })
    const parsed = Array.isArray(result?.attachments) ? result.attachments : []
    if (!parsed.length) {
      toast('附件未解析出可用文本', 'warn', 4500)
      return
    }
    const now = Date.now()
    const next: AgentComposerAttachment[] = parsed.map((a, i) => ({
      id: `att-${now}-${i}-${Math.random().toString(36).slice(2, 7)}`,
      name: a.name,
      kind: a.kind || 'text',
      bytes: Number(a.bytes || 0),
      chars: Number(a.chars || String(a.text || '').length),
      text: String(a.text || ''),
      truncated: Boolean(a.truncated),
      encoding: a.encoding || undefined,
      pages: a.pages
    }))
    // Lock parsed attachments strictly to the session that initiated upload.
    if (targetSessionId) {
      const stillExists =
        currentId.value === targetSessionId || sessions.value.some((s) => s.id === targetSessionId)
      if (!stillExists) return
      const existing = attachmentDrafts.value[targetSessionId] || (currentId.value === targetSessionId ? attachments.value : [])
      const merged = [...existing, ...next].slice(0, MAX_ATTACHMENTS)
      attachmentDrafts.value[targetSessionId] = merged
      if (currentId.value === targetSessionId) {
        attachments.value = merged
        toast(`已解析 ${next.length} 个附件`, 'success', 2600)
      } else {
        toast(`已解析 ${next.length} 个附件并归入原会话`, 'info', 2600)
      }
    } else {
      attachments.value = [...attachments.value, ...next].slice(0, MAX_ATTACHMENTS)
      toast(`已解析 ${next.length} 个附件`, 'success', 2600)
    }
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    uploadingAttachments.value = false
  }
}

function removeAttachment(id: string): void {
  attachments.value = attachments.value.filter((a) => a.id !== id)
  if (currentId.value) attachmentDrafts.value[currentId.value] = attachments.value.slice()
}

async function send(text?: string): Promise<void> {
  const targetId = currentId.value
  const content = (text ?? input.value).trim()
  const pending = attachments.value.slice()
  if (!targetId || streaming.value || (!content && !pending.length)) return
  if (!providerReady.value) {
    toast('请先在「设置 → 模型」配置可用的模型服务', 'warn', 5000)
    return
  }
  clearAttachRetry()
  userStopped = false
  input.value = ''
  delete drafts.value[targetId]
  delete attachmentDrafts.value[targetId]
  attachments.value = []
  chatPanelRef.value?.resetComposerHeight()
  const localContent = [content, attachmentMarkers(pending)].filter(Boolean).join('\n\n')
  messages.value.push({
    id: `local-${Date.now()}`,
    role: 'user',
    content: localContent,
    created_at: new Date().toISOString()
  })
  streaming.value = true
  setLiveText('')
  setLiveReasoning('')
  toolEvents.value = []
  subagents.value = []
  usage.value = null
  sessions.value = sessions.value.map((s) => (s.id === targetId ? { ...s, running: true } : s))
  syncRunningCount()
  scrollBottom()
  const ctrl = new AbortController()
  abortCtrl.value = ctrl
  const body: {
    content: string
    mode: AgentMode
    attachments?: { name: string; kind: string; text: string; chars: number; bytes: number }[]
  } = { content, mode: sessionMode.value }
  if (pending.length) {
    body.attachments = pending.map((a) => ({
      name: a.name,
      kind: a.kind,
      text: a.text,
      chars: a.chars,
      bytes: a.bytes
    }))
  }
  try {
    await streamPost(
      `/agent/sessions/${targetId}/stream`,
      body,
      (e) => {
        if (currentId.value === targetId) handleAgentEvent(e)
      },
      ctrl.signal
    )
  } catch (e) {
    if ((e as Error).name !== 'AbortError' && currentId.value === targetId) {
      toast((e as Error).message, 'error', 7000)
    }
  } finally {
    if (abortCtrl.value === ctrl) abortCtrl.value = null
    if (currentId.value === targetId) {
      streaming.value = false
      setLiveText('')
      setLiveReasoning('')
      toolEvents.value = []
      await refreshSessionList()
      await openSession(targetId, userStopped)
      if (sessionMode.value === 'aide') void inspectorRef.value?.refreshDrafts?.()
    } else {
      await refreshSessionList()
    }
    syncRunningCount()
  }
}

async function stop(): Promise<void> {
  userStopped = true
  clearAttachRetry()
  const targetId = currentId.value
  abortCtrl.value?.abort()
  abortCtrl.value = null
  if (targetId) {
    try {
      await post(`/agent/sessions/${targetId}/stop`)
    } catch {
      /* ignore */
    }
  }
  streaming.value = false
  setLiveReasoning('')
  syncRunningCount()
  toast('已停止生成', 'info')
}

async function compact(): Promise<void> {
  if (!currentId.value) return
  try {
    await post<any>(`/agent/sessions/${currentId.value}/compact`)
    toast('已压缩上下文', 'success')
    await openSession(currentId.value)
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

async function loadMentor(): Promise<void> {
  if (mentorLoaded.value) return
  try {
    const r = await get<any>('/mentor-guidance')
    mentorText.value = r.content || ''
    mentorLoaded.value = true
  } catch {
    /* ignore */
  }
}

async function saveMentor(closeAfter = false): Promise<void> {
  mentorSaving.value = true
  try {
    await put('/mentor-guidance', { content: mentorText.value })
    mentorLoaded.value = true
    toast('长期指引已写入记忆库，Kairoden下次对话/自主节律会读取', 'success', 5000)
    if (closeAfter) mentorOpen.value = false
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    mentorSaving.value = false
  }
}

function saveSendMode(mode: 'enter' | 'mod-enter'): void {
  sendMode.value = mode
  void saveUi({ sendMode: mode })
}

function openExternal(url: string): void {
  openExternalUrl(url)
}

function openBrain(target: string): void {
  if (target === '__kairoden_evolution__') {
    router.push('/brain?tab=evolution')
    return
  }
  router.push('/brain?path=' + encodeURIComponent(target))
}

let skipInitialActivate = true

onMounted(async () => {
  compactMq = window.matchMedia('(max-width: 1360px)')
  isCompactViewport.value = compactMq.matches
  compactMq.addEventListener('change', onCompactMqChange)
  await loadSessions()
  intentReady = true
  await applyRouteIntent()
  await loadMentor()
})

onActivated(async () => {
  if (skipInitialActivate) {
    skipInitialActivate = false
    return
  }
  await refreshSessionList()
  if (currentId.value && !streaming.value) {
    await openSession(currentId.value)
  }
  await applyRouteIntent()
  scrollBottom()
})

onDeactivated(() => {
  skipInitialActivate = false
  if (currentId.value) {
    drafts.value[currentId.value] = input.value
    attachmentDrafts.value[currentId.value] = attachments.value.slice()
  }
  inspectorOpen.value = false
  removeOverlay(INSPECTOR_OVERLAY_ID)
})

onBeforeUnmount(() => {
  clearAttachRetry()
  if (abortCtrl.value) {
    abortCtrl.value.abort()
    abortCtrl.value = null
  }
  if (compactMq) {
    compactMq.removeEventListener('change', onCompactMqChange)
    compactMq = null
  }
  removeOverlay(INSPECTOR_OVERLAY_ID)
})
</script>

<template>
  <div class="agent-page agent-split-shell">
    <div
      class="split-pane agent-sessions-pane"
      :class="{
        animating: !sessionsPane.dragging.value,
        'is-collapsed': sessionsPane.collapsed.value
      }"
      :style="{ width: sessionsPane.styleWidth.value }"
      :aria-hidden="sessionsPane.collapsed.value ? 'true' : undefined"
    >
      <AgentSessionSidebar
        class="agent-sessions-inner"
        :style="{ width: sessionsPane.size.value + 'px' }"
        :sessions="sessions"
        :current-id="currentId"
        :running-id="streaming ? currentId : ''"
        :scope="sessionScope"
        :counts="sessionCounts"
        @select="openSession"
        @create="openNewSession"
        @rename="openRename"
        @remove="removeSession"
        @scope-change="changeScope"
      />
    </div>

    <SplitHandle
      v-if="!sessionsPane.collapsed.value"
      side="left"
      :dragging="sessionsPane.dragging.value"
      title="拖动调整会话列表宽度 · 双击重置 · 方向键微调"
      @dragstart="sessionsPane.startDrag"
      @reset="sessionsPane.reset"
      @keydown="sessionsPane.onKeydown"
    />

    <PaneRestoreRail
      v-else
      class="restore-rail-left"
      side="left"
      label="会话列表"
      :badge="sessions.length"
      @restore="sessionsPane.expand()"
    />

    <AgentChatPanel
      ref="chatPanelRef"
      class="agent-chat-main"
      v-model="input"
      :title="session?.title || 'Kairoden'"
      :provider-name="provider?.name || '未配置模型'"
      :provider-model="provider?.model || '—'"
      :provider-ready="providerReady"
      :mode="sessionMode"
      :streaming="streaming"
      :loading="loading"
      :messages="messages"
      :stream-text="streamText"
      :stream-reasoning="streamReasoning"
      :tool-events="toolEvents"
      :suggestions="currentMeta.prompts"
      :todos="todos"
      :usage="usage"
      :send-mode="sendMode"
      :attachments="attachments"
      :uploading-attachments="uploadingAttachments"
      :sessions-open="!sessionsPane.collapsed.value"
      :inspector-open="headerInspectorOpen"
      @compact="compact"
      @mentor="mentorOpen = true"
      @update:mode="setMode"
      @toggle-sessions="sessionsPane.toggle()"
      @toggle-inspector="toggleInspector"
      @prompt="send"
      @open="openBrain"
      @external="openExternal"
      @send="send()"
      @stop="stop"
      @attach-files="handleAttachFiles"
      @remove-attachment="removeAttachment"
      @update:send-mode="saveSendMode"
      @config="router.push('/settings')"
    />

    <SplitHandle
      v-if="!isCompactViewport && !inspectorPane.collapsed.value"
      class="inspector-handle"
      side="right"
      :dragging="inspectorPane.dragging.value"
      title="拖动调整研究面板宽度 · 双击重置 · 方向键微调"
      @dragstart="inspectorPane.startDrag"
      @reset="inspectorPane.reset"
      @keydown="inspectorPane.onKeydown"
    />

    <PaneRestoreRail
      v-if="!isCompactViewport && inspectorPane.collapsed.value"
      class="restore-rail-right"
      side="right"
      label="洞察与草稿"
      @restore="inspectorPane.expand()"
    />

    <div
      class="inspector-backdrop"
      :class="{ show: inspectorOpen }"
      aria-hidden="true"
      @click="inspectorOpen = false"
    ></div>
    <div
      class="inspector-drawer"
      :class="{
        'split-pane': !isCompactViewport,
        animating: !isCompactViewport && !inspectorPane.dragging.value,
        'is-collapsed': !isCompactViewport && inspectorPane.collapsed.value,
        open: isCompactViewport && inspectorOpen
      }"
      :style="!isCompactViewport ? { width: inspectorPane.styleWidth.value } : undefined"
      :aria-hidden="
        isCompactViewport
          ? !inspectorOpen
            ? 'true'
            : undefined
          : inspectorPane.collapsed.value
            ? 'true'
            : undefined
      "
    >
      <div class="inspector-drawer-head">
        <span>研究与上下文</span>
        <button type="button" class="icon-btn" title="关闭面板" aria-label="关闭面板" @click="inspectorOpen = false">
          <X :size="16" />
        </button>
      </div>
      <AgentSideInspector
        ref="inspectorRef"
        class="agent-inspector"
        :style="!isCompactViewport ? { width: inspectorPane.size.value + 'px' } : undefined"
        v-model:mentor-text="mentorText"
        :todos="todos"
        :subagents="subagents"
        :context-tokens="contextTokens"
        :context-pct="contextPct"
        :usage="usage"
        :context-info="contextInfo"
        :mode="sessionMode"
        :mentor-saving="mentorSaving"
        @save-mentor="saveMentor(false)"
        @open-mentor-modal="mentorOpen = true"
      />
    </div>

    <AgentSessionDialogs
      v-model:new-title="newTitle"
      v-model:new-mode="newMode"
      v-model:rename-text="renameText"
      v-model:mentor-text="mentorText"
      :new-open="newOpen"
      :rename-open="renameOpen"
      :mentor-open="mentorOpen"
      :mentor-saving="mentorSaving"
      @close:new="newOpen = false"
      @close:rename="renameOpen = false"
      @close:mentor="mentorOpen = false"
      @create="createSession"
      @rename="doRename"
      @save-mentor="saveMentor"
    />
  </div>
</template>

<style scoped>
.agent-page,
.agent-split-shell {
  display: flex;
  align-items: stretch;
  gap: 0;
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden !important;
}
.agent-page > * {
  min-height: 0;
}
.agent-sessions-pane {
  height: 100%;
}
.agent-sessions-inner {
  flex: 1;
  min-height: 0;
  height: 100%;
}
.agent-chat-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
}
.restore-rail-left {
  margin-right: 8px;
}
.restore-rail-right {
  margin-left: 8px;
}
.agent-page :deep(.card) {
  box-shadow: none;
}
.agent-inspector {
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  padding-right: 2px;
}
.inspector-backdrop {
  display: none;
}
.inspector-drawer {
  flex: none;
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.inspector-drawer-head {
  display: none;
}
@media (max-width: 1360px) {
  .inspector-handle,
  .restore-rail-right {
    display: none;
  }
  .inspector-backdrop {
    display: block;
    position: fixed;
    inset: 0;
    z-index: var(--z-drawer);
    background: rgba(3, 5, 8, 0.52);
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--dur-mid) var(--ease-out-expo);
  }
  .inspector-backdrop.show {
    opacity: 1;
    pointer-events: auto;
  }
  .inspector-drawer {
    display: flex;
    flex-direction: column;
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: calc(var(--z-drawer) + 1);
    width: min(360px, 90vw) !important;
    opacity: 1 !important;
    padding: 10px 12px 12px;
    background: var(--panel);
    border-left: 1px solid var(--line-strong);
    box-shadow: -12px 0 32px rgba(0, 0, 0, 0.36);
    transform: translateX(102%);
    transition: transform var(--dur-mid) var(--ease-out-expo);
    pointer-events: none;
    overflow: hidden;
  }
  .inspector-drawer.open {
    transform: translateX(0);
    pointer-events: auto;
  }
  .inspector-drawer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
    padding: 2px 2px 10px;
    border-bottom: 1px solid var(--line);
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text);
  }
  .inspector-drawer .agent-inspector {
    flex: 1;
    width: 100% !important;
    min-height: 0;
    overflow-y: auto;
    padding-right: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .inspector-backdrop,
  .inspector-drawer {
    transition: none;
  }
}
</style>
