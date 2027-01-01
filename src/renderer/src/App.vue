<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppShell from './components/AppShell.vue'
import AuthView from './views/AuthView.vue'
import ToastHost from './components/ToastHost.vue'
import ConfirmHost from './components/ConfirmHost.vue'
import GlobalSearch from './components/GlobalSearch.vue'
import KairodenLogo from './components/ui/KairodenLogo.vue'
import { brandName, locale, t, type MessageKey } from './i18n'
import { syncRouteTitle } from './router'
import { closeTopOverlay, init, state, toggleSidebar } from './store'

const route = useRoute()
const bootError = ref('')
const errorDismissed = ref(false)
const bootSlow = ref(false)
const title = computed(() => {
  const key = route.meta.titleKey as MessageKey | undefined
  return key ? t(key) : brandName.value
})
const showErrorBar = computed(() => !!state.user && !!state.error && !errorDismissed.value)

watch(
  () => state.error,
  (v) => {
    if (v) errorDismissed.value = false
    if (!state.user) bootError.value = v || ''
  }
)

watch(
  () => locale.value,
  () => {
    syncRouteTitle(route)
  }
)

async function retryInit(): Promise<void> {
  errorDismissed.value = false
  bootSlow.value = false
  await init()
  bootError.value = state.error || ''
}

function onKey(e: KeyboardEvent): void {
  const native = e as KeyboardEvent & { isComposing?: boolean; keyCode?: number }
  if (native.isComposing || native.keyCode === 229) return

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    if (!state.user) return
    e.preventDefault()
    state.searchOpen = !state.searchOpen
    return
  }
  if (e.key === 'Escape') {
    if (closeTopOverlay()) {
      e.preventDefault()
    }
    return
  }
  if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
    if (!state.user) return
    e.preventDefault()
    toggleSidebar()
  }
}

let disposed = false
let slowTimer: number | null = null
let unsubFullScreen: (() => void) | null = null
let unsubFocus: (() => void) | null = null

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  slowTimer = window.setTimeout(() => {
    if (!disposed && !state.ready) bootSlow.value = true
  }, 4000)
  const bridge = window.kairoden
  if (bridge?.isFullScreen) {
    bridge
      .isFullScreen()
      .then((full) => {
        if (!disposed) document.documentElement.dataset.fullscreen = full ? 'true' : 'false'
      })
      .catch(() => {
        /* ignore */
      })
  }
  if (bridge?.onFullScreenChange) {
    unsubFullScreen = bridge.onFullScreenChange((full) => {
      document.documentElement.dataset.fullscreen = full ? 'true' : 'false'
    })
  }
  if (bridge?.onWindowFocusChange) {
    unsubFocus = bridge.onWindowFocusChange((focused) => {
      document.documentElement.dataset.windowFocused = focused ? 'true' : 'false'
    })
  }
  await init()
  syncRouteTitle(route)
  if (state.error) bootError.value = state.error
})
onUnmounted(() => {
  disposed = true
  if (slowTimer !== null) {
    window.clearTimeout(slowTimer)
    slowTimer = null
  }
  window.removeEventListener('keydown', onKey)
  unsubFullScreen?.()
  unsubFullScreen = null
  unsubFocus?.()
  unsubFocus = null
})
</script>

<template>
  <div v-if="!state.ready" class="boot-screen">
    <div class="boot-mark">
      <KairodenLogo :size="56" />
    </div>
    <div class="boot-title">{{ brandName }}</div>
    <div class="boot-status"><span class="spinner"></span> {{ t('boot.status') }}</div>
    <div v-if="bootSlow" class="boot-hint">{{ t('boot.slowHint') }}</div>
  </div>

  <AuthView v-else-if="!state.user" :setup-required="state.setupRequired" :boot-error="bootError" :auth-status="state.authStatus" />

  <AppShell v-else :title="title">
    <div v-if="showErrorBar" class="app-error-bar" role="alert">
      <span class="app-error-text">{{ state.error }}</span>
      <button type="button" class="btn btn-sm" @click="retryInit">{{ t('common.reconnect') }}</button>
      <button type="button" class="btn btn-sm btn-ghost" @click="errorDismissed = true">{{ t('common.dismiss') }}</button>
    </div>
    <router-view v-slot="{ Component }">
      <Transition name="view-fade" mode="out-in">
        <keep-alive include="AgentView">
          <component :is="Component" />
        </keep-alive>
      </Transition>
    </router-view>
  </AppShell>

  <ToastHost />
  <ConfirmHost />
  <GlobalSearch v-if="state.user" />
</template>
