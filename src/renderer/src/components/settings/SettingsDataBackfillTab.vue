<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { Database, FolderOpen, RefreshCw } from 'lucide-vue-next'
import EmptyState from '../ui/EmptyState.vue'
import { get, post } from '../../api'
import { confirmDialog, refreshSettings, toast } from '../../store'
import { openLocalPath } from '../../utils/desktop'
import { fmtBytes, fmtDateTime } from '../../utils/format'

const props = defineProps<{
  isAdmin: boolean
  appInfo: Record<string, any>
}>()

const brainNewPath = ref('')
const backups = ref<any[]>([])
const backupsLoading = ref(false)
const backupsError = ref('')
const migrating = ref(false)
const backupLoading = ref(false)
const restoringId = ref<number | string | null>(null)
const lastBackup = ref<any>(null)
const backfillLoading = ref(false)
const backfillReport = ref<any[]>([])

watch(
  () => props.appInfo?.brainPath,
  (value) => {
    if (value && !brainNewPath.value) brainNewPath.value = String(value)
  },
  { immediate: true }
)

async function loadBackups(): Promise<void> {
  backupsLoading.value = true
  backupsError.value = ''
  try {
    const res = await get<any[]>('/settings/backups')
    backups.value = Array.isArray(res) ? res : []
  } catch (e) {
    backups.value = []
    backupsError.value = (e as Error).message || '读取备份历史失败'
  } finally {
    backupsLoading.value = false
  }
}

async function pickBrainDir(): Promise<void> {
  if (!props.isAdmin || migrating.value) return
  if (!window.kairoden?.openDirectory) {
    toast('浏览器预览模式下无法打开目录选择器，请手动输入路径', 'warn')
    return
  }
  const picked = await window.kairoden.openDirectory({ title: '选择新的记忆库目录' })
  if (picked) brainNewPath.value = picked
}

async function changeBrainPath(): Promise<void> {
  if (!props.isAdmin || migrating.value || !brainNewPath.value.trim()) return
  const target = brainNewPath.value.trim()
  const yes = await confirmDialog({
    title: '迁移记忆库目录？',
    message: `将当前记忆库复制到：\n${target}\n\n迁移前会完整备份；目标目录必须为空。完成后所有写入将切换至新目录。`,
    confirmText: '开始迁移',
    danger: true
  })
  if (!yes) return
  migrating.value = true
  try {
    const r = await post<any>('/settings/brain-path', { path: target, migrate: true })
    if (r?.path) brainNewPath.value = String(r.path)
    toast(`记忆库目录已迁移至 ${r.path}`, 'success', 6000)
    await refreshSettings()
  } catch (e) {
    toast((e as Error).message, 'error', 7000)
  } finally {
    migrating.value = false
  }
}

async function createBackup(): Promise<void> {
  if (backupLoading.value || !props.isAdmin) return
  backupLoading.value = true
  try {
    lastBackup.value = await post<any>('/settings/backup')
    toast(`备份完成：${fmtBytes(lastBackup.value.size)}`, 'success')
    await loadBackups()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    backupLoading.value = false
  }
}

async function restoreDatabase(b: any): Promise<void> {
  if (restoringId.value !== null || !props.isAdmin) return
  const yes = await confirmDialog({
    title: '恢复数据库到此备份？',
    message: `备份：${b.label}\n\n应用将在下次启动前用该备份替换当前数据库，并自动保留当前数据库的安全副本。记忆库文件回滚请前往「认知与节律 → 迁移备份」。`,
    confirmText: '准备恢复',
    danger: true
  })
  if (!yes) return
  restoringId.value = b.id
  try {
    await post('/settings/restore-db', { backupId: b.id })
    const relaunch = await confirmDialog({
      title: '数据库恢复已就绪',
      message: '需要重启应用才会生效。现在重启吗？',
      confirmText: '立即重启'
    })
    if (relaunch) await window.kairoden?.relaunch()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    restoringId.value = null
  }
}

async function backfillKlines(): Promise<void> {
  if (backfillLoading.value || !props.isAdmin) return
  backfillLoading.value = true
  try {
    const r = await post<any>('/market/backfill', { all: true })
    backfillReport.value = r.report || []
    const ok = backfillReport.value.filter((x) => x.bars > 0).length
    toast(`已补全 ${ok}/${r.total} 只标的的日线历史`, 'success', 6000)
  } catch (e) {
    toast((e as Error).message, 'error', 7000)
  } finally {
    backfillLoading.value = false
  }
}

onMounted(() => {
  void loadBackups()
})
</script>

