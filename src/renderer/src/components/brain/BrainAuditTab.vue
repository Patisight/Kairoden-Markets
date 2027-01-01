<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RefreshCw, ShieldCheck } from 'lucide-vue-next'
import EmptyState from '../ui/EmptyState.vue'
import { get } from '../../api'
import { toast } from '../../store'
import { fmtDateTime } from '../../utils/format'

const props = defineProps<{ docCount?: number }>()

const audit = ref<any>(null)
const transactions = ref<any[]>([])
const loading = ref(false)

const statPills = computed(() => {
  const c = audit.value?.counts || {}
  const docTotal = audit.value?.stats?.documents ?? c.documents ?? c.total ?? c.docs ?? props.docCount ?? 0
  return [
    { key: 'documents', label: '文档', value: docTotal, tone: 'flat' },
    { key: 'broken', label: '断链', value: c.broken ?? c.brokenLinks ?? 0, tone: (c.broken ?? c.brokenLinks ?? 0) > 0 ? 'warn' : 'ok' },
    { key: 'orphan', label: '孤立', value: c.orphan ?? c.orphans ?? 0, tone: (c.orphan ?? c.orphans ?? 0) > 0 ? 'warn' : 'flat' },
    { key: 'duplicates', label: '重复', value: c.duplicates ?? 0, tone: (c.duplicates ?? 0) > 0 ? 'warn' : 'flat' }
  ]
})

async function loadAudit(): Promise<void> {
  loading.value = true
  try {
    const [a, txs] = await Promise.all([
      get<any>('/brain/audit'),
      get<any[]>('/brain/transactions?limit=80')
    ])
    audit.value = a
    transactions.value = Array.isArray(txs) ? txs : []
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadAudit()
})
</script>

<template>
  <div>
    <div class="card">
      <div class="card-head">
        <ShieldCheck :size="14" class="success" />
        <div class="card-title">变更记录与保护策略</div>
        <span class="spacer"></span>
        <div v-if="audit" class="row wrap gap6">
          <span v-for="pill in statPills" :key="pill.key" class="badge num" :class="pill.tone">
            {{ pill.label }} {{ pill.value }}
          </span>
        </div>
        <button type="button" class="btn btn-sm" :disabled="loading" @click="loadAudit">
          <RefreshCw :size="13" :class="{ spin: loading }" /> 刷新
        </button>
      </div>
      <div class="card-body">
        <div class="notice">
          所有档案修改均会记录操作者、时间、变更路径与自动备份位置。核心基座受只读保护；单篇状态文件超过 40KB 时禁止继续追加。
        </div>
      </div>
    </div>

    <div class="card mt12">
      <div class="card-head">
        <div class="card-title">最近变更</div>
        <span class="badge flat num">{{ transactions.length }}</span>
      </div>
      <div class="table-wrap">
        <table v-if="transactions.length" class="tbl">
          <thead>
            <tr><th>时间</th><th>动作</th><th>路径</th><th>用户</th><th>备份</th></tr>
          </thead>
          <tbody>
            <tr v-for="t in transactions" :key="t.id">
              <td class="num tiny">{{ fmtDateTime(t.created_at) }}</td>
              <td><span class="badge flat">{{ t.action }}</span></td>
              <td class="mono tiny">{{ t.path }}</td>
              <td class="tiny">{{ t.user_id || '系统' }}</td>
              <td class="tiny faint ellipsis mono" style="max-width: 280px" :title="t.backup_path || undefined">{{ t.backup_path || '—' }}</td>
            </tr>
          </tbody>
        </table>
        <EmptyState
          v-else
          :icon="ShieldCheck"
          title="还没有变更记录"
          description="编辑、移动、归档或恢复记忆档案后，完整审计记录会自动出现在这里。"
          compact
        />
      </div>
    </div>
  </div>
</template>
