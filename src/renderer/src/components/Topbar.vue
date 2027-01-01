<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Cpu, PanelLeftOpen, Search } from 'lucide-vue-next'
import { state, toggleSidebar } from '../store'
import { isProviderReady, modShortcut } from '../utils/desktop'
import { countdown, fmtIndex, fmtPct, pnlClass } from '../utils/format'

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

const nextLabel = computed(() => {
  void now.value
  if (!rhythmEnabled.value) return '未启用'
  const at = heartbeat.value.nextWakeAt ? new Date(String(heartbeat.value.nextWakeAt)).getTime() : 0
  if (!at) return '未安排'
  return countdown(Math.round((at - Date.now()) / 1000))
})
const rhythmStatus = computed(() => {
  if (rhythmRunning.value) return '执行中'
  if (!rhythmEnabled.value) return '节律已暂停'
  return `节律已开启 · ${nextLabel.value}`
})
const rhythmTitle = computed(() => {
  if (rhythmRunning.value) return 'Kairoden自主节律正在执行 · 点击进入驾驶舱'
  if (!rhythmEnabled.value) return '自主节律已暂停 · 点击进入驾驶舱开启'
  return `下一次自主唤醒 ${nextLabel.value} · 点击进入驾驶舱`
})
const providerTitle = computed(() => {
  if (!provider.value) return '点击前往设置配置模型'
  if (!providerOk.value) return `${provider.value.name || '当前模型'} 缺少 API Key · 点击前往设置`
  return `${provider.value.name || '模型'} · ${provider.value.baseUrl || ''}`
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
      :title="`展开侧栏 (${modShortcut('\\')})`"
      aria-label="展开侧栏"
      @click="toggleSidebar"
    >
      <PanelLeftOpen :size="15" />
    </button>
    <div class="topbar-title" @dblclick="onTitlebarDblClick">{{ title }}</div>

    <button type="button" class="search-trigger" :title="`打开命令面板 (${modShortcut('K')})`" @click="state.searchOpen = true">
      <Search :size="14" />
      <span class="search-trigger-text">搜索标的 / 跳转工作区</span>
      <span class="kbd">{{ modShortcut('K') }}</span>
    </button>

    <div class="topbar-status" :title="String(market.beijingTime || '')">
      <i class="dot" :class="market.open ? '' : 'amber'" aria-hidden="true"></i>
      <span class="topbar-market">{{ market.label || '—' }}</span>
      <span v-if="sh" class="num" :class="pnlClass(sh.changePct)">
        {{ sh.name }} {{ fmtIndex(sh.price) }} {{ fmtPct(sh.changePct) }}
      </span>
    </div>

    <button
      type="button"
      class="topbar-status"
      :class="{ clickable: !providerOk }"
      :title="providerTitle"
      @click="router.push('/settings')"
    >
      <Cpu :size="13" />
      <span class="ellipsis" style="max-width: 150px">{{ provider?.model || '未配置模型 · 去设置' }}</span>
    </button>

    <button
      type="button"
      class="rhythm-pill"
      :class="{ on: rhythmEnabled, running: rhythmRunning }"
      :title="rhythmTitle"
      @click="router.push('/cockpit')"
    >
      <span class="rhythm-pill-dot" aria-hidden="true"></span>
      <span class="rhythm-pill-label">自主节律</span>
      <span class="rhythm-pill-text num">{{ rhythmStatus }}</span>
    </button>
  </header>
</template>
