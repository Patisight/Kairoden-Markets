<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ArrowRight, CheckCircle2, FileText, Lock, RefreshCw } from 'lucide-vue-next'
import EmptyState from '../ui/EmptyState.vue'
import { get, post } from '../../api'
import { toast } from '../../store'
import { fmtBytes, fmtDateTime } from '../../utils/format'

const props = withDefaults(defineProps<{ rootVersion?: number }>(), { rootVersion: 0 })
const emit = defineEmits<{ open: [path: string]; refresh: [] }>()

const health = ref<any>(null)
const healthError = ref('')
const loading = ref(false)
const verifying = ref(false)
const fixingPath = ref('')
const showAllBroken = ref(false)
const showAllOrphan = ref(false)
const showAllDup = ref(false)
const showAllMissing = ref(false)
const showAllAging = ref(false)

function listOf(key: string): any[] {
  const arr = health.value?.[key]
  return Array.isArray(arr) ? arr : []
}

const broken = computed(() => listOf('broken'))
const orphan = computed(() => listOf('orphan'))
const duplicates = computed(() => listOf('duplicates'))
const missingFrontmatter = computed(() => listOf('missingFrontmatter'))
const oversized = computed(() => listOf('oversized'))
const stale = computed(() => listOf('stale'))
const rootMismatch = computed(() => listOf('rootMismatch'))

const coreLabel = computed(() => (props.rootVersion ? `核心基座 v${props.rootVersion}` : '核心基座'))

async function loadHealth(): Promise<void> {
  loading.value = true
  healthError.value = ''
  try {
    health.value = await get<any>('/brain/health')
  } catch (e) {
    health.value = null
    healthError.value = (e as Error).message
    toast(`健康检查失败：${healthError.value}`, 'error', 6000)
  } finally {
    loading.value = false
  }
}

async function verifyRoot(): Promise<void> {
  if (verifying.value) return
  verifying.value = true
  try {
    const r = await post<any>('/brain/verify-root')
    toast(r.restored ? '核心基座已从模板恢复并重建索引' : '核心基座完整性校验通过', 'success')
    emit('refresh')
    await loadHealth()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    verifying.value = false
  }
}

async function fixFrontmatter(path: string): Promise<void> {
  if (fixingPath.value) return
  fixingPath.value = path
  try {
    const r = await get<any>(`/brain/resolve?path=${encodeURIComponent(path)}`)
    await post('/brain/fix-frontmatter', { id: r.id })
    toast('已补全元数据头（写入前已自动备份）', 'success')
    await loadHealth()
    emit('refresh')
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    fixingPath.value = ''
  }
}

onMounted(() => {
  void loadHealth()
})
</script>

