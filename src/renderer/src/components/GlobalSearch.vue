<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type Component } from 'vue'
import { useRouter } from 'vue-router'
import {
  Activity,
  ArrowLeftRight,
  BadgeCheck,
  Brain,
  Briefcase,
  CandlestickChart,
  CornerDownLeft,
  FileText,
  HeartPulse,
  Info,
  Newspaper,
  NotebookPen,
  Radar,
  Search,
  Settings,
  Sparkles,
  Star,
  TrendingUp,
  Users,
  X
} from 'lucide-vue-next'
import { get } from '../api'
import { brandName, t } from '../i18n'
import { pushOverlay, removeOverlay, state } from '../store'

interface QuickCommand {
  key: string
  group: 'workspace' | 'action'
  label: string
  desc: string
  breadcrumb: string
  to: string | { path: string; query?: Record<string, string> }
  icon: Component
  keywords: string
  adminOnly?: boolean
}

interface ResultEntry {
  kind: 'stock' | 'intel' | 'research' | 'brain'
  data: any
}

type FlatEntry = { kind: 'command'; data: QuickCommand } | ResultEntry

const QUICK = computed<QuickCommand[]>(() => [
  { key: 'cockpit', group: 'workspace', label: t('nav.cockpit'), desc: t('cockpit.heroTitle'), breadcrumb: t('nav.cockpit'), to: '/cockpit', icon: Activity, keywords: '生命 总览 dashboard 首页 cockpit' },
  { key: 'agent', group: 'workspace', label: t('nav.agent'), desc: t('cockpit.askBtn'), breadcrumb: t('nav.agent'), to: '/agent', icon: Sparkles, keywords: 'ai 助手 聊天 agent chat' },
  { key: 'positions', group: 'workspace', label: t('tab.positions'), desc: t('nav.portfolio'), breadcrumb: `${t('nav.portfolio')} › ${t('tab.positions')}`, to: '/positions', icon: Briefcase, keywords: '资产 仓位 账户 position portfolio' },
  { key: 'performance', group: 'workspace', label: t('tab.performance'), desc: t('nav.portfolio'), breadcrumb: `${t('nav.portfolio')} › ${t('tab.performance')}`, to: { path: '/performance', query: { view: 'compare' } }, icon: TrendingUp, keywords: '对比 收益 归因 performance twr alpha' },
  { key: 'trades', group: 'workspace', label: t('tab.trades'), desc: t('nav.portfolio'), breadcrumb: `${t('nav.portfolio')} › ${t('tab.trades')}`, to: '/trades', icon: ArrowLeftRight, keywords: '交易 成交 买卖 trade' },
  { key: 'chart', group: 'workspace', label: t('tab.chart'), desc: t('nav.market'), breadcrumb: `${t('nav.market')} › ${t('tab.chart')}`, to: '/chart', icon: CandlestickChart, keywords: '行情 k线 图表 chart' },
  { key: 'watchlist', group: 'workspace', label: t('tab.watchlist'), desc: t('nav.market'), breadcrumb: `${t('nav.market')} › ${t('tab.watchlist')}`, to: '/watchlist', icon: Star, keywords: '自选 关注 股票 watch watchlist' },
  { key: 'research', group: 'workspace', label: t('tab.research'), desc: t('nav.research'), breadcrumb: `${t('nav.research')} › ${t('tab.research')}`, to: '/research', icon: FileText, keywords: '研究 研报 草稿 research report' },
  { key: 'evaluations', group: 'workspace', label: t('tab.evaluations'), desc: t('nav.research'), breadcrumb: `${t('nav.research')} › ${t('tab.evaluations')}`, to: '/evaluations', icon: BadgeCheck, keywords: '评价 评估 复核 五步 evaluation' },
  { key: 'intel', group: 'workspace', label: t('tab.intel'), desc: t('nav.research'), breadcrumb: `${t('nav.research')} › ${t('tab.intel')}`, to: '/intel', icon: Radar, keywords: '资讯 信号 雷达 intel news' },
  { key: 'diary', group: 'workspace', label: t('tab.diary'), desc: t('nav.mind'), breadcrumb: `${t('nav.mind')} › ${t('tab.diary')}`, to: '/diary', icon: NotebookPen, keywords: '日记 复盘 diary journal' },
  { key: 'heartbeat', group: 'workspace', label: t('tab.heartbeat'), desc: t('nav.mind'), breadcrumb: `${t('nav.mind')} › ${t('tab.heartbeat')}`, to: '/heartbeat', icon: HeartPulse, keywords: '节律 调度 巡检 heartbeat rhythm' },
  { key: 'brain', group: 'workspace', label: t('tab.brainBrowse'), desc: t('nav.mind'), breadcrumb: `${t('nav.mind')} › ${t('tab.brainBrowse')}`, to: '/brain', icon: Brain, keywords: '记忆 知识库 vault brain' },
  { key: 'settings', group: 'action', label: t('nav.settings'), desc: t('settings.appearance.title'), breadcrumb: t('nav.settings'), to: '/settings', icon: Settings, keywords: '设置 模型 系统 settings language' },
  { key: 'admin', group: 'action', label: t('nav.admin'), desc: t('admin.desc'), breadcrumb: t('nav.admin'), to: '/admin', icon: Users, keywords: '用户 权限 管理员 admin', adminOnly: true },
  { key: 'about', group: 'action', label: `${t('nav.about')} ${brandName.value}`, desc: t('about.updateTitle'), breadcrumb: t('nav.about'), to: '/about', icon: Info, keywords: '关于 版本 about update' }
])

