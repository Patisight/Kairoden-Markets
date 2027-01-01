const BJ_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
})

const BJ_DATETIME_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
})

function parseDate(v: unknown): Date | null {
  if (v == null || v === '') return null
  if (typeof v === 'number') {
    const d = new Date(v)
    return Number.isFinite(d.getTime()) ? d : null
  }
  if (v instanceof Date) {
    return Number.isFinite(v.getTime()) ? v : null
  }
  const s = String(v).trim()
  if (!s) return null
  // Naive SQLite timestamp ("YYYY-MM-DD HH:MM:SS" or "YYYY-MM-DDTHH:MM:SS" without zone) -> treat as UTC
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) {
    const d = new Date(s.replace(' ', 'T') + 'Z')
    return Number.isFinite(d.getTime()) ? d : null
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00+08:00`)
    return Number.isFinite(d.getTime()) ? d : null
  }
  const d = new Date(s)
  return Number.isFinite(d.getTime()) ? d : null
}

function clampNegZero(n: number): number {
  return Object.is(n, -0) || n === 0 ? 0 : n
}

function isThreeDecimalCode(code?: string): boolean {
  const c = String(code || '').trim().toLowerCase()
  if (!c) return false
  // ETFs/LOFs/funds & convertible bonds
  return /^(sh(50|51|52|56|58|110|111|113|118)|sz(15|16|18|123|127|128))/.test(c)
}

/** Beijing calendar date (YYYY-MM-DD), used for defaults and export filenames. */
export function bjToday(): string {
  const parts = BJ_DATE_FMT.formatToParts(new Date())
  const y = parts.find((p) => p.type === 'year')?.value || ''
  const m = parts.find((p) => p.type === 'month')?.value || ''
  const d = parts.find((p) => p.type === 'day')?.value || ''
  return `${y}-${m}-${d}`
}

export function num(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

export function fmtMoney(v: unknown, digits = 2): string {
  if (v == null || v === '') return '—'
  const raw = Number(v)
  if (!Number.isFinite(raw)) return '—'
  const rounded = Number(raw.toFixed(digits))
  const safe = clampNegZero(rounded)
  return safe.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export function fmtSigned(v: unknown, digits = 2): string {
  if (v == null || v === '') return '—'
  const raw = Number(v)
  if (!Number.isFinite(raw)) return '—'
  const rounded = Number(raw.toFixed(digits))
  const safe = clampNegZero(rounded)
  const s = Math.abs(safe).toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  return safe > 0 ? `+${s}` : safe < 0 ? `-${s}` : s
}

export function fmtPct(v: unknown, digits = 2, signed = true): string {
  if (v == null || v === '') return '—'
  const raw = Number(v)
  if (!Number.isFinite(raw)) return '—'
  const rounded = Number(raw.toFixed(digits))
  const safe = clampNegZero(rounded)
  const s = `${Math.abs(safe).toFixed(digits)}%`
  if (!signed) return s
  return safe > 0 ? `+${s}` : safe < 0 ? `-${s}` : s
}

export function fmtPp(v: unknown, digits = 2): string {
  if (v == null || v === '') return '—'
  const raw = Number(v)
  if (!Number.isFinite(raw)) return '—'
  const rounded = Number(raw.toFixed(digits))
  const safe = clampNegZero(rounded)
  const s = `${Math.abs(safe).toFixed(digits)}pp`
  return safe > 0 ? `+${s}` : safe < 0 ? `-${s}` : s
}

export function fmtPrice(v: unknown, code?: string): string {
  if (v == null || v === '') return '—'
  const n = Number(v)
  if (!Number.isFinite(n) || n === 0) return '—'
  if (isThreeDecimalCode(code) || Math.abs(n) < 1) return n.toFixed(3)
  return n.toFixed(2)
}

export function fmtIndex(v: unknown): string {
  if (v == null || v === '') return '—'
  const n = Number(v)
  if (!Number.isFinite(n) || n === 0) return '—'
  return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function fmtCost(v: unknown, code?: string): string {
  if (v == null || v === '') return '—'
  const n = Number(v)
  if (!Number.isFinite(n) || n === 0) return '—'
  if (isThreeDecimalCode(code) || Math.abs(n) < 20) {
    return n.toFixed(4).replace(/(\.\d{3})0$/, '$1')
  }
  return n.toFixed(4).replace(/(\.\d{2}\d*?)0+$/, '$1')
}

export function fmtQty(v: unknown): string {
  if (v == null || v === '') return '—'
  const n = Number(v)
  if (!Number.isFinite(n)) return '—'
  return Math.round(n).toLocaleString('zh-CN', { maximumFractionDigits: 0 })
}

export function fmtCompact(v: unknown): string {
  if (v == null || v === '') return '—'
  const raw = Number(v)
  if (!Number.isFinite(raw)) return '—'
  const n = clampNegZero(raw)
  const abs = Math.abs(n)
  if (abs >= 1e12) return `${(n / 1e12).toFixed(2)}万亿`
  if (abs >= 1e8) return `${(n / 1e8).toFixed(2)}亿`
  if (abs >= 1e4) return `${(n / 1e4).toFixed(2)}万`
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 0 })
}

export function fmtBytes(v: unknown): string {
  if (v == null || v === '') return '—'
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function fmtVolume(v: unknown): string {
  return fmtCompact(v)
}

export function fmtDateTime(v: unknown): string {
  if (v == null || v === '') return '—'
  const d = parseDate(v)
  if (!d) return String(v)
  const parts = BJ_DATETIME_FMT.formatToParts(d)
  const get = (type: string): string => parts.find((p) => p.type === type)?.value || '00'
  const hour = get('hour') === '24' ? '00' : get('hour')
  return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')}`
}

