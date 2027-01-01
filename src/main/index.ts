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
let tray: Tray | null = null
let running: RunningServer | null = null
let quitting = false
let shutdownInFlight = false
let shutdownComplete = false
let lastNotificationId = 0
let notificationTimer: NodeJS.Timeout | null = null
let powerBlockerId: number | null = null
let powerBlockerTimer: NodeJS.Timeout | null = null

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'utf8')

const isDev = !app.isPackaged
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
        mainWindow?.show()
        mainWindow?.focus()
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
    mainWindow?.show()
    mainWindow?.focus()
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

function setAutoLaunch(enabled: boolean): void {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return
  try {
    app.setLoginItemSettings({ openAtLogin: enabled })
  } catch (e) {
    console.warn('auto launch not permitted', (e as Error).message)
  }
}

function createWindow(apiBase: string): void {
  const bounds = loadBounds()
  const isMac = process.platform === 'darwin'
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
    if (shown || win.isDestroyed()) return
    shown = true
    const startMinimized = running?.ctx.store.getSetting<boolean>('app.startMinimized', false)
    if (startMinimized) return
    if (isMac) {
      clearFadeTimer()
      win.setOpacity(0)
      win.show()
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
    }
  }
  const showFallback = setTimeout(revealWindow, 4500)
  win.once('ready-to-show', () => {
    clearTimeout(showFallback)
    revealWindow()
  })
  win.once('closed', () => clearTimeout(showFallback))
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
    mainWindow = null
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
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('render process gone', details)
  })
  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadURL(apiBase)
  }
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
  ipcMain.handle('app:set-auto-launch', (_e, enabled: boolean) => {
    setAutoLaunch(!!enabled)
    running?.ctx.store.setSetting('app.autoLaunch', !!enabled)
    return !!enabled
  })
  ipcMain.handle('app:set-close-to-tray', (_e, enabled: boolean) => {
    running?.ctx.store.setSetting('app.closeToTray', !!enabled)
    return !!enabled
  })
  ipcMain.handle('app:set-locale', (_e, rawLocale: string) => {
    currentLocale = normalizeAppLocale(rawLocale)
    running?.ctx.store.setSetting('ui.locale', currentLocale)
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
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    // Route LLM requests through Electron net.fetch so macOS/Windows system proxies,
    // PAC scripts, and system DNS are respected natively.
    if (typeof net?.fetch === 'function') {
      setLlmFetch((url, init) => net.fetch(String(url), init as Parameters<typeof net.fetch>[1]))
    }
    const osDefaultRoot = defaultDataRoot('KairodenMarkets')
    const resolved = resolveDataRootInfo(osDefaultRoot)
    const dataRoot = resolved.dataRoot
    if (dataRoot === path.parse(dataRoot).root) {
      dialog.showErrorBox('Kairoden Markets 启动失败', '数据目录不能是文件系统根目录')
      app.quit()
      return
    }
    startupDataRoot = dataRoot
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
      dialog.showErrorBox('Kairoden Markets 启动失败', startError?.message || '本地数据服务启动失败')
      app.quit()
      return
    }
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
    registerIpc(apiBase, dataRoot)
    buildMenu()
    createTray()
    startNotificationPoller()
    startPowerSaveBlockerMonitor()
    const autoLaunch = running.ctx.store.getSetting<boolean>('app.autoLaunch', false)
    if (autoLaunch) setAutoLaunch(true)
    createWindow(apiBase)
    app.on('activate', () => {
      if (mainWindow) mainWindow.show()
      else createWindow(apiBase)
    })
  }).catch((err: unknown) => {
    dialog.showErrorBox('Kairoden Markets 启动失败', err instanceof Error ? err.message : String(err))
    app.quit()
  })

  app.on('before-quit', (event) => {
    if (shutdownComplete) return
    quitting = true
    event.preventDefault()
    if (shutdownInFlight) return
    shutdownInFlight = true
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
