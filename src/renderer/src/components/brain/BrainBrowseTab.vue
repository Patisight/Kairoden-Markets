<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import {
  Archive,
  Brain,
  ChevronDown,
  ChevronUp,
  FileText,
  GitBranch,
  Info,
  Move,
  PanelLeftClose,
  PanelRightClose,
  Plus,
  Save,
  Search,
  Tag,
  Trash2,
  X
} from 'lucide-vue-next'
import BrainTreeNode from '../BrainTreeNode.vue'
import MarkdownView from '../MarkdownView.vue'
import Modal from '../Modal.vue'
import EmptyState from '../ui/EmptyState.vue'
import PaneRestoreRail from '@/components/ui/PaneRestoreRail.vue'
import SplitHandle from '@/components/ui/SplitHandle.vue'
import { useSplitPane } from '@/composables/useSplitPane'
import { get, post } from '../../api'
import { modShortcut } from '../../utils/desktop'
import { confirmDialog, toast } from '../../store'
import { openExternalUrl } from '../../utils/desktop'
import { bjToday, fmtBytes, timeAgo, truncate } from '../../utils/format'

const props = defineProps<{
  tree: any
  tags: any[]
}>()
const emit = defineEmits<{
  refresh: []
  docSelected: [payload: { id: string; path: string }]
  dirtyChange: [dirty: boolean]
}>()

const route = useRoute()
const router = useRouter()

const expanded = ref<Set<string>>(
  new Set([
    '',
    'identity',
    'facts',
    'journal',
    'knowledge',
    'theses',
    'world',
    'insights',
    'system',
    'skills',
    'root',
    'journal/diary',
    'journal/heartbeat'
  ])
)
const selectedPath = ref('')
const selectedId = ref('')
const doc = ref<any>(null)
const raw = ref('')
const dirty = ref(false)
const saving = ref(false)
const mode = ref<'edit' | 'preview'>('preview')
const links = ref<any>(null)
const searchQ = ref('')
const searchResults = ref<any[]>([])
const searching = ref(false)
const tagsExpanded = ref(false)
const isNarrow = ref(typeof window !== 'undefined' ? window.innerWidth <= 1400 : false)
const metaOverlayOpen = ref(false)
const treePane = useSplitPane({ storageKey: 'brain.tree', defaultSize: 260, min: 195, max: 420, side: 'left' })
const metaPane = useSplitPane({ storageKey: 'brain.meta', defaultSize: 268, min: 205, max: 400, side: 'right' })
const metaVisible = computed(() => (isNarrow.value ? metaOverlayOpen.value : !metaPane.collapsed.value))

const newOpen = ref(false)
const newDir = ref('insights')
const newName = ref('新认知')
const newTemplate = ref('')
const moveOpen = ref(false)
const moveDir = ref('')
const moveName = ref('')
const archiveOpen = ref(false)
const archiveHeading = ref('')
const supersedeOpen = ref(false)
const supersedeNote = ref('')
const modalBusy = ref(false)

let searchTimer: number | null = null
let docReqSeq = 0
let searchReqSeq = 0

const dirs = ['identity', 'theses', 'knowledge', 'world', 'facts', 'insights', 'journal', 'system', 'skills', 'visualizations', 'assets']
const isRoot = computed(() => selectedPath.value.startsWith('root/'))
const previewBody = computed(() => String(raw.value || '').replace(/^---[\s\S]*?\n---\n?/, ''))

const FM_LABEL_MAP: Record<string, string> = {
  type: '类型',
  title: '标题',
  date: '日期',
  updated: '更新',
  created: '创建',
  tags: '标签',
  status: '状态',
  rating: '评级',
  code: '代码',
  stock: '标的',
  ticker: '标的',
  source: '来源',
  superseded_by: '替代版本',
  supersedes: '替代自',
  version: '版本',
  author: '作者'
}

