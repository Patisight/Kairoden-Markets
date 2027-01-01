import { providerHeaders, type ProviderConfig } from './providers'

export interface ToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  reasoning?: string
  toolCalls?: ToolCall[]
  toolCallId?: string
  name?: string
}

export interface LLMResult {
  content: string
  reasoning?: string
  toolCalls: ToolCall[]
  usage: { input: number; output: number }
}

export interface StreamOptions {
  signal?: AbortSignal
  onText?: (delta: string) => void
  onReset?: (emittedChars: number) => void
  onReasoning?: (delta: string) => void
  onReasoningReset?: (chars: number) => void
  onRetry?: (attempt: number, error: string) => void
  maxTokens?: number
  maxAttempts?: number
  idleTimeoutMs?: number
  totalCapMs?: number
}

type FullProvider = ProviderConfig & { apiKey: string }

let customLlmFetch: typeof fetch | null = null

export function setLlmFetch(fn: typeof fetch | null): void {
  customLlmFetch = fn
}

function formatFetchError(err: unknown): Error {
  const base = err instanceof Error ? err : new Error(String(err || 'fetch failed'))
  const cause = (err as { cause?: unknown } | null)?.cause
  if (!cause) return base
  let detail = ''
  if (typeof cause === 'string') {
    detail = cause
  } else if (typeof cause === 'object') {
    const c = cause as { code?: string; message?: string; errno?: number }
    const tag = c.code || (c.errno != null ? String(c.errno) : '')
    const parts = [tag, c.message && c.message !== tag ? c.message : ''].filter(Boolean)
    detail = parts.join(': ')
  }
  if (!detail || base.message.includes(detail)) return base
  const wrapped = new Error(`${base.message} [${detail}]`)
  wrapped.name = base.name
  ;(wrapped as { cause?: unknown }).cause = cause
  return wrapped
}

function isReasoningOnlyModel(model: string): boolean {
  return /^(?:openai\/)?o(?:1|3|4)(?:[-_.].*)?$/i.test(String(model || '').trim())
}

function stripDsmlArtifacts(text: string): string {
  if (!text || (!text.includes('DSML') && !text.includes('｜DSML｜'))) return text
  // Strip outer DSML wrapper blocks first so nested </｜DSML｜parameter> tags
  // never terminate the match prematurely and leak trailing parameter text.
  const cleaned = text
    .replace(/<[｜|]\s*DSML\s*[｜|]\s*(?:function_calls|invoke)\b[^>]*>[\s\S]*?(?:<\/[｜|]\s*DSML\s*[｜|]\s*(?:function_calls|invoke)\s*>|$)/gi, '')
    .replace(/<[｜|]\s*DSML\s*[｜|][\s\S]*?(?:<\/[｜|]\s*DSML\s*[｜|][^>]*>|$)/gi, '')
    .replace(/<\/?[｜|]\s*DSML\s*[｜|][^>]*>/gi, '')
    .trim()
  if (cleaned !== text.trim()) {
    console.warn('[llm] stripped raw DSML markup leaked in text output')
  }
  return cleaned
}

function parseSseErrorCode(rawCode: unknown, status?: unknown): number {
  const num = Number(status || rawCode || 0)
  if (Number.isFinite(num) && num >= 400) return num
  const s = String(rawCode || '').toLowerCase()
  if (s.includes('rate_limit') || s.includes('usage_limit')) return 429
  if (s.includes('overloaded')) return 529
  if (s.includes('server_error') || s.includes('api_error') || s.includes('internal')) return 500
  if (s.includes('permission') || s.includes('auth')) return 403
  return 0
}

function safeJson(s: string, fallback: Record<string, unknown>): Record<string, unknown> {
  try {
    const v = JSON.parse(s)
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : fallback
  } catch {
    return fallback
  }
}

function openAIBase(provider: FullProvider): string {
  const base = provider.baseUrl.replace(/\/+$/, '')
  if (base.endsWith('/chat/completions')) return base
  return `${base}/chat/completions`
}

function openAIMessages(messages: LLMMessage[]): Record<string, unknown>[] {
  return messages.map((m) => {
    if (m.role === 'assistant') {
      const out: Record<string, unknown> = { role: 'assistant', content: m.content || null }
      if (m.toolCalls?.length) {
        out.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.args) }
        }))
      }
      return out
    }
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content }
    }
    return { role: m.role, content: m.content }
  })
}

