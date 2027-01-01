<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { FileText, GitBranch, PanelRightClose, RefreshCw } from 'lucide-vue-next'
import EChart from '../EChart.vue'
import EmptyState from '../ui/EmptyState.vue'
import PaneRestoreRail from '@/components/ui/PaneRestoreRail.vue'
import SplitHandle from '@/components/ui/SplitHandle.vue'
import { useSplitPane } from '@/composables/useSplitPane'
import { get } from '../../api'
import { state, toast } from '../../store'
import { truncate } from '../../utils/format'

const props = withDefaults(defineProps<{ focusId?: string }>(), { focusId: '' })
const emit = defineEmits<{ openId: [docId: string] }>()
const detailPane = useSplitPane({ storageKey: 'brain.graphDetail', defaultSize: 300, min: 230, max: 440, side: 'right' })

const graph = ref<any>(null)
const graphLoading = ref(false)
const graphDepth = ref(2)
const graphFocus = ref('')
const graphFocusId = ref('')
const graphMode = ref<'global' | 'local'>('global')
const graphSelected = ref<any>(null)
const graphSearch = ref('')
const graphLabels = ref(true)
const graphCoreCount = ref(32)
const graphLayout = ref<'radial' | 'cluster' | 'force'>('radial')
const graphZoom = ref(1)
const graphGroups = ref<string[]>([])
const graphChart = ref<any>(null)
const graphLinks = ref<any>(null)
const graphLinksOpen = ref(false)
const graphLinksLoading = ref(false)
const graphLinksTitle = ref('')
const themeVersion = ref(0)

let graphReqSeq = 0
let linksReqSeq = 0
let chartRefForEvents: any = null

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function readVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

function themePalette() {
  void themeVersion.value
  return {
    accent: readVar('--accent', '#d3ae5e'),
    accent2: readVar('--accent-2', '#efd28e'),
    text: readVar('--text', '#e9e7e1'),
    text2: readVar('--text-2', '#c3c1ba'),
    muted: readVar('--muted', '#9aa3b2'),
    faint: readVar('--faint', '#848e9f'),
    panel: readVar('--panel', '#101319'),
    panel2: readVar('--panel-2', '#151922'),
    lineStrong: readVar('--line-strong', 'rgba(255,255,255,0.14)'),
    ok: readVar('--status-ok', '#38b288'),
    warn: readVar('--status-warn', '#dfa14b'),
    err: readVar('--status-err', '#e0605f'),
    info: readVar('--status-info', '#6fa9e8')
  }
}

const groupNames: Record<string, string> = {
  root: '核心基座',
  identity: '身份/风格',
  theses: '标的主线',
  facts: '事实',
  insights: '研究',
  knowledge: '知识',
  journal: '日记/节律',
  system: '系统',
  skills: '技能',
  world: '世界',
  index: '总索引',
  visualizations: '可视化',
  other: '其他'
}

function groupColor(name: string): string {
  const p = themePalette()
  const colors: Record<string, string> = {
    root: p.accent,
    identity: p.accent2,
    theses: p.err,
    facts: p.info,
    insights: p.ok,
    knowledge: 'color-mix(in srgb, ' + p.info + ' 62%, ' + p.err + ' 38%)',
    journal: p.muted,
    system: 'color-mix(in srgb, ' + p.info + ' 70%, ' + p.muted + ' 30%)',
    skills: p.warn,
    world: 'color-mix(in srgb, ' + p.accent + ' 65%, ' + p.warn + ' 35%)',
    index: p.text2,
    visualizations: 'color-mix(in srgb, ' + p.info + ' 55%, ' + p.faint + ' 45%)',
    other: p.faint
  }
  const raw = colors[name] || colors.other
  // ECharts canvas requires concrete CSS color strings (not color-mix in older engines)
  if (raw.startsWith('color-mix(')) {
    const fallbackMap: Record<string, string> = {
      knowledge: p.info,
      system: p.muted,
      world: p.warn,
      visualizations: p.info
    }
    return fallbackMap[name] || p.faint
  }
  return raw
}

function groupLabel(name: string): string {
  return groupNames[name] || name
}

