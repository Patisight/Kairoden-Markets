import { brainTools } from './brainTools'
import { cognitiveTools } from './cognitiveTools'
import { marketTools } from './marketTools'
import { researchTools } from './researchTools'
import { tradingTools } from './tradingTools'
import { ApprovalRequired, ToolContext, ToolDef, ToolResult, ToolSpec } from './types'

export * from './types'

const MAX_RESULT_CHARS = 24000
const TRUNCATE_HINT = '结果已安全截断，请使用 offset/limit 分段读取'
const STRING_FIELDS = new Set([
  'content',
  'markdown',
  'body',
  'text',
  'summary',
  'noticeContent',
  'commentary',
  'businessScope',
  'description',
  'snippet',
  'reason',
  'detail',
  'output',
  'lesson',
  'context',
  'outcome'
])
const TRUNCATE_PLANS = [
  { stringLimit: 4000, arrayLimit: 200 },
  { stringLimit: 2000, arrayLimit: 120 },
  { stringLimit: 1200, arrayLimit: 80 },
  { stringLimit: 800, arrayLimit: 50 },
  { stringLimit: 500, arrayLimit: 30 },
  { stringLimit: 300, arrayLimit: 20 },
  { stringLimit: 200, arrayLimit: 10 },
  { stringLimit: 100, arrayLimit: 5 },
  { stringLimit: 50, arrayLimit: 2 },
  { stringLimit: 0, arrayLimit: 1 }
]

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function condenseJson(
  value: unknown,
  opts: { stringLimit: number; arrayLimit: number }
): { value: unknown; changed: boolean } {
  if (typeof value === 'string') {
    if (value.length > opts.stringLimit) {
      return { value: value.slice(0, opts.stringLimit) + '…', changed: true }
    }
    return { value, changed: false }
  }
  if (Array.isArray(value)) {
    const changedLength = value.length > opts.arrayLimit
    const sliced = changedLength ? value.slice(0, opts.arrayLimit) : value
    let changed = changedLength
    const out = sliced.map((item) => {
      const next = condenseJson(item, opts)
      changed = changed || next.changed
      return next.value
    })
    return { value: out, changed }
  }
  if (isPlainObject(value)) {
    let changed = false
    const out: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value)) {
      if (key === '_truncated' || key === '_hint') {
        out[key] = child
        continue
      }
      const childOpts = STRING_FIELDS.has(key)
        ? { ...opts, stringLimit: Math.min(opts.stringLimit, 4000) }
        : opts
      const next = condenseJson(child, childOpts)
      changed = changed || next.changed
      out[key] = next.value
    }
    return { value: out, changed }
  }
  return { value, changed: false }
}

function attachTruncateMeta(value: unknown): unknown {
  if (Array.isArray(value)) {
    return { items: value, _truncated: true, _hint: TRUNCATE_HINT }
  }
  if (isPlainObject(value)) {
    return { ...value, _truncated: true, _hint: TRUNCATE_HINT }
  }
  return { value, _truncated: true, _hint: TRUNCATE_HINT }
}

function truncatePlainText(text: string, max: number): string {
  const suffix = `\n... [truncated, total ${text.length} chars]`
  const room = Math.max(0, max - suffix.length)
  if (room <= 0) return suffix.slice(0, max)
  return text.slice(0, room) + suffix
}

function truncateResultText(text: string, max = MAX_RESULT_CHARS): string {
  if (text.length <= max) return text
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return truncatePlainText(text, max)
  }
  const compact = JSON.stringify(parsed)
  if (compact.length <= max) return compact
  for (const plan of TRUNCATE_PLANS) {
    const { value } = condenseJson(parsed, plan)
    const serialized = JSON.stringify(attachTruncateMeta(value))
    if (serialized.length <= max) return serialized
  }
  let previewLength = Math.max(0, max - 400)
  while (previewLength > 0) {
    const candidate = JSON.stringify({
      _truncated: true,
      _hint: TRUNCATE_HINT,
      preview: text.slice(0, previewLength)
    })
    if (candidate.length <= max) return candidate
    previewLength = Math.floor(previewLength * 0.8)
  }
  return JSON.stringify({ _truncated: true, _hint: TRUNCATE_HINT })
}

const ALL_TOOLS: ToolDef[] = [
  ...marketTools,
  ...tradingTools,
  ...researchTools,
  ...brainTools,
  ...cognitiveTools
]

const AIDE_BLOCKED_TOOLS = new Set([
  'place_order',
  'record_user_positions',
  'record_user_trades',
  'add_watchlist',
  'update_thesis',
  'update_position_plan',
  'save_evaluation',
  'propose_reflection',
  'update_reflection',
  'promote_reflection',
  'evolve_philosophy',
  'internalize_mentor_insight',
  'add_prediction',
  'resolve_prediction',
  'record_retrospective',
  'upsert_diary_section',
  'record_mentor_exchange',
  'schedule_heartbeat',
  'add_research_task',
  'complete_research_task',
  'memory_move',
  'memory_delete',
  'memory_supersede',
  'memory_archive_section',
  'consolidate_memory'
])

function toolTimeoutMs(name: string): number {
  if (name === 'delegate_parallel_research') return 420_000
  if (name === 'delegate_subagent') return 210_000
  if (name === 'get_announcement_detail' || name === 'web_fetch') return 60_000
  if (name === 'inspect_stock') return 90_000
  return 120_000
}

export function toolSpecs(ctx: ToolContext): ToolSpec[] {
  return ALL_TOOLS.filter((t) => {
    if (ctx.readOnly && t.write) return false
    if (ctx.sessionMode === 'aide' && AIDE_BLOCKED_TOOLS.has(t.name)) return false
    return true
  }).map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }))
}

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const t = ALL_TOOLS.find((x) => x.name === name)
  if (!t) return { text: `未知工具：${name}`, success: false }
  if (ctx.readOnly && t.write) return { text: `子代理为只读，拒绝写入工具 ${name}`, success: false }
  if (ctx.sessionMode === 'aide' && AIDE_BLOCKED_TOOLS.has(t.name)) {
    return { text: `当前处于「投研幕僚/协查沙盒模式」，禁止修改自主投资核心区，禁止调用自主台账/交易工具 ${name}`, success: false }
  }
  if (ctx.signal?.aborted) {
    return { text: `工具 ${name} 已随会话取消`, success: false }
  }
  const ms = toolTimeoutMs(name)
  let timer: NodeJS.Timeout | undefined
  let onAbort: (() => void) | undefined
  try {
    const work = Promise.resolve().then(() => t.handler(ctx, args))
    const guard = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`工具 ${name} 执行超时（>${Math.round(ms / 1000)}s）`)), ms)
      timer.unref?.()
      if (ctx.signal) {
        onAbort = () => reject(new Error(`工具 ${name} 已随会话停止取消`))
        ctx.signal.addEventListener('abort', onAbort, { once: true })
      }
    })
    const result = await Promise.race([work, guard])
    const text = typeof result.text === 'string' ? result.text : JSON.stringify(result)
    return { ...result, text: truncateResultText(text) }
  } catch (e) {
    if (e instanceof ApprovalRequired) throw e
    return { text: `工具执行失败：${(e as Error).message}`, success: false }
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort && ctx.signal) ctx.signal.removeEventListener('abort', onAbort)
  }
}

export function findTool(name: string): ToolSpec | undefined {
  return ALL_TOOLS.find((t) => t.name === name)
}
