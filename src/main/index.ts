import { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, net, powerMonitor, powerSaveBlocker, screen, shell, systemPreferences } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import zlib from 'node:zlib'
import { createServer, RunningServer } from '../server/server'
import { isAllowedAssetUrl, isSafeWindowsInstallerName } from '../server/updater'
import {
  AppConfig,
  createPaths,
  DB_FILE_NAME,
  defaultDataRoot,
  resolveDataRootInfo,
  resolveDbPath
} from '../server/config'
import { setLlmFetch } from '../server/llm'

let mainWindow: BrowserWindow | null = null
let splashWindow: BrowserWindow | null = null
let tray: Tray | null = null
let running: RunningServer | null = null
let quitting = false
let shutdownInFlight = false
let shutdownComplete = false
let lastNotificationId = 0
let notificationTimer: NodeJS.Timeout | null = null
let powerBlockerId: number | null = null
let powerBlockerTimer: NodeJS.Timeout | null = null
let pendingShow = false
let appLoaded = false
let loadAttempts = 0
let renderCrashCount = 0
let gpuCrashCount = 0
let gpuRelaunching = false
let gpuDisabled = false
let loadRetryTimer: NodeJS.Timeout | null = null
let loadWatchdogTimer: NodeJS.Timeout | null = null
let activeAppUrl = ''
const startupMs = Date.now()
const MAX_LOAD_RETRIES = 4
const MAX_RENDER_CRASHES = 2
const DESKTOP_LOG_MAX_BYTES = 512 * 1024

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'utf8')

const isDev = !app.isPackaged
const isAutoStartLaunch = process.argv.includes('--autostart') || process.argv.includes('--hidden')
const appVersion = app.getVersion()
type AppLocale = 'zh-CN' | 'en-US'
let currentLocale: AppLocale = 'zh-CN'

function normalizeAppLocale(raw: unknown): AppLocale {
  return String(raw || '').trim().toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN'
}

function appBrandName(loc: AppLocale = currentLocale): string {
  return loc === 'en-US' ? 'Kairoden Markets' : '泊见投研'
}

function trayCopy(loc: AppLocale = currentLocale) {
  return loc === 'en-US'
    ? { open: 'Open Kairoden Markets', heartbeat: 'Run Heartbeat', quit: 'Quit', edit: 'Edit', view: 'View', window: 'Window' }
    : { open: '打开 泊见投研', heartbeat: '立即心跳', quit: '退出', edit: '编辑', view: '视图', window: '窗口' }
}

function stateFile(): string {
  return path.join(app.getPath('userData'), 'window-state.json')
}

function loadBounds(): { width: number; height: number; x?: number; y?: number } {
  try {
    const b = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as { width: number; height: number; x: number; y: number }
    if (b.width >= 1000 && b.height >= 650) {
      const displays = screen.getAllDisplays()
      const visible = displays.some((d) => {
        const w = d.workArea
        return b.x != null && b.y != null && b.x < w.x + w.width - 100 && b.y < w.y + w.height - 100 && b.x + 200 > w.x && b.y + 100 > w.y
      })
      if (visible) return b
      return { width: b.width, height: b.height }
    }
  } catch {
    /* default */
  }
  return { width: 1440, height: 920 }
}

function saveBounds(): void {
  if (!mainWindow) return
  if (mainWindow.isMaximized() || mainWindow.isMinimized()) return
  const b = mainWindow.getBounds()
  try {
    fs.writeFileSync(stateFile(), JSON.stringify(b))
  } catch {
    /* ignore */
  }
}

function trayIcon(): Electron.NativeImage {
  const isWin = process.platform === 'win32'
  const candidates = isWin
    ? [
        path.join(process.resourcesPath, 'icon.ico'),
        path.join(app.getAppPath(), 'build/icon.ico'),
        path.join(process.resourcesPath, 'icon.png'),
        path.join(app.getAppPath(), 'build/icon.png')
      ]
    : [
        path.join(app.getAppPath(), 'out/renderer/trayTemplate.png'),
        path.join(app.getAppPath(), 'build/icon.png')
      ]
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const img = nativeImage.createFromPath(p)
        if (!img.isEmpty()) {
          if (!isWin && p.includes('trayTemplate')) img.setTemplateImage(true)
          return img
        }
      }
    } catch {
      /* try next candidate */
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7" fill="none" stroke="${isWin ? '#d3ae5e' : '#111'}" stroke-width="2"/><path d="M9 4l1.5 3.2 3.5.4-2.6 2.4.7 3.5L9 11.8 6.9 13.5l.7-3.5L5 7.6l3.5-.4z" fill="${isWin ? '#d3ae5e' : '#111'}"/></svg>`
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)
}

/**
 * A database restore requested from the UI is applied on the next launch, before
 * the SQLite connection is opened. The previous database is kept as a safety copy.
 */
let startupDataRoot = ''

function desktopLogPath(): string {
  const root = startupDataRoot || defaultDataRoot('KairodenMarkets')
  return path.join(root, 'logs', 'desktop.log')
}

function desktopLog(level: 'INFO' | 'WARN' | 'ERROR', event: string, detail?: unknown): void {
  try {
    const file = desktopLogPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > DESKTOP_LOG_MAX_BYTES) {
        const oldFile = `${file}.old`
        if (fs.existsSync(oldFile)) fs.rmSync(oldFile, { force: true })
        fs.renameSync(file, oldFile)
      }
    } catch {
      /* ignore rotation failure */
    }
    const extra = detail === undefined ? '' : ` ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`
    fs.appendFileSync(file, `[${new Date().toISOString()}] [${level}] ${event}${extra}\n`, 'utf8')
  } catch {
    /* logging is best-effort */
  }
}

interface BootPrefs {
  locale?: AppLocale
  startMinimized?: boolean
}

function bootPrefsFile(): string {
  return path.join(app.getPath('userData'), 'boot-prefs.json')
}

function readBootPrefs(): BootPrefs {
  try {
    const raw = JSON.parse(fs.readFileSync(bootPrefsFile(), 'utf8')) as BootPrefs
    return {
      locale: raw.locale ? normalizeAppLocale(raw.locale) : 'zh-CN',
      startMinimized: raw.startMinimized === true
    }
  } catch {
    return { locale: 'zh-CN', startMinimized: false }
  }
}

