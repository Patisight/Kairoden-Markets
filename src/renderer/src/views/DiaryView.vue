<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { BookOpen, CheckCircle2, Circle, PanelLeftClose, Plus, RefreshCw, Save } from 'lucide-vue-next'
import WorkspaceSubnav from '../components/WorkspaceSubnav.vue'
import { mindTabs } from '../components/workspaceTabs'
import MarkdownView from '../components/MarkdownView.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import PaneRestoreRail from '@/components/ui/PaneRestoreRail.vue'
import SplitHandle from '@/components/ui/SplitHandle.vue'
import { useSplitPane } from '@/composables/useSplitPane'
import { get, post, put } from '../api'
import { modShortcut } from '../utils/desktop'
import { confirmDialog, toast } from '../store'
import { openExternalUrl } from '../utils/desktop'
import { bjToday, fmtDate } from '../utils/format'

const route = useRoute()
const router = useRouter()
const timePane = useSplitPane({ storageKey: 'diary.time', defaultSize: 154, min: 130, max: 220, side: 'left' })
const listPane = useSplitPane({ storageKey: 'diary.list', defaultSize: 270, min: 210, max: 400, side: 'left' })
const docs = ref<any[]>([])
const loading = ref(false)
const selected = ref<any>(null)
const body = ref('')
const raw = ref('')
const mode = ref<'edit' | 'preview'>('preview')
const dirty = ref(false)
const year = ref('')
const yearInitialized = ref(false)
const month = ref('')
const kind = ref<'all' | 'diary' | 'heartbeat'>('all')
const saving = ref(false)
const quick = ref('')
const quickBusy = ref(false)

let openReqSeq = 0
let editVersion = 0

const SECTIONS = ['盘前计划', '收盘复盘', '交易决策', '认知增量', '研究产出', '纪律治理', '明日验证', '一句话']

const tabs = computed(() => mindTabs(route))

const years = computed(() => {
  const set = new Set(docs.value.map((d) => String(d.year || '')).filter(Boolean))
  return [...set].sort().reverse()
})
const months = computed(() => {
  const set = new Set(
    docs.value
      .filter((d) => !year.value || String(d.year) === year.value)
      .map((d) => String(d.month || ''))
      .filter(Boolean)
  )
  return [...set].sort().reverse()
})
const filtered = computed(() =>
  docs.value.filter((d) => {
    if (year.value && String(d.year) !== year.value) return false
    if (month.value && String(d.month) !== month.value) return false
    if (kind.value === 'diary' && d.heartbeat) return false
    if (kind.value === 'heartbeat' && !d.heartbeat) return false
    return true
  })
)
const sectionStatus = computed(() =>
  SECTIONS.map((s) => ({ name: s, ok: body.value.includes(s) }))
)
const missing = computed(() => sectionStatus.value.filter((s) => !s.ok).length)
const isViewingToday = computed(() => {
  if (!selected.value || selected.value.heartbeat) return false
  const date = bjToday()
  return String(selected.value.path || '').endsWith(`/${date.slice(0, 4)}/${date.slice(5, 7)}/${date}.md`)
})

watch(filtered, (list) => {
  if (!selected.value || dirty.value) return
  if (!list.some((d) => d.id === selected.value?.id)) {
    selected.value = null
    body.value = ''
    raw.value = ''
    editVersion = 0
  }
})

function titleOf(d: any): string {
  return d?.title || String(d?.path || '').split('/').pop()?.replace(/\.md$/i, '') || String(d?.path || '')
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await get<any[]>('/diary/tree')
    docs.value = Array.isArray(res) ? res : []
    if (!yearInitialized.value) {
      yearInitialized.value = true
      const currentYear = bjToday().slice(0, 4)
      if (years.value.includes(currentYear)) year.value = currentYear
      else if (years.value.length) year.value = years.value[0]
      else year.value = ''
    }
    if (!selected.value && filtered.value.length) await open(filtered.value[0], true)
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    loading.value = false
  }
}

