import { reactive } from 'vue'
import { ApiError, api, get, getToken, hydrateToken, isPersistentToken, post, setToken } from './api'
import { applyLocale, t } from './i18n'

export interface Toast {
  id: number
  type: 'info' | 'success' | 'error' | 'warn'
  message: string
  ttl: number
}

export interface ConfirmState {
  open: boolean
  title: string
  message: string
  confirmText: string
  cancelText: string
  danger: boolean
  resolve: ((v: boolean) => void) | null
}

interface OverlayEntry {
  id: string
  priority: number
  seq: number
  close: () => void
}

export interface AppState {
  ready: boolean
  loading: boolean
  setupRequired: boolean
  authStatus: Record<string, unknown> | null
  user: { id: number; username: string; displayName: string; role: string } | null
  settings: Record<string, any> | null
  overview: Record<string, any> | null
  toasts: Toast[]
  confirm: ConfirmState
  searchOpen: boolean
  sidebarCollapsed: boolean
  theme: string
  fontScale: number
  locale: 'zh-CN' | 'en-US'
  error: string
  overviewError: string
  providers: Record<string, any>[]
  agentRunningCount: number
}

export const state = reactive<AppState>({
  ready: false,
  loading: false,
  setupRequired: false,
  authStatus: null,
  user: null,
  settings: null,
  overview: null,
  toasts: [],
  confirm: { open: false, title: '', message: '', confirmText: t('common.confirm'), cancelText: t('common.cancel'), danger: false, resolve: null },
  searchOpen: false,
  sidebarCollapsed: localStorage.getItem('kairoden.sidebarCollapsed') === '1',
  theme: localStorage.getItem('kairoden.theme') || 'gold',
  fontScale: Number(localStorage.getItem('kairoden.fontScale') || 100),
  locale: (localStorage.getItem('kairoden.locale') === 'en-US' ? 'en-US' : 'zh-CN'),
  error: '',
  overviewError: '',
  providers: [],
  agentRunningCount: 0
})

const MAX_TOASTS = 5
let toastId = 0
const toastTimers = new Map<number, number>()

export function dismissToast(id: number): void {
  const t = toastTimers.get(id)
  if (t !== undefined) {
    window.clearTimeout(t)
    toastTimers.delete(id)
  }
  const i = state.toasts.findIndex((item) => item.id === id)
  if (i >= 0) state.toasts.splice(i, 1)
}

export function toast(message: string, type: Toast['type'] = 'info', ttl = 3800): void {
  while (state.toasts.length >= MAX_TOASTS) {
    const oldest = state.toasts[0]
    if (oldest) dismissToast(oldest.id)
    else break
  }
  const id = ++toastId
  state.toasts.push({ id, type, message, ttl })
  const timer = window.setTimeout(() => dismissToast(id), ttl)
  toastTimers.set(id, timer)
}

// ---------------- overlay stack (LIFO with priority) ----------------
// Priority convention: ConfirmHost 140 > DeepReportModal 110 > GlobalSearch 100 > Modal 90
const activeOverlayStack = reactive<OverlayEntry[]>([])
let overlaySeq = 0

export function pushOverlay(id: string, close: () => void, priority = 90): void {
  removeOverlay(id)
  activeOverlayStack.push({ id, priority, seq: ++overlaySeq, close })
}

export function removeOverlay(id: string): void {
  const idx = activeOverlayStack.findIndex((item) => item.id === id)
  if (idx >= 0) activeOverlayStack.splice(idx, 1)
}

export function isTopOverlay(id: string): boolean {
  if (!activeOverlayStack.length) return false
  let top = activeOverlayStack[0]
  for (let i = 1; i < activeOverlayStack.length; i++) {
    const cur = activeOverlayStack[i]
    if (cur.priority > top.priority || (cur.priority === top.priority && cur.seq > top.seq)) {
      top = cur
    }
  }
  return top.id === id
}

export function hasOpenOverlay(): boolean {
  return activeOverlayStack.length > 0
}

export function closeTopOverlay(): boolean {
  if (!activeOverlayStack.length) return false
  let topIdx = 0
  for (let i = 1; i < activeOverlayStack.length; i++) {
    const cur = activeOverlayStack[i]
    const top = activeOverlayStack[topIdx]
    if (cur.priority > top.priority || (cur.priority === top.priority && cur.seq > top.seq)) {
      topIdx = i
    }
  }
  const [entry] = activeOverlayStack.splice(topIdx, 1)
  entry?.close()
  return !!entry
}

export function confirmDialog(opts: {
  title: string
  message: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
}): Promise<boolean> {
  if (state.confirm.resolve) {
    const prev = state.confirm.resolve
    state.confirm.resolve = null
    prev(false)
  }
  return new Promise((resolve) => {
    state.confirm = {
      open: true,
      title: opts.title,
      message: opts.message,
      confirmText: opts.confirmText || t('common.confirm'),
      cancelText: opts.cancelText || t('common.cancel'),
      danger: !!opts.danger,
      resolve
    }
  })
}

export function resolveConfirm(v: boolean): void {
  const r = state.confirm.resolve
  state.confirm.open = false
  state.confirm.resolve = null
  r?.(v)
}