<template>
  <div class="settings-grid">
    <div class="card">
      <div class="card-head"><div class="card-title">数据目录</div></div>
      <div class="card-body">
        <div class="field">
          <span class="field-label">记忆库目录</span>
          <div class="row gap6">
            <input v-model="brainNewPath" class="input grow" :disabled="!isAdmin || migrating" />
            <button type="button" class="btn btn-sm" :disabled="!isAdmin || migrating" @click="pickBrainDir">选择</button>
            <button type="button" class="btn btn-sm btn-primary" :disabled="!isAdmin || migrating" @click="changeBrainPath">
              {{ migrating ? '迁移中…' : '迁移' }}
            </button>
          </div>
        </div>
        <div class="row wrap mt8 gap6">
          <button type="button" class="btn btn-sm" @click="openLocalPath(appInfo.dataRoot)">
            <FolderOpen :size="13" /> 打开数据目录
          </button>
          <button type="button" class="btn btn-sm" @click="openLocalPath(appInfo.brainPath)">
            <FolderOpen :size="13" /> 打开记忆库
          </button>
        </div>
        <div class="tiny faint mt8">迁移前会自动备份并复制到空目录，旧目录会完整保留。</div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div class="card-title">全量 K 线</div>
        <span class="spacer"></span>
        <span class="tiny faint">自选 + 持仓 + 沪深300</span>
      </div>
      <div class="card-body">
        <button type="button" class="btn btn-primary" :disabled="backfillLoading || !isAdmin" @click="backfillKlines">
          {{ backfillLoading ? '补全中…' : '补全日线历史' }}
        </button>
        <div class="tiny faint mt8">首次从行情源拉取全部历史并写入本地缓存，后续图表秒开不缺段。</div>
        <div v-if="backfillReport.length" class="table-wrap mt12" style="max-height: 220px; overflow: auto">
          <table class="tbl">
            <thead><tr><th>代码</th><th class="right">根数</th><th>起</th><th>止</th></tr></thead>
            <tbody>
              <tr v-for="r in backfillReport" :key="r.code">
                <td class="mono tiny">{{ r.code }}</td>
                <td class="right num">{{ r.bars }}</td>
                <td class="tiny num">{{ r.first }}</td>
                <td class="tiny num">{{ r.last }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div class="card-title">手动备份</div>
        <span class="spacer"></span>
        <span class="tiny faint">数据库快照 + 记忆库</span>
      </div>
      <div class="card-body">
        <button type="button" class="btn btn-primary" :disabled="backupLoading || !isAdmin" @click="createBackup">
          {{ backupLoading ? '备份中…' : '立即备份数据库与记忆库' }}
        </button>
        <div v-if="lastBackup" class="notice success mt12">
          备份完成：{{ fmtBytes(lastBackup.size) }}
          <div class="mono tiny mt8">{{ lastBackup.path }}</div>
        </div>
        <div class="tiny faint mt8">数据库恢复需重启应用后生效；记忆库回滚请前往「认知与节律 → 迁移备份」。</div>
      </div>
    </div>

    <div class="card" style="grid-column: 1 / -1">
      <div class="card-head">
        <div class="card-title">备份历史</div>
        <span class="badge flat num">{{ backups.length }}</span>
        <span class="spacer"></span>
        <button type="button" class="btn btn-sm" :disabled="backupsLoading" @click="loadBackups">
          <RefreshCw :size="12" :class="{ spin: backupsLoading }" /> 刷新
        </button>
      </div>
      <div v-if="backupsError" class="card-body">
        <div class="notice danger row wrap gap6">
          <span class="grow">读取备份历史失败：{{ backupsError }}</span>
          <button type="button" class="btn btn-xs" @click="loadBackups">重试</button>
        </div>
      </div>
      <div v-else class="table-wrap">
        <table v-if="backups.length" class="tbl">
          <thead>
            <tr><th>时间</th><th>类型</th><th>说明</th><th class="right">大小</th><th>路径</th><th class="right">操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="b in backups" :key="b.id">
              <td class="num tiny">{{ fmtDateTime(b.created_at) }}</td>
              <td><span class="badge flat">{{ b.kind }}</span></td>
              <td class="small">{{ b.label }}</td>
              <td class="right num">{{ fmtBytes(b.size) }}</td>
              <td class="mono tiny ellipsis" style="max-width: 360px" :title="b.path">{{ b.path }}</td>
              <td class="right nowrap">
                <button type="button" class="btn btn-sm" @click="openLocalPath(b.path)">打开</button>
                <button
                  type="button"
                  class="btn btn-sm"
                  style="margin-left: 4px"
                  :disabled="!isAdmin || restoringId !== null"
                  @click="restoreDatabase(b)"
                >
                  {{ restoringId === b.id ? '准备中…' : '恢复数据库' }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <EmptyState
          v-else
          :icon="Database"
          title="还没有备份记录"
          description="点击上方「立即备份数据库与记忆库」即可创建一份本地快照。"
          compact
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  align-items: start;
}
@media (max-width: 1240px) {
  .settings-grid {
    grid-template-columns: 1fr;
  }
}
</style>
