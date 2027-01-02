/// <reference types="vite/client" />

interface KairodenBridge {
  apiBase: string
  platform: string
  info: () => Promise<{
    apiBase: string
    version: string
    platform: string
    arch: string
    isDev: boolean
    userData: string
    electron: string | null
    node: string
  }>
  openFile: (opts?: { title?: string; filters?: { name: string; extensions: string[] }[] }) => Promise<string | null>
  openDirectory: (opts?: { title?: string }) => Promise<string | null>
  saveFile: (opts?: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] }) => Promise<string | null>
  openPath: (p: string) => Promise<string>
  showItemInFolder: (p: string) => Promise<void>
  openExternal: (url: string) => Promise<void>
  relaunch: () => Promise<void>
  downloadAndInstallUpdate: (payload: { url: string; fileName: string; expectedSha256: string; version?: string }) => Promise<{ ok: boolean; message: string; path?: string }>
  onUpdateProgress: (cb: (data: { phase: string; received?: number; total?: number; percent?: number; message?: string }) => void) => () => void
  getAutoLaunchStatus: () => Promise<{
    supported: boolean
    isPackaged: boolean
    platform: string
    openAtLogin: boolean
    hasCorrectArgs: boolean
    wasOpenedAtLogin: boolean
    execPath: string
    ok?: boolean
    error?: string
  }>
  setAutoLaunch: (enabled: boolean) => Promise<boolean | {
    supported: boolean
    isPackaged: boolean
    platform: string
    openAtLogin: boolean
    hasCorrectArgs: boolean
    wasOpenedAtLogin: boolean
    execPath: string
    ok?: boolean
    error?: string
  }>
  setStartMinimized: (enabled: boolean) => Promise<boolean>
  setCloseToTray: (enabled: boolean) => Promise<boolean>
  setLocale: (locale: 'zh-CN' | 'en-US') => Promise<string>
  notify: (title: string, body?: string) => Promise<boolean>
  getToken: () => Promise<string>
  setToken: (token: string) => Promise<boolean>
  minimize: () => Promise<void>
  toggleMaximize: () => Promise<void>
  isFullScreen: () => Promise<boolean>
  titlebarDoubleClick: () => Promise<void>
  onFullScreenChange: (cb: (full: boolean) => void) => () => void
  onWindowFocusChange: (cb: (focused: boolean) => void) => () => void
}

interface Window {
  kairoden?: KairodenBridge
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>
  export default component
}