async function loadGraph(): Promise<void> {
  const focusId = graphMode.value === 'local' ? graphFocusId.value || graphSelected.value?.docId || props.focusId : ''
  if (graphMode.value === 'local' && !focusId) {
    toast('请先选择一篇记忆，或点击“当前节点为中心”', 'warn')
    return
  }
  const seq = ++graphReqSeq
  graphLoading.value = true
  try {
    const limit = graphMode.value === 'local' ? 260 : 600
    const r = await get<any>(
      `/brain/graph?depth=${graphDepth.value}&limit=${limit}${focusId ? `&focusId=${encodeURIComponent(focusId)}` : ''}`
    )
    if (seq !== graphReqSeq) return
    graph.value = r
    const names = ((r.stats?.groups || []) as any[]).map((g) => String(g.name))
    const kept = graphGroups.value.filter((g) => names.includes(g))
    graphGroups.value = kept.length ? kept : names
    if (graphMode.value === 'local') {
      graphSelected.value = (r.nodes || []).find((n: any) => n.focus) || (r.nodes || [])[0] || null
    } else if (!graphSelected.value || !(r.nodes || []).some((n: any) => n.id === graphSelected.value.id)) {
      graphSelected.value = (r.nodes || [])[0] || null
    }
    graphZoom.value = 1
  } catch (e) {
    if (seq !== graphReqSeq) return
    toast((e as Error).message, 'error')
  } finally {
    if (seq === graphReqSeq) graphLoading.value = false
  }
}

function setGraphMode(mode: 'global' | 'local'): void {
  graphMode.value = mode
  if (mode === 'global') {
    graphFocus.value = ''
    graphFocusId.value = ''
  } else if (!graphFocusId.value) {
    graphFocusId.value = graphSelected.value?.docId || props.focusId
    graphFocus.value = graphSelected.value?.id || ''
  }
  void loadGraph()
}

function focusGraphNode(node: any): void {
  if (!node?.docId) return
  graphFocusId.value = String(node.docId)
  graphFocus.value = String(node.id)
  graphMode.value = 'local'
  graphDepth.value = 1
  graphSelected.value = node
  void loadGraph()
}

function selectGraphNode(node: any): void {
  graphSelected.value = node
}

function openGraphDoc(node: any): void {
  if (!node?.docId) return
  emit('openId', String(node.docId))
}

function toggleGraphGroup(name: string): void {
  if (graphGroups.value.includes(name)) graphGroups.value = graphGroups.value.filter((g) => g !== name)
  else graphGroups.value = [...graphGroups.value, name]
}

function showAllGraphGroups(): void {
  graphGroups.value = ((graph.value?.stats?.groups || []) as any[]).map((g) => String(g.name))
}

function hideAllGraphGroups(): void {
  graphGroups.value = []
}

async function copyGraphPath(node: any): Promise<void> {
  if (!node?.id) return
  try {
    await navigator.clipboard.writeText(String(node.id))
    toast('路径已复制', 'success')
  } catch {
    toast('复制失败，请手动选择路径', 'warn')
  }
}

function highlightGraphNode(node: any): void {
  const index = filteredGraph.value.nodes.findIndex((n: any) => n.id === node?.id)
  if (index < 0) return
  graphChart.value?.dispatchAction({ type: 'downplay', seriesIndex: 0 })
  graphChart.value?.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: index })
}

async function showGraphLinks(node: any): Promise<void> {
  if (!node?.docId) {
    toast('该节点缺少文档 ID，无法读取双链', 'warn')
    return
  }
  const seq = ++linksReqSeq
  graphSelected.value = node
  if (detailPane.collapsed.value) detailPane.expand()
  graphLinksOpen.value = true
  graphLinksLoading.value = true
  graphLinks.value = null
  graphLinksTitle.value = String(node.title || node.id || '')
  highlightGraphNode(node)
  try {
    const res = await get<any>(`/brain/links?id=${encodeURIComponent(String(node.docId))}`)
    if (seq !== linksReqSeq) return
    graphLinks.value = res
  } catch (e) {
    if (seq !== linksReqSeq) return
    graphLinksOpen.value = false
    toast((e as Error).message, 'error')
  } finally {
    if (seq === linksReqSeq) graphLinksLoading.value = false
  }
}

