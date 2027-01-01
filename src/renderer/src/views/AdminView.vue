<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { KeyRound, Plus, RefreshCw, ShieldCheck, UserCheck, UserX, Users } from 'lucide-vue-next'
import Modal from '../components/Modal.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import { get, post } from '../api'
import { confirmDialog, state, toast } from '../store'
import { fmtDateTime, fmtMoney, timeAgo } from '../utils/format'

type AdminTab = 'users' | 'audit' | 'migration'
const VALID_TABS: AdminTab[] = ['users', 'audit', 'migration']
function cleanTab(value: unknown): AdminTab {
  const t = String(value || '')
  return (VALID_TABS as string[]).includes(t) ? (t as AdminTab) : 'users'
}

const route = useRoute()
const router = useRouter()
const tab = ref<AdminTab>(cleanTab(route.query.tab))
const users = ref<any[]>([])
const audit = ref<any[]>([])
const report = ref<any>(null)
const brainStats = ref<any>(null)
const cleanseResult = ref<any>(null)
const cleansing = ref(false)
const loading = ref(false)
const createOpen = ref(false)
const creating = ref(false)
const resetOpen = ref(false)
const resetting = ref(false)
const form = reactive({ username: '', displayName: '', password: '', role: 'user' })
const resetTarget = ref<any>(null)
const resetPassword = ref('')
const isAdmin = computed(() => state.user?.role === 'admin')
const currentUserId = computed(() => state.user?.id ?? null)

let loadReqSeq = 0

function formatDetail(raw: unknown): string {
  if (raw == null || raw === '') return '—'
  if (typeof raw === 'object') {
    return Object.entries(raw as Record<string, unknown>)
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join(' · ')
  }
  const str = String(raw).trim()
  if (str.startsWith('{')) {
    try {
      const obj = JSON.parse(str)
      if (obj && typeof obj === 'object') {
        const entries = Object.entries(obj)
        if (!entries.length) return '—'
        return entries.map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ')
      }
    } catch {
      /* keep raw */
    }
  }
  return str
}

async function load(): Promise<void> {
  if (!isAdmin.value) return
  const seq = ++loadReqSeq
  const currentTab = tab.value
  loading.value = true
  try {
    const userList = await get<any[]>('/admin/users')
    if (seq !== loadReqSeq) return
    users.value = Array.isArray(userList) ? userList : []
    if (currentTab === 'audit') {
      const auditList = await get<any[]>('/admin/audit')
      if (seq === loadReqSeq) audit.value = Array.isArray(auditList) ? auditList : []
    }
    if (currentTab === 'migration') {
      const rep = await get<any>('/admin/migration-report')
      if (seq === loadReqSeq) report.value = rep
      try {
        const h = await get<any>('/health')
        if (seq === loadReqSeq) brainStats.value = h?.brain || null
      } catch {
        if (seq === loadReqSeq) brainStats.value = null
      }
    }
  } catch (e) {
    if (seq === loadReqSeq) toast((e as Error).message, 'error')
  } finally {
    if (seq === loadReqSeq) loading.value = false
  }
}

function syncTabQuery(): void {
  const query = { ...route.query, tab: tab.value }
  if (String(route.query.tab || '') === tab.value) return
  router.replace({ path: '/admin', query })
}

function setTab(next: AdminTab): void {
  if (tab.value !== next) tab.value = next
  syncTabQuery()
  void load()
}

async function recleanseBrain(): Promise<void> {
  if (cleansing.value) return
  cleansing.value = true
  try {
    const r = await post<any>('/brain/cleanse')
    cleanseResult.value = r?.summary || r
    try {
      const h = await get<any>('/health')
      brainStats.value = h?.brain || brainStats.value
    } catch {
      /* keep last stats */
    }
    toast('记忆库已整理并重建索引', 'success', 6000)
  } catch (e) {
    toast((e as Error).message, 'error', 8000)
  } finally {
    cleansing.value = false
  }
}

function openCreate(): void {
  Object.assign(form, { username: '', displayName: '', password: '', role: 'user' })
  createOpen.value = true
}

async function createUser(): Promise<void> {
  if (creating.value) return
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(form.username.trim())) {
    toast('用户名需为 3–32 位字母、数字、下划线、点号或连字符（如 investor_01、test.01-qa）', 'warn')
    return
  }
  if (!form.displayName.trim()) {
    toast('请输入显示名称', 'warn')
    return
  }
  if (form.password.length < 6) {
    toast('初始密码至少 6 位', 'warn')
    return
  }
  creating.value = true
  try {
    await post('/admin/users', {
      username: form.username.trim(),
      displayName: form.displayName.trim(),
      password: form.password,
      role: form.role
    })
    createOpen.value = false
    toast('用户已创建，并自动分配独立模拟账户', 'success')
    await load()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    creating.value = false
  }
}