const overlayId = 'global-search'
const router = useRouter()
const q = ref('')
const loading = ref(false)
const results = ref<{ stocks: any[]; intel: any[]; research: any[]; brain: any[] }>({
  stocks: [],
  intel: [],
  research: [],
  brain: []
})
const inputRef = ref<HTMLInputElement | null>(null)
const bodyRef = ref<HTMLDivElement | null>(null)
const activeIndex = ref(0)
let timer: number | null = null
let reqSeq = 0

function clearDebounce(): void {
  if (timer !== null) {
    window.clearTimeout(timer)
    timer = null
  }
}

const availableCommands = computed(() =>
  QUICK.value.filter((c) => !c.adminOnly || state.user?.role === 'admin')
)

const quickItems = computed(() => {
  const text = q.value.trim().toLowerCase()
  if (!text) return availableCommands.value
  return availableCommands.value.filter((c) =>
    `${c.label} ${c.desc} ${c.breadcrumb} ${c.keywords} ${targetPath(c.to)}`.toLowerCase().includes(text)
  )
})

const workspaceCommands = computed(() => quickItems.value.filter((c) => c.group === 'workspace'))
const actionCommands = computed(() => quickItems.value.filter((c) => c.group === 'action'))

const resultEntries = computed<ResultEntry[]>(() => {
  const out: ResultEntry[] = []
  for (const s of results.value.stocks) out.push({ kind: 'stock', data: s })
  for (const i of results.value.intel) out.push({ kind: 'intel', data: i })
  for (const r of results.value.research) out.push({ kind: 'research', data: r })
  for (const b of results.value.brain) out.push({ kind: 'brain', data: b })
  return out
})

const flat = computed<FlatEntry[]>(() => [
  ...workspaceCommands.value.map((c) => ({ kind: 'command' as const, data: c })),
  ...actionCommands.value.map((c) => ({ kind: 'command' as const, data: c })),
  ...resultEntries.value
])

const hasAny = computed(() => flat.value.length > 0)

watch(
  () => state.searchOpen,
  async (open) => {
    if (open) {
      pushOverlay(overlayId, close, 100)
      await nextTick()
      inputRef.value?.focus()
      inputRef.value?.select()
    } else {
      removeOverlay(overlayId)
      clearDebounce()
      reqSeq++
      loading.value = false
      q.value = ''
      results.value = { stocks: [], intel: [], research: [], brain: [] }
      activeIndex.value = 0
    }
  }
)

watch(q, () => {
  activeIndex.value = 0
  clearDebounce()
  const text = q.value.trim()
  if (!text) {
    reqSeq++
    results.value = { stocks: [], intel: [], research: [], brain: [] }
    loading.value = false
    return
  }
  const seq = ++reqSeq
  timer = window.setTimeout(async () => {
    timer = null
    loading.value = true
    try {
      const r = await get<{ stocks: any[]; intel: any[]; research: any[]; brain: any[] }>(
        `/search?q=${encodeURIComponent(text)}`
      )
      if (seq !== reqSeq) return
      results.value = {
        stocks: Array.isArray(r?.stocks) ? r.stocks : [],
        intel: Array.isArray(r?.intel) ? r.intel : [],
        research: Array.isArray(r?.research) ? r.research : [],
        brain: Array.isArray(r?.brain) ? r.brain : []
      }
    } catch {
      if (seq !== reqSeq) return
      results.value = { stocks: [], intel: [], research: [], brain: [] }
    } finally {
      if (seq === reqSeq) loading.value = false
    }
  }, 220)
})

