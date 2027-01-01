import dns from 'node:dns/promises'
import net from 'node:net'

function codePointToString(code: number): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ' '
  try {
    return String.fromCodePoint(code)
  } catch {
    return ' '
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => codePointToString(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => codePointToString(Number(dec)))
}

export function htmlToText(html: string): string {
  let s = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  s = s
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(tr|p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
  s = decodeHtmlEntities(s)
  return s
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function ipv4FromMappedIpv6(low: string): string | null {
  const marker = low.lastIndexOf(':ffff:')
  if (marker < 0) return null
  const tail = low.slice(marker + 6)
  if (net.isIPv4(tail)) return tail
  const groups = tail.split(':').filter(Boolean)
  if (groups.length !== 2) return null
  const hi = Number.parseInt(groups[0], 16)
  const lo = Number.parseInt(groups[1], 16)
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
}

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number)
    if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true
    if (p[0] === 169 && p[1] === 254) return true
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true
    if (p[0] === 192 && p[1] === 168) return true
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true
    if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true
    if (p[0] === 192 && p[1] === 0 && (p[2] === 0 || p[2] === 2)) return true
    if (p[0] === 198 && p[1] === 51 && p[2] === 100) return true
    if (p[0] === 203 && p[1] === 0 && p[2] === 113) return true
    if (p[0] === 192 && p[1] === 88 && p[2] === 99) return true
    if (p[0] >= 240) return true
    if (p[0] >= 224) return true
    return false
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase()
    const mapped = ipv4FromMappedIpv6(low)
    if (mapped && net.isIPv4(mapped)) return isPrivateIp(mapped)
    return (
      low === '::1' ||
      low === '::' ||
      low.startsWith('fc') ||
      low.startsWith('fd') ||
      low.startsWith('fe80') ||
      low.startsWith('ff') ||
      low.startsWith('64:ff9b:') ||
      low.startsWith('0064:ff9b:')
    )
  }
  return true
}

export async function assertPublicUrl(raw: string): Promise<URL> {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new Error('URL 无效')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只允许 http/https')
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('不允许访问本地地址')
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('不允许访问内网地址')
    return u
  }
  const addrs = await dns.lookup(host, { all: true }).catch(() => [])
  if (!addrs.length) throw new Error('域名解析失败')
  // Allow TUN/Fake-IP proxy ranges (RFC 2544: 198.18.0.0/15) only when resolving
  // public domain names (literal 198.18.x.x URLs and all RFC1918/loopback/metadata
  // ranges remain strictly blocked).
  const isFakeIp = (ip: string): boolean => {
    if (!net.isIPv4(ip)) return false
    const p = ip.split('.').map(Number)
    return p[0] === 198 && (p[1] === 18 || p[1] === 19)
  }
  if (addrs.some((a) => isPrivateIp(a.address) && !isFakeIp(a.address))) {
    throw new Error('不允许访问内网地址')
  }
  return u
}

/** Follow redirects manually so every hop is validated before the request is sent. */
export async function fetchPublic(raw: string, init: Omit<RequestInit, 'redirect'>): Promise<Response> {
  let current = await assertPublicUrl(raw)
  for (let hop = 0; hop < 5; hop += 1) {
    const res = await fetch(current, { ...init, redirect: 'manual' })
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location')
      await res.body?.cancel().catch(() => undefined)
      if (!location) return res
      current = await assertPublicUrl(new URL(location, current).toString())
      continue
    }
    return res
  }
  throw new Error('重定向次数过多')
}

const MAX_RETRIES = 2
const RETRYABLE_STATUS = new Set([429, 502, 503, 504])
const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT'
])

function abortError(): Error {
  const err = new Error('操作已取消')
  err.name = 'AbortError'
  return err
}

function isTransientNetworkError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; message?: unknown; cause?: { code?: unknown; message?: unknown } }
  const code = typeof e.code === 'string' ? e.code : typeof e.cause?.code === 'string' ? e.cause.code : ''
  if (code && RETRYABLE_CODES.has(code)) return true
  const message = `${typeof e.message === 'string' ? e.message : ''} ${
    typeof e.cause?.message === 'string' ? e.cause.message : ''
  }`.toLowerCase()
  return (
    message.includes('socket hang up') ||
    message.includes('econnreset') ||
    message.includes('network error') ||
    message.includes('fetch failed')
  )
}