async function openLinkedPath(path: string): Promise<void> {
  if (!path) return
  try {
    const r = await get<any>(`/brain/resolve?path=${encodeURIComponent(path)}`)
    if (r?.id) emit('openId', String(r.id))
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

function syncZoomFromChart(params: any): void {
  const factor = Number(params?.zoom)
  if (Number.isFinite(factor) && factor > 0) {
    graphZoom.value = Math.max(0.2, Math.min(2.4, Number((graphZoom.value * factor).toFixed(2))))
  }
}

function onGraphReady(chart: any): void {
  if (chartRefForEvents && chartRefForEvents !== chart) {
    chartRefForEvents.off('graphroam', syncZoomFromChart)
  }
  graphChart.value = chart
  chartRefForEvents = chart
  chart.on('graphroam', syncZoomFromChart)
}

function setGraphZoom(next: number): void {
  const clamped = Math.max(0.2, Math.min(2.4, Number(next.toFixed(2))))
  const chart = graphChart.value
  graphZoom.value = clamped
  if (!chart) return
  // Update zoom in-place without triggering full ECharts option replacement or wiping user pan/positions
  chart.setOption({ series: [{ id: 'brain-graph', zoom: clamped }] }, { notMerge: false })
}

function fitGraph(): void {
  const chart = graphChart.value
  graphZoom.value = 1
  if (!chart) return
  chart.setOption({ series: [{ id: 'brain-graph', zoom: 1, center: null }] }, { notMerge: false })
}

function clusterLayout(nodes: any[]): Map<string, { x: number; y: number }> {
  const groups = new Map<string, any[]>()
  for (const n of nodes) {
    const arr = groups.get(String(n.group)) || []
    arr.push(n)
    groups.set(String(n.group), arr)
  }
  const order = ['root', 'identity', 'theses', 'facts', 'insights', 'knowledge', 'journal', 'system', 'skills', 'world', 'index', 'visualizations', 'other']
  const entries = [...groups.entries()].sort((a, b) => {
    const ai = order.indexOf(a[0])
    const bi = order.indexOf(b[0])
    if (ai !== bi) return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi)
    return b[1].length - a[1].length
  })
  const cols = entries.length <= 4 ? 2 : entries.length <= 9 ? 3 : 4
  const cellW = 560
  const cellH = 500
  const positions = new Map<string, { x: number; y: number }>()
  entries.forEach(([, list], idx) => {
    const col = idx % cols
    const row = Math.floor(idx / cols)
    const cx = 420 + col * cellW
    const cy = 520 + row * cellH
    const sorted = [...list].sort((a, b) => Number(b.influence || 0) - Number(a.influence || 0))
    sorted.forEach((n, i) => {
      if (i === 0) {
        positions.set(n.id, { x: cx, y: cy })
        return
      }
      const angle = i * 2.399963
      const radius = 22 + Math.sqrt(i) * (sorted.length > 45 ? 32 : 42)
      positions.set(n.id, { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius })
    })
  })
  return positions
}

function radialLayout(nodes: any[]): Map<string, { x: number; y: number }> {
  const sorted = [...nodes].sort((a, b) => Number(b.influence || 0) - Number(a.influence || 0))
  const positions = new Map<string, { x: number; y: number }>()
  const ringSizes = [1, 7, 12, 18, 26, 36]
  let index = 0
  let ring = 0
  let radius = 0
  while (index < sorted.length) {
    const count = ringSizes[ring] || 40
    const slice = sorted.slice(index, index + count)
    slice.forEach((n, i) => {
      const angle = count === 1 ? 0 : -Math.PI / 2 + (i * Math.PI * 2) / count
      positions.set(n.id, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius })
    })
    index += count
    ring += 1
    radius += ring === 1 ? 190 : 118
  }
  return positions
}

const graphGroupCounts = computed(() => (graph.value?.stats?.groups || []) as any[])

const filteredGraph = computed(() => {
  const g = graph.value || { nodes: [], edges: [] }
  const q = graphSearch.value.trim().toLowerCase()
  let nodes = (g.nodes || []) as any[]
  if (graphMode.value === 'global') {
    nodes = nodes
      .filter((n) => Number(n.degree || 0) > 0)
      .sort((a, b) => Number(b.influence || 0) - Number(a.influence || 0))
      .slice(0, graphCoreCount.value >= 999 ? nodes.length : graphCoreCount.value)
  }
  nodes = nodes.filter((n: any) => {
    if (graphGroups.value.length && !graphGroups.value.includes(n.group)) return false
    if (!q) return true
    return `${n.title} ${n.id} ${(n.tags || []).join(' ')}`.toLowerCase().includes(q)
  })
  const ids = new Set(nodes.map((n: any) => n.id))
  const degree = new Map<string, number>(nodes.map((n: any) => [String(n.id), Number(n.degree || 0)] as [string, number]))
  let edges = ((g.edges || []) as any[]).filter((e: any) => ids.has(e.source) && ids.has(e.target))
  const cap = Math.max(60, Math.round(nodes.length * (graphMode.value === 'local' ? 3.2 : 2)))
  edges = [...edges]
    .sort((a: any, b: any) => {
      const sa = (degree.get(a.source) || 0) + (degree.get(a.target) || 0) + Number(a.weight || 1) * 6
      const sb = (degree.get(b.source) || 0) + (degree.get(b.target) || 0) + Number(b.weight || 1) * 6
      return sb - sa
    })
    .slice(0, cap)
  return { nodes, edges }
})

