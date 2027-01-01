<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { state } from '../store'

const props = withDefaults(
  defineProps<{
    option: Record<string, any>
    height?: string
    loading?: boolean
    notMerge?: boolean
  }>(),
  {
    height: '420px',
    loading: false,
    notMerge: true
  }
)
const emit = defineEmits<{ click: [params: any]; ready: [chart: echarts.ECharts] }>()
const el = ref<HTMLDivElement | null>(null)
let chart: echarts.ECharts | null = null
let observer: ResizeObserver | null = null
let resizeRaf = 0

function readThemeLoadingStyle() {
  const cs = getComputedStyle(document.documentElement)
  const color = cs.getPropertyValue('--accent').trim() || '#d3ae5e'
  const textColor = cs.getPropertyValue('--muted').trim() || '#9aa3b2'
  const panel = cs.getPropertyValue('--panel').trim() || '#101319'
  return {
    text: '加载中',
    color,
    textColor,
    maskColor: `color-mix(in srgb, ${panel} 72%, transparent)`
  }
}

function applyLoading(v: boolean): void {
  if (!chart) return
  if (v) chart.showLoading('default', readThemeLoadingStyle())
  else chart.hideLoading()
}

function scheduleResize(): void {
  if (resizeRaf) cancelAnimationFrame(resizeRaf)
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0
    const node = el.value
    if (!node) return
    const { width, height } = node.getBoundingClientRect()
    if (width > 0 && height > 0) chart?.resize()
  })
}

onMounted(() => {
  if (!el.value) return
  chart = echarts.init(el.value, undefined, { renderer: 'canvas' })
  chart.setOption(props.option, { notMerge: props.notMerge, lazyUpdate: true })
  if (props.loading) applyLoading(true)
  chart.on('click', (p) => emit('click', p))
  emit('ready', chart)
  observer = new ResizeObserver(scheduleResize)
  observer.observe(el.value)
})

watch(
  () => props.option,
  (opt) => {
    chart?.setOption(opt, { notMerge: props.notMerge, lazyUpdate: true })
  }
)

watch(
  () => props.loading,
  (v) => applyLoading(v)
)

watch(
  () => state.theme,
  () => {
    if (props.loading) applyLoading(true)
  }
)

onBeforeUnmount(() => {
  if (resizeRaf) cancelAnimationFrame(resizeRaf)
  resizeRaf = 0
  observer?.disconnect()
  observer = null
  chart?.dispose()
  chart = null
})
</script>

<template>
  <div ref="el" :style="{ height, width: '100%' }"></div>
</template>
