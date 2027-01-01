import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export function nowIso(): string {
  return new Date(Date.now() + 8 * 3600_000).toISOString().replace('Z', '+08:00')
}

export function bjDate(d: Date | number = new Date()): string {
  const t = new Date((typeof d === 'number' ? new Date(d) : d).getTime() + 8 * 3600_000)
  return t.toISOString().slice(0, 10)
}

export function bjDateTime(ts: number): string {
  return new Date(ts + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19)
}

export function today(): string {
  return bjDate(new Date())
}

export function round(n: number, digits = 2): number {
  const p = Math.pow(10, digits)
  return Math.round((n + Number.EPSILON) * p) / p
}

export function money(n: number): number {
  return round(n, 2)
}

export function uid(prefix = ''): string {
  return prefix + crypto.randomUUID()
}

export function sha256(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex')
}

export function estimateTokens(text: string): number {
  if (!text) return 0
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length
  return Math.ceil(cjk * 0.9 + (text.length - cjk) / 3.6)
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** Reject absolute paths, traversal, NUL, Windows illegal chars and reserve names. */
export function safeRelativePath(input: string): string {
  if (!input || typeof input !== 'string') throw new Error('路径为空')
  if (input.includes('\0')) throw new Error('非法路径')
  const p = input.replace(/\\/g, '/').replace(/^\/+/, '')
  if (/^[a-zA-Z]:/.test(p)) throw new Error('不允许绝对路径')
  const rawParts = p.split('/')
  const parts: string[] = []
  for (const seg of rawParts) {
    if (!seg || seg === '.') continue
    if (seg === '..') throw new Error('路径不允许包含 ..')
    if (/[<>:"|?*]/.test(seg)) throw new Error('路径包含非法字符')
    if (/[. ]$/.test(seg)) throw new Error('路径段不能以点或空格结尾')
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(seg)) throw new Error('保留文件名')
    parts.push(seg)
  }
  return parts.join('/')
}

export function isWithin(root: string, target: string): boolean {
  const base = path.resolve(root)
  const resolved = path.resolve(target)
  return resolved === base || resolved.startsWith(base + path.sep)
}

export function atomicWrite(file: string, data: string | Buffer): void {
  ensureDir(path.dirname(file))
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  fs.writeFileSync(tmp, data)
  let lastErr: unknown
  for (let i = 0; i < 5; i += 1) {
    try {
      fs.renameSync(tmp, file)
      return
    } catch (e) {
      lastErr = e
      const code = (e as NodeJS.ErrnoException).code
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break
      const waitEnd = Date.now() + 25 * (i + 1)
      while (Date.now() < waitEnd) {
        /* short synchronous backoff for Windows AV/file locks */
      }
    }
  }
  try {
    fs.rmSync(tmp, { force: true })
  } catch {
    /* ignore cleanup error */
  }
  throw lastErr
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

export function writeJson(file: string, value: unknown): void {
  atomicWrite(file, JSON.stringify(value, null, 2))
}

export function listFilesRecursive(root: string, exclude: string[] = []): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (exclude.includes(e.name)) continue
      const full = path.join(dir, e.name)
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) walk(full)
      else if (e.isFile()) out.push(full)
    }
  }
  walk(root)
  return out
}

export function parseTags(input: unknown): string[] {
  if (Array.isArray(input)) return input.map((x) => String(x).replace(/^#/, '').trim()).filter(Boolean)
  if (typeof input === 'string') {
    return input
      .split(/[,，\s]+/)
      .map((x) => x.replace(/^#/, '').trim())
      .filter(Boolean)
  }
  return []
}

export function csvEscape(v: unknown): string {
  const s = v == null ? '' : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function toCsv(rows: Record<string, unknown>[], headers?: string[]): string {
  const cols = headers || (rows[0] ? Object.keys(rows[0]) : [])
  const lines = [cols.map(csvEscape).join(',')]
  for (const r of rows) lines.push(cols.map((c) => csvEscape(r[c])).join(','))
  return '\ufeff' + lines.join('\r\n')
}

export function safeJsonParse<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback
  try {
    return JSON.parse(s) as T
  } catch {
    return fallback
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}