async function readSSE(
  body: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
  signal?: AbortSignal,
  idleTimeoutMs = 120_000,
  totalCapMs = 600_000
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let completed = false
  const deadline = Date.now() + totalCapMs

  const cancelReader = (): void => {
    try {
      void reader.cancel().catch(() => {})
    } catch {
      /* ignore */
    }
  }

  const readChunk = (): Promise<ReadableStreamReadResult<Uint8Array>> => {
    if (signal?.aborted) {
      cancelReader()
      return Promise.reject(new Error('已停止'))
    }
    // Idle timeout is measured from the most recent chunk. Any chunk (including
    // SSE keepalive/comment lines) resets it because readChunk is called again.
    const remaining = Math.min(idleTimeoutMs, deadline - Date.now())
    if (remaining <= 0) {
      cancelReader()
      return Promise.reject(new Error('模型流式响应超时'))
    }
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        clearTimeout(timer)
        cancelReader()
        reject(new Error('已停止'))
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        cancelReader()
        reject(new Error('模型响应空闲超时'))
      }, remaining)
      signal?.addEventListener('abort', onAbort, { once: true })
      reader.read().then(
        (res) => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          resolve(res)
        },
        (err) => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          reject(err)
        }
      )
    })
  }

  try {
    while (true) {
      const { done, value } = await readChunk()
      if (done) {
        completed = true
        break
      }
      buffer += decoder.decode(value, { stream: true })
      const parts = buffer.split('\n')
      buffer = parts.pop() || ''
      for (const raw of parts) {
        const line = raw.replace(/\r$/, '')
        if (line) onLine(line)
      }
    }
    if (buffer.trim()) onLine(buffer.trim())
  } finally {
    if (!completed) cancelReader()
    try {
      reader.releaseLock()
    } catch {
      /* ignore */
    }
  }
}

class HttpStatusError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export class RateLimitError extends Error {
  status = 429
  retryAfterMs: number
  resetLabel?: string
  constructor(message: string, retryAfterMs: number, resetLabel?: string) {
    super(message)
    this.name = 'RateLimitError'
    this.retryAfterMs = retryAfterMs
    this.resetLabel = resetLabel
  }
}

const RATE_LIMIT_MIN_MS = 10_000
const RATE_LIMIT_MAX_MS = 6 * 3600_000
const RATE_LIMIT_DEFAULT_MS = 15 * 60_000
const RATE_LIMIT_FALLBACK_MS = 15_000

function formatResetLabel(ms: number): string {
  const totalSeconds = Math.max(1, Math.round(ms / 1000))
  if (totalSeconds < 60) return `${totalSeconds} 秒`
  const totalMinutes = Math.ceil(totalSeconds / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0 && minutes > 0) return `${hours} 小时 ${minutes} 分钟`
  if (hours > 0) return `${hours} 小时`
  return `${minutes} 分钟`
}

export function parseRateLimitResetMs(
  headers: Headers,
  bodyText: string
): { retryAfterMs: number; resetLabel?: string } {
  const clampMs = (ms: number): number =>
    Math.min(RATE_LIMIT_MAX_MS, Math.max(RATE_LIMIT_MIN_MS, Math.round(ms)))

  const retryAfterRaw = String(headers?.get?.('retry-after') ?? '').trim()
  if (retryAfterRaw) {
    let headerMs = Number.NaN
    if (/^\d+(?:\.\d+)?$/.test(retryAfterRaw)) {
      headerMs = Number(retryAfterRaw) * 1000
    } else {
      const parsedDate = Date.parse(retryAfterRaw)
      if (Number.isFinite(parsedDate)) headerMs = parsedDate - Date.now()
    }
    if (Number.isFinite(headerMs)) {
      const retryAfterMs = clampMs(headerMs)
      return { retryAfterMs, resetLabel: formatResetLabel(retryAfterMs) }
    }
  }

  const text = String(bodyText || '')
  const resetMatch = text.match(
    /\bresets?\s+in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\s*)+)/i
  )
  if (resetMatch) {
    let durationMs = 0
    const tokens = [...resetMatch[1].matchAll(/(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi)]
    for (const token of tokens) {
      const value = Number(token[1])
      const unit = token[2].toLowerCase()
      if (!Number.isFinite(value)) continue
      if (unit === 'd' || unit.startsWith('day')) durationMs += value * 24 * 3600_000
      else if (unit === 'h' || unit.startsWith('hour') || unit === 'hr' || unit === 'hrs') durationMs += value * 3600_000
      else if (unit === 'm' || unit.startsWith('min')) durationMs += value * 60_000
      else durationMs += value * 1000
    }
    if (durationMs > 0) {
      const retryAfterMs = clampMs(durationMs)
      return { retryAfterMs, resetLabel: formatResetLabel(retryAfterMs) }
    }
  }

  if (/GoUsageLimitError|usage\s+limit/i.test(text)) {
    return { retryAfterMs: RATE_LIMIT_DEFAULT_MS, resetLabel: '约 15 分钟' }
  }

  return { retryAfterMs: RATE_LIMIT_FALLBACK_MS }
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 529)
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof RateLimitError) return err.retryAfterMs < 30_000
  if (err instanceof HttpStatusError) return isRetryableStatus(err.status)
  const msg = String((err as Error)?.message || err || '').toLowerCase()
  return (
    msg.includes('fetch failed') ||
    msg.includes('terminated') ||
    msg.includes('premature') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('eai_again') ||
    msg.includes('enotfound') ||
    msg.includes('epipe') ||
    msg.includes('econnrefused') ||
    msg.includes('socket') ||
    msg.includes('network') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('连接超时') ||
    msg.includes('空闲超时') ||
    msg.includes('流式响应超时') ||
    msg.includes('overloaded') ||
    msg.includes('bad gateway') ||
    msg.includes('service unavailable') ||
    msg.includes('gateway timeout') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests')
  )
}