const graphHubs = computed(() =>
  [...filteredGraph.value.nodes]
    .sort((a: any, b: any) => Number(b.influence || 0) - Number(a.influence || 0))
    .slice(0, 14)
)

const graphOption = computed(() => {
  const p = themePalette()
  const g = filteredGraph.value
  const ranked = [...g.nodes].sort((a: any, b: any) => Number(b.influence || 0) - Number(a.influence || 0))
  const rankMap = new Map(ranked.map((n: any, i: number) => [n.id, i]))
  const groups: string[] = [...new Set(g.nodes.map((n: any) => String(n.group)))] as string[]
  const categories = groups.map((name) => ({ name: groupLabel(name), itemStyle: { color: groupColor(name) } }))
  const catIndex = new Map(groups.map((grp, i) => [grp, i]))
  const maxInfluence = Math.max(1, ...g.nodes.map((n: any) => Number(n.influence || 0)))
  let positions: Map<string, { x: number; y: number }> | null = null
  if (graphLayout.value === 'radial') positions = radialLayout(g.nodes)
  else if (graphLayout.value === 'cluster') positions = clusterLayout(g.nodes)
  const nodes = g.nodes.map((n: any) => {
    const influence = Number(n.influence || 0)
    const rank = rankMap.get(n.id) ?? 99
    const top = rank < 7
    const px = positions?.get(n.id)?.x ?? 0
    const size = top
      ? rank === 0
        ? 46
        : 28 + Math.max(0, 6 - rank) * 1.4
      : Math.max(5, Math.min(15, 5 + Math.sqrt(influence / maxInfluence) * 10))
    return {
      id: n.id,
      name: n.title,
      value: n.id,
      category: catIndex.get(String(n.group)) ?? 0,
      symbolSize: size,
      x: positions?.get(n.id)?.x,
      y: positions?.get(n.id)?.y,
      fixed: !!positions,
      raw: n,
      itemStyle: {
        color: groupColor(String(n.group)),
        borderColor: rank === 0 ? p.accent2 : top ? p.text2 : 'transparent',
        borderWidth: rank === 0 ? 3 : top ? 2 : 0,
        shadowBlur: rank === 0 ? 34 : top ? 18 : 0,
        shadowColor: groupColor(String(n.group)),
        opacity: top ? 1 : 0.56
      },
      label: {
        show: graphLabels.value && (rank < 4 || g.nodes.length <= 16),
        color: rank === 0 ? p.accent2 : p.text2,
        fontSize: rank === 0 ? 13 : 11,
        fontWeight: rank === 0 ? 700 : 500,
        position: rank === 0 ? 'bottom' : px >= 0 ? 'right' : 'left',
        distance: rank === 0 ? 24 : 12,
        textShadowBlur: 8,
        textShadowColor: p.panel,
        formatter: () => truncate(n.title, 14)
      }
    }
  })
  const nodeGroup = new Map(g.nodes.map((n: any) => [n.id, String(n.group)]))
  const nodeRank = new Map(g.nodes.map((n: any) => [n.id, rankMap.get(n.id) ?? 99]))
  const links = g.edges.map((e: any) => {
    const same = nodeGroup.get(e.source) === nodeGroup.get(e.target)
    const hot = (nodeRank.get(e.source) ?? 99) < 7 || (nodeRank.get(e.target) ?? 99) < 7
    return {
      source: e.source,
      target: e.target,
      value: e.weight || 1,
      lineStyle: {
        width: Math.min(1.8, 0.5 + Math.log10(Number(e.weight || 1) + 1)),
        opacity: graphLayout.value === 'radial' ? (hot ? 0.28 : 0.1) : same ? 0.36 : 0.1,
        color: hot ? p.accent : same ? p.muted : p.faint
      }
    }
  })
  return {
    animation: false,
    animationDuration: 0,
    backgroundColor: 'transparent',
    textStyle: { color: p.text2, fontFamily: '-apple-system, PingFang SC, sans-serif' },
    tooltip: {
      backgroundColor: p.panel2,
      borderColor: p.lineStrong,
      textStyle: { color: p.text2, fontSize: 11 },
      formatter: (param: any) => {
        if (param.dataType === 'edge') {
          const src = escapeHtml(String(param.data?.source ?? '').split('/').pop())
          const dst = escapeHtml(String(param.data?.target ?? '').split('/').pop())
          return `${src} → ${dst}`
        }
        const n = param.data?.raw
        if (!n) return ''
        const title = escapeHtml(n.title)
        const grpLabel = escapeHtml(groupLabel(String(n.group || 'other')))
        const grpColor = escapeHtml(groupColor(String(n.group || 'other')))
        const influence = escapeHtml(n.influence ?? 0)
        const degree = escapeHtml(n.degree ?? 0)
        const inDeg = escapeHtml(n.inDegree ?? 0)
        const outDeg = escapeHtml(n.outDegree ?? 0)
        const docId = escapeHtml(n.id)
        const excerpt = escapeHtml(String(n.excerpt || '').slice(0, 150))
        return `<div style="line-height:1.7;max-width:340px;white-space:normal">
          <b>${title}</b>
          <div style="color:${grpColor}">${grpLabel} · 影响力 ${influence}</div>
          <div style="color:${escapeHtml(p.muted)}">链接 ${degree}（入 ${inDeg} / 出 ${outDeg}）</div>
          <div style="color:${escapeHtml(p.faint)};word-break:break-all">${docId}</div>
          ${excerpt ? `<div style="color:${escapeHtml(p.muted)};margin-top:3px">${excerpt}</div>` : ''}
        </div>`
      }
    },
    series: [
      {
        id: 'brain-graph',
        type: 'graph',
        layout: positions ? 'none' : 'force',
        force: positions
          ? undefined
          : { repulsion: 380, edgeLength: [70, 180], gravity: 0.06, friction: 0.62, layoutAnimation: false },
        roam: true,
        draggable: true,
        zoom: 1,
        categories,
        data: nodes,
        links,
        labelLayout: { hideOverlap: true },
        lineStyle: { curveness: 0.06 },
        emphasis: {
          focus: 'adjacency',
          scale: 1.25,
          label: { show: true, fontSize: 12, fontWeight: 600 },
          lineStyle: { width: 2, opacity: 0.9, color: p.accent2 }
        },
        blur: { itemStyle: { opacity: 0.08 }, lineStyle: { opacity: 0.03 }, label: { opacity: 0.1 } },
        selectedMode: 'single',
        select: { itemStyle: { borderColor: p.text, borderWidth: 3 }, label: { show: true } }
      }
    ]
  }
})

