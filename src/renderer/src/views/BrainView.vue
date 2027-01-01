<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import { DatabaseZap, FolderOpen, RefreshCw } from 'lucide-vue-next'
import WorkspaceSubnav from '../components/WorkspaceSubnav.vue'
import { mindTabs } from '../components/workspaceTabs'
import BrainBrowseTab from '../components/brain/BrainBrowseTab.vue'
import BrainGraphTab from '../components/brain/BrainGraphTab.vue'
import BrainHealthTab from '../components/brain/BrainHealthTab.vue'
import BrainAuditTab from '../components/brain/BrainAuditTab.vue'
import BrainEvolutionTab from '../components/brain/BrainEvolutionTab.vue'
import BrainTransferTab from '../components/brain/BrainTransferTab.vue'
import { get, post } from '../api'
import { confirmDialog, toast } from '../store'
import { openLocalPath } from '../utils/desktop'

type BrainTab = 'browse' | 'graph' | 'health' | 'audit' | 'evolution' | 'transfer'

const route = useRoute()
const router = useRouter()

const VALID_TABS: BrainTab[] = ['browse', 'graph', 'health', 'audit', 'evolution', 'transfer']
function cleanTab(value: unknown): BrainTab {
  const t = String(value || '')
  return (VALID_TABS as string[]).includes(t) ? (t as BrainTab) : 'browse'
}

const tab = ref<BrainTab>(cleanTab(route.query.tab))
const stats = ref<any>(null)
const tree = ref<any>(null)
const tags = ref<any[]>([])
const loading = ref(true)
const reindexing = ref(false)
const dirty = ref(false)
const selectedId = ref('')
let suppressGuard = false
let statsReqSeq = 0

const tabs = computed(() => mindTabs(route, tab.value))

async function loadStats(): Promise<void> {
  const seq = ++statsReqSeq
  loading.value = true
  try {
    const [s, t, tg] = await Promise.all([
      get<any>('/brain/stats'),
      get<any>('/brain/tree'),
      get<any[]>('/brain/tags')
    ])
    if (seq !== statsReqSeq) return
    stats.value = s
    tree.value = t
    tags.value = Array.isArray(tg) ? tg : []
  } catch (e) {
    if (seq !== statsReqSeq) return
    toast((e as Error).message, 'error')
  } finally {
    if (seq === statsReqSeq) loading.value = false
  }
}

async function reindex(): Promise<void> {
  if (reindexing.value) return
  reindexing.value = true
  try {
    const r = await post<any>('/brain/reindex')
    toast(`索引已重建：${r.documents} 篇`, 'success')
    await loadStats()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    reindexing.value = false
  }
}

async function reveal(): Promise<void> {
  try {
    const r = await get<any>('/brain/path')
    openLocalPath(r?.path)
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

function onDocSelected(payload: { id: string; path: string }): void {
  selectedId.value = payload.id
}

async function navigateToDoc(query: Record<string, string>): Promise<void> {
  if (dirty.value) {
    const yes = await confirmDialog({
      title: '放弃未保存的修改？',
      message: '跳转到其他记忆文档会丢失当前编辑内容。',
      confirmText: '放弃'
    })
    if (!yes) return
    dirty.value = false
  }
  suppressGuard = true
  tab.value = 'browse'
  await nextTick()
  await router.replace({ path: '/brain', query: { tab: 'browse', ...query } })
  suppressGuard = false
}

function openDocById(id: string): void {
  if (!id) return
  void navigateToDoc({ id })
}

function openDocPath(path: string): void {
  if (!path) return
  void navigateToDoc({ path })
}

onBeforeRouteUpdate(async (to, from) => {
  if (suppressGuard) return true
  const fromTab = cleanTab(from.query.tab)
  const toTab = cleanTab(to.query.tab)
  if (fromTab === 'browse' && toTab !== 'browse' && dirty.value) {
    const yes = await confirmDialog({
      title: '放弃未保存的修改？',
      message: '切换到其他面板会丢失当前编辑内容。',
      confirmText: '放弃'
    })
    if (!yes) return false
    dirty.value = false
  }
  return true
})

watch(
  () => route.query.tab,
  (value) => {
    const next = cleanTab(value)
    if (next !== tab.value) tab.value = next
  }
)

onMounted(() => {
  void loadStats()
})
</script>

<template>
  <div class="ws-frame brain-ws">
    <WorkspaceSubnav title="认知与节律" :tabs="tabs">
      <template #actions>
        <span v-if="stats" class="badge flat num vault-pill">{{ stats.documents }} 篇 · {{ stats.links }} 链</span>
        <span v-if="stats?.brokenLinks" class="badge warn num">{{ stats.brokenLinks }} 断链</span>
        <button class="btn btn-sm btn-ghost" :disabled="loading" @click="loadStats">
          <RefreshCw :size="13" :class="{ spin: loading }" /> 刷新
        </button>
        <button class="btn btn-sm btn-ghost" :disabled="reindexing" @click="reindex">
          <DatabaseZap :size="13" :class="{ spin: reindexing }" /> {{ reindexing ? '重建中…' : '重建索引' }}
        </button>
        <button class="btn btn-sm btn-ghost" @click="reveal"><FolderOpen :size="13" /> 打开目录</button>
      </template>
    </WorkspaceSubnav>

    <div
      class="brain-stage"
      :class="{ browse: tab === 'browse', graph: tab === 'graph' }"
    >
      <div v-if="loading && !tree" class="loading"><span class="spinner"></span> 建立记忆索引…</div>

      <template v-else>
        <BrainBrowseTab
          v-if="tab === 'browse'"
          :tree="tree"
          :tags="tags"
          @refresh="loadStats"
          @doc-selected="onDocSelected"
          @dirty-change="dirty = $event"
        />
        <BrainGraphTab v-else-if="tab === 'graph'" :focus-id="selectedId" @open-id="openDocById" />
        <BrainHealthTab
          v-else-if="tab === 'health'"
          :root-version="stats?.rootVersion || 0"
          @open="openDocPath"
          @refresh="loadStats"
        />
        <BrainAuditTab v-else-if="tab === 'audit'" :doc-count="stats?.documents || 0" />
        <BrainEvolutionTab v-else-if="tab === 'evolution'" />
        <BrainTransferTab v-else @refresh="loadStats" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.brain-ws {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}
.vault-pill {
  font-size: 11px;
}
.brain-stage {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.brain-stage.browse {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.brain-stage.browse > * {
  flex: 1;
  min-height: 0;
}
.brain-stage.graph {
  overflow-y: auto;
}
</style>
