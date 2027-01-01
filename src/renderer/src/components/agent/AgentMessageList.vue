<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  Archive,
  ArrowRight,
  Brain,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  FileText,
  ScrollText,
  Sparkles,
  Wrench
} from 'lucide-vue-next'
import MarkdownView from '../MarkdownView.vue'
import { post } from '../../api'
import { toast } from '../../store'
import { modeMeta } from './modes'
import { fmtDateTime, truncate } from '../../utils/format'
import type { AgentMode } from '../../types/cognitive'

const props = defineProps<{
  messages: any[]
  loading: boolean
  streaming: boolean
  streamText: string
  streamReasoning?: string
  toolEvents: any[]
  suggestions: { title: string; prompt: string }[]
  mode: AgentMode
}>()
const emit = defineEmits<{
  prompt: [text: string]
  open: [target: string]
  external: [url: string]
}>()

interface ParsedAttachmentBlock {
  name: string
  kind: string
  chars: number
  pages?: number
  encoding?: string
  truncated: boolean
  excerpt: string
}

interface ParsedUserContent {
  text: string
  attachments: ParsedAttachmentBlock[]
}

interface ToolCallItem {
  name: string
  label: string
}

interface EvolutionBadge {
  key: string
  label: string
}

interface EnrichedMessage {
  key: string
  idx: number
  raw: any
  parsedUser?: ParsedUserContent
  reasoning?: string
  reasoningLen?: number
  toolCalls: ToolCallItem[]
  evolutionBadges: EvolutionBadge[]
  toolLabel?: string
}

const bodyRef = ref<HTMLDivElement | null>(null)
const meta = computed(() => modeMeta(props.mode))

const TOOL_LABELS: Record<string, string> = {
  get_portfolio: '查询组合',
  list_positions: '查询持仓',
  get_quote: '查询行情',
  get_kline: '读取K线',
  get_klines: '读取K线',
  get_stock_overview: '个股概览',
  inspect_stock: '个股穿透',
  get_financials: '财务数据',
  get_stock_news: '个股资讯',
  get_announcements: '查询公告',
  get_announcement_detail: '公告正文',
  get_sector_ranking: '板块排名',
  get_money_flow: '资金流向',
  screen_stocks: '条件选股',
  analyze_technicals: '技术面分析',
  search_intel: '检索情报',
  get_intel: '读取情报',
  search_research: '检索研报',
  get_research: '读取研报',
  save_research: '保存研报',
  list_evaluations: '评估列表',
  get_evaluation: '读取评估',
  save_evaluation: '保存五步评估',
  list_watchlist: '自选列表',
  add_watchlist: '加入自选',
  web_search: '联网检索',
  search_historical_news: '历史资讯检索',
  web_fetch: '抓取网页',
  memory_catalog: '记忆目录',
  list_skills: '技能列表',
  read_skill: '读取技能',
  memory_search: '检索记忆',
  memory_read: '读取记忆',
  memory_write: '写入记忆',
  memory_append: '追加记忆',
  memory_replace: '修订记忆',
  memory_links: '记忆关联',
  memory_graph: '记忆图谱',
  memory_health: '记忆健康检查',
  memory_audit: '记忆审计',
  memory_move: '移动记忆',
  memory_delete: '删除记忆',
  memory_archive_section: '归档记忆段落',
  memory_recent: '近期记忆',
  memory_supersede: '替代旧记忆',
  get_brain_stats: '记忆统计',
  estimate_order: '测算委托',
  position_sizing: '仓位测算',
  get_portfolio_risk: '组合风险评估',
  place_order: '自主交易下单',
  list_orders: '委托记录',
  list_trades: '成交记录',
  record_user_positions: '记录参考持仓',
  record_user_trades: '记录参考流水',
  compare_with_user_portfolio: '对照参考组合',
  get_performance: '业绩统计',
  todo_write: '更新任务清单',
  schedule_heartbeat: '安排自主节律',
  delegate_subagent: '专家子代理调研',
  delegate_parallel_research: '并行专家调研',
  run_subagents: '并行专家调研',
  update_thesis: '更新认知论点',
  get_position_plan: '读取仓位计划',
  update_position_plan: '更新仓位计划',
  propose_reflection: '登记规则候选',
  update_reflection: '修订规则候选',
  promote_reflection: '晋升规则',
  evolve_philosophy: '演化投资理念',
  list_philosophy_evolutions: '理念演化记录',
  add_prediction: '新增预判',
  resolve_prediction: '结算预判',
  search_case_memories: '检索历史病例',
  record_retrospective: '记录复盘',
  record_mentor_exchange: '记录思辨观点',
  internalize_mentor_insight: '内化思辨共识',
  get_heartbeat_state: '节律状态',
  list_predictions: '预判列表',
  list_reflections: '规则候选列表',
  list_thesis_revisions: '论点修订历史',
  get_evolution_scorecard: '演化记分卡',
  list_mentor_dialogues: '思辨记录列表',
  list_research_tasks: '研究待办列表',
  add_research_task: '添加研究待办',
  complete_research_task: '完成研究待办'
}