function openReset(u: any): void {
  resetTarget.value = u
  resetPassword.value = ''
  resetOpen.value = true
}

async function doReset(): Promise<void> {
  if (resetting.value || !resetTarget.value) return
  if (resetPassword.value.length < 6) {
    toast('新密码至少 6 位', 'warn')
    return
  }
  resetting.value = true
  try {
    await post(`/admin/users/${resetTarget.value.id}/reset-password`, { password: resetPassword.value })
    resetOpen.value = false
    toast('密码已重置，该用户的历史会话已失效', 'success')
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    resetting.value = false
  }
}

async function toggleStatus(u: any): Promise<void> {
  if (u.id === currentUserId.value) {
    toast('不能停用当前正在使用的管理员账户', 'warn')
    return
  }
  const next = u.status === 'active' ? 'disabled' : 'active'
  const yes = await confirmDialog({
    title: next === 'disabled' ? '停用用户？' : '启用用户？',
    message: next === 'disabled'
      ? `停用后「${u.display_name}」将无法登录，历史登录会话会立即失效，但数据会完整保留。`
      : `将恢复「${u.display_name}」的登录权限。`,
    confirmText: next === 'disabled' ? '停用' : '启用',
    danger: next === 'disabled'
  })
  if (!yes) return
  try {
    await post(`/admin/users/${u.id}/status`, { status: next })
    toast(next === 'disabled' ? '用户已停用' : '用户已启用', 'success')
    await load()
  } catch (e) {
    toast((e as Error).message, 'error')
  }
}

watch(tab, () => syncTabQuery())

watch(
  () => route.query.tab,
  (value) => {
    const next = cleanTab(value)
    if (next !== tab.value) {
      tab.value = next
      void load()
    }
  }
)

onMounted(async () => {
  tab.value = cleanTab(route.query.tab)
  await load()
  if (route.query.tab && String(route.query.tab) !== tab.value) syncTabQuery()
})

onBeforeUnmount(() => {
  loadReqSeq++
})
</script>

