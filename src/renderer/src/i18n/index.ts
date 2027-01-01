import { computed, ref } from 'vue'
import zhCN, { type MessageKey } from './zh-CN'
import enUS from './en-US'

export type Locale = 'zh-CN' | 'en-US'
export type { MessageKey }

const STORAGE_KEY = 'kairoden.locale'
const DICTS: Record<Locale, Record<MessageKey, string>> = {
  'zh-CN': zhCN,
  'en-US': enUS
}

function normalizeLocale(raw: unknown): Locale | null {
  const s = String(raw || '').trim().toLowerCase()
  if (s === 'zh-cn' || s === 'zh' || s.startsWith('zh-')) return 'zh-CN'
  if (s === 'en-us' || s === 'en' || s.startsWith('en-')) return 'en-US'
  return null
}

function initialLocale(): Locale {
  try {
    const saved = normalizeLocale(localStorage.getItem(STORAGE_KEY))
    if (saved) return saved
  } catch {
    /* ignore storage errors */
  }
  return 'zh-CN'
}

export const locale = ref<Locale>(initialLocale())
export const isEn = computed(() => locale.value === 'en-US')
export const brandName = computed(() => t('brand.name'))
export const companyName = computed(() => t('brand.company'))

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const dict = DICTS[locale.value] || zhCN
  let text = dict[key] ?? zhCN[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v))
    }
  }
  return text
}

export function syncDocumentLocale(next: Locale = locale.value): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next
    document.documentElement.dataset.locale = next
  }
  try {
    window.kairoden?.setLocale?.(next)
  } catch {
    /* ignore bridge errors */
  }
}

export function applyLocale(raw: unknown): Locale {
  const next = normalizeLocale(raw) || locale.value
  locale.value = next
  try {
    localStorage.setItem(STORAGE_KEY, next)
  } catch {
    /* ignore storage errors */
  }
  syncDocumentLocale(next)
  return next
}

export function useI18n() {
  return {
    locale,
    isEn,
    brandName,
    companyName,
    t
  }
}