function writeBootPrefs(patch: BootPrefs): void {
  try {
    const next = { ...readBootPrefs(), ...patch }
    fs.mkdirSync(path.dirname(bootPrefsFile()), { recursive: true })
    fs.writeFileSync(bootPrefsFile(), JSON.stringify(next), 'utf8')
  } catch {
    /* ignore */
  }
}

function gpuFallbackFile(): string {
  return path.join(app.getPath('userData'), 'gpu-fallback.json')
}

function readGpuFallback(): { disabled?: boolean; reason?: string } | null {
  try {
    return JSON.parse(fs.readFileSync(gpuFallbackFile(), 'utf8')) as { disabled?: boolean; reason?: string }
  } catch {
    return null
  }
}

function writeGpuFallback(reason: string, exitCode?: number): void {
  try {
    fs.mkdirSync(path.dirname(gpuFallbackFile()), { recursive: true })
    fs.writeFileSync(
      gpuFallbackFile(),
      JSON.stringify({
        disabled: true,
        reason,
        exitCode,
        appVersion,
        electron: process.versions.electron,
        at: new Date().toISOString()
      }),
      'utf8'
    )
  } catch {
    /* ignore */
  }
}

// Configure hardware acceleration BEFORE app.whenReady().
{
  const forceEnable = process.argv.includes('--enable-gpu')
  const forceDisable = process.argv.includes('--disable-gpu') || process.env.KAIRODEN_DISABLE_GPU === '1'
  const fallback = forceEnable ? null : readGpuFallback()
  if (forceDisable || fallback?.disabled) {
    gpuDisabled = true
    app.disableHardwareAcceleration()
    desktopLog('WARN', 'gpu.disabled', {
      source: forceDisable ? 'flag-or-env' : 'auto-fallback',
      reason: fallback?.reason || 'explicit'
    })
  }
}