function toolLabel(name?: string | null): string {
  const raw = String(name || '').trim()
  if (!raw) return '工具调用'
  return TOOL_LABELS[raw] || raw
}

const KIND_LABELS: Record<string, string> = {
  pdf: 'PDF',
  csv: 'CSV',
  json: 'JSON',
  markdown: 'MD',
  md: 'MD',
  text: 'TXT',
  txt: 'TXT',
  html: 'HTML',
  htm: 'HTML'
}
const KIND_ALIASES: Record<string, string> = {
  pdf: 'pdf',
  csv: 'csv',
  tsv: 'csv',
  json: 'json',
  md: 'markdown',
  markdown: 'markdown',
  txt: 'text',
  text: 'text',
  log: 'text',
  html: 'html',
  htm: 'html'
}

function attachKindLabel(kind: string): string {
  const key = String(kind || '').toLowerCase()
  return KIND_LABELS[key] || (key ? key.toUpperCase().slice(0, 6) : 'FILE')
}

function detectAttachmentKind(metaText: string, name: string): string {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)\s*$/)?.[1] || ''
  if (KIND_ALIASES[ext]) return KIND_ALIASES[ext]
  const hay = `${name} ${metaText}`.toLowerCase()
  if (/\bpdf\b/.test(hay)) return 'pdf'
  if (/\bcsv\b|\btsv\b/.test(hay)) return 'csv'
  if (/\bjson\b/.test(hay)) return 'json'
  if (/\bmd\b|\bmarkdown\b/.test(hay)) return 'markdown'
  if (/\bhtml?\b/.test(hay)) return 'html'
  return 'text'
}