const frontmatterEntries = computed(() => {
  const fm = doc.value?.frontmatter
  if (!fm || typeof fm !== 'object') return []
  const priority = ['type', 'date', 'updated', 'tags', 'status', 'rating', 'code']
  const keys = Object.keys(fm).sort((a, b) => {
    const ai = priority.indexOf(a)
    const bi = priority.indexOf(b)
    if (ai >= 0 && bi >= 0) return ai - bi
    if (ai >= 0) return -1
    if (bi >= 0) return 1
    return a.localeCompare(b)
  })
  return keys
    .filter((k) => fm[k] !== undefined && fm[k] !== null && fm[k] !== '')
    .map((k) => {
      const val = fm[k]
      const isList = Array.isArray(val)
      return {
        key: k,
        label: FM_LABEL_MAP[k] || k,
        isList,
        items: isList ? val.map(String) : [],
        text: isList ? '' : typeof val === 'object' ? Object.entries(val).map(([ek, ev]) => `${ek}: ${ev}`).join(' · ') : String(val)
      }
    })
})

watch(dirty, (v) => emit('dirtyChange', v))

function onResize(): void {
  const narrow = window.innerWidth <= 1400
  if (narrow !== isNarrow.value) {
    isNarrow.value = narrow
    if (narrow) metaOverlayOpen.value = false
  }
}

function toggleMeta(): void {
  if (isNarrow.value) metaOverlayOpen.value = !metaOverlayOpen.value
  else metaPane.toggle()
}

function closeMeta(): void {
  if (isNarrow.value) metaOverlayOpen.value = false
  else metaPane.collapse()
}

function toggle(path: string): void {
  const s = new Set(expanded.value)
  if (s.has(path)) s.delete(path)
  else s.add(path)
  expanded.value = s
}

async function openDocById(id: string, opts?: { preserveMode?: boolean; skipDirtyCheck?: boolean }): Promise<void> {
  if (!id) return
  if (!opts?.skipDirtyCheck && dirty.value) {
    const yes = await confirmDialog({
      title: '放弃未保存的修改？',
      message: '当前页面有未保存内容，切换后将丢失。',
      confirmText: '放弃'
    })
    if (!yes) return
  }
  const seq = ++docReqSeq
  try {
    const d = await get<any>(`/brain/doc?id=${encodeURIComponent(id)}`)
    if (seq !== docReqSeq) return
    doc.value = d
    raw.value = d.raw || ''
    dirty.value = false
    selectedId.value = String(d.id)
    selectedPath.value = String(d.path || '')
    if (!opts?.preserveMode || String(d.path || '').startsWith('root/')) {
      mode.value = 'preview'
    }
    emit('docSelected', { id: String(d.id), path: String(d.path || '') })
    if (String(route.query.id || '') !== String(id) || String(route.query.tab || '') !== 'browse') {
      await router.replace({ path: '/brain', query: { tab: 'browse', id } })
    }
    searchResults.value = []
    searchQ.value = ''
    try {
      const linkData = await get<any>(`/brain/links?id=${encodeURIComponent(id)}`)
      if (seq === docReqSeq) links.value = linkData
    } catch {
      if (seq === docReqSeq) links.value = null
    }
  } catch (e) {
    if (seq !== docReqSeq) return
    toast((e as Error).message, 'error')
  }
}