function onGraphClick(p: any): void {
  if (p?.dataType === 'node' && p.data?.raw) {
    graphSelected.value = p.data.raw
    if (detailPane.collapsed.value) detailPane.expand()
  }
}

watch(
  () => state.theme,
  () => {
    themeVersion.value++
  }
)

onMounted(() => {
  void loadGraph()
})

onBeforeUnmount(() => {
  graphReqSeq++
  linksReqSeq++
  if (chartRefForEvents) {
    chartRefForEvents.off('graphroam', syncZoomFromChart)
    chartRefForEvents = null
  }
})
</script>

<template>
  <div class="graph-root">
    <div class="card graph-controls">
      <div class="row wrap gap6">
        <div class="seg">
          <button type="button" :class="{ on: graphMode === 'global' }" @click="setGraphMode('global')">核心星图</button>
          <button type="button" :class="{ on: graphMode === 'local' }" @click="setGraphMode('local')">局部图谱</button>
        </div>
        <select v-if="graphMode === 'local'" v-model.number="graphDepth" class="select" style="width: 82px; height: 27px" @change="loadGraph">
          <option :value="1">1 跳</option>
          <option :value="2">2 跳</option>
          <option :value="3">3 跳</option>
        </select>
        <select v-else v-model.number="graphCoreCount" class="select" style="width: 118px; height: 27px">
          <option :value="32">32 个核心</option>
          <option :value="48">48 个核心</option>
          <option :value="80">80 个核心</option>
          <option :value="120">120 个核心</option>
          <option :value="999">全部核心</option>
        </select>
        <input v-model="graphSearch" class="input" style="width: 190px; height: 27px" placeholder="搜索记忆 / 标签 / 路径" />
        <select v-model="graphLayout" class="select" style="width: 108px; height: 27px">
          <option value="radial">影响力星图</option>
          <option value="cluster">目录聚类</option>
          <option value="force">力导向</option>
        </select>
        <label class="check"><input v-model="graphLabels" type="checkbox" /> 标签</label>
        <span class="spacer"></span>
        <button
          type="button"
          class="btn btn-sm"
          @click="graphFocusId = graphSelected?.docId || focusId; graphFocus = graphSelected?.id || ''; setGraphMode('local')"
        >
          当前节点为中心
        </button>
        <button type="button" class="btn btn-sm" :disabled="graphLoading" title="刷新图谱" @click="loadGraph">
          <RefreshCw :size="13" :class="{ spin: graphLoading }" />
        </button>
      </div>
      <div v-if="graphMode === 'local' && graphFocus" class="graph-focus-line">
        <GitBranch :size="12" class="accent" />
        <span class="tiny faint">中心</span>
        <span class="mono tiny">{{ graphFocus }}</span>
        <button type="button" class="btn btn-xs" @click="setGraphMode('global')">退出局部</button>
      </div>
    </div>

    <div class="graph-layout mt12">
      <div class="card graph-card split-main">
        <div class="card-head graph-card-head">
          <GitBranch :size="14" class="accent" />
          <div class="card-title">{{ graphMode === 'local' ? '局部记忆图谱' : '核心记忆星图' }}</div>
          <span class="badge num">{{ filteredGraph.nodes.length }} 节点</span>
          <span class="badge num">{{ filteredGraph.edges.length }} 连接</span>
          <span v-if="graph?.stats" class="badge num">全库 {{ graph.stats.totalNodes }} 页</span>
          <span class="spacer"></span>
          <span class="tiny faint graph-hint">影响力越高越靠近中心</span>
          <span class="tiny faint num">{{ Math.round(graphZoom * 100) }}%</span>
          <button type="button" class="btn btn-xs" title="缩小" aria-label="缩小图谱" @click="setGraphZoom(graphZoom - 0.2)">−</button>
          <button type="button" class="btn btn-xs" title="适应视图" @click="fitGraph">适应</button>
          <button type="button" class="btn btn-xs" title="放大" aria-label="放大图谱" @click="setGraphZoom(graphZoom + 0.2)">+</button>
        </div>
        <div class="graph-canvas-wrap">
          <div v-if="graphLoading" class="loading graph-placeholder"><span class="spinner"></span> 计算记忆网络…</div>
          <EmptyState
            v-else-if="!filteredGraph.nodes.length"
            :icon="GitBranch"
            title="当前筛选下没有节点"
            description="尝试清空搜索词或勾选更多目录分组。"
            class="graph-placeholder"
          />
          <EChart v-else :option="graphOption" height="100%" @click="onGraphClick" @ready="onGraphReady" />
        </div>
        <div class="card-foot graph-card-foot">
          <span class="tiny faint">点击节点查看详情；悬停高亮相邻关系；支持拖动与滚轮缩放。</span>
          <span class="spacer"></span>
          <span class="tiny faint num">显示 {{ filteredGraph.nodes.length }} 节点 · {{ filteredGraph.edges.length }} 链接</span>
        </div>
      </div>

      <SplitHandle
        v-show="!detailPane.collapsed.value"
        :dragging="detailPane.dragging.value"
        :collapsed="detailPane.collapsed.value"
        side="right"
        @dragstart="detailPane.startDrag"
        @reset="detailPane.reset"
        @keydown="detailPane.onKeydown"
      />

      <aside
        class="graph-side split-pane"
        :class="{ 'is-collapsed': detailPane.collapsed.value, animating: !detailPane.dragging.value }"
        :style="{ width: detailPane.styleWidth.value }"
      >
        <div class="card">
          <div class="card-head detail-pane-head">
            <FileText :size="14" class="accent" />
            <div class="card-title">节点详情</div>
            <span class="spacer"></span>
            <button
              type="button"
              class="icon-btn pane-collapse-btn"
              title="收起节点详情"
              aria-label="收起节点详情"
              @click="detailPane.collapse()"
            >
              <PanelRightClose :size="13" />
            </button>
          </div>
          <div v-if="graphSelected" class="card-body">
            <div class="row wrap gap6">
              <span class="badge" :style="{ color: groupColor(graphSelected.group), borderColor: groupColor(graphSelected.group) }">{{ groupLabel(graphSelected.group) }}</span>
              <span class="badge accent num">影响力 {{ graphSelected.influence }}</span>
              <span class="tiny faint num">链接 {{ graphSelected.degree }} · 入 {{ graphSelected.inDegree }} / 出 {{ graphSelected.outDegree }}</span>
            </div>
            <div class="graph-node-title">{{ graphSelected.title }}</div>
            <div class="mono tiny faint graph-path">{{ graphSelected.id }}</div>
            <div v-if="graphSelected.excerpt" class="tiny muted mt8" style="line-height: 1.7">{{ graphSelected.excerpt }}</div>
            <div v-if="graphSelected.tags?.length" class="row wrap mt8 gap4">
              <span v-for="t in graphSelected.tags.slice(0, 6)" :key="t" class="tag">{{ t }}</span>
            </div>
            <div class="row wrap mt12 gap6">
              <button type="button" class="btn btn-sm btn-primary" @click="openGraphDoc(graphSelected)">打开文档</button>
              <button type="button" class="btn btn-sm" @click="focusGraphNode(graphSelected)">以此为中心</button>
              <button type="button" class="btn btn-sm" @click="showGraphLinks(graphSelected)">查看双链</button>
            </div>
            <button type="button" class="btn btn-sm btn-ghost mt8" @click="copyGraphPath(graphSelected)">复制路径</button>
          </div>
          <div v-else class="card-body tiny faint" style="line-height: 1.8">
            点击图谱中的节点查看详情。节点越大、越靠近中心，说明被越多记忆引用，代表核心认知锚点。
          </div>
        </div>

        <div v-if="graphLinksOpen" class="card">
          <div class="card-head">
            <GitBranch :size="14" class="accent" />
            <div class="card-title">双链预览</div>
            <span class="spacer"></span>
            <button type="button" class="btn btn-xs" @click="graphLinksOpen = false">收起</button>
          </div>
          <div v-if="graphLinksLoading" class="loading" style="height: 90px"><span class="spinner"></span> 读取双链…</div>
          <div v-else-if="graphLinks" class="card-body graph-links">
            <div class="tiny faint ellipsis" :title="graphLinksTitle">当前：{{ graphLinksTitle }}</div>
            <div class="section-title mt8">出链 <span class="num">{{ graphLinks.out?.length || 0 }}</span></div>
            <div v-if="graphLinks.out?.length" class="link-list">
              <button
                v-for="(o, i) in graphLinks.out"
                :key="'out-' + i + '-' + (o.path || o.target)"
                type="button"
                class="link-row"
                :class="{ broken: !o.exists }"
                :disabled="!o.exists"
                :title="o.path || o.target"
                @click="o.exists && openLinkedPath(o.path)"
              >
                <span class="ellipsis">{{ o.path || o.target }}</span>
                <span v-if="!o.exists" class="badge danger">断链</span>
              </button>
            </div>
            <div v-else class="tiny faint">没有出链。</div>
            <div class="section-title mt12">反链 <span class="num">{{ graphLinks.backlinks?.length || 0 }}</span></div>
            <div v-if="graphLinks.backlinks?.length" class="link-list">
              <button
                v-for="(b, i) in graphLinks.backlinks"
                :key="'back-' + i + '-' + b.path"
                type="button"
                class="link-row"
                :title="b.path"
                @click="openLinkedPath(b.path)"
              >
                <span class="ellipsis">{{ b.path }}</span>
              </button>
            </div>
            <div v-else class="tiny faint">没有反链。</div>
            <div v-if="graphLinks.tags?.length" class="row wrap mt12 gap4">
              <span v-for="t in graphLinks.tags.slice(0, 8)" :key="t" class="tag">{{ t }}</span>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <GitBranch :size="14" class="accent" />
            <div class="card-title">核心记忆</div>
            <span class="spacer"></span>
            <span class="tiny faint">按影响力</span>
          </div>
          <div class="card-body graph-hubs">
            <div v-for="(h, i) in graphHubs" :key="h.id" class="hub-row" :class="{ on: graphSelected?.id === h.id }">
              <button type="button" class="hub-main" @click="selectGraphNode(h)">
                <span class="hub-rank num">{{ i + 1 }}</span>
                <span class="hub-title">{{ h.title }}</span>
                <span class="hub-degree num">{{ h.influence }}</span>
              </button>
              <button type="button" class="btn btn-xs" @click="focusGraphNode(h)">聚焦</button>
            </div>
            <div v-if="!graphHubs.length" class="tiny faint">当前筛选下没有节点。</div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title">目录分组</div>
            <span class="spacer"></span>
            <button type="button" class="btn btn-xs" @click="showAllGraphGroups">全选</button>
            <button type="button" class="btn btn-xs" @click="hideAllGraphGroups">清空</button>
          </div>
          <div class="card-body graph-groups">
            <button
              v-for="g in graphGroupCounts"
              :key="g.name"
              type="button"
              class="graph-group"
              :class="{ on: graphGroups.includes(g.name) }"
              @click="toggleGraphGroup(g.name)"
            >
              <i class="dot" :style="{ background: groupColor(g.name) }"></i>
              <span class="ellipsis">{{ groupLabel(g.name) }}</span>
              <span class="faint num">{{ g.count }}</span>
            </button>
          </div>
        </div>
      </aside>

      <PaneRestoreRail
        v-if="detailPane.collapsed.value"
        side="right"
        label="节点详情"
        class="restore-rail-right"
        @restore="detailPane.expand()"
      />
    </div>
  </div>
