<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { MessageSquare, Pencil, Plus, Search, Trash2 } from 'lucide-vue-next'
import EmptyState from '../ui/EmptyState.vue'
import { modeMeta } from './modes'
import { fmtCompact, timeAgo, truncate } from '../../utils/format'
import type { AgentSessionRecord } from '../../types/cognitive'

type SessionScope = 'human' | 'heartbeat' | 'backfill'

interface SessionScopeCounts {
  human: number
  heartbeat: number
  backfill: number
  total: number
}

const props = withDefaults(
  defineProps<{
    sessions: AgentSessionRecord[]
    currentId: string
    runningId?: string
    disabled?: boolean
    scope: SessionScope
    counts: SessionScopeCounts
  }>(),
  { disabled: false, runningId: '' }
)
const emit = defineEmits<{
  select: [id: string]
  create: []
  rename: [session: AgentSessionRecord]
  remove: [session: AgentSessionRecord]
  'scope-change': [scope: SessionScope]
}>()

const search = ref('')
const modeFilter = ref<'all' | 'autonomous' | 'mentor' | 'aide'>('all')
const scopeTabRefs = ref<(HTMLButtonElement | null)[]>([])

const filters: { key: 'all' | 'autonomous' | 'mentor' | 'aide'; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'autonomous', label: '自主' },
  { key: 'mentor', label: '思辨' },
  { key: 'aide', label: '研参' }
]

const scopes = computed<{ key: SessionScope; label: string; count: number; hint: string }[]>(() => {
  const list: { key: SessionScope; label: string; count: number; hint: string }[] = [
    { key: 'human', label: '对话记录', count: Number(props.counts?.human || 0), hint: '与Kairoden的对话记录' },
    { key: 'heartbeat', label: '自主日志', count: Number(props.counts?.heartbeat || 0), hint: 'Kairoden自主节律与巡检日志' }
  ]
  if (Number(props.counts?.backfill || 0) > 0 || props.scope === 'backfill') {
    list.push({
      key: 'backfill',
      label: '历史补录',
      count: Number(props.counts?.backfill || 0),
      hint: '系统历史补录记录'
    })
  }
  return list
})

function setScopeTabRef(el: unknown, index: number): void {
  scopeTabRefs.value[index] = el instanceof HTMLButtonElement ? el : null
}

function scopeCount(n: number): string {
  if (n >= 10000) return fmtCompact(n)
  return Number(n || 0).toLocaleString('zh-CN')
}

const scopeTitle = computed(() => {
  if (props.scope === 'heartbeat') return '自主日志'
  if (props.scope === 'backfill') return '历史补录'
  return '对话记录'
})

const searchPlaceholder = computed(() => {
  if (props.scope === 'heartbeat') return '搜索自主日志'
  if (props.scope === 'backfill') return '搜索历史补录'
  return '搜索会话'
})

const emptyTitle = computed(() => {
  if (props.sessions.length) return '没有符合筛选的记录'
  if (props.scope === 'heartbeat') return '暂无自主日志'
  if (props.scope === 'backfill') return '暂无历史补录'
  return '暂无对话记录'
})

const emptyDesc = computed(() => {
  if (props.sessions.length) return '可尝试调整关键词或切换模式筛选'
  if (props.scope === 'heartbeat') return 'Kairoden自主节律运行后将在此留痕'
  if (props.scope === 'backfill') return '历史补录记录会单独归档于此'
  return '点击右上角 + 新建会话'
})

const footerHint = computed(() => {
  if (props.scope === 'heartbeat') return '自主日志独立于日常对话；旧日志可在「设置 → 数据与备份」压缩归档。'
  if (props.scope === 'backfill') return '历史补录独立归类，仅作查阅，不混入日常对话记录。'
  return '对话记录保存在本机，删除会话不会影响核心记忆。'
})

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  return props.sessions.filter((s) => {
    if (props.scope === 'human' && modeFilter.value !== 'all' && s.mode !== modeFilter.value) return false
    if (q && !`${s.title} ${s.last_message || ''}`.toLowerCase().includes(q)) return false
    return true
  })
})

watch(
  () => props.scope,
  (next, prev) => {
    if (next === prev) return
    search.value = ''
    if (next !== 'human') modeFilter.value = 'all'
  }
)

function chooseScope(key: SessionScope): void {
  if (key === props.scope) return
  emit('scope-change', key)
}

function onScopeKeydown(e: KeyboardEvent, index: number): void {
  const list = scopes.value
  const count = list.length
  if (!count) return
  let nextIdx = -1
  if (e.key === 'ArrowRight') nextIdx = (index + 1) % count
  else if (e.key === 'ArrowLeft') nextIdx = (index - 1 + count) % count
  else if (e.key === 'Home') nextIdx = 0
  else if (e.key === 'End') nextIdx = count - 1
  if (nextIdx < 0) return
  e.preventDefault()
  const target = list[nextIdx]
  if (target) {
    chooseScope(target.key)
    scopeTabRefs.value[nextIdx]?.focus()
  }
}