export function applyUi(): void {
  const ui = (state.settings?.ui || {}) as Record<string, unknown>
  const theme = String(ui.theme || state.theme || 'gold')
  const rawScale = Number(ui.fontScale || state.fontScale || 100)
  const fontScale = Number.isFinite(rawScale) ? Math.max(85, Math.min(130, rawScale)) : 100
  state.theme = theme
  state.fontScale = fontScale
  if (ui.locale === 'zh-CN' || ui.locale === 'en-US') {
    state.locale = applyLocale(ui.locale)
  } else {
    state.locale = applyLocale(state.locale)
  }
  document.documentElement.dataset.theme = theme
  document.documentElement.style.setProperty('--font-scale', String(fontScale / 100))
  document.documentElement.style.fontSize = `${16 * (fontScale / 100)}px`
  localStorage.setItem('kairoden.theme', theme)
  localStorage.setItem('kairoden.fontScale', String(fontScale))
  if (typeof ui.sidebarCollapsed === 'boolean') {
    state.sidebarCollapsed = ui.sidebarCollapsed
    localStorage.setItem('kairoden.sidebarCollapsed', ui.sidebarCollapsed ? '1' : '0')
  }
}

export async function saveUi(patch: Record<string, unknown>): Promise<void> {
  const cur = (state.settings?.ui || {}) as Record<string, unknown>
  const next = { ...cur, ...patch }
  if (state.settings) state.settings.ui = next
  applyUi()
  try {
    await api('/settings/ui', { method: 'PUT', body: JSON.stringify(next) })
  } catch {
    /* local-only fallback */
  }
}

export async function setAppLocale(next: 'zh-CN' | 'en-US'): Promise<void> {
  state.locale = applyLocale(next)
  await saveUi({ locale: state.locale })
}

export function toggleSidebar(): void {
  state.sidebarCollapsed = !state.sidebarCollapsed
  localStorage.setItem('kairoden.sidebarCollapsed', state.sidebarCollapsed ? '1' : '0')
  void saveUi({ sidebarCollapsed: state.sidebarCollapsed })
}

export function syncHeartbeatEnabled(enabled: boolean, patch?: Record<string, unknown>): void {
  const nextPatch = { ...(patch || {}), enabled }
  if (state.settings) {
    state.settings.heartbeat = { ...(state.settings.heartbeat || {}), ...nextPatch }
  }
  if (state.overview) {
    state.overview.heartbeat = { ...(state.overview.heartbeat || {}), ...nextPatch }
  }
}

export async function init(): Promise<void> {
  state.loading = true
  state.error = ''
  try {
    await hydrateToken()
    const status = await get<Record<string, unknown>>('/auth/status')
    state.authStatus = status
    state.setupRequired = !!status.setupRequired
    if (!state.setupRequired && getToken()) {
      try {
        await loadMe()
        // Sliding session: only extend persisted ("keep me logged in") tokens.
        if (isPersistentToken()) {
          try {
            const r = await post<{ token: string }>('/auth/refresh')
            if (r.token) setToken(r.token, true)
          } catch {
            /* keep the current token */
          }
        }
        await loadCore()
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 401) state.error = (e as Error).message
        setToken('')
        state.user = null
      }
    }
  } catch (e) {
    state.error = (e as Error).message
  } finally {
    state.loading = false
    state.ready = true
  }
}

async function loadMe(): Promise<void> {
  state.user = await get('/me')
}

export async function loadCore(): Promise<void> {
  const [settings, overview] = await Promise.all([
    get<Record<string, any>>('/settings'),
    get<Record<string, any>>('/overview')
  ])
  state.settings = settings
  state.providers = (settings.providers as Record<string, any>[]) || []
  state.overview = overview
  applyUi()
}

export async function refreshOverview(): Promise<void> {
  try {
    state.overview = await get('/overview')
    state.overviewError = ''
  } catch (e) {
    state.overviewError = (e as Error).message || t('overview.refreshFailed')
  }
}

export async function refreshSettings(): Promise<void> {
  try {
    const settings = await get<Record<string, any>>('/settings')
    state.settings = settings
    state.providers = (settings.providers as Record<string, any>[]) || []
  } catch {
    /* ignore */
  }
}

export async function login(username: string, password: string, remember = true): Promise<void> {
  const result = await post<{ token: string; user: AppState['user'] }>('/auth/login', { username, password, remember })
  setToken(result.token, remember)
  state.user = result.user
  state.setupRequired = false
  state.error = ''
  state.overviewError = ''
  await loadCore()
  toast(t('auth.loggedIn'), 'success')
}

export async function setup(payload: Record<string, unknown>): Promise<Record<string, any>> {
  const result = await post<Record<string, any>>('/auth/setup', payload)
  if (result.token) setToken(result.token)
  if (result.user) state.user = result.user
  state.setupRequired = false
  state.error = ''
  state.overviewError = ''
  await loadCore()
  return result
}

function resetSessionState(): void {
  if (state.confirm.resolve) resolveConfirm(false)
  state.user = null
  state.settings = null
  state.overview = null
  state.providers = []
  state.searchOpen = false
  state.agentRunningCount = 0
  state.overviewError = ''
  activeOverlayStack.splice(0)
}

export function logout(): void {
  setToken('')
  state.error = ''
  resetSessionState()
}

window.addEventListener('kairoden:unauthorized', () => {
  resetSessionState()
  state.error = t('auth.expired')
})
