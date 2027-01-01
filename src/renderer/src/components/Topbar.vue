<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Cpu, PanelLeftOpen, Search } from 'lucide-vue-next'
import { locale, t } from '../i18n'
import { state, toggleSidebar } from '../store'
import { isProviderReady, modShortcut } from '../utils/desktop'
import { fmtIndex, fmtPct, pnlClass } from '../utils/format'

defineProps<{ title: string }>()
const router = useRouter()

const now = ref(Date.now())
let timer: number | null = null
function tick(): void {
  if (!document.hidden) now.value = Date.now()
}
function onVisibility(): void {
  if (!document.hidden) tick()
}
onMounted(() => {
  tick()
  timer = window.setInterval(tick, 15_000)
  document.addEventListener('visibilitychange', onVisibility)
})
onUnmounted(() => {
  if (timer) window.clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisibility)
})

const market = computed(() => (state.overview?.market || {}) as Record<string, unknown>)
const indices = computed(() => (state.overview?.indices || []) as Record<string, unknown>[])
const sh = computed(() => indices.value.find((i) => i.code === 'sh000001') || indices.value[0])
const provider = computed<Record<string, any> | undefined>(() =>
  state.settings?.providers?.find((p: Record<string, any>) => p.id === state.settings?.activeProviderId)
)
const providerOk = computed(() => isProviderReady(provider.value))
const heartbeat = computed(() => (state.overview?.heartbeat || state.settings?.heartbeat || {}) as Record<string, unknown>)
const rhythmRunning = computed(() => !!heartbeat.value.running)
const rhythmEnabled = computed(() => !!(state.overview?.heartbeat?.enabled ?? state.settings?.heartbeat?.enabled))

function shortCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (locale.value === 'en-US') {
    if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`
    if (h > 0) return `${h}h ${m}m`
    return `${m}m`
  }
  if (h >= 24) return `${Math.floor(h / 24)}天${h % 24}时`
  if (h > 0) return `${h}时${m}分`
  return `${m}分`
}

const nextLabel = computed(() => {
  void now.value
  if (!rhythmEnabled.value) return t('topbar.rhythmPaused')
  const at = heartbeat.value.nextWakeAt ? new Date(String(heartbeat.value.nextWakeAt)).getTime() : 0
  if (!at) return t('topbar.rhythmUnscheduled')
  return shortCountdown(Math.round((at - Date.now()) / 1000))
})
const marketLabel = computed(() => {
  if (typeof market.value.open === 'boolean') {
    return market.value.open ? t('topbar.marketOpen') : t('topbar.marketClosed')
  }
  return String(market.value.label || '—')
})
const rhythmStatus = computed(() => {
  if (rhythmRunning.value) return t('topbar.rhythmRunning')
  if (!rhythmEnabled.value) return t('topbar.rhythmPaused')
  return `${t('topbar.rhythmActive')} · ${nextLabel.value}`
})
const rhythmTitle = computed(() => {
  if (rhythmRunning.value) return t('topbar.rhythmTooltipRunning')
  if (!rhythmEnabled.value) return t('topbar.rhythmTooltipPaused')
  return t('topbar.rhythmTooltipNext', { time: nextLabel.value })
})
const providerTitle = computed(() => {
  if (!provider.value) return t('topbar.modelSetupTooltip')
  if (!providerOk.value) return t('topbar.modelNoKeyTooltip', { name: provider.value.name || 'Model' })
  return `${provider.value.name || 'Model'} · ${provider.value.baseUrl || ''}`
})
function onTitlebarDblClick(): void {
  void window.kairoden?.titlebarDoubleClick?.()
}
</script>

<template>
  <header class="topbar" @dblclick.self="onTitlebarDblClick">
    <button
      v-if="state.sidebarCollapsed"
      type="button"
      class="icon-btn topbar-expand-btn"
      :title="`${t('nav.expandSidebar')} (${modShortcut('\\')})`"
      :aria-label="t('nav.expandSidebar')"
      @click="toggleSidebar"
    >
      <PanelLeftOpen :size="15" />
    </button>
    <div class="topbar-title ellipsis" @dblclick="onTitlebarDblClick">{{ title }}</div>

    <button type="button" class="search-trigger" :title="`${t('topbar.searchTooltip')} (${modShortcut('K')})`" @click="state.searchOpen = true">
      <Search :size="14" />
      <span class="search-trigger-text">{{ t('topbar.searchPlaceholder') }}</span>
      <span class="kbd">{{ modShortcut('K') }}</span>
    </button>

    <div class="topbar-status topbar-market-pill" :title="String(market.beijingTime || '')">
      <i class="dot" :class="market.open ? '' : 'amber'" aria-hidden="true"></i>
      <span class="topbar-market">{{ marketLabel }}</span>
      <span v-if="sh" class="num topbar-index-detail" :class="pnlClass(sh.changePct)">
        {{ fmtIndex(sh.price) }} {{ fmtPct(sh.changePct) }}
      </span>
    </div>

    <button
      type="button"
      class="topbar-status topbar-model-pill"
      :class="{ clickable: !providerOk }"
      :title="providerTitle"
      @click="router.push('/settings')"
    >
      <Cpu :size="13" />
      <span class="ellipsis topbar-model-text">{{ provider?.model || t('topbar.modelUnset') }}</span>
    </button>

    <button
      type="button"
      class="rhythm-pill"
      :class="{ on: rhythmEnabled, running: rhythmRunning }"
      :title="rhythmTitle"
      @click="router.push('/cockpit')"
    >
      <span class="rhythm-pill-dot" aria-hidden="true"></span>
      <span class="rhythm-pill-text num">{{ rhythmStatus }}</span>
    </button>
  </header>
</template>
