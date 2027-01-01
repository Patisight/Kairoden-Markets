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

const QUICK: QuickCommand[] = [
  { key: 'cockpit', group: 'workspace', label: '驾驶舱', desc: '账户总览与自主运行状态', breadcrumb: '驾驶舱', to: '/cockpit', icon: Activity, keywords: '生命 总览 dashboard 首页 cockpit' },
  { key: 'agent', group: 'workspace', label: 'Kairoden对话', desc: '投资分析、红队校验与工具执行', breadcrumb: 'Kairoden对话', to: '/agent', icon: Sparkles, keywords: 'ai 助手 聊天 agent 工作台' },
  { key: 'positions', group: 'workspace', label: '持仓明细', desc: 'AI 与实盘持仓、仓位与盈亏', breadcrumb: '资产组合 › 持仓明细', to: '/positions', icon: Briefcase, keywords: '资产 仓位 账户 position' },
  { key: 'performance', group: 'workspace', label: '收益分析', desc: 'AI 与实盘净值、回撤与归因对比', breadcrumb: '资产组合 › 收益分析', to: { path: '/performance', query: { view: 'compare' } }, icon: TrendingUp, keywords: '对比 收益 归因 performance twr alpha 净值' },
  { key: 'trades', group: 'workspace', label: '交易流水', desc: '成交记录录入、筛选与导入导出', breadcrumb: '资产组合 › 交易流水', to: '/trades', icon: ArrowLeftRight, keywords: '交易 成交 买卖 trade 流水 录入' },
  { key: 'chart', group: 'workspace', label: 'K线研判', desc: '多周期行情、技术指标与研报叠加', breadcrumb: '行情研判 › K线研判', to: '/chart', icon: CandlestickChart, keywords: '行情 k线 图表 chart 个股' },
  { key: 'watchlist', group: 'workspace', label: '自选池', desc: '分组管理关注标的与快速研判', breadcrumb: '行情研判 › 自选池', to: '/watchlist', icon: Star, keywords: '自选 关注 股票 watch' },
  { key: 'research', group: 'workspace', label: '深度研报', desc: '研报库、评级观点与草稿管理', breadcrumb: '投研情报 › 深度研报', to: '/research', icon: FileText, keywords: '研究 研报 草稿 research' },
  { key: 'evaluations', group: 'workspace', label: '五步评估', desc: '系统化五步复核框架与评分', breadcrumb: '投研情报 › 五步评估', to: '/evaluations', icon: BadgeCheck, keywords: '评价 评估 复核 五步 evaluation' },
  { key: 'intel', group: 'workspace', label: '信号与资讯', desc: '分级交易信号与实时市场资讯', breadcrumb: '投研情报 › 信号与资讯', to: '/intel', icon: Radar, keywords: '资讯 信号 雷达 intel 新闻 a级' },
  { key: 'diary', group: 'workspace', label: '成长日记', desc: '每日盘前计划与收盘复盘记录', breadcrumb: '认知与节律 › 成长日记', to: '/diary', icon: NotebookPen, keywords: '日记 复盘 diary 成长' },
  { key: 'heartbeat', group: 'workspace', label: '自主节律', desc: '唤醒调度、静默时段与运行记录', breadcrumb: '认知与节律 › 自主节律', to: '/heartbeat', icon: HeartPulse, keywords: '节律 调度 巡检 heartbeat 仿生' },
  { key: 'brain', group: 'workspace', label: '认知档案', desc: '知识图谱、演进复盘与迁移备份', breadcrumb: '认知与节律 › 认知档案', to: '/brain', icon: Brain, keywords: '记忆 知识库 vault brain 双链 认知 档案 图谱' },
  { key: 'settings', group: 'action', label: '设置', desc: '模型服务、数据源、界面主题与存储', breadcrumb: '系统 › 设置', to: '/settings', icon: Settings, keywords: '设置 模型 系统 settings 配置 主题' },
  { key: 'admin', group: 'action', label: '用户管理', desc: '账户与权限管理', breadcrumb: '系统 › 用户管理', to: '/admin', icon: Users, keywords: '用户 权限 管理员 admin', adminOnly: true },
  { key: 'about', group: 'action', label: '关于 Kairoden Markets', desc: '版本信息、环境诊断与远程更新', breadcrumb: '系统 › 关于', to: '/about', icon: Info, keywords: '关于 版本 about 诊断 更新' }
]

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
  QUICK.filter((c) => !c.adminOnly || state.user?.role === 'admin')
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
