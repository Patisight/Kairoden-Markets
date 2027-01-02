import { contextBridge, ipcRenderer } from 'electron'

function apiBaseFromArgv(): string {
  const arg = process.argv.find((a) => a.startsWith('--kairoden-api='))
  return arg ? arg.slice('--kairoden-api='.length) : ''
}

contextBridge.exposeInMainWorld('kairoden', {
  apiBase: apiBaseFromArgv(),
  platform: process.platform,
  info: () => ipcRenderer.invoke('app:info'),
  openFile: (opts?: { title?: string; filters?: unknown[] }) => ipcRenderer.invoke('dialog:open', { ...opts, mode: 'file' }),
  openDirectory: (opts?: { title?: string }) => ipcRenderer.invoke('dialog:open', { ...opts, mode: 'directory' }),
  saveFile: (opts?: { title?: string; defaultPath?: string; filters?: unknown[] }) => ipcRenderer.invoke('dialog:save', opts),
  openPath: (p: string) => ipcRenderer.invoke('shell:openPath', p),
  showItemInFolder: (p: string) => ipcRenderer.invoke('shell:showItem', p),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  relaunch: () => ipcRenderer.invoke('app:relaunch'),
  downloadAndInstallUpdate: (payload: { url: string; fileName: string; expectedSha256: string; version?: string }) =>
    ipcRenderer.invoke('updates:download-and-install', payload),
  onUpdateProgress: (cb: (data: { phase: string; received?: number; total?: number; percent?: number; message?: string }) => void) => {
    const h = (_e: unknown, data: { phase: string; received?: number; total?: number; percent?: number; message?: string }): void => cb(data)
    ipcRenderer.on('updates:progress', h)
    return () => {
      ipcRenderer.removeListener('updates:progress', h)
    }
  },
  getAutoLaunchStatus: () => ipcRenderer.invoke('app:get-auto-launch-status'),
  setAutoLaunch: (enabled: boolean) => ipcRenderer.invoke('app:set-auto-launch', enabled),
  setStartMinimized: (enabled: boolean) => ipcRenderer.invoke('app:set-start-minimized', enabled),
  setCloseToTray: (enabled: boolean) => ipcRenderer.invoke('app:set-close-to-tray', enabled),
  setLocale: (locale: string) => ipcRenderer.invoke('app:set-locale', locale),
  notify: (title: string, body?: string) => ipcRenderer.invoke('app:notify', { title, body }),
  getToken: () => ipcRenderer.invoke('session:get-token'),
  setToken: (token: string) => ipcRenderer.invoke('session:set-token', token),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  isFullScreen: () => ipcRenderer.invoke('window:is-fullscreen'),
  titlebarDoubleClick: () => ipcRenderer.invoke('window:titlebar-double-click'),
  onFullScreenChange: (cb: (full: boolean) => void) => {
    const h = (_e: unknown, v: boolean): void => cb(!!v)
    ipcRenderer.on('window:fullscreen', h)
    return () => {
      ipcRenderer.removeListener('window:fullscreen', h)
    }
  },
  onWindowFocusChange: (cb: (focused: boolean) => void) => {
    const h = (_e: unknown, v: boolean): void => cb(!!v)
    ipcRenderer.on('window:focus', h)
    return () => {
      ipcRenderer.removeListener('window:focus', h)
    }
  }
})