async function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error('已停止')
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('已停止'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function fetchWithConnectTimeout(
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
  timeoutMs = 60_000
): Promise<Response> {
  if (signal?.aborted) throw new Error('已停止')
  const connectCtrl = new AbortController()
  const connectTimer = setTimeout(() => connectCtrl.abort(new Error('模型连接超时')), timeoutMs)
  const onParentAbort = (): void => connectCtrl.abort(new Error('已停止'))
  signal?.addEventListener('abort', onParentAbort, { once: true })
  try {
    const fetcher = customLlmFetch ?? globalThis.fetch
    return await fetcher(url, { ...init, signal: connectCtrl.signal })
  } catch (e) {
    if (signal?.aborted) throw new Error('已停止')
    if (connectCtrl.signal.aborted) throw new Error('模型连接超时')
    throw formatFetchError(e)
  } finally {
    clearTimeout(connectTimer)
    signal?.removeEventListener('abort', onParentAbort)
  }
}

async function runStreamWithRetry(
  opts: StreamOptions,
  attemptFn: (
    emitText: (delta: string) => void,
    emitReasoning: (delta: string) => void
  ) => Promise<LLMResult>,
  maxAttempts = Math.max(1, Number(opts.maxAttempts ?? 3))
): Promise<LLMResult> {
  let lastErr: unknown = null
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (opts.signal?.aborted) throw new Error('已停止')
    let emittedChars = 0
    let emittedReasoningChars = 0
    const emitText = (delta: string): void => {
      if (!delta) return
      emittedChars += delta.length
      opts.onText?.(delta)
    }
    const emitReasoning = (delta: string): void => {
      if (!delta) return
      emittedReasoningChars += delta.length
      opts.onReasoning?.(delta)
    }
    try {
      return await attemptFn(emitText, emitReasoning)
    } catch (err) {
      if (opts.signal?.aborted) throw new Error('已停止')
      lastErr = err
      if (attempt === maxAttempts || !isRetryableError(err)) throw err
      if (emittedChars > 0) opts.onReset?.(emittedChars)
      if (emittedReasoningChars > 0) opts.onReasoningReset?.(emittedReasoningChars)
      const msg = (err as Error)?.message || String(err || '模型连接波动')
      opts.onRetry?.(attempt, msg)
      const baseWaitMs = Math.min(8000, 1000 * Math.pow(2, attempt - 1))
      const waitMs = err instanceof RateLimitError ? Math.max(baseWaitMs, err.retryAfterMs) : baseWaitMs
      await abortableSleep(waitMs, opts.signal)
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('模型请求失败')
}

export async function streamChat(
  provider: FullProvider,
  messages: LLMMessage[],
  tools: ToolSpec[],
  opts: StreamOptions = {}
): Promise<LLMResult> {
  if (!provider.apiKey && !provider.baseUrl.includes('localhost') && !provider.baseUrl.includes('127.0.0.1')) {
    throw new Error('未配置 API Key')
  }
  return streamOpenAI(provider, messages, tools, opts)
}

async function streamOpenAI(
  provider: FullProvider,
  messages: LLMMessage[],
  tools: ToolSpec[],
  opts: StreamOptions
): Promise<LLMResult> {
  const maxTokens = Math.min(32768, Math.max(512, Number(opts.maxTokens || provider.maxTokens || 16384)))
  const reasoningOnly = isReasoningOnlyModel(provider.model)
  const body: Record<string, unknown> = {
    model: provider.model,
    messages: openAIMessages(messages),
    stream: true
  }
  if (reasoningOnly) {
    body.max_completion_tokens = maxTokens
  } else {
    body.temperature = provider.temperature
    body.max_tokens = maxTokens
    body.stream_options = { include_usage: true }
  }
  if (tools.length) {
    body.tools = tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters }
    }))
    body.tool_choice = 'auto'
  }
  return runStreamWithRetry(opts, async (emitText, emitReasoning) => {
    const res = await fetchWithConnectTimeout(
      openAIBase(provider),
      {
        method: 'POST',
        headers: providerHeaders(provider, true),
        body: JSON.stringify(body)
      },
      opts.signal
    )
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '')
      if (res.status === 429) {
        const parsed = parseRateLimitResetMs(res.headers, text)
        const suffix = parsed.resetLabel ? `（${parsed.resetLabel}后重置）` : ''
        throw new RateLimitError(`模型请求触发限流 429${suffix}: ${text.slice(0, 500)}`, parsed.retryAfterMs, parsed.resetLabel)
      }
      throw new HttpStatusError(res.status, `模型请求失败 ${res.status}: ${text.slice(0, 500)}`)
    }
    let content = ''
    let reasoning = ''
    let usage = { input: 0, output: 0 }
    const calls = new Map<number, { id: string; name: string; args: string }>()
    await readSSE(
      res.body,
      (line) => {
        if (!line.startsWith('data:')) return
        const data = line.slice(5).trim()
        if (!data || data === '[DONE]') return
        let json: Record<string, unknown>
        try {
          json = JSON.parse(data) as Record<string, unknown>
        } catch {
          return
        }
        const sseErr = json.error as { message?: string; code?: string | number; status?: number } | undefined
        if (sseErr) {
          const code = parseSseErrorCode(sseErr.code, sseErr.status)
          const errMsg = sseErr.message || JSON.stringify(sseErr)
          if (code === 429 || /GoUsageLimitError|usage\s+limit/i.test(errMsg)) {
            const parsed = parseRateLimitResetMs(res.headers, errMsg)
            throw new RateLimitError(errMsg, parsed.retryAfterMs, parsed.resetLabel)
          }
          if (code >= 400) throw new HttpStatusError(code, errMsg)
          throw new Error(errMsg)
        }
        const choice = (json.choices as Record<string, unknown>[] | undefined)?.[0]
        if (choice) {
          const delta = (choice.delta || {}) as Record<string, unknown>
          const rDelta =
            (delta.reasoning_content as string | undefined) || (delta.reasoning as string | undefined) || ''
          if (typeof rDelta === 'string' && rDelta) {
            reasoning += rDelta
            emitReasoning(rDelta)
          }
          const text = delta.content
          if (typeof text === 'string' && text) {
            content += text
            emitText(text)
          } else if (Array.isArray(text)) {
            for (const part of text as { text?: string }[]) {
              if (part.text) {
                content += part.text
                emitText(part.text)
              }
            }
          }
          const tc = delta.tool_calls as
            | { index?: number; id?: string; function?: { name?: string; arguments?: string } }[]
            | undefined
          if (Array.isArray(tc)) {
            for (const c of tc) {
              const idx = c.index ?? 0
              const cur = calls.get(idx) || { id: '', name: '', args: '' }
              if (c.id) cur.id = c.id
              if (c.function?.name) cur.name += c.function.name
              if (c.function?.arguments) cur.args += c.function.arguments
              calls.set(idx, cur)
            }
          }
        }
        const u = json.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined
        if (u) usage = { input: Number(u.prompt_tokens || 0), output: Number(u.completion_tokens || 0) }
      },
      opts.signal,
      opts.idleTimeoutMs,
      opts.totalCapMs
    )
    const toolCalls: ToolCall[] = [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, v]) => v.name)
      .map(([i, v]) => ({ id: v.id || `call_${i}_${Date.now()}`, name: v.name, args: safeJson(v.args, { _raw: v.args }) }))
    return { content: stripDsmlArtifacts(content), reasoning: reasoning || undefined, toolCalls, usage }
  })
}

export async function complete(
  provider: FullProvider,
  messages: LLMMessage[],
  opts: { maxTokens?: number; signal?: AbortSignal } = {}
): Promise<string> {
  const result = await streamChat(provider, messages, [], opts)
  return result.content
}
