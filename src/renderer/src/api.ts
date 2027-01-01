export class ApiError extends Error {
  status: number
  code?: string

  constructor(message: string, status = 0, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function apiBase(): string {
  const injected = (window as unknown as { kairoden?: { apiBase?: string } }).kairoden?.apiBase
  if (injected) return injected.replace(/\/$/, '')
  const stored = localStorage.getItem('kairoden.apiBase')
  if (stored) return stored.replace(/\/$/, '')
  if (location.protocol.startsWith('http')) return location.origin
  return 'http://127.0.0.1:8010'
}

let memoryToken = ''

function safeSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null
  } catch {
    return null
  }
}

export function getToken(): string {
  const ss = safeSessionStorage()
  return ss?.getItem('kairoden.token') || memoryToken || localStorage.getItem('kairoden.token') || ''
}

export function isPersistentToken(): boolean {
  return !!localStorage.getItem('kairoden.token')
}

export function setToken(token: string, remember = true): void {
  const ss = safeSessionStorage()
  if (!token) {
    memoryToken = ''
    ss?.removeItem('kairoden.token')
    localStorage.removeItem('kairoden.token')
    try {
      void window.kairoden?.setToken('')
    } catch {
      /* browser/test fallback */
    }
    return
  }
  if (remember) {
    memoryToken = ''
    ss?.removeItem('kairoden.token')
    localStorage.setItem('kairoden.token', token)
    try {
      void window.kairoden?.setToken(token)
    } catch {
      /* browser/test fallback */
    }
  } else {
    // Session-only login: never persist to localStorage or Electron safeStorage.
    localStorage.removeItem('kairoden.token')
    memoryToken = token
    ss?.setItem('kairoden.token', token)
    try {
      void window.kairoden?.setToken('')
    } catch {
      /* browser/test fallback */
    }
  }
}

export async function hydrateToken(): Promise<void> {
  if (memoryToken || safeSessionStorage()?.getItem('kairoden.token')) return
  try {
    const persisted = await window.kairoden?.getToken?.()
    if (persisted) localStorage.setItem('kairoden.token', persisted)
  } catch {
    /* browser/test fallback */
  }
}

export async function api<T = unknown>(
  path: string,
  options: RequestInit & { raw?: boolean } = {}
): Promise<T> {
  const headers = new Headers(options.headers || {})
  const token = getToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  let res: Response
  try {
    res = await fetch(`${apiBase()}/api${path}`, { ...options, headers })
  } catch (e) {
    throw new ApiError(`无法连接本地数据服务：${(e as Error).message}`, 0, 'NETWORK')
  }
  if (res.status === 401) {
    setToken('')
    window.dispatchEvent(new CustomEvent('kairoden:unauthorized'))
  }
  const text = await res.text()
  let parsed: { ok?: boolean; data?: T; error?: string; code?: string } | null = null
  try {
    parsed = text ? (JSON.parse(text) as { ok?: boolean; data?: T; error?: string; code?: string }) : null
  } catch {
    if (!res.ok) throw new ApiError(text.slice(0, 300) || `请求失败 ${res.status}`, res.status)
    return text as unknown as T
  }
  if (!res.ok || parsed?.ok === false) {
    throw new ApiError(parsed?.error || `请求失败 ${res.status}`, res.status, parsed?.code)
  }
  return (parsed && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed) as T
}

export const get = <T = unknown>(path: string): Promise<T> => api<T>(path)

export const post = <T = unknown>(path: string, body?: unknown): Promise<T> =>
  api<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })

export const put = <T = unknown>(path: string, body?: unknown): Promise<T> =>
  api<T>(path, { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body) })

export const patch = <T = unknown>(path: string, body?: unknown): Promise<T> =>
  api<T>(path, { method: 'PATCH', body: body === undefined ? undefined : JSON.stringify(body) })

export const del = <T = unknown>(path: string): Promise<T> => api<T>(path, { method: 'DELETE' })

export interface AgentStreamEvent {
  type: string
  sessionId?: string
  text?: string
  delta?: string
  chars?: number
  tool?: string
  args?: unknown
  result?: string
  status?: string
  approvalId?: number
  usage?: { input: number; output: number }
  error?: string
  meta?: Record<string, unknown>
}

export interface ParsedAgentAttachment {
  name: string
  kind: 'pdf' | 'csv' | 'json' | 'markdown' | 'text'
  bytes: number
  chars: number
  encoding: string
  pages?: number
  text: string
  preview: string
  truncated: boolean
}

export interface AgentComposerAttachment {
  id: string
  name: string
  kind: string
  bytes: number
  chars: number
  text: string
  truncated?: boolean
  encoding?: string
  pages?: number
}

function handleUnauthorized(): void {
  setToken('')
  window.dispatchEvent(new CustomEvent('kairoden:unauthorized'))
}

function flushSSEBlock(block: string, onEvent: (e: AgentStreamEvent) => void): void {
  const dataLines = block
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trim())
  if (!dataLines.length) return
  try {
    onEvent(JSON.parse(dataLines.join('\n')) as AgentStreamEvent)
  } catch {
    /* ignore malformed */
  }
}

async function readSSEStream(res: Response, onEvent: (e: AgentStreamEvent) => void): Promise<void> {
  if (res.status === 401) {
    handleUnauthorized()
  }
  if (!res.ok || !res.body) {
    let msg = `请求失败 ${res.status}`
    try {
      const j = (await res.json()) as { error?: string }
      if (j.error) msg = j.error
    } catch {
      /* ignore */
    }
    throw new ApiError(msg, res.status)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      buffer += decoder.decode()
      break
    }
    buffer += decoder.decode(value, { stream: true })
    const blocks = buffer.split('\n\n')
    buffer = blocks.pop() || ''
    for (const block of blocks) flushSSEBlock(block, onEvent)
  }
  if (buffer.trim()) {
    for (const block of buffer.split('\n\n')) {
      if (block.trim()) flushSSEBlock(block, onEvent)
    }
  }
}

export async function streamPost(
  path: string,
  body: unknown,
  onEvent: (e: AgentStreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  const token = getToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  let res: Response
  try {
    res = await fetch(`${apiBase()}/api${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal
    })
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e
    throw new ApiError(`无法连接本地数据服务：${(e as Error).message}`, 0, 'NETWORK')
  }
  await readSSEStream(res, onEvent)
}

export async function streamGet(
  path: string,
  onEvent: (e: AgentStreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const headers = new Headers()
  const token = getToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  let res: Response
  try {
    res = await fetch(`${apiBase()}/api${path}`, {
      method: 'GET',
      headers,
      signal
    })
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e
    throw new ApiError(`无法连接本地数据服务：${(e as Error).message}`, 0, 'NETWORK')
  }
  await readSSEStream(res, onEvent)
}