function parseAttachmentMeta(nameRaw: string, metaRaw: string): Omit<ParsedAttachmentBlock, 'excerpt'> {
  const name = nameRaw.trim().replace(/^["“'‘]|["”'’]$/g, '') || '附件'
  const charsMatch = metaRaw.match(/([\d,]+)\s*字/)
  const pagesMatch = metaRaw.match(/([\d,]+)\s*页/)
  const encodingMatch = metaRaw.match(/\b(utf-?8|utf-?16|gbk|gb18030|base64)\b/i)
  return {
    name,
    kind: detectAttachmentKind(metaRaw, name),
    chars: charsMatch ? Number(charsMatch[1].replace(/,/g, '')) : 0,
    pages: pagesMatch ? Number(pagesMatch[1].replace(/,/g, '')) : undefined,
    encoding: encodingMatch ? encodingMatch[1].toUpperCase() : undefined,
    truncated: /截断|truncated/i.test(metaRaw)
  }
}

// Match only the structured fenced-block format appended by the server or AgentView,
// so literal user prose like "[附件：foo]" is preserved intact.
const STRUCTURED_ATTACHMENT_BLOCK =
  /(?:^|\n\n)\[附件：([^\]\n（]+)（([^）\n]*\d[\d,]*\s*字[^）\n]*)）\]\n```[^\n]*\n([\s\S]*?)\n```(?=\n\n\[附件：|$)/g

function parseUserContent(content: unknown): ParsedUserContent {
  const raw = String(content || '').trimEnd()
  if (!raw.includes('[附件：') || !raw.includes('```')) {
    return { text: raw.trim(), attachments: [] }
  }
  const matches: { start: number; end: number; name: string; meta: string; excerpt: string }[] = []
  STRUCTURED_ATTACHMENT_BLOCK.lastIndex = 0
  let hit: RegExpExecArray | null
  while ((hit = STRUCTURED_ATTACHMENT_BLOCK.exec(raw))) {
    matches.push({
      start: hit.index,
      end: hit.index + hit[0].length,
      name: hit[1],
      meta: hit[2],
      excerpt: hit[3].trim()
    })
  }
  if (!matches.length) return { text: raw.trim(), attachments: [] }

  // Keep only the contiguous trailing run of structured attachment blocks.
  let tailStartIdx = matches.length - 1
  if (matches[tailStartIdx].end !== raw.length) return { text: raw.trim(), attachments: [] }
  while (tailStartIdx > 0 && matches[tailStartIdx - 1].end === matches[tailStartIdx].start) {
    tailStartIdx--
  }
  const validBlocks = matches.slice(tailStartIdx)
  const text = raw.slice(0, validBlocks[0].start).trim()
  const attachments = validBlocks.map((b) => ({
    ...parseAttachmentMeta(b.name, b.meta),
    excerpt: b.excerpt
  }))
  return { text, attachments }
}

function excerptText(value: string): string {
  const text = String(value || '')
  return text.length > 6000 ? `${text.slice(0, 6000)}…` : text
}

function failureLabel(m: any): string {
  const error = String(m?.error || '').trim()
  if (/超时|timeout/i.test(error)) return `运行超时${error ? `：${error}` : ''}`
  return `生成中断${error ? `：${error}` : ''}`
}

const EVOLUTION_TOOL_LABELS: Record<string, string> = {
  evolve_philosophy: '理念演化',
  promote_reflection: '规则晋升',
  update_reflection: '规则修订',
  internalize_mentor_insight: '思辨共识内化',
  update_thesis: '更新认知论点',
  update_position_plan: '更新仓位计划'
}
const EVOLUTION_TRACE_TARGET = '__kairoden_evolution__'

function parseToolCallsOnce(m: any): ToolCallItem[] {
  if (!m?.tool_calls) return []
  try {
    const arr = typeof m.tool_calls === 'string' ? JSON.parse(m.tool_calls) : m.tool_calls
    if (!Array.isArray(arr)) return []
    return arr
      .map((call: any) => {
        const name = String(call?.name || call?.function?.name || '').trim()
        return name ? { name, label: toolLabel(name) } : null
      })
      .filter((x): x is ToolCallItem => Boolean(x))
  } catch {
    return []
  }
}

const enrichedMessages = computed<EnrichedMessage[]>(() =>
  props.messages.map((m, idx) => {
    const key = String(m?.id ?? `msg-${idx}`)
    if (m?.role === 'user') {
      return {
        key,
        idx,
        raw: m,
        parsedUser: parseUserContent(m.content),
        toolCalls: [],
        evolutionBadges: []
      }
    }
    if (m?.role === 'assistant') {
      const toolCalls = parseToolCallsOnce(m)
      const seen = new Set<string>()
      const evolutionBadges: EvolutionBadge[] = []
      for (const c of toolCalls) {
        const label = EVOLUTION_TOOL_LABELS[c.name]
        if (!label || seen.has(c.name)) continue
        seen.add(c.name)
        evolutionBadges.push({ key: c.name, label })
      }
      const reasoning = typeof m?.reasoning === 'string' ? m.reasoning : ''
      return {
        key,
        idx,
        raw: m,
        reasoning,
        reasoningLen: reasoning.length,
        toolCalls,
        evolutionBadges
      }
    }
    return {
      key,
      idx,
      raw: m,
      toolCalls: [],
      evolutionBadges: [],
      toolLabel: toolLabel(m?.name)
    }
  })
)

const liveReasoningRef = ref<HTMLElement | null>(null)
const liveReasoningOpen = ref(false)
let hadStreamText = false

function scrollLiveReasoning(): void {
  const el = liveReasoningRef.value
  if (el) el.scrollTop = el.scrollHeight
}

async function toggleLiveReasoning(): Promise<void> {
  liveReasoningOpen.value = !liveReasoningOpen.value
  if (liveReasoningOpen.value) {
    await nextTick()
    scrollLiveReasoning()
  }
}

watch(
  () => props.streamReasoning || '',
  async (value) => {
    if (!value) {
      liveReasoningOpen.value = false
      return
    }
    if (!props.streamText) liveReasoningOpen.value = true
    if (liveReasoningOpen.value) {
      await nextTick()
      scrollLiveReasoning()
    }
  }
)

watch(
  () => Boolean(props.streamText),
  (hasText) => {
    if (hasText && !hadStreamText) liveReasoningOpen.value = false
    hadStreamText = hasText
  }
)

watch(
  () => props.streaming,
  (active) => {
    if (!active) {
      liveReasoningOpen.value = false
      hadStreamText = false
    } else if (!props.streamText && props.streamReasoning) {
      liveReasoningOpen.value = true
    }
  }
)

function toolArgsPreview(args: unknown): string {
  if (args == null || args === '') return ''
  try {
    const o = typeof args === 'string' ? JSON.parse(args) : args
    return truncate(JSON.stringify(o), 120)
  } catch {
    return truncate(String(args), 120)
  }
}

async function scrollToBottom(): Promise<void> {
  await nextTick()
  if (bodyRef.value) bodyRef.value.scrollTop = bodyRef.value.scrollHeight
}

const archiving = ref<Record<string, boolean>>({})
const archived = ref<Record<string, 'staged' | 'adopted'>>({})

function precedingInsight(index: number): string {
  for (let i = index - 1; i >= 0; i--) {
    const entry = enrichedMessages.value[i]
    if (entry?.raw?.role === 'user') {
      const prose = entry.parsedUser?.text?.trim() || String(entry.raw.content || '').trim()
      if (prose) return prose
    }
  }
  return ''
}

async function captureToMentor(message: any, index: number, adopt: boolean): Promise<void> {
  if (props.mode !== 'mentor' || archiving.value[message.id]) return
  const userInsight = precedingInsight(index)
  const aiResponse = String(message.content || '').trim()
  if (!userInsight) {
    toast('这条回复前没有找到对应提问，无法沉淀', 'warn', 4000)
    return
  }
  if (!aiResponse) {
    toast('这条回复内容为空，无法沉淀', 'warn', 4000)
    return
  }
  archiving.value = { ...archiving.value, [message.id]: true }
  try {
    await post('/mentor/exchange', { userInsight, aiResponse, adoptAsPrinciple: adopt })
    archived.value = { ...archived.value, [message.id]: adopt ? 'adopted' : 'staged' }
    toast(adopt ? '已采纳为长期原则，写入思辨档案' : '已沉淀至思辨档案（待审阅）', 'success', 4200)
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    archiving.value = { ...archiving.value, [message.id]: false }
  }
}

defineExpose({ scrollToBottom })
</script>

<template>
  <div ref="bodyRef" class="chat-body">
    <div v-if="loading" class="loading" style="height: 160px"><span class="spinner"></span> 读取会话…</div>

    <div v-else-if="!enrichedMessages.length && !streaming" class="chat-empty">
      <div class="chat-empty-orb" :class="`tone-${meta.tone}`">
        <component :is="meta.icon" :size="24" />
      </div>
      <div class="chat-empty-title">
        {{ meta.label }}
        <span v-if="meta.badge" class="badge ok empty-mode-badge">{{ meta.badge }}</span>
      </div>
      <div class="chat-empty-sub">{{ meta.desc }}</div>
      <div class="suggestions">
        <button v-for="s in suggestions" :key="s.title" type="button" class="suggestion" @click="emit('prompt', s.prompt)">
          <div class="suggestion-text">
            <span class="suggestion-title">{{ s.title }}</span>
            <span class="suggestion-desc">{{ truncate(s.prompt, 62) }}</span>
          </div>
          <ArrowRight :size="14" class="suggestion-arrow" />
        </button>
      </div>
    </div>

    <template v-for="item in enrichedMessages" :key="item.key">
      <div v-if="item.raw.role === 'user'" class="msg user">
        <div v-if="item.parsedUser?.text" class="bubble user-bubble">{{ item.parsedUser.text }}</div>
        <div v-if="item.parsedUser?.attachments.length" class="user-attachments">
          <details v-for="(a, ai) in item.parsedUser.attachments" :key="ai" class="user-attachment">
            <summary>
              <FileText :size="12" class="muted" />
              <span class="ua-name">{{ a.name }}</span>
              <span class="ua-kind">{{ attachKindLabel(a.kind) }}</span>
              <span v-if="a.chars" class="ua-meta num">{{ a.chars.toLocaleString('zh-CN') }} 字</span>
              <span v-if="a.pages" class="ua-meta num">{{ a.pages }} 页</span>
              <span v-if="a.encoding" class="ua-meta">{{ a.encoding }}</span>
              <span v-if="a.truncated" class="ua-meta warn">截断</span>
              <span class="ua-open">查看片段</span>
            </summary>
            <pre v-if="a.excerpt">{{ excerptText(a.excerpt) }}</pre>
            <div v-else class="ua-empty">未保留正文片段</div>
          </details>
        </div>
        <div class="msg-time num">{{ fmtDateTime(item.raw.created_at) }}</div>
      </div>

      <div v-else-if="item.raw.role === 'assistant'" class="msg assistant">
        <div class="msg-avatar" aria-hidden="true"><Sparkles :size="13" /></div>
        <div class="msg-main">
          <div class="bubble assistant-bubble">
            <details v-if="item.reasoning" class="reasoning-saved">
              <summary>
                <Brain :size="12" class="reasoning-icon" />
                <span class="reasoning-label">思考 · {{ (item.reasoningLen || 0).toLocaleString('zh-CN') }} 字</span>
                <span class="spacer"></span>
                <span class="reasoning-hint">展开</span>
                <ChevronDown :size="12" class="reasoning-chevron" />
              </summary>
              <pre class="reasoning-text">{{ item.reasoning }}</pre>
            </details>
            <MarkdownView
              :content="item.raw.content || ''"
              @open="(t) => emit('open', t)"
              @external="(u) => emit('external', u)"
            />
            <div v-if="item.toolCalls.length" class="tool-chips">
              <span v-for="(c, i) in item.toolCalls" :key="`${c.name}-${i}`" class="tool-chip" :title="c.name">
                <Wrench :size="11" />
                <span>{{ c.label }}</span>
              </span>
            </div>
            <div v-if="item.evolutionBadges.length" class="evo-strip">
              <div class="evo-pills">
                <span class="evo-tag"><Sparkles :size="11" /> 认知演化</span>
                <span v-for="b in item.evolutionBadges" :key="b.key" class="evo-pill">{{ b.label }}</span>
              </div>
              <button class="evo-link" type="button" @click="emit('open', EVOLUTION_TRACE_TARGET)">
                查看演化轨迹
                <ChevronRight :size="12" />
              </button>
            </div>
          </div>
          <div class="msg-time num">
            {{ fmtDateTime(item.raw.created_at)
            }}<span v-if="item.raw.tokens_out"> · {{ Number(item.raw.tokens_in || 0).toLocaleString('zh-CN') }}→{{ Number(item.raw.tokens_out).toLocaleString('zh-CN') }} tokens</span>
            <span v-if="item.raw.status === 'failed'" class="badge danger msg-status-badge">
              {{ failureLabel(item.raw) }}
            </span>
            <span v-else-if="item.raw.status === 'stopped'" class="badge warn msg-status-badge" title="手动停止生成">
              已手动停止
            </span>
          </div>
          <div v-if="mode === 'mentor'" class="mentor-capture">
            <template v-if="archived[item.raw.id]">
              <span class="badge ok">已归档{{ archived[item.raw.id] === 'adopted' ? ' · 已采纳' : '' }}</span>
            </template>
            <template v-else>
              <button type="button" class="capture-btn" :disabled="archiving[item.raw.id]" @click="captureToMentor(item.raw, item.idx, false)">
                <Archive :size="11" />
                {{ archiving[item.raw.id] ? '归档中…' : '沉淀至思辨档案' }}
              </button>
              <button type="button" class="capture-btn adopt" :disabled="archiving[item.raw.id]" @click="captureToMentor(item.raw, item.idx, true)">
                <CheckCheck :size="11" /> 采纳为原则
              </button>
            </template>
          </div>
        </div>
      </div>

      <div v-else-if="item.raw.role === 'tool'" class="msg tool">
        <details class="tool-card">
          <summary>
            <Wrench :size="12" class="tool-icon" />
            <b class="tool-name" :title="item.raw.name || 'tool'">{{ item.toolLabel }}</b>
            <span class="tool-summary-preview">{{ truncate(item.raw.content, 70) }}</span>
          </summary>
          <pre>{{ item.raw.content }}</pre>
        </details>
      </div>
    </template>

    <div v-if="streaming" class="msg assistant">
      <div class="msg-avatar" aria-hidden="true"><Sparkles :size="13" /></div>
      <div class="msg-main">
        <div v-if="streamReasoning" class="reasoning-live">
          <button type="button" class="reasoning-toggle" @click="toggleLiveReasoning">
            <Brain :size="12" class="reasoning-icon" />
            <span class="reasoning-label">
              {{ streamText ? '深度思考过程' : '深度思考中…' }} · {{ streamReasoning.length.toLocaleString('zh-CN') }} 字
            </span>
            <span class="spacer"></span>
            <span v-if="streamText" class="reasoning-hint">{{ liveReasoningOpen ? '收起' : '展开' }}</span>
            <component :is="liveReasoningOpen ? ChevronDown : ChevronRight" :size="12" class="reasoning-chevron" />
          </button>
          <pre v-show="liveReasoningOpen" ref="liveReasoningRef" class="reasoning-text live">{{ streamReasoning }}</pre>
        </div>
        <div class="bubble assistant-bubble streaming">
          <MarkdownView
            v-if="streamText"
            :content="streamText"
            @open="(t) => emit('open', t)"
            @external="(u) => emit('external', u)"
          />
          <span v-else class="muted small streaming-placeholder">
            <span class="spinner" style="width: 12px; height: 12px"></span>
            {{ streamReasoning ? '深度思考中…' : '思考中…' }}
          </span>
        </div>
        <div v-for="t in toolEvents" :key="t.id" class="tool-card">
          <div class="tool-live-head">
            <Wrench :size="12" class="tool-icon" />
            <b class="tool-name" :title="t.name">{{ toolLabel(t.name) }}</b>
            <span class="badge" :class="t.status === 'error' ? 'danger' : t.status === 'running' ? 'warn' : 'ok'">
              {{ t.status === 'running' ? '执行中' : t.status === 'error' ? '失败' : '完成' }}
            </span>
            <span v-if="toolArgsPreview(t.args)" class="tool-args" :title="toolArgsPreview(t.args)">
              {{ toolArgsPreview(t.args) }}
            </span>
          </div>
          <pre v-if="t.result">{{ truncate(t.result, 900) }}</pre>
        </div>
      </div>
    </div>

    <div v-if="!loading && !enrichedMessages.length && !streaming" class="chat-tip">
      <ScrollText :size="12" /> 先查记忆，再作判断；结论必须带证据与证伪条件。
    </div>
  </div>
</template>

<style scoped>
.chat-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
}
.chat-empty {
  max-width: 580px;
  width: 100%;
  margin: 6vh auto 0;
  text-align: center;
}
.chat-empty-orb {
  width: 48px;
  height: 48px;
  border-radius: var(--r-lg);
  margin: 0 auto 12px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  color: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
}
.chat-empty-orb.tone-info {
  background: var(--status-info-soft);
  border-color: color-mix(in srgb, var(--status-info) 38%, transparent);
  color: var(--status-info);
}
.chat-empty-orb.tone-ok {
  background: var(--status-ok-soft);
  border-color: color-mix(in srgb, var(--status-ok) 38%, transparent);
  color: var(--status-ok);
}
.chat-empty-title {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 18px;
  font-weight: 650;
  color: var(--text);
}
.empty-mode-badge {
  font-size: 11px;
  font-weight: 500;
}
.chat-empty-sub {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.75;
  margin: 6px auto 20px;
  max-width: 500px;
}
.suggestions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  text-align: left;
}
.suggestion {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-soft);
  color: var(--text-2);
  padding: 11px 12px;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.suggestion:hover {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.suggestion-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}