function open(id: string): void {
  if (props.disabled || id === props.currentId) return
  emit('select', id)
}

function isSessionRunning(s: AgentSessionRecord): boolean {
  return !!s.running || (!!props.runningId && props.runningId === s.id)
}
</script>

<template>
  <aside class="card sessions">
    <div class="card-head sessions-head">
      <div class="card-title">{{ scopeTitle }}</div>
      <span
        class="badge num"
        :title="filtered.length !== sessions.length ? `当前筛选 ${filtered.length} / 共 ${sessions.length} 条` : `共 ${filtered.length} 条`"
      >
        {{ filtered.length }}
      </span>
      <span class="spacer"></span>
      <button
        v-if="scope === 'human'"
        type="button"
        class="icon-btn"
        title="新建会话"
        aria-label="新建会话"
        :disabled="disabled"
        @click="emit('create')"
      >
        <Plus :size="15" />
      </button>
    </div>

    <div class="scope-bar">
      <div class="scope-switch" role="tablist" aria-label="会话范围">
        <button
          v-for="(s, idx) in scopes"
          :key="s.key"
          :ref="(el) => setScopeTabRef(el, idx)"
          class="scope-btn"
          :class="{ on: scope === s.key }"
          type="button"
          role="tab"
          :aria-selected="scope === s.key"
          :tabindex="scope === s.key ? 0 : -1"
          :title="s.hint"
          @click="chooseScope(s.key)"
          @keydown="onScopeKeydown($event, idx)"
        >
          <span class="scope-label">{{ s.label }}</span>
          <span class="scope-count num">{{ scopeCount(s.count) }}</span>
        </button>
      </div>
    </div>

    <div class="session-tools">
      <div class="session-search">
        <Search :size="13" class="faint" />
        <input v-model="search" :placeholder="searchPlaceholder" :aria-label="searchPlaceholder" />
      </div>
      <div v-if="scope === 'human'" class="session-filter" role="group" aria-label="按模式筛选">
        <button
          v-for="f in filters"
          :key="f.key"
          class="filter-chip"
          :class="{ on: modeFilter === f.key }"
          type="button"
          :aria-pressed="modeFilter === f.key"
          @click="modeFilter = f.key"
        >
          {{ f.label }}
        </button>
      </div>
    </div>

    <div class="session-list" role="list">
      <div
        v-for="s in filtered"
        :key="s.id"
        class="session-item"
        :class="{ active: s.id === currentId, disabled }"
        role="listitem"
      >
        <button
          type="button"
          class="session-main"
          :disabled="disabled"
          :aria-current="s.id === currentId ? 'true' : undefined"
          @click="open(s.id)"
        >
          <div class="session-top-row">
            <span class="session-title grow">{{ s.title }}</span>
            <span class="session-time num">{{ timeAgo(s.updated_at) }}</span>
          </div>
          <div class="session-last">{{ truncate(s.last_message || '新会话', 64) }}</div>
          <div class="session-meta">
            <span v-if="scope === 'human'" class="mode-pill" :class="`tone-${modeMeta(s.mode).tone}`">
              <component :is="modeMeta(s.mode).icon" :size="11" />
              {{ modeMeta(s.mode).short }}
            </span>
            <span v-else-if="scope === 'heartbeat'" class="mode-pill tone-info">自主日志</span>
            <span v-else class="mode-pill tone-ok">历史补录</span>
            <span v-if="isSessionRunning(s)" class="running-pill">
              <i class="run-dot"></i> 运行中
            </span>
          </div>
        </button>
        <div v-if="scope === 'human'" class="session-actions">
          <button
            type="button"
            class="icon-btn"
            title="重命名"
            aria-label="重命名会话"
            :disabled="disabled"
            @click.stop="emit('rename', s)"
          >
            <Pencil :size="12" />
          </button>
          <button
            type="button"
            class="icon-btn danger-action"
            title="删除"
            aria-label="删除会话"
            :disabled="disabled"
            @click.stop="emit('remove', s)"
          >
            <Trash2 :size="12" />
          </button>
        </div>
      </div>

      <EmptyState v-if="!filtered.length" :icon="MessageSquare" :title="emptyTitle" :description="emptyDesc" compact />
    </div>

    <div class="side-footer">
      <div class="footer-note">{{ footerHint }}</div>
    </div>
  </aside>
</template>