async function canLeave(): Promise<boolean> {
  if (!dirty.value) return true
  const ok = await confirmDialog({
    title: '放弃未保存的修改？',
    message: '当前日记有未保存内容。切换后这些文字会丢失，建议先保存。',
    confirmText: '放弃修改',
    danger: true
  })
  if (ok) dirty.value = false
  return ok
}

async function open(d: any, skipLeaveCheck = false): Promise<void> {
  if (!d) return
  if (!skipLeaveCheck && !(await canLeave())) return
  const seq = ++openReqSeq
  try {
    const r = await get<any>(`/diary?id=${encodeURIComponent(String(d.id))}`)
    if (seq !== openReqSeq) return
    selected.value = { ...d, ...r }
    body.value = r.body || ''
    raw.value = r.raw || ''
    dirty.value = false
    editVersion = 0
    mode.value = 'preview'
  } catch (e) {
    if (seq === openReqSeq) toast((e as Error).message, 'error')
  }
}

async function save(): Promise<void> {
  if (!selected.value || selected.value.heartbeat || saving.value) return
  saving.value = true
  const submittedId = selected.value.id
  const submittedBody = body.value
  const submittedVersion = editVersion
  try {
    await put('/diary', { id: submittedId, body: submittedBody })
    if (selected.value?.id === submittedId && editVersion === submittedVersion && body.value === submittedBody) {
      dirty.value = false
      toast('日记已保存', 'success')
    } else {
      dirty.value = true
      toast('已保存提交时的版本；保存期间继续输入的内容尚未落盘，请再次保存', 'warn')
    }
    await load()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    saving.value = false
  }
}

async function createToday(): Promise<void> {
  if (!(await canLeave())) return
  const date = bjToday()
  const suffix = `/${date.slice(0, 4)}/${date.slice(5, 7)}/${date}.md`
  const existing = docs.value.find((d) => !d.heartbeat && String(d.path || '').endsWith(suffix))
  if (existing) {
    year.value = date.slice(0, 4)
    month.value = ''
    await open(existing, true)
    return
  }
  try {
    const tpl = await get<any>(`/diary/template?date=${date}`)
    await post('/diary', { date, body: tpl.body })
    toast('已创建今日日记', 'success')
    year.value = date.slice(0, 4)
    month.value = ''
    await load()
    const created = docs.value.find((d) => !d.heartbeat && String(d.path || '').endsWith(suffix))
    if (created) await open(created, true)
  } catch (e) {
    toast(`创建今日日记失败：${(e as Error).message}`, 'error')
  }
}

function onQuickEnter(e: KeyboardEvent): void {
  const n = e as KeyboardEvent & { isComposing?: boolean; keyCode?: number }
  if (n.isComposing || n.keyCode === 229) return
  void quickRecord()
}

async function quickRecord(): Promise<void> {
  const text = quick.value.trim()
  if (!text || quickBusy.value) return
  if (!(await canLeave())) return
  quickBusy.value = true
  try {
    await post('/diary/quick', { body: text })
    quick.value = ''
    toast('已追加速记到今日日记', 'success')
    const date = bjToday()
    const suffix = `/${date.slice(0, 4)}/${date.slice(5, 7)}/${date}.md`
    year.value = date.slice(0, 4)
    month.value = ''
    await load()
    const todayDoc = docs.value.find((d) => !d.heartbeat && String(d.path || '').endsWith(suffix))
    if (todayDoc) await open(todayDoc, true)
  } catch (e) {
    toast(`追加速记失败：${(e as Error).message}`, 'error')
  } finally {
    quickBusy.value = false
  }
}

function onBodyInput(): void {
  editVersion += 1
  dirty.value = true
}

function onKeydown(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    if (selected.value && !selected.value.heartbeat) {
      e.preventDefault()
      if (dirty.value) void save()
    }
  }
}