<template>
  <div v-if="!isAdmin">
    <div class="page-head"><div><div class="page-title">账户与权限</div></div></div>
    <EmptyState :icon="ShieldCheck" title="需要管理员权限" description="请联系管理员管理用户账户、权限与审计日志。" />
  </div>
  <div v-else>
    <div class="page-head">
      <div>
        <div class="page-title">账户与权限</div>
        <div class="page-desc">账户、持仓、交易、自选与个人日记按用户隔离；研究与资讯共享。管理员可管理用户状态与重置密码。</div>
      </div>
      <div class="page-actions">
        <button type="button" class="btn" :disabled="loading" @click="load">
          <RefreshCw :size="14" :class="{ spin: loading }" /> 刷新
        </button>
        <button type="button" class="btn btn-primary" @click="openCreate"><Plus :size="14" /> 新建用户</button>
      </div>
    </div>

    <div class="tabs">
      <button type="button" class="tab" :class="{ on: tab === 'users' }" @click="setTab('users')"><Users :size="13" /> 用户</button>
      <button type="button" class="tab" :class="{ on: tab === 'audit' }" @click="setTab('audit')"><ShieldCheck :size="13" /> 审计日志</button>
      <button type="button" class="tab" :class="{ on: tab === 'migration' }" @click="setTab('migration')">迁移报告</button>
    </div>

    <div v-if="loading && !users.length" class="loading"><span class="spinner"></span> 加载…</div>

    <template v-else-if="tab === 'users'">
      <div class="card">
        <div class="table-wrap">
          <table v-if="users.length" class="tbl">
            <thead>
              <tr><th>ID</th><th>用户名</th><th>显示名</th><th>角色</th><th>状态</th><th class="right">账户数</th><th>最近登录</th><th>创建时间</th><th class="right">操作</th></tr>
            </thead>
            <tbody>
              <tr v-for="u in users" :key="u.id">
                <td class="num tiny">{{ u.id }}</td>
                <td class="mono small">{{ u.username }}</td>
                <td>{{ u.display_name }}</td>
                <td><span class="badge" :class="u.role === 'admin' ? 'accent' : 'flat'">{{ u.role === 'admin' ? '管理员' : '用户' }}</span></td>
                <td><span class="badge" :class="u.status === 'active' ? 'ok' : 'danger'">{{ u.status === 'active' ? '正常' : '已停用' }}</span></td>
                <td class="right num">{{ u.accounts }}</td>
                <td class="tiny">{{ u.last_login_at ? timeAgo(u.last_login_at) : '—' }}</td>
                <td class="tiny faint num">{{ fmtDateTime(u.created_at) }}</td>
                <td class="right nowrap">
                  <button type="button" class="btn btn-sm" @click="openReset(u)"><KeyRound :size="12" /> 重置密码</button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    style="margin-left: 4px"
                    :disabled="u.id === currentUserId"
                    :title="u.id === currentUserId ? '不能停用当前登录的管理员账户' : undefined"
                    @click="toggleStatus(u)"
                  >
                    <UserCheck v-if="u.status !== 'active'" :size="12" />
                    <UserX v-else :size="12" />
                    {{ u.status === 'active' ? '停用' : '启用' }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
          <EmptyState v-else :icon="Users" title="暂无用户记录" compact />
        </div>
        <div class="card-foot">
          <span class="tiny faint">停用后该用户的历史登录会话将立即失效，但数据会完整保留。</span>
        </div>
      </div>
    </template>

    <template v-else-if="tab === 'audit'">
      <div class="card">
        <div class="table-wrap" style="max-height: 620px">
          <table v-if="audit.length" class="tbl">
            <thead>
              <tr><th>时间</th><th>用户</th><th>动作</th><th>对象</th><th>详情</th></tr>
            </thead>
            <tbody>
              <tr v-for="a in audit" :key="a.id">
                <td class="num tiny">{{ fmtDateTime(a.created_at) }}</td>
                <td class="tiny">{{ a.user_id || '系统' }}</td>
                <td><span class="badge flat">{{ a.action }}</span></td>
                <td class="tiny">{{ a.entity || '—' }} {{ a.entity_id || '' }}</td>
                <td class="tiny muted" style="max-width: 520px; word-break: break-word">{{ formatDetail(a.detail) }}</td>
              </tr>
            </tbody>
          </table>
          <EmptyState v-else :icon="ShieldCheck" title="暂无操作审计记录" description="账户变更、重置密码与关键设置修改将记录于此。" compact />
        </div>
      </div>
    </template>

    <template v-else>
      <div class="card">
        <div class="card-head">
          <div class="card-title">历史数据迁移报告</div>
          <span class="spacer"></span>
          <span v-if="report" class="badge" :class="report.ok ? 'ok' : 'danger'">{{ report.ok ? '迁移成功' : '存在异常' }}</span>
          <button type="button" class="btn btn-sm" :disabled="cleansing" @click="recleanseBrain">
            <span v-if="cleansing" class="spinner" style="width: 11px; height: 11px"></span>
            <RefreshCw v-else :size="12" />
            {{ cleansing ? '整理中…' : '整理记忆库并重建索引' }}
          </button>
        </div>
        <div v-if="report" class="card-body">
          <div class="mig-grid">
            <div><span>账户</span><b class="num">{{ report.counts?.accounts ?? 0 }}</b></div>
            <div><span>成交</span><b class="num">{{ report.counts?.trades ?? 0 }}</b></div>
            <div><span>评价</span><b class="num">{{ report.counts?.stock_evaluations ?? 0 }}</b></div>
            <div><span>记忆文档</span><b class="num">{{ brainStats?.documents ?? '—' }}</b></div>
            <div><span>净值快照</span><b class="num">{{ report.counts?.account_snapshots ?? 0 }}</b></div>
            <div><span>资讯</span><b class="num">{{ report.counts?.intel_items ?? 0 }}</b></div>
            <div><span>研究</span><b class="num">{{ report.counts?.research_items ?? 0 }}</b></div>
            <div><span>自选</span><b class="num">{{ report.counts?.watchlist ?? 0 }}</b></div>
            <div><span>旧总资产</span><b class="num">{{ fmtMoney(report.reconciliation?.oldTotal) }}</b></div>
            <div><span>重算总资产</span><b class="num">{{ fmtMoney(report.reconciliation?.newTotal) }}</b></div>
            <div>
              <span>核对差异</span>
              <b class="num" :class="Math.abs(Number(report.reconciliation?.difference || 0)) > 1 ? 'warn' : ''">
                {{ fmtMoney(report.reconciliation?.difference) }}
              </b>
            </div>
          </div>
          <div v-if="brainStats" class="row wrap mt12 gap6">
            <span class="badge flat num">记忆文档 {{ brainStats.documents }} 篇</span>
            <span class="badge flat num">双链 {{ brainStats.links }}</span>
            <span class="badge num" :class="brainStats.brokenLinks ? 'warn' : 'ok'">断链 {{ brainStats.brokenLinks }}</span>
            <span class="badge flat num">标签 {{ brainStats.tags }}</span>
            <span class="badge flat num">基座 v{{ brainStats.rootVersion }}</span>
          </div>
          <div v-if="report.warnings?.length" class="notice warn mt12">
            <div v-for="(w, i) in report.warnings" :key="i">• {{ w }}</div>
          </div>
          <div v-else class="notice success mt12">数量与账本重算核对一致，无警告。</div>
          <div class="tiny faint mt12 num">迁移时间：{{ fmtDateTime(report.importedAt) }} · 来源：{{ report.source || '—' }}</div>
        </div>
        <EmptyState
          v-else
          :icon="ShieldCheck"
          title="没有迁移报告"
          description="使用随附历史数据完成初始化后，核对报告会显示在这里。"
          compact
        />
      </div>
      <div v-if="cleanseResult" class="card mt12">
        <div class="card-head"><div class="card-title">记忆库整理结果</div></div>
        <div class="card-body">
          <div class="row wrap gap6">
            <span class="badge info num">论点整形 {{ cleanseResult.thesesTrimmed }}</span>
            <span class="badge info num">预测迁移 {{ cleanseResult.predictionsMigrated }}</span>
            <span class="badge accent num">案例补齐 {{ cleanseResult.caseMemoriesSeeded }}</span>
            <span class="badge flat num">旧评价结清 {{ cleanseResult.legacyEvaluationsSettled }}</span>
            <span class="badge flat num">噪音资讯归档 {{ cleanseResult.noisyIntelArchived }}</span>
            <span class="badge flat num">低权重标记 {{ cleanseResult.cGradeIntelMarked }}</span>
            <span class="badge flat num">旧研究归档 {{ cleanseResult.clauseResearchArchived }}</span>
            <span class="badge flat num">历史数据补齐 {{ cleanseResult.backfillV1Archived }}</span>
          </div>
          <div v-if="cleanseResult.warnings?.length" class="notice warn mt12">
            <div v-for="(w, i) in cleanseResult.warnings" :key="i">• {{ w }}</div>
          </div>
        </div>
      </div>
    </template>

    <Modal :open="createOpen" title="新建用户" @close="createOpen = false">
      <form id="admin-create-user-form" class="form-grid" @submit.prevent="createUser">
        <div class="field">
          <span class="field-label">用户名</span>
          <input v-model="form.username" class="input" placeholder="3–32 位字母数字下划线" autocomplete="off" />
        </div>
        <div class="field">
          <span class="field-label">显示名称</span>
          <input v-model="form.displayName" class="input" placeholder="用户昵称" />
        </div>
        <div class="field">
          <span class="field-label">初始密码（≥6 位）</span>
          <input v-model="form.password" class="input" type="password" autocomplete="new-password" />
        </div>
        <div class="field">
          <span class="field-label">角色</span>
          <select v-model="form.role" class="select">
            <option value="user">普通用户</option>
            <option value="admin">管理员</option>
          </select>
        </div>
      </form>
      <div class="notice mt12">新用户会自动获得 100 万初始资金的独立模拟盘；账户、持仓与自选彼此隔离。</div>
      <template #footer>
        <button type="button" class="btn" :disabled="creating" @click="createOpen = false">取消</button>
        <button type="submit" form="admin-create-user-form" class="btn btn-primary" :disabled="creating">
          {{ creating ? '创建中…' : '创建用户' }}
        </button>
      </template>
    </Modal>

    <Modal :open="resetOpen" title="重置密码" narrow @close="resetOpen = false">
      <form id="admin-reset-pwd-form" class="field" @submit.prevent="doReset">
        <span class="field-label">{{ resetTarget?.display_name }} 的新密码（≥6 位）</span>
        <input v-model="resetPassword" class="input" type="password" autocomplete="new-password" />
      </form>
      <template #footer>
        <button type="button" class="btn" :disabled="resetting" @click="resetOpen = false">取消</button>
        <button type="submit" form="admin-reset-pwd-form" class="btn btn-primary" :disabled="resetting">
          {{ resetting ? '重置中…' : '确认重置' }}
        </button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.mig-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
}
.mig-grid > div {
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  padding: 9px 12px;
  background: rgba(255, 255, 255, 0.018);
}
.mig-grid span {
  display: block;
  font-size: 11px;
  color: var(--faint);
}
.mig-grid b {
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}
@media (max-width: 1240px) {
  .mig-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 900px) {
  .mig-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