async function openDoc(path: string): Promise<void> {
  if (!path) return
  try {
    const r = await get<any>(`/brain/resolve?path=${encodeURIComponent(path)}`)
    if (r?.id) await openDocById(String(r.id))
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

async function saveDoc(): Promise<void> {
  if (!doc.value || isRoot.value || saving.value || !dirty.value) return
  saving.value = true
  const currentId = selectedId.value
  try {
    await post('/brain/doc', { id: currentId, content: raw.value, mode: 'replace' })
    dirty.value = false
    toast('已保存（写入前已自动备份）', 'success')
    await openDocById(currentId, { preserveMode: true, skipDirtyCheck: true })
    emit('refresh')
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    saving.value = false
  }
}

function runSearch(): void {
  if (searchTimer) window.clearTimeout(searchTimer)
  const q = searchQ.value.trim()
  if (!q) {
    searchReqSeq++
    searching.value = false
    searchResults.value = []
    return
  }
  const seq = ++searchReqSeq
  searchTimer = window.setTimeout(async () => {
    searching.value = true
    try {
      const res = await get<any[]>(`/brain/search?q=${encodeURIComponent(q)}&limit=40`)
      if (seq === searchReqSeq) searchResults.value = Array.isArray(res) ? res : []
    } catch {
      if (seq === searchReqSeq) searchResults.value = []
    } finally {
      if (seq === searchReqSeq) searching.value = false
    }
  }, 220)
}

function pickTag(tag: string): void {
  searchQ.value = tag
}

function openNew(): void {
  newDir.value = 'insights'
  newName.value = '新认知'
  newTemplate.value = `---\ntype: insight\ntitle: 新认知\nupdated: ${bjToday()}\n---\n\n# 新认知\n\n## 事实\n\n## 判断\n\n## 触发条件\n\n## 证伪条件\n\n## 关联\n\n`
  newOpen.value = true
}

async function createPage(): Promise<void> {
  if (modalBusy.value) return
  if (!newName.value.trim()) {
    toast('请输入文件名', 'warn')
    return
  }
  modalBusy.value = true
  try {
    const saved = await post<any>('/brain/doc', {
      dir: newDir.value,
      name: newName.value.trim(),
      content: newTemplate.value,
      mode: 'create'
    })
    newOpen.value = false
    toast('页面已创建', 'success')
    emit('refresh')
    await openDocById(String(saved.id), { skipDirtyCheck: true })
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    modalBusy.value = false
  }
}

function openMove(): void {
  const parts = selectedPath.value.split('/')
  moveName.value = (parts.pop() || '').replace(/\.md$/i, '')
  moveDir.value = parts.join('/') || 'insights'
  moveOpen.value = true
}

async function doMove(): Promise<void> {
  if (modalBusy.value) return
  if (!moveName.value.trim()) {
    toast('请输入目标文件名', 'warn')
    return
  }
  modalBusy.value = true
  try {
    const r = await post<any>('/brain/move', {
      id: selectedId.value,
      dir: moveDir.value,
      name: moveName.value.trim()
    })
    moveOpen.value = false
    toast(`已移动，重写双链 ${r.rewritten} 处`, 'success')
    emit('refresh')
    await openDocById(String(r.id), { skipDirtyCheck: true })
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    modalBusy.value = false
  }
}

async function removeDoc(): Promise<void> {
  if (!selectedId.value) return
  const yes = await confirmDialog({
    title: '移入回收站？',
    message: `${selectedPath.value}\n\n文件将移入回收站，可随时恢复，不会永久删除。`,
    confirmText: '移入回收站',
    danger: true
  })
  if (!yes) return
  try {
    await post('/brain/delete', { id: selectedId.value, reason: '用户从认知档案移入回收站' })
    toast('已移入回收站', 'success')
    dirty.value = false
    doc.value = null
    raw.value = ''
    links.value = null
    selectedId.value = ''
    selectedPath.value = ''
    mode.value = 'preview'
    emit('docSelected', { id: '', path: '' })
    await router.replace({ path: '/brain', query: { tab: 'browse' } })
    emit('refresh')
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

function openSupersede(): void {
  supersedeNote.value = ''
  supersedeOpen.value = true
}

async function doSupersede(): Promise<void> {
  if (modalBusy.value) return
  if (!supersedeNote.value.trim()) {
    toast('请简要说明替代原因', 'warn')
    return
  }
  modalBusy.value = true
  try {
    const r = await post<any>('/brain/supersede', { id: selectedId.value, note: supersedeNote.value.trim() })
    supersedeOpen.value = false
    toast(`已创建替代版本：旧页已保留，新页 ${r.newPath}`, 'success')
    emit('refresh')
    await openDocById(String(r.id), { skipDirtyCheck: true })
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    modalBusy.value = false
  }
}

async function doArchive(): Promise<void> {
  if (modalBusy.value) return
  if (!archiveHeading.value.trim()) {
    toast('请输入要归档的章节标题', 'warn')
    return
  }
  modalBusy.value = true
  try {
    const r = await post<any>('/brain/archive-section', { id: selectedId.value, heading: archiveHeading.value.trim() })
    archiveOpen.value = false
    toast(`已归档至 ${r.archivePath}`, 'success')
    await openDocById(selectedId.value, { preserveMode: true, skipDirtyCheck: true })
    emit('refresh')
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    modalBusy.value = false
  }
}

function onKeydown(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    if (doc.value && !isRoot.value) {
      e.preventDefault()
      if (dirty.value) void saveDoc()
    }
  }
}

watch(searchQ, runSearch)
onBeforeRouteLeave(async () => {
  if (!dirty.value) return true
  return confirmDialog({ title: '离开前保存？', message: '认知档案有未保存的修改，离开后会丢失。', confirmText: '放弃并离开' })
})
watch(
  () => route.query.id,
  (id) => {
    if (id && String(id) !== selectedId.value) void openDocById(String(id))
  }
)
watch(
  () => route.query.path,
  (p) => {
    if (p && String(p) !== selectedPath.value) void openDoc(String(p))
  }
)

onMounted(async () => {
  window.addEventListener('resize', onResize)
  window.addEventListener('keydown', onKeydown)
  const id = String(route.query.id || '')
  const p = String(route.query.path || '')
  if (id) await openDocById(id)
  else if (p) await openDoc(p)
  else if (props.tree?.children?.length) {
    const identity = findFirst(props.tree, 'identity/identity.md')
    if (identity) await openDoc(identity)
  }
})

onBeforeUnmount(() => {
  if (searchTimer) window.clearTimeout(searchTimer)
  docReqSeq++
  searchReqSeq++
  window.removeEventListener('resize', onResize)
  window.removeEventListener('keydown', onKeydown)
})

function findFirst(node: any, path: string): string {
  if (node?.type === 'file' && node.path === path) return path
  for (const c of node?.children || []) {
    const r = findFirst(c, path)
    if (r) return r
  }
  return ''
}
</script>

<template>
  <div class="browse-root">
    <div class="brain-layout split-shell">
      <PaneRestoreRail
        v-if="treePane.collapsed.value"
        side="left"
        label="目录树"
        class="restore-rail-left"
        @restore="treePane.expand()"
      />
      <aside
        class="card brain-tree split-pane"
        :class="{ 'is-collapsed': treePane.collapsed.value, animating: !treePane.dragging.value }"
        :style="{ width: treePane.styleWidth.value }"
      >
        <div class="card-head tree-search-head">
          <Search :size="13" class="faint" />
          <input v-model="searchQ" class="input tree-search-input" placeholder="搜索记忆…" />
          <button v-if="searchQ" type="button" class="icon-btn tree-head-btn" title="清除搜索" aria-label="清除搜索" @click="searchQ = ''">
            <X :size="12" />
          </button>
          <button type="button" class="icon-btn tree-head-btn" title="新建页面" aria-label="新建页面" @click="openNew">
            <Plus :size="14" />
          </button>
          <button
            type="button"
            class="icon-btn tree-head-btn"
            title="收起目录树"
            aria-label="收起目录树"
            @click="treePane.collapse()"
          >
            <PanelLeftClose :size="13" />
          </button>
        </div>

        <div class="tree-scroll" role="tree" aria-label="认知档案目录">
          <template v-if="searchQ.trim()">
            <div v-if="searching" class="loading" style="padding: 18px"><span class="spinner"></span></div>
            <button v-for="r in searchResults" :key="r.path" type="button" class="search-result" @click="openDocById(String(r.id))">
              <div class="semibold small">{{ r.title }}</div>
              <div class="tiny faint ellipsis">{{ r.path }}</div>
              <div class="tiny muted" style="margin-top: 3px">{{ truncate(r.snippet, 80) }}</div>
            </button>
            <EmptyState v-if="!searchResults.length && !searching" :icon="Search" title="没有匹配文档" compact />
          </template>
          <BrainTreeNode
            v-else-if="tree"
            :node="tree"
            :selected="selectedPath"
            :expanded="expanded"
            :depth="0"
            @select="openDocById"
            @toggle="toggle"
          />
        </div>

        <div v-if="tags.length" class="tag-drawer">
          <button type="button" class="tag-drawer-toggle" @click="tagsExpanded = !tagsExpanded">
            <Tag :size="11" class="faint" />
            <span>标签云</span>
            <span class="num faint">{{ tags.length }}</span>
            <span class="spacer"></span>
            <component :is="tagsExpanded ? ChevronDown : ChevronUp" :size="12" class="faint" />
          </button>
          <div v-if="tagsExpanded" class="tag-cloud-scroll">
            <button
              v-for="t in tags.slice(0, 60)"
              :key="t.tag"
              type="button"
              class="tag clickable"
              @click="pickTag(t.tag)"
            >
              #{{ t.tag }} <span class="num faint">{{ t.count }}</span>
            </button>
          </div>
        </div>

        <div class="tree-footer">
          <span class="tiny faint">核心基座（只读）</span>
          <span class="spacer"></span>
          <span class="tiny faint num">{{ tags.length }} 标签</span>
        </div>
      </aside>

      <SplitHandle
        v-show="!treePane.collapsed.value"
        :dragging="treePane.dragging.value"
        :collapsed="treePane.collapsed.value"
        side="left"
        @dragstart="treePane.startDrag"
        @reset="treePane.reset"
        @keydown="treePane.onKeydown"
      />

      <section class="card brain-doc split-main">
        <template v-if="doc">
          <div class="card-head doc-head">
            <div class="grow min0">
              <div class="row gap6 wrap">
                <span class="badge" :class="doc.isRoot ? 'warn' : 'accent'">{{ doc.isRoot ? '核心基座（只读）' : doc.type }}</span>
                <span v-if="dirty" class="badge warn">未保存</span>
                <span class="tiny faint ellipsis mono">{{ selectedPath }}</span>
              </div>
              <div class="brain-title">{{ doc.title }}</div>
            </div>
            <div class="row gap6 shrink0">
              <div class="seg">
                <button type="button" :class="{ on: mode === 'edit' }" :disabled="isRoot" @click="mode = 'edit'">编辑</button>
                <button type="button" :class="{ on: mode === 'preview' }" @click="mode = 'preview'">预览</button>
              </div>
              <button
                v-if="!isRoot"
                type="button"
                class="btn btn-sm btn-primary"
                :disabled="!dirty || saving"
                :title="`保存修改 (${modShortcut('S')})`"
                @click="saveDoc"
              >
                <span v-if="saving" class="spinner" style="width: 11px; height: 11px"></span>
                <Save v-else :size="13" />
                {{ saving ? '保存中…' : '保存' }}
              </button>
              <button
                type="button"
                class="btn btn-sm"
                :class="{ 'btn-ghost': !metaVisible, 'meta-toggle-on': metaVisible }"
                :aria-expanded="metaVisible"
                title="展开或收起关系与属性面板"
                @click="toggleMeta"
              >
                <Info :size="13" /> 关系与属性
              </button>
            </div>
          </div>

          <div v-if="doc.tags?.length" class="row wrap doc-tags">
            <button v-for="t in doc.tags" :key="t" type="button" class="tag clickable" @click="pickTag(t)">#{{ t }}</button>
          </div>

          <div class="doc-body">
            <textarea
              v-if="mode === 'edit'"
              v-model="raw"
              class="brain-editor"
              spellcheck="false"
              @input="dirty = true"
            ></textarea>
            <div v-else class="brain-preview">
              <MarkdownView :content="previewBody" @open="openDoc" @external="openExternalUrl" />
            </div>
          </div>

          <div class="card-foot doc-foot">
            <span class="tiny faint num">{{ fmtBytes(doc.bytes) }} · 更新 {{ timeAgo(doc.mtime) }}</span>
            <div v-if="!isRoot" class="row gap6 wrap">
              <button type="button" class="btn btn-sm btn-ghost" @click="openMove"><Move :size="12" /> 移动/改名</button>
              <button type="button" class="btn btn-sm btn-ghost" @click="archiveOpen = true; archiveHeading = ''"><Archive :size="12" /> 归档章节</button>
              <button type="button" class="btn btn-sm btn-ghost" @click="openSupersede"><GitBranch :size="12" /> 版本替代</button>
              <button type="button" class="btn btn-sm btn-danger" @click="removeDoc"><Trash2 :size="12" /> 移入回收站</button>
            </div>
          </div>
        </template>
        <EmptyState
          v-else
          :icon="Brain"
          title="从左侧选择一篇文档"
          description="支持关键词与同义词全文检索，也可点击标签快速筛选。"
          class="doc-empty"
        />
      </section>

      <SplitHandle
        v-show="!isNarrow && !metaPane.collapsed.value"
        :dragging="metaPane.dragging.value"
        :collapsed="metaPane.collapsed.value"
        side="right"
        @dragstart="metaPane.startDrag"
        @reset="metaPane.reset"
        @keydown="metaPane.onKeydown"
      />

      <aside
        class="card brain-meta"
        :class="{
          'split-pane': !isNarrow,
          'is-collapsed': !isNarrow && metaPane.collapsed.value,
          animating: !isNarrow && !metaPane.dragging.value,
          'is-overlay': isNarrow,
          'overlay-open': isNarrow && metaOverlayOpen
        }"
        :style="!isNarrow ? { width: metaPane.styleWidth.value } : undefined"
        :aria-hidden="isNarrow && !metaOverlayOpen"
        aria-label="关系与属性"
      >
        <div class="card-head meta-head">
          <div class="card-title ellipsis">关系与属性</div>
          <span class="spacer"></span>
          <button
            v-if="isNarrow"
            type="button"
            class="icon-btn pane-collapse-btn"
            aria-label="关闭关系与属性"
            @click="closeMeta"
          >
            <X :size="13" />
          </button>
          <button
            v-else
            type="button"
            class="icon-btn pane-collapse-btn"
            title="收起关系与属性"
            aria-label="收起关系与属性"
            @click="closeMeta"
          >
            <PanelRightClose :size="13" />
          </button>
        </div>
        <div v-if="doc" class="meta-body">
          <div class="meta-label">引用出链 <span class="num">{{ links?.out?.length || 0 }}</span></div>
          <button
            v-for="o in links?.out || []"
            :key="o.target"
            type="button"
            class="meta-link"
            :class="{ broken: !o.exists }"
            :disabled="!o.exists"
            :title="o.target"
            @click="o.path && openDoc(o.path)"
          >
            <FileText :size="11" /> <span class="ellipsis grow">{{ o.target }}</span>
          </button>
          <div v-if="!links?.out?.length" class="tiny faint meta-empty">无出链</div>

          <div class="meta-label mt12">反向引用 <span class="num">{{ links?.backlinks?.length || 0 }}</span></div>
          <button
            v-for="b in links?.backlinks || []"
            :key="b.path"
            type="button"
            class="meta-link"
            :title="b.path"
            @click="openDoc(b.path)"
          >
            <FileText :size="11" /> <span class="ellipsis grow">{{ b.path }}</span>
          </button>
          <div v-if="!links?.backlinks?.length" class="tiny faint meta-empty">无反向引用</div>

          <template v-if="links?.related?.length">
            <div class="meta-label mt12">相关认知</div>
            <button
              v-for="r in links.related"
              :key="r"
              type="button"
              class="meta-link"
              :title="r"
              @click="openDoc(r)"
            >
              <span class="ellipsis grow">{{ r }}</span>
            </button>
          </template>

          <div class="meta-label mt12">文档属性</div>
          <div v-if="frontmatterEntries.length" class="meta-kv">
            <div v-for="entry in frontmatterEntries" :key="entry.key" class="meta-kv-row">
              <span class="meta-kv-key">{{ entry.label }}</span>
              <div v-if="entry.isList" class="meta-kv-tags">
                <span v-for="item in entry.items" :key="item" class="tag">{{ item }}</span>
              </div>
              <span v-else class="meta-kv-val">{{ entry.text }}</span>
            </div>
          </div>
          <div v-else class="tiny faint meta-empty">暂无元数据属性</div>
        </div>
        <EmptyState v-else :icon="GitBranch" title="暂无选中文档" description="选择页面后可查看双链关系与文档属性。" compact />
      </aside>

      <PaneRestoreRail
        v-if="!isNarrow && metaPane.collapsed.value"
        side="right"
        label="关系与属性"
        class="restore-rail-right"
        @restore="metaPane.expand()"
      />
    </div>

    <Modal :open="newOpen" title="新建记忆页面" @close="newOpen = false">
      <div class="form-grid">
        <div class="field">
          <span class="field-label">目录</span>
          <select v-model="newDir" class="select">
            <option v-for="d in dirs" :key="d" :value="d">{{ d }}</option>
          </select>
        </div>
        <div class="field">
          <span class="field-label">文件名</span>
          <input v-model="newName" class="input" placeholder="例如 2026-12-03-新认知" />
        </div>
      </div>
      <div class="field mt12">
        <span class="field-label">初始内容</span>
        <textarea v-model="newTemplate" class="textarea" rows="10"></textarea>
      </div>
      <template #footer>
        <button type="button" class="btn" :disabled="modalBusy" @click="newOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="modalBusy" @click="createPage">
          {{ modalBusy ? '创建中…' : '创建' }}
        </button>
      </template>
    </Modal>

    <Modal :open="moveOpen" title="移动 / 改名" narrow @close="moveOpen = false">
      <div class="form-grid">
        <div class="field">
          <span class="field-label">目录</span>
          <select v-model="moveDir" class="select">
            <option v-for="d in dirs" :key="d" :value="d">{{ d }}</option>
          </select>
        </div>
        <div class="field">
          <span class="field-label">文件名</span>
          <input v-model="moveName" class="input" />
        </div>
      </div>
      <div class="notice mt12">移动后会自动重写所有指向旧名的双链，并在操作前自动备份。</div>
      <template #footer>
        <button type="button" class="btn" :disabled="modalBusy" @click="moveOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="modalBusy" @click="doMove">
          {{ modalBusy ? '移动中…' : '移动' }}
        </button>
      </template>
    </Modal>

    <Modal :open="archiveOpen" title="归档历史章节" narrow @close="archiveOpen = false">
      <div class="field">
        <span class="field-label">章节标题（不含 #）</span>
        <input v-model="archiveHeading" class="input" placeholder="例如 2026-07 旧记录" />
      </div>
      <div class="notice mt12">该章节会移至归档目录，原位置保留跳转锚点，历史记录完整保留。</div>
      <template #footer>
        <button type="button" class="btn" :disabled="modalBusy" @click="archiveOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="modalBusy" @click="doArchive">
          {{ modalBusy ? '归档中…' : '归档' }}
        </button>
      </template>
    </Modal>

    <Modal :open="supersedeOpen" title="版本替代" narrow @close="supersedeOpen = false">
      <div class="field">
        <span class="field-label">替代说明</span>
        <input v-model="supersedeNote" class="input" placeholder="为什么需要新版本替代当前认知？" />
      </div>
      <div class="notice mt12">旧页保留并标记为已替代，不删除历史；新页复制原文，之后可自由编辑。</div>
      <template #footer>
        <button type="button" class="btn" :disabled="modalBusy" @click="supersedeOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="modalBusy" @click="doSupersede">
          {{ modalBusy ? '创建中…' : '创建替代版本' }}
        </button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.browse-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.brain-layout {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  align-items: stretch;
  gap: 0;
  overflow: hidden;
}
.brain-tree {
  flex: none;
  max-width: 45%;
  min-height: 0;
  overflow: hidden;
}
.brain-doc {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.brain-meta {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.brain-meta.split-pane {
  flex: none;
  max-width: 40%;
}
.brain-tree.is-collapsed,
.brain-meta.is-collapsed {
  border-width: 0 !important;
  padding: 0 !important;
}
.tree-search-head {
  padding: 8px 8px;
  flex-wrap: nowrap;
  gap: 4px;
}
.tree-head-btn,
.pane-collapse-btn {
  width: 24px;
  height: 24px;
  flex: none;
}
.restore-rail-left {
  margin-right: 8px;
}
.restore-rail-right {
  margin-left: 8px;
}
.tree-search-input {
  flex: 1;
  min-width: 0;
  height: 26px;
  border: none;
  background: transparent;
  padding: 0;
}
.tree-search-input:focus {
  box-shadow: none;
}
.tree-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 6px 6px 10px;
}
.tag-drawer {
  flex: none;
  border-top: 1px solid var(--line);
  background: var(--bg-soft);
}
.tag-drawer-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 30px;
  padding: 0 10px;
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}
.tag-drawer-toggle:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.03);
}
.tag-cloud-scroll {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0 10px 10px;
  max-height: 128px;
  overflow-y: auto;
}
.tree-footer {
  flex: none;
  display: flex;
  align-items: center;
  padding: 7px 10px;
  border-top: 1px solid var(--line);
}
.search-result {
  display: block;
  width: 100%;
  text-align: left;
  border: none;
  border-bottom: 1px solid var(--line-subtle);
  background: transparent;
  color: var(--text-2);
  padding: 8px;
  cursor: pointer;
}
.search-result:hover {
  background: rgba(255, 255, 255, 0.035);
}
.doc-head {
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 10px;
}
.min0 {
  min-width: 0;
}
.shrink0 {
  flex-shrink: 0;
  flex-wrap: wrap;
}
.meta-toggle-on {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.brain-title {
  font-size: 17px;
  font-weight: 650;
  margin-top: 6px;
  line-height: 1.35;
}
.doc-tags {
  padding: 8px 16px;
  gap: 5px;
  border-bottom: 1px solid var(--line);
  flex: none;
}
.doc-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.brain-editor {
  flex: 1;
  width: 100%;
  min-height: 0;
  resize: none;
  border: none;
  outline: none;
  background: var(--code-bg);
  color: var(--text-2);
  font-family: var(--mono);
  font-size: 12.5px;
  line-height: 1.8;
  padding: 16px 18px;
}
.brain-preview {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 22px;
}
.doc-foot {
  flex: none;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.doc-empty {
  flex: 1;
}
.meta-head {
  padding: 9px 12px;
  min-height: 40px;
  flex: none;
}
.brain-meta.is-overlay {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 272px;
  max-width: calc(100% - 16px);
  z-index: 20;
  box-shadow: var(--shadow);
  border-color: var(--line-strong);
  transform: translateX(calc(100% + 16px));
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition:
    transform var(--dur-mid) var(--ease-out-expo),
    opacity var(--dur-fast) var(--ease-out-expo),
    visibility var(--dur-mid);
}
.brain-meta.is-overlay.overlay-open {
  transform: translateX(0);
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
}
.meta-body {
  flex: 1;
  min-height: 0;
  padding: 10px 12px 14px;
  overflow-y: auto;
}
.meta-label {
  font-size: 11px;
  font-weight: 550;
  color: var(--faint);
  margin-bottom: 5px;
  display: flex;
  align-items: center;
  gap: 5px;
}
.meta-empty {
  padding: 2px 0 4px;
}
.meta-link {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  text-align: left;
  border: none;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  padding: 4px 4px;
  cursor: pointer;
}
.meta-link > svg {
  flex: none;
}
.meta-link:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.04);
  color: var(--accent-2);
}
.meta-link.broken {
  color: var(--status-warn-text);
  text-decoration: line-through;
  cursor: default;
}
.meta-kv {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg-soft);
}
.meta-kv-row {
  display: grid;
  grid-template-columns: 58px minmax(0, 1fr);
  gap: 6px;
  align-items: baseline;
  font-size: 11px;
}
.meta-kv-key {
  color: var(--faint);
  white-space: nowrap;
}
.meta-kv-val {
  color: var(--text-2);
  word-break: break-word;
  line-height: 1.5;
}
.meta-kv-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
</style>