export function fmtDate(v: unknown): string {
  if (v == null || v === '') return '—'
  if (typeof v === 'string') {
    const s = v.trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  }
  const d = parseDate(v)
  if (!d) return String(v)
  const parts = BJ_DATE_FMT.formatToParts(d)
  const get = (type: string): string => parts.find((p) => p.type === type)?.value || '00'
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function timeAgo(v: unknown): string {
  if (v == null || v === '') return '—'
  const d = parseDate(v)
  if (!d) return String(v)
  const diff = Date.now() - d.getTime()
  if (diff < -30_000) return '即将'
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
  return fmtDate(d)
}

export function countdown(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '未安排'
  if (seconds <= 0) return '即将运行'
  if (seconds < 60) return '< 1 分钟'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (h >= 24) return `${Math.floor(h / 24)} 天 ${h % 24} 小时`
  if (h > 0) return `${h} 小时 ${m} 分`
  return `${m} 分钟`
}

export function pnlClass(v: unknown, eps = 0.00005): string {
  if (v == null || v === '') return 'flat'
  const n = Number(v)
  if (!Number.isFinite(n)) return 'flat'
  return n > eps ? 'up' : n < -eps ? 'down' : 'flat'
}

export function upDown(v: unknown, eps = 0.00005): string {
  if (v == null || v === '') return '—'
  const n = Number(v)
  if (!Number.isFinite(n)) return '—'
  return n > eps ? '▲' : n < -eps ? '▼' : '—'
}

export function shortCode(code: string): string {
  return String(code || '').replace(/^(sh|sz|bj|hk|us)/i, '').toUpperCase()
}

export function marketLabel(code: string | null | undefined): string {
  const c = String(code || '').trim().toLowerCase()
  if (c.startsWith('sh')) return '沪'
  if (c.startsWith('sz')) return '深'
  if (c.startsWith('bj')) return '北'
  if (c.startsWith('hk')) return '港'
  if (c.startsWith('us')) return '美'
  return ''
}

export function tagsOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String)
  if (typeof v === 'string') {
    const s = v.trim()
    if (!s) return []
    if (s.startsWith('[')) {
      try {
        const arr = JSON.parse(s)
        if (Array.isArray(arr)) return arr.map(String)
      } catch {
        /* ignore */
      }
    }
    return s.split(/[,，\s]+/).filter(Boolean)
  }
  return []
}

export function truncate(s: unknown, n = 120): string {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

export function dayLabel(ts: number): string {
  return fmtDate(ts)
}