function backoffMs(attempt: number): number {
  const base = 250 * 2 ** attempt
  return Math.round(base * (0.5 + Math.random() * 0.5))
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = (): void => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      cleanup()
      reject(abortError())
    }
    timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function fetchWithRetry(
  url: string,
  init: Omit<RequestInit, 'signal'>,
  timeout: number,
  signal?: AbortSignal
): Promise<Response> {
  let lastError: unknown
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    if (signal?.aborted) throw abortError()
    const controller = new AbortController()
    const onAbort = (): void => controller.abort()
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const res = await fetch(url, { ...init, signal: controller.signal })
      if (RETRYABLE_STATUS.has(res.status) && attempt < MAX_RETRIES) {
        lastError = new Error(`数据源返回 ${res.status}`)
        await res.body?.cancel().catch(() => undefined)
        await sleepWithSignal(backoffMs(attempt), signal)
        continue
      }
      return res
    } catch (err) {
      if (signal?.aborted) throw abortError()
      lastError = err
      const timedOut = controller.signal.aborted
      if ((!timedOut && !isTransientNetworkError(err)) || attempt >= MAX_RETRIES) throw err
      await sleepWithSignal(backoffMs(attempt), signal)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

const MAX_RESPONSE_BYTES = 10 * 1024 * 1024

async function readResponseTextBounded(
  res: Response,
  timeout: number,
  signal?: AbortSignal,
  maxBytes = MAX_RESPONSE_BYTES
): Promise<string> {
  if (signal?.aborted) throw abortError()
  const declared = Number(res.headers.get('content-length') || 0)
  if (declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined)
    throw new Error(`响应体积过大（>${Math.round(maxBytes / 1024 / 1024)}MB）`)
  }
  let timer: NodeJS.Timeout | undefined
  let onAbort: (() => void) | undefined
  const guard = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      void res.body?.cancel().catch(() => undefined)
      reject(new Error(`读取响应体超时（>${Math.round(timeout / 1000)}s）`))
    }, timeout)
    timer.unref?.()
    if (signal) {
      onAbort = () => {
        void res.body?.cancel().catch(() => undefined)
        reject(abortError())
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
  })
  const reader = res.body?.getReader()
  if (!reader) {
    if (timer) clearTimeout(timer)
    if (onAbort && signal) signal.removeEventListener('abort', onAbort)
    return Promise.race([res.text(), guard])
  }
  try {
    const chunks: Uint8Array[] = []
    let total = 0
    const work = (async (): Promise<string> => {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new Error(`响应体积过大（>${Math.round(maxBytes / 1024 / 1024)}MB）`)
        }
        chunks.push(value)
      }
      return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8')
    })()
    return await Promise.race([work, guard])
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort && signal) signal.removeEventListener('abort', onAbort)
  }
}

export async function fetchJson<T>(
  url: string,
  referer: string,
  timeout = 12000,
  signal?: AbortSignal
): Promise<T> {
  const res = await fetchWithRetry(
    url,
    {
      headers: {
        'User-Agent': 'Mozilla/5.0 KairodenMarkets/0.1',
        Referer: referer,
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6'
      }
    },
    timeout,
    signal
  )
  if (!res.ok) throw new Error(`数据源返回 ${res.status}`)
  const text = await readResponseTextBounded(res, timeout, signal)
  return JSON.parse(text) as T
}

export async function fetchText(
  url: string,
  referer: string,
  timeout = 8000,
  signal?: AbortSignal
): Promise<string> {
  const res = await fetchWithRetry(
    url,
    {
      headers: {
        'User-Agent': 'Mozilla/5.0 KairodenMarkets/0.1',
        Referer: referer,
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
        Accept: 'text/html,application/xhtml+xml,*/*'
      }
    },
    timeout,
    signal
  )
  if (!res.ok) throw new Error(`搜索源返回 ${res.status}`)
  return readResponseTextBounded(res, timeout, signal)
}

export function stripEm(s: string): string {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

export function marketPrefix(code: string): string {
  return code.startsWith('sh') ? 'SH' : code.startsWith('sz') ? 'SZ' : code.startsWith('bj') ? 'BJ' : 'SH'
}