watch(
  () => flat.value.length,
  (len) => {
    if (activeIndex.value > len - 1) activeIndex.value = Math.max(0, len - 1)
  }
)

onBeforeUnmount(() => {
  removeOverlay(overlayId)
  clearDebounce()
  reqSeq++
})

function targetPath(to: QuickCommand['to']): string {
  return typeof to === 'string' ? to : to.path
}

function close(): void {
  state.searchOpen = false
}

function runCommand(cmd: QuickCommand): void {
  close()
  void router.push(cmd.to)
}

function choose(kind: ResultEntry['kind'], data: any): void {
  close()
  if (kind === 'stock') void router.push(`/chart/${data.code}`)
  if (kind === 'intel') void router.push({ path: '/intel', query: { id: String(data.id) } })
  if (kind === 'research') void router.push({ path: '/research', query: { id: String(data.id) } })
  if (kind === 'brain') void router.push({ path: '/brain', query: { path: data.path } })
}

function runEntry(entry: FlatEntry): void {
  if (entry.kind === 'command') {
    runCommand(entry.data)
    return
  }
  choose(entry.kind, entry.data)
}

async function scrollActiveIntoView(): Promise<void> {
  await nextTick()
  const activeEl = bodyRef.value?.querySelector<HTMLElement>('.search-row.active')
  activeEl?.scrollIntoView({ block: 'nearest' })
}

function onKey(e: KeyboardEvent): void {
  const native = e as KeyboardEvent & { isComposing?: boolean; keyCode?: number }
  if (native.isComposing || native.keyCode === 229) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    close()
    return
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    activeIndex.value = Math.min(Math.max(0, flat.value.length - 1), activeIndex.value + 1)
    void scrollActiveIntoView()
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault()
    activeIndex.value = Math.max(0, activeIndex.value - 1)
    void scrollActiveIntoView()
  }
  if (e.key === 'Enter') {
    const item = flat.value[activeIndex.value]
    if (item) {
      e.preventDefault()
      runEntry(item)
    }
  }
}

function indexOfCommand(key: string): number {
  return flat.value.findIndex((f) => f.kind === 'command' && f.data.key === key)
}