watch(year, () => {
  month.value = ''
  if (yearInitialized.value && filtered.value.length && !filtered.value.some((d) => d.path === selected.value?.path)) {
    void open(filtered.value[0])
  }
})
watch(month, () => {
  if (yearInitialized.value && filtered.value.length && !filtered.value.some((d) => d.path === selected.value?.path)) {
    void open(filtered.value[0])
  }
})

onBeforeRouteLeave(async () => {
  return canLeave()
})

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void load()
})

onBeforeUnmount(() => {
  openReqSeq++
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div class="ws-frame diary-ws">
    <WorkspaceSubnav title="认知与节律" :tabs="tabs">
      <template #actions>
        <button type="button" class="btn btn-sm btn-ghost" :disabled="loading" @click="load">
          <RefreshCw :size="13" :class="{ spin: loading }" /> 刷新
        </button>
        <button type="button" class="btn btn-sm btn-primary" @click="createToday">
          <Plus :size="13" /> 今日日记
        </button>
      </template>
    </WorkspaceSubnav>

    <div class="diary-layout split-shell">
      <PaneRestoreRail
        v-if="timePane.collapsed.value"
        side="left"
        label="年份筛选"
        class="restore-rail-left"
        @restore="timePane.expand()"
      />
      <aside
        class="card diary-nav split-pane"
        :class="{ 'is-collapsed': timePane.collapsed.value, animating: !timePane.dragging.value }"
        :style="{ width: timePane.styleWidth.value }"
      >
        <div class="card-head pane-head">
          <div class="card-title">时间</div>
          <span class="spacer"></span>
          <button
            type="button"
            class="icon-btn pane-collapse-btn"
            title="收起年份筛选"
            aria-label="收起年份筛选"
            @click="timePane.collapse()"
          >
            <PanelLeftClose :size="13" />
          </button>
        </div>
        <div class="nav-years">
          <button type="button" class="year-btn" :class="{ on: year === '' }" @click="year = ''">全部</button>
          <button v-for="y in years" :key="y" type="button" class="year-btn num" :class="{ on: year === y }" @click="year = y">{{ y }}</button>
        </div>
        <div class="months">
          <button type="button" class="month-btn" :class="{ on: month === '' }" @click="month = ''">全年</button>
          <button v-for="m in months" :key="m" type="button" class="month-btn num" :class="{ on: month === m }" @click="month = m">{{ m }} 月</button>
        </div>
        <div class="diary-stats">
          <button type="button" class="diary-stat" :class="{ on: kind === 'all' }" @click="kind = 'all'">
            <b class="num">{{ docs.length }}</b><span>全部</span>
          </button>
          <button type="button" class="diary-stat" :class="{ on: kind === 'heartbeat' }" @click="kind = 'heartbeat'">
            <b class="num">{{ docs.filter((d) => d.heartbeat).length }}</b><span>节律</span>
          </button>
          <button type="button" class="diary-stat" :class="{ on: kind === 'diary' }" @click="kind = 'diary'">
            <b class="num">{{ docs.filter((d) => !d.heartbeat).length }}</b><span>手记</span>
          </button>
        </div>
      </aside>

      <SplitHandle
        v-show="!timePane.collapsed.value"
        :dragging="timePane.dragging.value"
        :collapsed="timePane.collapsed.value"
        side="left"
        @dragstart="timePane.startDrag"
        @reset="timePane.reset"
        @keydown="timePane.onKeydown"
      />

      <PaneRestoreRail
        v-if="listPane.collapsed.value"
        side="left"
        label="日记列表"
        :badge="filtered.length"
        class="restore-rail-left"
        @restore="listPane.expand()"
      />
      <div
        class="card diary-list split-pane"
        :class="{ 'is-collapsed': listPane.collapsed.value, animating: !listPane.dragging.value }"
        :style="{ width: listPane.styleWidth.value }"
      >
        <div class="card-head pane-head">
          <div class="card-title ellipsis">日记列表</div>
          <span class="badge flat num">{{ filtered.length }}</span>
          <span class="spacer"></span>
          <button
            type="button"
            class="icon-btn pane-collapse-btn"
            title="收起日记列表"
            aria-label="收起日记列表"
            @click="listPane.collapse()"
          >
            <PanelLeftClose :size="13" />
          </button>
        </div>
        <div v-if="loading && !docs.length" class="loading"><span class="spinner"></span></div>
        <div v-else class="list-scroll">
          <button
            v-for="d in filtered"
            :key="d.path"
            type="button"
            class="doc-item"
            :class="{ active: selected?.path === d.path }"
            @click="open(d)"
          >
            <div class="row">
              <span class="badge" :class="d.heartbeat ? 'info' : 'accent'">{{ d.heartbeat ? '节律' : '手记' }}</span>
              <span class="spacer"></span>
              <span class="tiny faint num">{{ d.year }}-{{ d.month }}</span>
            </div>
            <div class="doc-title">{{ titleOf(d) }}</div>
            <div class="tiny faint num">更新 {{ fmtDate(d.mtime) }}</div>
          </button>
          <EmptyState v-if="!filtered.length" :icon="BookOpen" title="当前筛选下没有日记" compact />
        </div>
      </div>

      <SplitHandle
        v-show="!listPane.collapsed.value"
        :dragging="listPane.dragging.value"
        :collapsed="listPane.collapsed.value"
        side="left"
        @dragstart="listPane.startDrag"
        @reset="listPane.reset"
        @keydown="listPane.onKeydown"
      />

      <div class="card diary-editor split-main">
        <template v-if="selected">
          <div class="card-head editor-head">
            <div class="grow" style="min-width: 0">
              <div class="row wrap gap6">
                <span class="badge" :class="selected.heartbeat ? 'info' : 'accent'">{{ selected.heartbeat ? '自主节律日记' : '投资手记' }}</span>
                <span class="tiny faint ellipsis mono">{{ selected.path }}</span>
                <span v-if="dirty" class="badge warn">未保存</span>
              </div>
              <div class="doc-title" style="font-size: 16px; margin-top: 6px">{{ titleOf(selected) }}</div>
            </div>
            <div class="row gap6" style="flex-shrink: 0">
              <div class="seg">
                <button type="button" :class="{ on: mode === 'edit' }" :disabled="selected.heartbeat" @click="mode = 'edit'">编辑</button>
                <button type="button" :class="{ on: mode === 'preview' }" @click="mode = 'preview'">预览</button>
              </div>
              <button
                type="button"
                class="btn btn-sm"
                @click="router.push({ path: '/brain', query: { tab: 'browse', id: String(selected.id) } })"
              >
                在认知档案打开
              </button>
              <button
                v-if="!selected.heartbeat"
                type="button"
                class="btn btn-sm btn-primary"
                :disabled="saving || !dirty"
                :title="`保存修改 (${modShortcut('S')})`"
                @click="save"
              >
                <span v-if="saving" class="spinner" style="width: 11px; height: 11px"></span>
                <Save v-else :size="13" />
                {{ saving ? '保存中…' : '保存' }}
              </button>
            </div>
          </div>
          <div class="diary-body">
            <div v-if="!selected.heartbeat" class="sections-strip">
              <span v-for="s in sectionStatus" :key="s.name" class="section-chip" :class="{ ok: s.ok }">
                <CheckCircle2 v-if="s.ok" :size="12" /> <Circle v-else :size="12" /> {{ s.name }}
              </span>
              <span class="spacer"></span>
              <span class="tiny num" :class="missing ? 'warn' : 'success'">{{ missing ? `缺 ${missing} 节` : '8 节完整' }}</span>
            </div>
            <textarea v-if="mode === 'edit'" v-model="body" class="diary-text" spellcheck="false" @input="onBodyInput"></textarea>
            <div v-else class="diary-preview">
              <MarkdownView
                :content="body"
                @open="(t) => router.push({ path: '/brain', query: { tab: 'browse', path: t } })"
                @external="openExternalUrl"
              />
            </div>
          </div>
          <div class="card-foot quick-foot">
            <span class="tiny faint nowrap">{{ isViewingToday ? '速记' : '追加速记到今日日记' }}</span>
            <input
              v-model="quick"
              class="input grow"
              placeholder="记下一句想法，回车自动追加到今日日记…"
              @keydown.enter="onQuickEnter"
            />
            <button type="button" class="btn btn-sm" :disabled="quickBusy || !quick.trim()" @click="quickRecord">
              {{ quickBusy ? '追加中…' : '追加' }}
            </button>
          </div>
        </template>
        <EmptyState
          v-else
          :icon="BookOpen"
          title="选择或创建今日日记"
          description="所有手记与自主节律记录均保存在本地认知档案中。"
          style="flex: 1"
        >
          <button type="button" class="btn btn-sm btn-primary" @click="createToday">
            <Plus :size="13" /> 创建今日日记
          </button>
        </EmptyState>
      </div>
    </div>
  </div>
</template>

<style scoped>
.diary-ws {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}
.diary-layout {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  align-items: stretch;
  gap: 0;
  overflow: hidden;
}
.diary-nav {
  flex: none;
  max-width: 28%;
  height: 100%;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.diary-list {
  flex: none;
  max-width: 42%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.diary-nav.is-collapsed,
.diary-list.is-collapsed {
  border-width: 0 !important;
  padding: 0 !important;
  overflow: hidden;
}
.diary-editor {
  flex: 1;
  min-width: 0;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.pane-head {
  padding: 8px 10px;
  gap: 6px;
  flex-wrap: nowrap;
}
.pane-collapse-btn {
  width: 24px;
  height: 24px;
  flex: none;
}
.restore-rail-left {
  margin-right: 8px;
}
.editor-head {
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.nav-years {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 10px;
  border-bottom: 1px solid var(--line);
}
.year-btn,
.month-btn {
  height: 25px;
  padding: 0 9px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}
.year-btn.on,
.month-btn.on {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent-2);
}
.months {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 10px;
}
.diary-stats {
  margin-top: auto;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border-top: 1px solid var(--line);
  padding: 8px 6px;
  gap: 2px;
}
.diary-stat {
  display: block;
  min-width: 0;
  text-align: center;
  background: none;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  padding: 4px 2px;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease;
}
.diary-stat:hover {
  background: rgba(255, 255, 255, 0.03);
}
.diary-stat.on {
  background: var(--accent-soft);
  border-color: var(--accent-line);
}
.diary-stats b {
  display: block;
  font-size: 14px;
  color: var(--text);
}
.diary-stats span {
  font-size: 11px;
  color: var(--faint);
}
.list-scroll {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
}
.doc-item {
  display: block;
  width: 100%;
  text-align: left;
  border: none;
  border-bottom: 1px solid var(--line-subtle);
  background: transparent;
  padding: 10px 12px;
  cursor: pointer;
  color: var(--text-2);
}
.doc-item:hover {
  background: rgba(255, 255, 255, 0.025);
}
.doc-item.active {
  background: var(--accent-soft);
  box-shadow: inset 2px 0 0 var(--accent);
}
.doc-title {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text);
  margin: 5px 0 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.diary-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.sections-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--line);
}
.section-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  color: var(--faint);
  border: 1px solid var(--line);
  border-radius: var(--r-xs);
  padding: 1px 6px;
}
.section-chip.ok {
  color: var(--status-ok-text);
  border-color: color-mix(in srgb, var(--status-ok) 32%, transparent);
  background: var(--status-ok-soft);
}
.diary-text {
  flex: 1;
  min-height: 0;
  width: 100%;
  resize: none;
  border: none;
  outline: none;
  background: var(--code-bg);
  color: var(--text-2);
  font-family: var(--mono);
  font-size: 12.5px;
  line-height: 1.85;
  padding: 16px 18px;
}
.diary-preview {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 22px;
}
.quick-foot {
  flex: none;
  gap: 8px;
}
</style>