.suggestion-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.suggestion-desc {
  font-size: 11px;
  line-height: 1.5;
  color: var(--faint);
}
.suggestion-arrow {
  flex: none;
  margin-top: 2px;
  color: var(--faint);
}
.chat-tip {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding-top: 16px;
  font-size: 11px;
  color: var(--faint);
}
.msg {
  display: flex;
  gap: 9px;
  margin-bottom: 16px;
  max-width: 100%;
  min-width: 0;
}
.msg.user {
  flex-direction: column;
  align-items: flex-end;
}
.msg.tool {
  padding-left: 33px;
  margin-top: -8px;
  margin-bottom: 12px;
}
.msg-avatar {
  width: 24px;
  height: 24px;
  border-radius: var(--r-sm);
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  color: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  margin-top: 2px;
}
.msg-main {
  flex: 1;
  min-width: 0;
  max-width: calc(100% - 33px);
}
.bubble {
  border-radius: var(--r-md);
  padding: 10px 13px;
  font-size: 13px;
  line-height: 1.7;
  min-width: 0;
}
.user-bubble {
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
  max-width: 82%;
}
.assistant-bubble {
  background: rgba(255, 255, 255, 0.022);
  border: 1px solid var(--line);
  color: var(--text-2);
}
.assistant-bubble.streaming {
  border-color: var(--accent-line);
}
.assistant-bubble :deep(.md) {
  font-size: 13px;
}
.streaming-placeholder {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.msg-time {
  font-size: 11px;
  color: var(--faint);
  margin-top: 4px;
  padding: 0 3px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}
.msg-status-badge {
  margin-left: 4px;
  font-size: 11px;
}
.tool-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px dashed var(--line);
}
.tool-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--muted);
  border: 1px solid var(--line);
  border-radius: var(--r-xs);
  background: var(--bg-soft);
  padding: 1px 6px;
}
.tool-card {
  width: 100%;
  min-width: 0;
  margin-top: 8px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--code-bg);
  padding: 8px 10px;
  font-size: 11px;
  color: var(--muted);
}
.msg.tool .tool-card {
  margin-top: 0;
}
.tool-card summary {
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.tool-icon {
  flex: none;
  color: var(--muted);
}
.tool-name {
  flex: none;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-2);
}
.tool-summary-preview {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--faint);
  font-size: 11px;
}
.tool-live-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.tool-args {
  margin-left: auto;
  min-width: 0;
  max-width: 55%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--faint);
  font-size: 11px;
  font-family: var(--mono);
}
.tool-card pre {
  max-height: 240px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  margin: 8px 0 0;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--muted);
  line-height: 1.55;
}
.mentor-capture {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 5px;
  padding: 0 2px;
}
.capture-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px dashed var(--line);
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  padding: 2px 8px;
  cursor: pointer;
  transition: color 0.14s ease, border-color 0.14s ease, background 0.14s ease;
}
.capture-btn:hover:not(:disabled) {
  color: var(--status-info-text);
  border-color: color-mix(in srgb, var(--status-info) 38%, transparent);
  background: var(--status-info-soft);
}
.capture-btn.adopt:hover:not(:disabled) {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.capture-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.user-attachments {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 5px;
  max-width: 82%;
  margin-top: 5px;
}
.user-attachment {
  min-width: 0;
  max-width: 100%;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-soft);
  padding: 5px 9px;
  font-size: 11px;
  color: var(--text-2);
}
.user-attachment summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  cursor: pointer;
  list-style: none;
}
.user-attachment summary::-webkit-details-marker {
  display: none;
}
.user-attachment[open] summary {
  margin-bottom: 6px;
}
.ua-name {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 550;
}
.ua-kind {
  flex: none;
  border: 1px solid var(--line);
  border-radius: var(--r-xs);
  padding: 0 4px;
  font-size: 11px;
  line-height: 1.3;
  color: var(--accent-2);
  font-family: var(--mono);
}
.ua-meta {
  flex: none;
  font-size: 11px;
  color: var(--faint);
}
.ua-open {
  flex: none;
  font-size: 11px;
  color: var(--muted);
}
.user-attachment pre {
  max-height: 260px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  margin: 0;
  padding: 7px 9px;
  border-radius: var(--r-sm);
  background: var(--code-bg);
  color: var(--muted);
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.55;
}
.ua-empty {
  padding: 2px 0;
  font-size: 11px;
  color: var(--faint);
}
.reasoning-saved,
.reasoning-live {
  border: 1px dashed var(--line);
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, 0.018);
  margin-bottom: 9px;
  overflow: hidden;
}
.reasoning-saved summary,
.reasoning-toggle {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  border: none;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  padding: 6px 9px;
  font-size: 11px;
  text-align: left;
}
.reasoning-saved summary {
  list-style: none;
}
.reasoning-saved summary::-webkit-details-marker {
  display: none;
}
.reasoning-saved summary:hover,
.reasoning-toggle:hover {
  color: var(--accent-2);
}
.reasoning-toggle {
  font-family: inherit;
}
.reasoning-icon {
  flex: none;
  color: var(--accent-2);
  opacity: 0.9;
}
.reasoning-label {
  font-weight: 550;
}
.reasoning-hint {
  font-size: 11px;
  color: var(--faint);
}
.reasoning-chevron {
  flex: none;
  margin-left: 2px;
}
.reasoning-saved[open] .reasoning-chevron {
  transform: rotate(180deg);
}
.reasoning-text {
  max-height: 280px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  margin: 0;
  padding: 8px 10px;
  border-top: 1px dashed var(--line);
  background: var(--code-bg);
  color: var(--muted);
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.6;
}
.reasoning-live {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.reasoning-live .reasoning-text.live {
  background: color-mix(in srgb, var(--code-bg) 82%, transparent);
  max-height: 220px;
}
.evo-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 8px;
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px dashed var(--line);
}
.evo-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}
.evo-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  color: var(--faint);
  white-space: nowrap;
}
.evo-tag svg {
  color: var(--accent-2);
  opacity: 0.9;
}
.evo-pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: var(--r-pill);
  border: 1px solid var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-2);
  font-size: 11px;
  white-space: nowrap;
}
.evo-link {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  border: none;
  background: transparent;
  padding: 0 2px;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}
.evo-link:hover {
  color: var(--accent-2);
}
@media (max-width: 900px) {
  .suggestions {
    grid-template-columns: 1fr;
  }
}
</style>