<template>
  <div>
    <div class="row wrap mb12 gap6">
      <button type="button" class="btn btn-sm" :disabled="loading" @click="loadHealth">
        <RefreshCw :size="13" :class="{ spin: loading }" /> 重新检查
      </button>
      <button type="button" class="btn btn-sm" :disabled="verifying" @click="verifyRoot">
        <span v-if="verifying" class="spinner" style="width: 11px; height: 11px"></span>
        <Lock v-else :size="13" />
        {{ verifying ? '校验中…' : '校验基座完整性' }}
      </button>
      <span class="tiny faint">修复前自动备份，不会静默删除任何文件。</span>
    </div>

    <div v-if="healthError" class="notice danger row wrap gap6">
      <span class="grow">检查失败：{{ healthError }}。请检查本地数据服务后重试。</span>
      <button type="button" class="btn btn-xs" @click="loadHealth">重试</button>
    </div>
    <div v-else-if="!health" class="loading"><span class="spinner"></span> 正在检查记忆库…</div>
    <template v-else>
      <div class="health-grid">
        <div class="card health-card"><div class="health-num num">{{ orphan.length }}</div><div class="health-label">孤立页</div></div>
        <div class="card health-card"><div class="health-num num" :class="broken.length ? 'warn' : ''">{{ broken.length }}</div><div class="health-label">断链</div></div>
        <div class="card health-card"><div class="health-num num">{{ duplicates.length }}</div><div class="health-label">重复簇</div></div>
        <div class="card health-card"><div class="health-num num">{{ missingFrontmatter.length }}</div><div class="health-label">缺元数据头</div></div>
        <div class="card health-card"><div class="health-num num">{{ oversized.length }}</div><div class="health-label">超 40KB</div></div>
        <div class="card health-card"><div class="health-num num">{{ stale.length }}</div><div class="health-label">180 天未更新</div></div>
        <div class="card health-card"><div class="health-num num" :class="rootMismatch.length ? 'warn' : 'success'">{{ rootMismatch.length }}</div><div class="health-label">基座异常</div></div>
      </div>

      <div class="health-sections mt12">
        <div class="card">
          <div class="card-head">
            <div class="card-title">断链</div>
            <span class="badge num" :class="broken.length ? 'warn' : 'ok'">{{ broken.length }}</span>
            <span class="spacer"></span>
            <button v-if="broken.length > 30" type="button" class="btn btn-xs btn-ghost" @click="showAllBroken = !showAllBroken">
              {{ showAllBroken ? '收起' : `查看全部 ${broken.length}` }}
            </button>
          </div>
          <div class="card-body list-box">
            <button
              v-for="(b, i) in showAllBroken ? broken : broken.slice(0, 30)"
              :key="`${b.from}-${b.target}-${i}`"
              type="button"
              class="health-item"
              @click="emit('open', b.from)"
            >
              <span class="mono tiny">{{ b.from }}</span>
              <ArrowRight :size="12" class="faint arrow-sep" />
              <span class="warn">{{ b.target }}</span>
            </button>
            <EmptyState v-if="!broken.length" :icon="CheckCircle2" title="没有断链" compact />
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title">孤立页</div>
            <span class="badge flat num">{{ orphan.length }}</span>
            <span class="spacer"></span>
            <button v-if="orphan.length > 30" type="button" class="btn btn-xs btn-ghost" @click="showAllOrphan = !showAllOrphan">
              {{ showAllOrphan ? '收起' : `查看全部 ${orphan.length}` }}
            </button>
          </div>
          <div class="card-body list-box">
            <button
              v-for="o in showAllOrphan ? orphan : orphan.slice(0, 30)"
              :key="o.path"
              type="button"
              class="health-item"
              @click="emit('open', o.path)"
            >
              <span class="item-title">{{ o.title }}</span> <span class="tiny faint mono item-path">{{ o.path }}</span>
            </button>
            <EmptyState v-if="!orphan.length" :icon="CheckCircle2" title="没有孤立页" compact />
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title">重复</div>
            <span class="badge flat num">{{ duplicates.length }}</span>
            <span class="spacer"></span>
            <button v-if="duplicates.length > 15" type="button" class="btn btn-xs btn-ghost" @click="showAllDup = !showAllDup">
              {{ showAllDup ? '收起' : `查看全部 ${duplicates.length}` }}
            </button>
          </div>
          <div class="card-body list-box">
            <div v-for="(d, i) in showAllDup ? duplicates : duplicates.slice(0, 15)" :key="`${d.key}-${i}`" class="dup-cluster">
              <div class="tiny warn">{{ d.key }}</div>
              <button
                v-for="p in d.paths || []"
                :key="p"
                type="button"
                class="health-item mono"
                @click="emit('open', p)"
              >
                {{ p }}
              </button>
            </div>
            <EmptyState v-if="!duplicates.length" :icon="CheckCircle2" title="没有重复页面" compact />
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title">缺元数据头</div>
            <span class="badge flat num">{{ missingFrontmatter.length }}</span>
            <span class="spacer"></span>
            <button v-if="missingFrontmatter.length > 20" type="button" class="btn btn-xs btn-ghost" @click="showAllMissing = !showAllMissing">
              {{ showAllMissing ? '收起' : `查看全部 ${missingFrontmatter.length}` }}
            </button>
          </div>
          <div class="card-body list-box">
            <div
              v-for="m in showAllMissing ? missingFrontmatter : missingFrontmatter.slice(0, 20)"
              :key="m.path"
              class="row gap6"
              style="justify-content: space-between; padding: 3px 0"
            >
              <button type="button" class="health-item grow" @click="emit('open', m.path)">
                <span class="item-title">{{ m.title }}</span> <span class="tiny faint mono item-path">{{ m.path }}</span>
              </button>
              <button
                type="button"
                class="btn btn-xs"
                :disabled="!!fixingPath"
                @click="fixFrontmatter(m.path)"
              >
                {{ fixingPath === m.path ? '补全中…' : '一键补全' }}
              </button>
            </div>
            <EmptyState v-if="!missingFrontmatter.length" :icon="CheckCircle2" title="全部页面元数据头完整" compact />
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title">超 40KB / 久未更新</div>
            <span class="badge flat num">{{ oversized.length + stale.length }}</span>
            <span class="spacer"></span>
            <button v-if="oversized.length > 10 || stale.length > 10" type="button" class="btn btn-xs btn-ghost" @click="showAllAging = !showAllAging">
              {{ showAllAging ? '收起' : '查看全部' }}
            </button>
          </div>
          <div class="card-body list-box">
            <button
              v-for="o in showAllAging ? oversized : oversized.slice(0, 10)"
              :key="`ov-${o.path}`"
              type="button"
              class="health-item"
              @click="emit('open', o.path)"
            >
              <FileText :size="11" class="inline-icon" />
              <span class="mono">{{ o.path }}</span>
              <span class="tiny warn num">{{ fmtBytes(o.bytes) }}</span>
            </button>
            <button
              v-for="s in showAllAging ? stale : stale.slice(0, 10)"
              :key="`st-${s.path}`"
              type="button"
              class="health-item"
              @click="emit('open', s.path)"
            >
              <span>{{ s.title }}</span>
              <span class="tiny faint num">{{ fmtDateTime(s.mtime) }}</span>
            </button>
            <EmptyState v-if="!oversized.length && !stale.length" :icon="CheckCircle2" title="没有超大或过期页面" compact />
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title">核心基座完整性</div>
            <span class="badge" :class="rootMismatch.length ? 'warn' : 'ok'">{{ rootMismatch.length ? '异常' : '通过' }}</span>
          </div>
          <div class="card-body list-box">
            <div v-if="rootMismatch.length">
              <div class="notice warn mb8">核心基座文件校验不一致，可能被修改或损坏。启动时已自动备份并尝试恢复。</div>
              <button v-for="r in rootMismatch" :key="r" type="button" class="health-item mono" @click="emit('open', r)">{{ r }}</button>
              <button type="button" class="btn btn-sm mt8" :disabled="verifying" @click="verifyRoot">
                {{ verifying ? '校验中…' : '立即校验并恢复' }}
              </button>
            </div>
            <div v-else class="tiny muted" style="line-height: 1.7">
              {{ coreLabel }} 完整性校验一致，只读保护正常生效。
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.health-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 8px;
}
.health-card {
  padding: 12px 14px;
}
.health-num {
  font-size: 20px;
  font-weight: 600;
  color: var(--text);
}
.health-label {
  font-size: 11px;
  color: var(--faint);
  margin-top: 3px;
}
.health-sections {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px;
}
.health-sections > .card {
  min-width: 0;
  overflow: hidden;
}
.list-box {
  max-height: 280px;
  overflow-y: auto;
  overflow-x: hidden;
  min-width: 0;
}
.health-item .item-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.health-item .item-path {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dup-cluster {
  padding: 4px 0 6px;
  border-bottom: 1px solid var(--line-subtle);
}
.dup-cluster:last-child {
  border-bottom: none;
}
.health-item {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  text-align: left;
  border: none;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  padding: 4px 2px;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.health-item:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.03);
}
.arrow-sep,
.inline-icon {
  flex: none;
}
@media (max-width: 1400px) {
  .health-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .health-sections {
    grid-template-columns: 1fr;
  }
}
</style>