function kairodenLogoSvg(size = 56): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs>
      <linearGradient id="km-sp-bg" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#171b24"/><stop offset="1" stop-color="#0b0e14"/></linearGradient>
      <linearGradient id="km-sp-g" x1="16" y1="14" x2="42" y2="50" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#e5c577"/><stop offset="1" stop-color="#b98f3f"/></linearGradient>
      <linearGradient id="km-sp-gl" x1="22" y1="15" x2="52" y2="45" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#f7e2a8"/><stop offset="1" stop-color="#d8b25e"/></linearGradient>
    </defs>
    <rect x="2.5" y="2.5" width="59" height="59" rx="16" fill="url(#km-sp-bg)" stroke="#dfc27a" stroke-opacity="0.72" stroke-width="2"/>
    <rect x="15.5" y="15.5" width="6.2" height="33" rx="2.2" fill="url(#km-sp-g)"/>
    <path d="M21.7 31.2L36.5 15.5H43.4L27.2 32.8H21.7V31.2Z" fill="url(#km-sp-gl)"/>
    <path d="M26.2 29.8H32.2L43.6 48.5H36.6L26.2 29.8Z" fill="url(#km-sp-g)"/>
    <path d="M36 37.5L41.6 32.2L45 35.1L50.8 27.6" stroke="url(#km-sp-gl)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="51.2" cy="27.2" r="2.9" fill="url(#km-sp-gl)"/>
  </svg>`
}

function escapeHtml(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function splashDataUrl(loc: AppLocale): string {
  const title = loc === 'en-US' ? 'Kairoden Markets' : '泊见投研'
  const status = loc === 'en-US' ? 'Starting local data service & cognitive index…' : '正在启动本地数据服务与认知索引…'
  const html = `<!doctype html><html lang="${loc}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
    html,body{margin:0;height:100%;background:#0c0f14;color:#e9e7e1;font-family:"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",-apple-system,sans-serif;overflow:hidden;user-select:none;-webkit-app-region:drag}
    .wrap{height:100%;box-sizing:border-box;border:1px solid rgba(223,194,122,.22);border-radius:14px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:radial-gradient(circle at 50% 38%,rgba(211,174,94,.11),transparent 62%),#0c0f14}
    .title{font-size:18px;font-weight:600;letter-spacing:.06em;color:#e9e7e1}
    .status{display:inline-flex;align-items:center;gap:9px;font-size:12.5px;color:#9aa3b2}
    .ring{width:14px;height:14px;border-radius:999px;border:2px solid rgba(211,174,94,.24);border-top-color:#d3ae5e;animation:spin .8s linear infinite}
    @keyframes spin{to{transform:rotate(360deg)}}
  </style></head><body><div class="wrap">${kairodenLogoSvg(58)}<div class="title">${escapeHtml(title)}</div><div class="status"><span class="ring"></span><span>${escapeHtml(status)}</span></div></div></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

function loadErrorDataUrl(loc: AppLocale, targetUrl: string, reason: string): string {
  const isEn = loc === 'en-US'
  const title = isEn ? 'Unable to load workspace' : '工作区加载失败'
  const desc = isEn
    ? 'The local interface failed to render after several automatic retries. Your personal data is safe.'
    : '本地界面在多次自动重试后仍未能完成加载，你的个人数据完好无损。'
  const retryText = isEn ? 'Reload Workspace' : '重新加载'
  const hint = isEn
    ? 'Diagnostic log: %APPDATA%\\KairodenMarkets\\logs\\desktop.log'
    : '诊断日志：%APPDATA%\\KairodenMarkets\\logs\\desktop.log'
  const safeTarget = escapeHtml(targetUrl)
  const safeReason = escapeHtml(reason.slice(0, 260))
  const html = `<!doctype html><html lang="${loc}"><head><meta charset="utf-8"><title>${escapeHtml(appBrandName(loc))}</title><style>
    html,body{margin:0;height:100%;background:#0c0f14;color:#e9e7e1;font-family:"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",-apple-system,sans-serif}
    .wrap{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:32px;box-sizing:border-box;text-align:center}
    h1{margin:4px 0 0;font-size:20px;font-weight:600}
    p{margin:0;max-width:460px;font-size:13.5px;line-height:1.65;color:#9aa3b2}
    .code{font-family:ui-monospace,Consolas,monospace;font-size:12px;color:#d3ae5e;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);padding:8px 12px;border-radius:8px;max-width:540px;word-break:break-word}
    .btn{margin-top:6px;display:inline-flex;align-items:center;justify-content:center;padding:9px 22px;border-radius:8px;background:#d3ae5e;color:#17120a;text-decoration:none;font-weight:600;font-size:13.5px}
    .hint{font-size:12px;color:#848e9f}
  </style></head><body><div class="wrap">${kairodenLogoSvg(54)}<h1>${escapeHtml(title)}</h1><p>${escapeHtml(desc)}</p><div class="code">${safeReason}</div><a class="btn" href="${safeTarget}">${escapeHtml(retryText)}</a><div class="hint">${escapeHtml(hint)}</div></div></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

function clearLoadTimers(): void {
  if (loadRetryTimer) {
    clearTimeout(loadRetryTimer)
    loadRetryTimer = null
  }
  if (loadWatchdogTimer) {
    clearTimeout(loadWatchdogTimer)
    loadWatchdogTimer = null
  }
}

function closeSplash(): void {
  if (!splashWindow) return
  const s = splashWindow
  splashWindow = null
  try {
    if (!s.isDestroyed()) s.destroy()
  } catch {
    /* ignore */
  }
}

function showActiveWindow(): void {
  const target = mainWindow && !mainWindow.isDestroyed() ? mainWindow : splashWindow && !splashWindow.isDestroyed() ? splashWindow : null
  if (!target) {
    pendingShow = true
    return
  }
  if (target.isMinimized()) target.restore()
  target.show()
  target.focus()
}

function createSplashWindow(loc: AppLocale): void {
  if (splashWindow && !splashWindow.isDestroyed()) return
  const isWin = process.platform === 'win32'
  const win = new BrowserWindow({
    width: 420,
    height: 280,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    center: true,
    show: false,
    backgroundColor: '#0c0f14',
    title: appBrandName(loc),
    ...(isWin
      ? {
          icon: path.join(
            fs.existsSync(path.join(process.resourcesPath, 'icon.ico'))
              ? process.resourcesPath
              : path.join(app.getAppPath(), 'build'),
            'icon.ico'
          )
        }
      : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  splashWindow = win
  let splashShown = false
  const showSplash = (): void => {
    if (splashShown || win.isDestroyed() || appLoaded || mainWindow?.isVisible()) return
    splashShown = true
    win.show()
  }
  const fallback = setTimeout(showSplash, 220)
  win.once('ready-to-show', () => {
    clearTimeout(fallback)
    showSplash()
  })
  win.once('closed', () => {
    clearTimeout(fallback)
    if (splashWindow === win) splashWindow = null
  })
  void win.loadURL(splashDataUrl(loc)).catch(() => {
    /* fallback timer handled */
  })
}

function applyPendingRestore(): void {
  const dataRoot = path.resolve(startupDataRoot)
  if (!path.isAbsolute(dataRoot) || dataRoot === path.parse(dataRoot).root) {
    console.error('applyPendingRestore: invalid data root')
    return
  }
  const pointer = path.join(dataRoot, 'pending-restore.json')
  if (path.dirname(pointer) !== dataRoot) return
  if (!fs.existsSync(pointer)) return
  let tmpFile = ''
  try {
    const cfg = JSON.parse(fs.readFileSync(pointer, 'utf8')) as { dbFile?: string; backupDir?: string; compressed?: boolean }
    const backupRoot = path.resolve(dataRoot, 'backups')
    if (!fs.existsSync(backupRoot)) throw new Error('备份根目录不存在')
    const realBackupRoot = fs.realpathSync(backupRoot)

    const candidates: string[] = []
    if (cfg.dbFile) {
      const resolved = path.resolve(String(cfg.dbFile))
      candidates.push(resolved)
      if (!resolved.endsWith('.gz')) candidates.push(`${resolved}.gz`)
    }
    if (cfg.backupDir) {
      const resolvedDir = path.resolve(String(cfg.backupDir))
      candidates.push(
        path.join(resolvedDir, DB_FILE_NAME),
        path.join(resolvedDir, `${DB_FILE_NAME}.gz`)
      )
    }
    const found = candidates.find((p) => fs.existsSync(p))
    if (!found) throw new Error('备份数据库文件不存在（kairoden-markets.db / kairoden-markets.db.gz）')
    const realDb = fs.realpathSync(found)
    if (!realDb.startsWith(realBackupRoot + path.sep)) throw new Error('备份数据库路径越界')

    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const safety = path.join(realBackupRoot, 'pre-restore', stamp)
    fs.mkdirSync(safety, { recursive: true })
    const current = resolveDbPath(dataRoot)
    const currentName = path.basename(current)
    if (fs.existsSync(current)) {
      fs.copyFileSync(current, path.join(safety, currentName))
      for (const ext of ['-wal', '-shm']) {
        if (fs.existsSync(current + ext)) fs.copyFileSync(current + ext, path.join(safety, `${currentName}${ext}`))
      }
    }

    tmpFile = path.join(dataRoot, `${currentName}.restore-tmp-${process.pid}-${Date.now()}`)
    const isGzip = realDb.endsWith('.gz') || cfg.compressed === true
    if (isGzip) {
      const unzipped = zlib.gunzipSync(fs.readFileSync(realDb))
      fs.writeFileSync(tmpFile, unzipped)
    } else {
      fs.copyFileSync(realDb, tmpFile)
    }

    const fd = fs.openSync(tmpFile, 'r')
    try {
      const header = Buffer.alloc(SQLITE_HEADER.length)
      const bytesRead = fs.readSync(fd, header, 0, header.length, 0)
      if (bytesRead < SQLITE_HEADER.length || !header.equals(SQLITE_HEADER)) {
        throw new Error('备份文件不是有效的 SQLite 数据库')
      }
    } finally {
      fs.closeSync(fd)
    }

    // Remove stale WAL/SHM BEFORE swapping the DB file so a locked sidecar
    // can never be replayed onto the restored database. Fail loudly if locked.
    for (const ext of ['-wal', '-shm']) {
      if (fs.existsSync(current + ext)) {
        fs.rmSync(current + ext, { force: true })
      }
    }
    fs.renameSync(tmpFile, current)
    tmpFile = ''
    fs.renameSync(pointer, path.join(dataRoot, `pending-restore.applied-${stamp}.json`))
    fs.mkdirSync(path.join(dataRoot, 'logs'), { recursive: true })
    fs.writeFileSync(
      path.join(dataRoot, 'logs', 'restore.log'),
      `[${new Date().toISOString()}] restored ${realDb} -> ${current}; safety=${safety}\n`,
      { flag: 'a' }
    )
  } catch (e) {
    if (tmpFile) {
      try {
        fs.rmSync(tmpFile, { force: true })
      } catch {
        /* ignore */
      }
    }
    console.error('applyPendingRestore failed', e)
    try {
      fs.renameSync(pointer, path.join(dataRoot, 'pending-restore.failed.json'))
    } catch {
      /* ignore */
    }
  }
}

function updateTrayMenu(): void {
  if (!tray) return
  const c = trayCopy(currentLocale)
  tray.setToolTip(appBrandName(currentLocale))
  const menu = Menu.buildFromTemplate([
    {
      label: c.open,
      click: () => {
        showActiveWindow()
      }
    },
    {
      label: c.heartbeat,
      click: () => {
        const userId = (running?.ctx.store.db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get() as { id: number } | undefined)?.id
        if (userId) {
          running?.ctx.heartbeat.runNow(userId, 'manual').catch(() => {
            /* surfaced in UI */
          })
        }
      }
    },
    { type: 'separator' },
    {
      label: c.quit,
      click: () => {
        quitting = true
        app.quit()
      }
    }
  ])
  tray.setContextMenu(menu)
}

function createTray(): void {
  if (tray) {
    updateTrayMenu()
    return
  }
  tray = new Tray(trayIcon())
  updateTrayMenu()
  tray.on('click', () => {
    showActiveWindow()
  })
}

function syncPowerSaveBlocker(): void {
  try {
    const store = running?.ctx.store
    const optIn = !quitting && store?.db.open ? store.getSetting<boolean>('app.preventSleepWhileAutonomous', false) === true : false
    let heartbeatEnabled = false
    if (optIn && store?.db.open) {
      const row = store.db
        .prepare("SELECT 1 FROM heartbeat_state h JOIN users u ON u.id = h.user_id WHERE h.enabled = 1 AND u.status = 'active' LIMIT 1")
        .get()
      heartbeatEnabled = !!row
    }
    if (optIn && heartbeatEnabled) {
      if (powerBlockerId === null || !powerSaveBlocker.isStarted(powerBlockerId)) {
        powerBlockerId = powerSaveBlocker.start('prevent-app-suspension')
      }
    } else if (powerBlockerId !== null) {
      if (powerSaveBlocker.isStarted(powerBlockerId)) powerSaveBlocker.stop(powerBlockerId)
      powerBlockerId = null
    }
  } catch {
    /* powerSaveBlocker is best-effort */
  }
}

function startPowerSaveBlockerMonitor(): void {
  if (powerBlockerTimer) clearInterval(powerBlockerTimer)
  syncPowerSaveBlocker()
  powerBlockerTimer = setInterval(syncPowerSaveBlocker, 60_000)
  powerBlockerTimer.unref?.()
}

function stopBackgroundHelpers(): void {
  if (notificationTimer) {
    clearInterval(notificationTimer)
    notificationTimer = null
  }
  if (powerBlockerTimer) {
    clearInterval(powerBlockerTimer)
    powerBlockerTimer = null
  }
  if (powerBlockerId !== null) {
    try {
      if (powerSaveBlocker.isStarted(powerBlockerId)) powerSaveBlocker.stop(powerBlockerId)
    } catch {
      /* ignore */
    }
    powerBlockerId = null
  }
}

function startNotificationPoller(): void {
  if (!running) return
  if (notificationTimer) clearInterval(notificationTimer)
  try {
    const row = running.ctx.store.db.prepare('SELECT MAX(id) id FROM notifications').get() as { id: number | null }
    lastNotificationId = Number(row?.id || 0)
  } catch {
    lastNotificationId = 0
  }
  notificationTimer = setInterval(() => {
    if (!running || quitting) return
    if (running.ctx.store.getSetting<boolean>('app.notifications', true) === false) return
    try {
      const rows = running.ctx.store.db
        .prepare('SELECT id, title, body FROM notifications WHERE id > ? ORDER BY id ASC LIMIT 5')
        .all(lastNotificationId) as { id: number; title: string; body: string | null }[]
      for (const n of rows) {
        lastNotificationId = Math.max(lastNotificationId, n.id)
        if (Notification.isSupported()) {
          new Notification({ title: n.title, body: n.body || 'Kairoden Markets' }).show()
        }
      }
    } catch {
      /* ignore */
    }
  }, 30_000)
  notificationTimer.unref()
}

interface AutoLaunchStatus {
  supported: boolean
  isPackaged: boolean
  platform: string
  openAtLogin: boolean
  hasCorrectArgs: boolean
  wasOpenedAtLogin: boolean
  execPath: string
  ok?: boolean
  error?: string
}

function getAutoLaunchStatus(): AutoLaunchStatus {
  const base: AutoLaunchStatus = {
    supported: (process.platform === 'win32' || process.platform === 'darwin') && app.isPackaged,
    isPackaged: app.isPackaged,
    platform: process.platform,
    openAtLogin: false,
    hasCorrectArgs: false,
    wasOpenedAtLogin: isAutoStartLaunch,
    execPath: process.execPath
  }
  if (!base.supported) return base
  try {
    if (process.platform === 'win32') {
      const withArgs = app.getLoginItemSettings({ path: process.execPath, args: ['--autostart'] })
      const withoutArgs = app.getLoginItemSettings({ path: process.execPath })
      const launchMatch = Boolean(
        withArgs.openAtLogin ||
          withArgs.executableWillLaunchAtLogin ||
          (Array.isArray(withArgs.launchItems) && withArgs.launchItems.some((it) => it.enabled))
      )
      const legacyMatch = Boolean(withoutArgs.openAtLogin || withoutArgs.executableWillLaunchAtLogin)
      return {
        ...base,
        openAtLogin: launchMatch || legacyMatch,
        hasCorrectArgs: launchMatch,
        wasOpenedAtLogin: isAutoStartLaunch || Boolean(withArgs.wasOpenedAtLogin)
      }
    }
    const mac = app.getLoginItemSettings()
    return {
      ...base,
      openAtLogin: Boolean(mac.openAtLogin),
      hasCorrectArgs: Boolean(mac.openAtLogin),
      wasOpenedAtLogin: isAutoStartLaunch || Boolean(mac.wasOpenedAtLogin)
    }
  } catch (e) {
    return { ...base, error: (e as Error).message }
  }
}

function setAutoLaunch(enabled: boolean): AutoLaunchStatus {
  const current = getAutoLaunchStatus()
  if (!current.supported) {
    return { ...current, ok: false, error: app.isPackaged ? 'unsupported-platform' : 'dev-mode' }
  }
  try {
    if (process.platform === 'win32') {
      // Clear any stale arg-less entry so disabling removes it cleanly and enabling upgrades to --autostart.
      app.setLoginItemSettings({ openAtLogin: false, path: process.execPath })
      if (enabled) {
        app.setLoginItemSettings({
          openAtLogin: true,
          path: process.execPath,
          args: ['--autostart']
        })
      } else {
        app.setLoginItemSettings({
          openAtLogin: false,
          path: process.execPath,
          args: ['--autostart']
        })
      }
    } else {
      app.setLoginItemSettings({
        openAtLogin: enabled,
        openAsHidden: enabled
      })
    }
    const verified = getAutoLaunchStatus()
    const ok = enabled ? verified.openAtLogin : !verified.openAtLogin
    desktopLog('INFO', 'autolaunch.sync', { enabled, ok, openAtLogin: verified.openAtLogin, hasCorrectArgs: verified.hasCorrectArgs })
    return { ...verified, ok }
  } catch (e) {
    const msg = (e as Error).message
    console.warn('auto launch not permitted', msg)
    desktopLog('WARN', 'autolaunch.failed', { enabled, error: msg })
    return { ...current, ok: false, error: msg }
  }
}

function createWindow(apiBase: string): void {
  const bounds = loadBounds()
  const isMac = process.platform === 'darwin'
  const targetUrl = process.env.ELECTRON_RENDERER_URL || apiBase
  activeAppUrl = targetUrl
  appLoaded = false
  loadAttempts = 0
  renderCrashCount = 0
  clearLoadTimers()
  let fadeTimer: NodeJS.Timeout | null = null
  const clearFadeTimer = (): void => {
    if (fadeTimer) {
      clearInterval(fadeTimer)
      fadeTimer = null
    }
  }
  const sendWindowState = (channel: 'window:fullscreen' | 'window:focus', value: boolean): void => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, value)
    }
  }
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 1180,
    minHeight: 720,
    show: false,
    title: appBrandName(currentLocale),
    backgroundColor: '#0c0f14',
    hasShadow: true,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 14 },
          vibrancy: 'under-window' as const,
          visualEffectState: 'followWindow' as const
        }
      : {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: {
            color: '#0c0f14',
            symbolColor: '#c3c1ba',
            height: 48
          },
          icon: path.join(
            fs.existsSync(path.join(process.resourcesPath, 'icon.ico'))
              ? process.resourcesPath
              : path.join(app.getAppPath(), 'build'),
            'icon.ico'
          )
        }),
    webPreferences: {
      preload: (() => {
        const mjs = path.join(__dirname, '../preload/index.mjs')
        const js = path.join(__dirname, '../preload/index.js')
        return fs.existsSync(mjs) ? mjs : js
      })(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: [`--kairoden-api=${apiBase}`]
    }
  })
  mainWindow = win
  let shown = false
  const revealWindow = (): void => {
    if (win.isDestroyed()) return
    const startMinimized = running?.ctx.store.getSetting<boolean>('app.startMinimized', false) === true
    if ((startMinimized || isAutoStartLaunch) && !pendingShow) {
      closeSplash()
      return
    }
    if (shown) {
      closeSplash()
      return
    }
    shown = true
    pendingShow = false
    if (isMac) {
      clearFadeTimer()
      win.setOpacity(0)
      win.show()
      closeSplash()
      const steps = 8
      let step = 0
      fadeTimer = setInterval(() => {
        if (win.isDestroyed()) {
          clearFadeTimer()
          return
        }
        step += 1
        const t = Math.min(1, step / steps)
        const eased = 1 - (1 - t) * (1 - t)
        win.setOpacity(eased)
        if (step >= steps) {
          win.setOpacity(1)
          clearFadeTimer()
        }
      }, 16)
    } else {
      win.show()
      closeSplash()
    }
  }
  const showFallback = setTimeout(revealWindow, 2500)
  win.once('ready-to-show', () => {
    clearTimeout(showFallback)
    revealWindow()
  })
  win.once('closed', () => clearTimeout(showFallback))

  const showLoadError = (reason: string): void => {
    clearLoadTimers()
    revealWindow()
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      desktopLog('ERROR', 'window.show-error-page', { targetUrl, reason })
      void win.loadURL(loadErrorDataUrl(currentLocale, targetUrl, reason)).catch(() => {
        /* ignore */
      })
    }
  }

  const attemptLoad = (reason: string): void => {
    if (quitting || win.isDestroyed() || win.webContents.isDestroyed()) return
    clearLoadTimers()
    loadAttempts += 1
    desktopLog('INFO', 'window.load', { attempt: loadAttempts, targetUrl, reason })
    loadWatchdogTimer = setTimeout(() => {
      if (quitting || appLoaded || win.isDestroyed()) return
      desktopLog('WARN', 'window.load-watchdog-timeout', { attempt: loadAttempts, targetUrl })
      if (loadAttempts <= MAX_LOAD_RETRIES) {
        attemptLoad('watchdog-timeout')
      } else {
        showLoadError('加载超时（本地服务响应过慢或渲染进程未完成启动）')
      }
    }, 8000)
    void win.loadURL(targetUrl).catch((err: unknown) => {
      if (quitting || appLoaded || win.isDestroyed()) return
      const msg = err instanceof Error ? err.message : String(err)
      desktopLog('WARN', 'window.load-rejected', { attempt: loadAttempts, reason: msg })
      if (loadAttempts <= MAX_LOAD_RETRIES) {
        scheduleLoadRetry(`rejected:${msg}`, Math.min(2500, 350 * loadAttempts))
      } else {
        showLoadError(msg)
      }
    })
  }

  const scheduleLoadRetry = (reason: string, delayMs: number): void => {
    if (quitting || appLoaded || win.isDestroyed()) return
    if (loadRetryTimer) return
    desktopLog('WARN', 'window.load-retry-scheduled', { attempt: loadAttempts, delayMs, reason })
    loadRetryTimer = setTimeout(() => {
      loadRetryTimer = null
      attemptLoad(reason)
    }, delayMs)
  }

  win.on('enter-full-screen', () => sendWindowState('window:fullscreen', true))
  win.on('leave-full-screen', () => sendWindowState('window:fullscreen', false))
  win.on('focus', () => sendWindowState('window:focus', true))
  win.on('blur', () => sendWindowState('window:focus', false))
  win.on('resize', saveBounds)
  win.on('move', saveBounds)
  win.on('close', (e) => {
    // On quit, before-quit closes the server/DB before the window's close event.
    // Never read SQLite from this handler once quitting has started.
    if (quitting) {
      saveBounds()
      return
    }
    let closeToTray = false
    try {
      closeToTray = running?.ctx.store.getSetting<boolean>('app.closeToTray', true) !== false
    } catch {
      closeToTray = false
    }
    if (closeToTray) {
      e.preventDefault()
      win.hide()
    } else {
      saveBounds()
    }
  })
  win.on('closed', () => {
    clearFadeTimer()
    clearLoadTimers()
    mainWindow = null
  })
  win.on('unresponsive', () => {
    desktopLog('WARN', 'window.unresponsive', { targetUrl, appLoaded })
  })
  win.on('responsive', () => {
    desktopLog('INFO', 'window.responsive', { targetUrl })
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    try {
      const targetOrigin = new URL(url).origin
      const allowedOrigins = [apiBase, process.env.ELECTRON_RENDERER_URL || '']
        .filter(Boolean)
        .map((a) => {
          try {
            return new URL(a).origin
          } catch {
            return ''
          }
        })
        .filter(Boolean)
      if (!allowedOrigins.includes(targetOrigin)) e.preventDefault()
    } catch {
      e.preventDefault()
    }
  })
  win.webContents.on('did-finish-load', () => {
    const loadedUrl = win.webContents.getURL()
    const targetOrigin = (() => {
      try {
        return new URL(targetUrl).origin
      } catch {
        return ''
      }
    })()
    if (targetOrigin && loadedUrl.startsWith(targetOrigin)) {
      appLoaded = true
      clearLoadTimers()
      desktopLog('INFO', 'window.did-finish-load', { url: loadedUrl, msFromBoot: Date.now() - startupMs })
      revealWindow()
    }
  })
  win.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || quitting) return
    if (validatedURL.startsWith('data:')) return
    desktopLog('ERROR', 'window.did-fail-load', { errorCode, errorDescription, validatedURL, attempt: loadAttempts })
    if (loadAttempts <= MAX_LOAD_RETRIES) {
      scheduleLoadRetry(`did-fail-load:${errorCode}`, Math.min(2500, 400 * loadAttempts))
    } else {
      showLoadError(`${errorDescription || 'ERR_FAILED'} (${errorCode})`)
    }
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('render process gone', details)
    desktopLog('ERROR', 'render-process-gone', details)
    if (quitting || details.reason === 'clean-exit') return
    appLoaded = false
    renderCrashCount += 1
    if (renderCrashCount <= MAX_RENDER_CRASHES) {
      scheduleLoadRetry(`render-process-gone:${details.reason}`, 600)
    } else {
      showLoadError(`渲染进程异常退出（${details.reason}）`)
    }
  })
  attemptLoad('initial')
}

function buildMenu(): void {
  const c = trayCopy(currentLocale)
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: appBrandName(currentLocale),
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: c.edit,
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: c.view,
      submenu: [
        { role: 'reload' },
        ...(isDev ? [{ role: 'toggleDevTools' as const }] : []),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: c.window,
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'front' }]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function registerIpc(apiBase: string, dataRoot: string): void {
  const tokenFile = path.join(dataRoot, 'session-token.json')
  ipcMain.handle('session:get-token', () => {
    try {
      const raw = fs.readFileSync(tokenFile, 'utf8')
      const parsed = JSON.parse(raw) as { token?: string }
      return parsed.token || ''
    } catch {
      return ''
    }
  })
  ipcMain.handle('session:set-token', (_e, token: string) => {
    try {
      if (token) {
        fs.mkdirSync(path.dirname(tokenFile), { recursive: true })
        fs.writeFileSync(tokenFile, JSON.stringify({ token, updatedAt: new Date().toISOString() }), { mode: 0o600 })
      } else {
        fs.rmSync(tokenFile, { force: true })
      }
      return true
    } catch {
      return false
    }
  })
  ipcMain.handle('app:info', () => ({
    apiBase,
    version: appVersion,
    platform: process.platform,
    arch: process.arch,
    isDev,
    userData: app.getPath('userData'),
    electron: process.versions.electron,
    node: process.versions.node
  }))
  ipcMain.handle('dialog:open', async (_e, opts: { mode?: 'file' | 'directory'; title?: string; filters?: Electron.FileFilter[] }) => {
    if (!mainWindow) return null
    if (opts?.mode === 'directory') {
      const r = await dialog.showOpenDialog(mainWindow, {
        title: opts.title,
        properties: ['openDirectory', 'createDirectory']
      })
      return r.canceled ? null : r.filePaths[0]
    }
    const r = await dialog.showOpenDialog(mainWindow, {
      title: opts?.title,
      properties: ['openFile'],
      filters: opts?.filters || [
        { name: '数据文件', extensions: ['zip', 'db', 'sqlite', 'csv', 'json'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('dialog:save', async (_e, opts: { title?: string; defaultPath?: string; filters?: Electron.FileFilter[] }) => {
    if (!mainWindow) return null
    const r = await dialog.showSaveDialog(mainWindow, {
      title: opts?.title,
      defaultPath: opts?.defaultPath,
      filters: opts?.filters || [{ name: 'Brain 包', extensions: ['zip'] }]
    })
    return r.canceled ? null : r.filePath
  })
  ipcMain.handle('shell:openPath', async (_e, p: string) => {
    if (typeof p !== 'string') return 'invalid'
    return shell.openPath(p)
  })
  ipcMain.handle('shell:showItem', (_e, p: string) => {
    if (typeof p === 'string') shell.showItemInFolder(p)
  })
  ipcMain.handle('shell:openExternal', async (_e, url: string) => {
    if (typeof url === 'string' && /^https?:\/\//.test(url)) await shell.openExternal(url)
  })
  ipcMain.handle('app:relaunch', () => {
    quitting = true
    app.relaunch()
    app.quit()
  })
  ipcMain.handle(
    'updates:download-and-install',
    async (
      _e,
      payload: { url?: string; fileName?: string; expectedSha256?: string; version?: string }
    ): Promise<{ ok: boolean; message: string; path?: string }> => {
      if (process.platform !== 'win32') {
        return { ok: false, message: '当前仅 Windows 桌面端支持应用内自动安装更新；其他平台请使用网页版或源码更新。' }
      }
      const url = String(payload?.url || '').trim()
      const fileName = String(payload?.fileName || '').trim()
      const expectedSha256 = String(payload?.expectedSha256 || '').trim().toLowerCase()
      if (!isAllowedAssetUrl(url)) {
        return { ok: false, message: '拒绝下载：安装包地址不在允许的 GitHub Releases 域名内。' }
      }
      if (!isSafeWindowsInstallerName(fileName)) {
        return { ok: false, message: `拒绝下载：非法安装包文件名（${fileName}）。` }
      }
      if (!/^[a-f0-9]{64}$/.test(expectedSha256)) {
        return { ok: false, message: '当前 Release 缺少 SHA-256 校验值，请前往 Release 页面手动核对下载。' }
      }

      const sendProgress = (data: {
        phase: 'downloading' | 'verifying' | 'launching' | 'error'
        received?: number
        total?: number
        percent?: number
        message?: string
      }): void => {
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('updates:progress', data)
          }
        } catch {
          /* ignore */
        }
      }

      const updateDir = path.join(os.tmpdir(), 'kairoden-markets-updates')
      const tmpPath = path.join(updateDir, `${fileName}.part-${Date.now()}`)
      const targetPath = path.join(updateDir, fileName)
      fs.mkdirSync(updateDir, { recursive: true })
      const out = fs.createWriteStream(tmpPath)
      const hash = crypto.createHash('sha256')
      let received = 0
      let total = 0

      try {
        sendProgress({ phase: 'downloading', received: 0, total: 0, percent: 0, message: '正在连接 GitHub Releases…' })
        const res = await net.fetch(url, {
          headers: { 'User-Agent': `Kairoden-Markets/${appVersion}` },
          signal: AbortSignal.timeout(10 * 60_000)
        })
        if (!res.ok || !res.body) {
          throw new Error(`下载失败：HTTP ${res.status}`)
        }
        total = Number(res.headers.get('content-length') || 0)
        const reader = res.body.getReader()
        let lastEmit = 0
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value || !value.byteLength) continue
          received += value.byteLength
          hash.update(value)
          if (!out.write(value)) {
            await new Promise<void>((resolve) => out.once('drain', resolve))
          }
          const now = Date.now()
          if (now - lastEmit > 150 || (total > 0 && received >= total)) {
            lastEmit = now
            const percent = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0
            sendProgress({ phase: 'downloading', received, total, percent, message: '正在下载安装包…' })
          }
        }
        await new Promise<void>((resolve, reject) => {
          out.end((err?: Error | null) => (err ? reject(err) : resolve()))
        })

        sendProgress({ phase: 'verifying', received, total: total || received, percent: 100, message: '正在校验 SHA-256…' })
        const actualSha256 = hash.digest('hex').toLowerCase()
        if (actualSha256 !== expectedSha256) {
          try {
            fs.rmSync(tmpPath, { force: true })
          } catch {
            /* ignore */
          }
          throw new Error(`SHA-256 校验失败（期望 ${expectedSha256.slice(0, 12)}…，实际 ${actualSha256.slice(0, 12)}…），已删除损坏文件。`)
        }
        if (fs.existsSync(targetPath)) fs.rmSync(targetPath, { force: true })
        fs.renameSync(tmpPath, targetPath)

        sendProgress({ phase: 'launching', received, total: total || received, percent: 100, message: '校验通过，正在启动安装并重启应用…' })
        const child = spawn(targetPath, ['/S'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false
        })
        child.unref()
        setTimeout(() => {
          quitting = true
          app.quit()
        }, 600)
        return { ok: true, path: targetPath, message: '安装包校验通过，正在静默升级并自动重启；个人数据目录保持独立不变。' }
      } catch (err) {
        try {
          out.destroy()
        } catch {
          /* ignore */
        }
        try {
          if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true })
        } catch {
          /* ignore */
        }
        const msg = err instanceof Error ? err.message : String(err)
        sendProgress({ phase: 'error', message: msg })
        return { ok: false, message: msg }
      }
    }
  )
  ipcMain.handle('app:get-auto-launch-status', () => getAutoLaunchStatus())
  ipcMain.handle('app:set-auto-launch', (_e, enabled: boolean) => {
    const status = setAutoLaunch(!!enabled)
    running?.ctx.store.setSetting('app.autoLaunch', !!enabled)
    return status
  })
  ipcMain.handle('app:set-start-minimized', (_e, enabled: boolean) => {
    running?.ctx.store.setSetting('app.startMinimized', !!enabled)
    writeBootPrefs({ startMinimized: !!enabled })
    return !!enabled
  })
  ipcMain.handle('app:set-close-to-tray', (_e, enabled: boolean) => {
    running?.ctx.store.setSetting('app.closeToTray', !!enabled)
    return !!enabled
  })
  ipcMain.handle('app:set-locale', (_e, rawLocale: string) => {
    currentLocale = normalizeAppLocale(rawLocale)
    running?.ctx.store.setSetting('ui.locale', currentLocale)
    writeBootPrefs({ locale: currentLocale })
    buildMenu()
    updateTrayMenu()
    return currentLocale
  })
  ipcMain.handle('app:notify', (_e, input: { title?: string; body?: string }) => {
    if (!Notification.isSupported()) return false
    try {
      new Notification({ title: String(input?.title || 'Kairoden Markets'), body: String(input?.body || '') }).show()
      return true
    } catch {
      return false
    }
  })
  ipcMain.handle('window:minimize', () => mainWindow?.minimize())
  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.handle('window:is-fullscreen', () => mainWindow?.isFullScreen() ?? false)
  ipcMain.handle('window:titlebar-double-click', () => {
    if (!mainWindow) return
    if (process.platform === 'darwin') {
      let action = 'Maximize'
      try {
        action = systemPreferences.getUserDefault('AppleActionOnDoubleClick', 'string') || 'Maximize'
      } catch {
        action = 'Maximize'
      }
      if (action === 'None') return
      if (action === 'Minimize') {
        mainWindow.minimize()
        return
      }
    }
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    pendingShow = true
    showActiveWindow()
  })

  app.on('child-process-gone', (_e, details) => {
    desktopLog('ERROR', 'child-process-gone', {
      type: details.type,
      reason: details.reason,
      exitCode: details.exitCode,
      name: details.name,
      serviceName: details.serviceName
    })
    if (quitting) return
    if (details.type === 'GPU' && details.reason !== 'clean-exit') {
      gpuCrashCount += 1
      const earlyCrash = Date.now() - startupMs < 45_000
      if (!gpuDisabled && !gpuRelaunching && (earlyCrash || gpuCrashCount >= 2)) {
        gpuRelaunching = true
        writeGpuFallback(details.reason, details.exitCode)
        desktopLog('WARN', 'gpu.auto-fallback-relaunch', { gpuCrashCount, earlyCrash, reason: details.reason })
        quitting = true
        app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--enable-gpu') })
        app.quit()
      }
      return
    }
    const isNetworkService =
      details.type === 'Utility' &&
      (/network/i.test(String(details.name || '')) || /network/i.test(String(details.serviceName || '')))
    if (isNetworkService && !appLoaded && activeAppUrl && mainWindow && !mainWindow.isDestroyed()) {
      if (loadAttempts <= MAX_LOAD_RETRIES && !loadRetryTimer) {
        loadRetryTimer = setTimeout(() => {
          loadRetryTimer = null
          if (!quitting && !appLoaded && mainWindow && !mainWindow.isDestroyed()) {
            desktopLog('INFO', 'window.reload-after-network-crash', { activeAppUrl })
            void mainWindow.loadURL(activeAppUrl).catch(() => {
              /* handled by did-fail-load / watchdog */
            })
          }
        }, 500)
      }
    }
  })

  app.whenReady().then(async () => {
    const osDefaultRoot = defaultDataRoot('KairodenMarkets')
    const resolved = resolveDataRootInfo(osDefaultRoot)
    const dataRoot = resolved.dataRoot
    if (dataRoot === path.parse(dataRoot).root) {
      dialog.showErrorBox('Kairoden Markets 启动失败', '数据目录不能是文件系统根目录')
      app.quit()
      return
    }
    startupDataRoot = dataRoot
    desktopLog('INFO', 'app.start', {
      version: appVersion,
      electron: process.versions.electron,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      gpuDisabled
    })

    const bootPrefs = readBootPrefs()
    currentLocale = normalizeAppLocale(bootPrefs.locale || 'zh-CN')
    const silentBoot = isAutoStartLaunch || bootPrefs.startMinimized === true
    if (!silentBoot) {
      createSplashWindow(currentLocale)
    }

    // Route LLM requests through Electron net.fetch so macOS/Windows system proxies,
    // PAC scripts, and system DNS are respected natively.
    if (typeof net?.fetch === 'function') {
      setLlmFetch((url, init) => net.fetch(String(url), init as Parameters<typeof net.fetch>[1]))
    }
    applyPendingRestore()
    const resourcesDir = isDev ? path.join(app.getAppPath(), 'resources') : process.resourcesPath
    const staticDir = path.join(app.getAppPath(), 'out/renderer')
    const appDir = isDev ? app.getAppPath() : path.dirname(app.getPath('exe'))
    const config: AppConfig = {
      paths: createPaths(dataRoot, resourcesDir, staticDir),
      appVersion,
      isDev,
      devOrigin: process.env.ELECTRON_RENDERER_URL,
      dataMode: resolved.mode,
      defaultDataRoot: osDefaultRoot,
      appDir
    }
    let startError: Error | null = null
    // A stable loopback origin keeps localStorage-backed UI preferences (chart
    // indicator presets, account selectors) across launches. Fall back to an
    // ephemeral port only when the preferred one is occupied.
    try {
      running = await createServer(config, { port: Number(process.env.KAIRODEN_MARKETS_PORT || 47931) })
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'EADDRINUSE' || code === 'EACCES') {
        try {
          running = await createServer(config)
        } catch (e2) {
          startError = e2 as Error
        }
      } else {
        startError = e as Error
      }
    }
    if (!running) {
      closeSplash()
      desktopLog('ERROR', 'server.start-failed', startError?.message || 'unknown')
      dialog.showErrorBox('Kairoden Markets 启动失败', startError?.message || '本地数据服务启动失败')
      app.quit()
      return
    }
    desktopLog('INFO', 'server.ready', { url: running.url, msFromBoot: Date.now() - startupMs })
    powerMonitor.on('suspend', () => {
      try {
        running?.ctx.heartbeat.setSuspended(true)
      } catch {
        /* heartbeat suspension is best-effort */
      }
    })
    powerMonitor.on('resume', () => {
      try {
        running?.ctx.heartbeat.setSuspended(false)
      } catch {
        /* heartbeat suspension is best-effort */
      }
    })
    powerMonitor.on('shutdown', () => {
      try {
        running?.ctx.heartbeat.stopScheduler()
        running?.ctx.storageMaintenance.checkpointWal()
      } catch {
        /* best-effort shutdown flush */
      }
    })
    const apiBase = running.url
    currentLocale = normalizeAppLocale(running.ctx.store.getSetting<string>('ui.locale', 'zh-CN'))
    const startMinimizedPref = running.ctx.store.getSetting<boolean>('app.startMinimized', false) === true
    writeBootPrefs({ locale: currentLocale, startMinimized: startMinimizedPref })
    registerIpc(apiBase, dataRoot)
    buildMenu()
    createTray()
    startNotificationPoller()
    startPowerSaveBlockerMonitor()
    const autoLaunch = running.ctx.store.getSetting<boolean>('app.autoLaunch', false)
    if (app.isPackaged) {
      setAutoLaunch(!!autoLaunch)
    }
    createWindow(apiBase)
    app.on('activate', () => {
      if (mainWindow) showActiveWindow()
      else createWindow(apiBase)
    })
  }).catch((err: unknown) => {
    closeSplash()
    desktopLog('ERROR', 'app.whenReady-failed', err instanceof Error ? err.stack || err.message : String(err))
    dialog.showErrorBox('Kairoden Markets 启动失败', err instanceof Error ? err.message : String(err))
    app.quit()
  })

  app.on('before-quit', (event) => {
    if (shutdownComplete) return
    quitting = true
    event.preventDefault()
    if (shutdownInFlight) return
    shutdownInFlight = true
    clearLoadTimers()
    closeSplash()
    saveBounds()
    stopBackgroundHelpers()
    const srv = running
    running = null
    if (!srv) {
      shutdownComplete = true
      app.quit()
      return
    }
    void Promise.race([
      srv.close().catch(() => {
        /* best-effort shutdown */
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 6000))
    ]).finally(() => {
      shutdownComplete = true
      app.quit()
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