function indexOf(kind: ResultEntry['kind'], id: any): number {
  return flat.value.findIndex((f) => f.kind === kind && (f.data.id === id || f.data.path === id))
}
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-pop">
      <div v-if="state.searchOpen" class="overlay search-overlay" style="z-index: calc(var(--z-modal) + 10)" @click.self="close">
        <div class="modal command-palette" role="dialog" aria-modal="true" aria-label="全局命令与搜索" @keydown="onKey">
        <div class="command-input-row">
          <Search :size="17" class="muted" />
          <input
            ref="inputRef"
            v-model="q"
            class="search-input"
            placeholder="搜索标的、资讯、研报、认知档案，或输入关键词跳转…"
            autocomplete="off"
          />
          <span v-if="loading" class="spinner"></span>
          <button type="button" class="icon-btn" aria-label="关闭搜索" @click="close"><X :size="16" /></button>
        </div>

        <div ref="bodyRef" class="modal-body command-body">
          <div v-if="workspaceCommands.length" class="search-group">
            <div class="search-group-title">工作区</div>
            <button
              v-for="c in workspaceCommands"
              :key="c.key"
              type="button"
              class="search-row command-row"
              :class="{ active: activeIndex === indexOfCommand(c.key) }"
              @click="runCommand(c)"
              @mouseenter="activeIndex = indexOfCommand(c.key)"
            >
              <component :is="c.icon" :size="15" class="muted" />
              <span class="command-main">
                <span class="semibold ellipsis">{{ c.label }}</span>
                <span class="tiny faint ellipsis">{{ c.desc }}</span>
              </span>
              <span class="command-crumb">{{ c.breadcrumb }}</span>
              <CornerDownLeft :size="12" class="faint" />
            </button>
          </div>

          <div v-if="actionCommands.length" class="search-group">
            <div class="search-group-title">快捷操作</div>
            <button
              v-for="c in actionCommands"
              :key="c.key"
              type="button"
              class="search-row command-row"
              :class="{ active: activeIndex === indexOfCommand(c.key) }"
              @click="runCommand(c)"
              @mouseenter="activeIndex = indexOfCommand(c.key)"
            >
              <component :is="c.icon" :size="15" class="muted" />
              <span class="command-main">
                <span class="semibold ellipsis">{{ c.label }}</span>
                <span class="tiny faint ellipsis">{{ c.desc }}</span>
              </span>
              <span class="command-crumb">{{ c.breadcrumb }}</span>
              <CornerDownLeft :size="12" class="faint" />
            </button>
          </div>

          <template v-if="q.trim()">
            <div v-if="results.stocks.length" class="search-group">
              <div class="search-group-title">标的</div>
              <button
                v-for="s in results.stocks"
                :key="s.code"
                type="button"
                class="search-row"
                :class="{ active: activeIndex === indexOf('stock', s.code) }"
                @click="choose('stock', s)"
                @mouseenter="activeIndex = indexOf('stock', s.code)"
              >
                <CandlestickChart :size="15" class="muted" />
                <span class="semibold">{{ s.name }}</span>
                <span class="code-chip">{{ s.code }}</span>
                <span class="tiny faint">{{ s.industry || s.market }}</span>
                <CornerDownLeft :size="12" class="faint" style="margin-left: auto" />
              </button>
            </div>

            <div v-if="results.intel.length" class="search-group">
              <div class="search-group-title">信号与资讯</div>
              <button
                v-for="i in results.intel"
                :key="'i' + i.id"
                type="button"
                class="search-row"
                :class="{ active: activeIndex === indexOf('intel', i.id) }"
                @click="choose('intel', i)"
                @mouseenter="activeIndex = indexOf('intel', i.id)"
              >
                <Newspaper :size="15" class="muted" />
                <span class="ellipsis grow">{{ i.title }}</span>
                <span class="tiny faint nowrap">{{ (i.published_at || '').slice(0, 10) }}</span>
              </button>
            </div>

            <div v-if="results.research.length" class="search-group">
              <div class="search-group-title">深度研报</div>
              <button
                v-for="r in results.research"
                :key="'r' + r.id"
                type="button"
                class="search-row"
                :class="{ active: activeIndex === indexOf('research', r.id) }"
                @click="choose('research', r)"
                @mouseenter="activeIndex = indexOf('research', r.id)"
              >
                <FileText :size="15" class="muted" />
                <span class="ellipsis grow">{{ r.title }}</span>
                <span class="badge">{{ r.category }}</span>
              </button>
            </div>

            <div v-if="results.brain.length" class="search-group">
              <div class="search-group-title">认知档案</div>
              <button
                v-for="b in results.brain"
                :key="'b' + b.path"
                type="button"
                class="search-row"
                :class="{ active: activeIndex === indexOf('brain', b.path) }"
                @click="choose('brain', b)"
                @mouseenter="activeIndex = indexOf('brain', b.path)"
              >
                <Brain :size="15" class="muted" />
                <span class="ellipsis">{{ b.title }}</span>
                <span class="command-crumb mono">{{ b.path }}</span>
              </button>
            </div>

            <div v-if="!hasAny && !loading" class="table-empty">没有找到匹配结果</div>
          </template>
        </div>

        <div class="modal-foot command-foot">
          <div class="command-hints">
            <span class="command-hint-item"><span class="kbd">↑</span><span class="kbd">↓</span><span>选择</span></span>
            <span class="command-hint-item"><span class="kbd">Enter</span><span>打开</span></span>
            <span class="command-hint-item"><span class="kbd">Esc</span><span>关闭</span></span>
          </div>
          <span class="tiny faint">命令面板 · 本地索引</span>
        </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.search-overlay {
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  background: rgba(3, 5, 8, 0.72);
}
.command-palette {
  width: min(720px, 94vw);
  max-height: min(76vh, 720px);
}
.command-input-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--line);
  flex: none;
}
.search-input {
  flex: 1;
  border: none;
  background: transparent;
  outline: none;
  font-size: 14px;
  color: var(--text);
}
.search-input::placeholder {
  color: var(--faint);
}
.command-body {
  padding: 8px;
  min-height: 120px;
}
.search-group {
  margin-bottom: 6px;
}
.search-group-title {
  font-size: 10.5px;
  letter-spacing: 0.12em;
  color: var(--faint);
  padding: 7px 10px 4px;
}
.search-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-2);
  text-align: left;
  cursor: pointer;
  font-size: 12px;
  transition: background var(--dur-fast) var(--ease-out-expo), border-color var(--dur-fast) var(--ease-out-expo), color var(--dur-fast) var(--ease-out-expo);
}
.search-row:hover,
.search-row.active {
  background: var(--panel-2);
  border-color: var(--line);
  color: var(--text);
}
.command-main {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.command-crumb {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--faint);
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--line);
  border-radius: var(--r-xs);
  padding: 1px 6px;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: none;
}
.command-foot {
  justify-content: space-between;
}
.command-hints {
  display: inline-flex;
  align-items: center;
  gap: 12px;
}
.command-hint-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--faint);
}
</style>