<style scoped>
.sessions {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.sessions-head {
  padding: 10px 12px;
}
.scope-bar {
  padding: 8px 10px 7px;
  border-bottom: 1px solid var(--line);
}
.scope-switch {
  display: flex;
  gap: 2px;
  min-width: 0;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg-soft);
}
.scope-btn {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: 36px;
  padding: 4px 2px;
  border: 1px solid transparent;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.scope-btn:hover {
  color: var(--text-2);
  background: rgba(255, 255, 255, 0.03);
}
.scope-btn.on {
  background: var(--panel-3);
  border-color: var(--accent-line);
  color: var(--accent-2);
}
.scope-label {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 550;
  line-height: 1.2;
}
.scope-count {
  flex: none;
  min-width: 18px;
  padding: 0 5px;
  border-radius: var(--r-pill);
  background: rgba(255, 255, 255, 0.05);
  color: var(--faint);
  font-size: 11px;
  line-height: 1.3;
  text-align: center;
  border: 1px solid transparent;
}
.scope-btn.on .scope-count {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent-2);
}
.session-tools {
  padding: 8px 10px 7px;
  border-bottom: 1px solid var(--line);
}
.session-search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  padding: 0 8px;
  background: var(--bg-soft);
}
.session-search:focus-within {
  border-color: var(--accent-line);
}
.session-search input {
  border: none;
  background: transparent;
  outline: none;
  flex: 1;
  min-width: 0;
  color: var(--text);
  font-size: 11.5px;
}
.session-search input::placeholder {
  color: var(--faint);
}
.session-filter {
  display: flex;
  gap: 3px;
  margin-top: 6px;
  min-width: 0;
}
.filter-chip {
  flex: 1;
  min-width: 0;
  height: 23px;
  border: 1px solid var(--line);
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--faint);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
  padding: 0 3px;
  transition: color 0.12s ease, border-color 0.12s ease, background 0.12s ease;
}
.filter-chip:hover {
  color: var(--text-2);
}
.filter-chip.on {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.session-list {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  min-height: 0;
}
.session-item {
  position: relative;
  border-bottom: 1px solid var(--line-subtle);
  transition: background 0.12s ease;
}
.session-item:hover {
  background: rgba(255, 255, 255, 0.025);
}
.session-item.active {
  background: var(--accent-soft);
  box-shadow: inset 2px 0 0 var(--accent);
}
.session-item.disabled {
  opacity: 0.6;
}
.session-main {
  display: block;
  width: 100%;
  text-align: left;
  border: none;
  background: transparent;
  padding: 9px 12px;
  color: var(--text-2);
  cursor: pointer;
}
.session-main:disabled {
  cursor: not-allowed;
}
.session-top-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.session-title {
  font-size: 12px;
  font-weight: 550;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.session-time {
  flex: none;
  font-size: 11px;
  color: var(--faint);
}
.session-last {
  font-size: 11px;
  color: var(--faint);
  margin-top: 3px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding-right: 4px;
}
.session-meta {
  margin-top: 5px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.running-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--status-info-text);
  padding: 0 6px;
  height: 19px;
  border-radius: var(--r-xs);
  border: 1px solid color-mix(in srgb, var(--status-info) 36%, transparent);
  background: var(--status-info-soft);
}
.running-pill .run-dot {
  width: 5px;
  height: 5px;
  border-radius: var(--r-pill);
  background: var(--status-info);
  box-shadow: 0 0 0 2px var(--status-info-soft);
}
.mode-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 19px;
  padding: 0 6px;
  border-radius: var(--r-xs);
  font-size: 11px;
  border: 1px solid var(--line);
  color: var(--muted);
}
.mode-pill.tone-accent {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.mode-pill.tone-info {
  color: var(--status-info-text);
  border-color: color-mix(in srgb, var(--status-info) 34%, transparent);
  background: var(--status-info-soft);
}
.mode-pill.tone-ok {
  color: var(--status-ok-text);
  border-color: color-mix(in srgb, var(--status-ok) 34%, transparent);
  background: var(--status-ok-soft);
}
.session-actions {
  position: absolute;
  right: 6px;
  top: 6px;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--line);
  background: var(--panel);
  border-radius: var(--r-sm);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.12s ease;
}
.session-item:hover .session-actions,
.session-item:focus-within .session-actions {
  opacity: 1;
  pointer-events: auto;
}
.session-actions .icon-btn {
  width: 24px;
  height: 24px;
}
.session-actions .danger-action:hover:not(:disabled) {
  color: var(--status-err-text);
  background: var(--status-err-soft);
  border-color: color-mix(in srgb, var(--status-err) 30%, transparent);
}
.side-footer {
  border-top: 1px solid var(--line);
  padding: 8px 10px;
}
.footer-note {
  font-size: 11px;
  color: var(--faint);
  line-height: 1.55;
}
</style>
