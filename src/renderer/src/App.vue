<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppShell from './components/AppShell.vue'
import AuthView from './views/AuthView.vue'
import ToastHost from './components/ToastHost.vue'
import ConfirmHost from './components/ConfirmHost.vue'
import GlobalSearch from './components/GlobalSearch.vue'
import KairodenLogo from './components/ui/KairodenLogo.vue'
import { closeTopOverlay, init, state, toggleSidebar } from './store'

const route = useRoute()
const bootError = ref('')
const errorDismissed = ref(false)
const title = computed(() => (route.meta.title as string) || 'Kairoden Markets')
const showErrorBar = computed(() => !!state.user && !!state.error && !errorDismissed.value)

watch(
  () => state.error,
  (v) => {
    if (v) errorDismissed.value = false
    if (!state.user) bootError.value = v || ''
  }
)

async function retryInit(): Promise<void> {
  errorDismissed.value = false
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
let unsubFullScreen: (() => void) | null = null
let unsubFocus: (() => void) | null = null

onMounted(async () => {
  window.addEventListener('keydown', onKey)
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
  if (state.error) bootError.value = state.error
})
onUnmounted(() => {
  disposed = true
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
      <KairodenLogo :size="48" />
    </div>
    <div class="boot-title">Kairoden Markets</div>
    <div class="boot-status"><span class="spinner"></span> 正在启动本地数据服务与认知索引…</div>
  </div>

  <AuthView v-else-if="!state.user" :setup-required="state.setupRequired" :boot-error="bootError" :auth-status="state.authStatus" />

  <AppShell v-else :title="title">
    <div v-if="showErrorBar" class="app-error-bar" role="alert">
      <span class="app-error-text">{{ state.error }}</span>
      <button type="button" class="btn btn-sm" @click="retryInit">重连数据服务</button>
      <button type="button" class="btn btn-sm btn-ghost" @click="errorDismissed = true">忽略</button>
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

<style>
.boot-screen {
  height: 100vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  background: radial-gradient(60% 50% at 50% 35%, var(--accent-soft), transparent 70%), var(--bg);
  -webkit-app-region: drag;
}
.boot-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 6px;
  filter: drop-shadow(0 16px 40px rgba(0, 0, 0, 0.45));
}
.boot-title {
  font-size: 20px;
  font-weight: 650;
  letter-spacing: 0.06em;
}
.boot-status {
  color: var(--muted);
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.app-error-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
  padding: 9px 12px;
  border: 1px solid color-mix(in srgb, var(--status-err) 34%, transparent);
  border-radius: var(--r-sm);
  background: var(--status-err-soft);
  color: var(--status-err-text);
  font-size: 12px;
}
.app-error-text {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}
</style>