</template>

<style scoped>
.graph-root {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.graph-controls {
  padding: 10px 12px;
}
.graph-focus-line {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
  min-width: 0;
}
.graph-layout {
  display: flex;
  align-items: stretch;
  gap: 0;
  min-width: 0;
  height: clamp(540px, calc(100vh - 206px), 840px);
  overflow: hidden;
}
.graph-card {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background-image:
    radial-gradient(ellipse at 50% 42%, color-mix(in srgb, var(--accent) 6%, transparent), transparent 58%),
    radial-gradient(ellipse at 50% 100%, color-mix(in srgb, var(--status-info) 3.5%, transparent), transparent 55%);
}
.graph-card-head {
  flex: none;
  flex-wrap: wrap;
  row-gap: 6px;
}
.graph-hint {
  white-space: nowrap;
}
.graph-canvas-wrap {
  flex: 1;
  min-height: 0;
  width: 100%;
  position: relative;
  overflow: hidden;
}
.graph-placeholder {
  height: 100%;
}
.graph-card-foot {
  flex: none;
  flex-wrap: wrap;
  gap: 6px;
}
.graph-side {
  flex: none;
  max-width: 48%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.graph-side > .card {
  flex: none;
}
.graph-side.is-collapsed {
  border-width: 0 !important;
  padding: 0 !important;
}
.detail-pane-head {
  padding: 8px 10px;
  gap: 6px;
  flex-wrap: nowrap;
}
.pane-collapse-btn {
  width: 24px;
  height: 24px;
  flex: none;
}
.restore-rail-right {
  margin-left: 8px;
}
.graph-node-title {
  margin-top: 9px;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.45;
}
.graph-path {
  margin-top: 3px;
  word-break: break-all;
}
.graph-links {
  padding-top: 10px;
}
.link-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 210px;
  overflow-y: auto;
}
.link-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 5px 7px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  font-size: 11px;
  text-align: left;
}
.link-row:hover:not(:disabled) {
  background: var(--bg-soft);
  border-color: var(--line-strong);
  color: var(--text);
}
.link-row.broken {
  opacity: 0.65;
  cursor: default;
}
.link-row .badge {
  margin-left: auto;
  flex: none;
}
.link-row .ellipsis {
  flex: 1;
  min-width: 0;
}
.graph-hubs {
  padding-top: 4px;
  padding-bottom: 4px;
  max-height: 330px;
  overflow-y: auto;
}
.hub-row {
  display: flex;
  align-items: center;
  gap: 6px;
  border-bottom: 1px solid var(--line-subtle);
  padding: 4px 0;
}
.hub-row:last-child {
  border-bottom: none;
}
.hub-row.on {
  background: var(--accent-soft);
  border-radius: var(--r-sm);
}
.hub-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  border: none;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  padding: 4px 5px;
  text-align: left;
}
.hub-main:hover {
  color: var(--text);
}
.hub-rank {
  width: 18px;
  flex: none;
  color: var(--faint);
  font-size: 11px;
}
.hub-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
}
.hub-degree {
  width: 38px;
  flex: none;
  text-align: right;
  color: var(--accent-2);
  font-size: 11px;
}
.graph-groups {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  padding-top: 10px;
}
.graph-group {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 5px 7px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--faint);
  font-size: 11px;
  cursor: pointer;
  text-align: left;
}
.graph-group.on {
  color: var(--text-2);
  background: var(--bg-soft);
  border-color: var(--line-strong);
}
.graph-group .faint {
  margin-left: auto;
}
</style>
