import { toast } from '../store'

/** True when running on macOS (used for platform-native shortcut labels and copy). */
export const isMacPlatform =
  typeof document !== 'undefined' && document.documentElement.dataset.platform === 'darwin'

/** Format a shortcut chord using ⌘ on macOS and Ctrl elsewhere. */
export function modShortcut(key: string): string {
  return isMacPlatform ? `⌘${key}` : `Ctrl+${key}`
}

/** Platform-native tray label for UI copy. */
export const trayLabel = isMacPlatform ? '菜单栏' : '系统托盘'

/** Whether an LLM provider has credentials or points at a local keyless server. */
export function isProviderReady(p: Record<string, any> | null | undefined): boolean {
  if (!p) return false
  if (p.hasKey || p.ready) return true
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(String(p.baseUrl || ''))
}

/** Open an external http(s)/mailto URL via Electron shell or safe browser tab. */
export function openExternalUrl(url: string | null | undefined): void {
  const target = String(url || '').trim()
  if (!target) return
  if (window.kairoden?.openExternal) {
    void window.kairoden.openExternal(target)
    return
  }
  window.open(target, '_blank', 'noopener,noreferrer')
}

/** Open a local file or directory path via Electron shell. */
export function openLocalPath(p: string | null | undefined): void {
  const target = String(p || '').trim()
  if (!target) return
  if (window.kairoden?.openPath) {
    void window.kairoden.openPath(target).then((err) => {
      if (err) toast(`无法打开路径：${err}`, 'error')
    })
    return
  }
  toast('浏览器预览模式下无法打开本地路径，请在桌面端使用', 'warn')
}

/** Reveal a local file in Finder / Explorer via Electron shell. */
export function revealInFolder(p: string | null | undefined): void {
  const target = String(p || '').trim()
  if (!target) return
  if (window.kairoden?.showItemInFolder) {
    void window.kairoden.showItemInFolder(target)
    return
  }
  toast('浏览器预览模式下无法定位本地文件，请在桌面端使用', 'warn')
}

/** Decode broker CSV/TXT exports supporting both UTF-8 (with BOM) and GB18030/GBK. */
export function decodeFileText(buf: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '')
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf).replace(/^\uFEFF/, '')
    } catch {
      return new TextDecoder('gbk').decode(buf).replace(/^\uFEFF/, '')
    }
  }
}
