<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { AlertTriangle, Archive, Database, HardDrive, RefreshCw, ShieldCheck, Sparkles } from 'lucide-vue-next'
import EmptyState from '../ui/EmptyState.vue'
import { get, post } from '../../api'
import { toast } from '../../store'
import { fmtBytes, fmtDateTime } from '../../utils/format'

interface SessionStorageStats {
  total: number
  human: number
  heartbeat: number
  backfill: number
  emptyFailedHeartbeat: number
  oldHeartbeatCount: number
  messagesBytes: number
  toolCallsBytes: number
}

interface StorageStats {
  dbBytes: number
  walBytes: number
  shmBytes: number
  brainBytes: number
  backupsBytes: number
  rawBackupCount: number
  compressedBackupCount: number
  autoBackupCount: number
  upgradeBackupBytes: number
  archivesBytes: number
  totalBytes: number
  sessions: SessionStorageStats
  lastMaintenanceAt: string | null
}

interface CheckpointResult {
  beforeWalBytes: number
  afterWalBytes: number
  freedBytes: number
}

interface BackupCompressionResult {
  compressedFiles: number
  prunedDirs: number
  beforeBytes: number
  afterBytes: number
  freedBytes: number
}

interface SessionArchiveResult {
  archivedEmptyCount: number
  compactedSessionsCount: number
  compactedToolRows: number
  archiveFiles: string[]
  freedApproxBytes: number
}

interface DailyMaintenanceResult {
  checkpoint: CheckpointResult | null
  backups: BackupCompressionResult | null
  sessions: SessionArchiveResult | null
  errors: string[]
  lastMaintenanceAt: string
}

type ActionKey = '' | 'refresh' | 'checkpoint' | 'backups' | 'sessions' | 'maintenance'

const props = defineProps<{ isAdmin: boolean }>()

const stats = ref<StorageStats | null>(null)
const loading = ref(false)
const loadError = ref('')
const busy = ref<ActionKey>('')

function formatSize(v: unknown): string {
  const n = Number(v || 0)
  if (!Number.isFinite(n) || n <= 0) return '0 MB'
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
  const mb = n / 1024 / 1024
  if (mb < 0.01) return `${(n / 1024).toFixed(1)} KB`
  return `${mb.toFixed(2)} MB`
}

async function loadStats(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    stats.value = await get<StorageStats>('/storage/stats')
  } catch (e) {
    loadError.value = (e as Error).message || '读取本地存储统计失败'
    if (stats.value) toast(loadError.value, 'error', 5000)
  } finally {
    loading.value = false
  }
}

async function reloadStats(): Promise<void> {
  try {
    stats.value = await get<StorageStats>('/storage/stats')
    loadError.value = ''
  } catch {
    /* keep last snapshot */
  }
}

async function refreshStats(): Promise<void> {
  if (busy.value) return
  busy.value = 'refresh'
  loadError.value = ''
  try {
    stats.value = await get<StorageStats>('/storage/stats')
  } catch (e) {
    loadError.value = (e as Error).message || '刷新失败'
    toast(loadError.value, 'error', 5000)
  } finally {
    busy.value = ''
  }
}

const totalLabel = computed(() => formatSize(stats.value?.totalBytes || 0))

const walState = computed<{ label: string; tone: 'ok' | 'info' | 'warn' }>(() => {
  const wal = Number(stats.value?.walBytes || 0)
  if (wal >= 64 * 1024 * 1024) return { label: '日志偏大', tone: 'warn' }
  if (wal >= 8 * 1024 * 1024) return { label: '日志待整理', tone: 'info' }
  return { label: '日志正常', tone: 'ok' }
})

const segments = computed(() => {
  const st = stats.value
  if (!st) return []
  const total = Math.max(1, Number(st.totalBytes || 0))
  const items = [
    {
      key: 'db',
      label: '核心数据库',
      bytes: Number(st.dbBytes || 0) + Number(st.walBytes || 0) + Number(st.shmBytes || 0)
    },
    { key: 'brain', label: '认知记忆库', bytes: Number(st.brainBytes || 0) },
    { key: 'backups', label: '备份库', bytes: Number(st.backupsBytes || 0) },
    { key: 'archives', label: '无损归档', bytes: Number(st.archivesBytes || 0) }
  ]
  return items.map((it) => ({
    ...it,
    pct: Math.max(0, Math.min(100, (it.bytes / total) * 100)),
    size: fmtBytes(it.bytes)
  }))
})

async function runCheckpoint(): Promise<void> {
  if (!props.isAdmin || busy.value) return
  busy.value = 'checkpoint'
  try {
    const r = await post<CheckpointResult>('/storage/checkpoint')
    toast(
      `数据库日志整理完成：释放 ${formatSize(r.freedBytes)}（${fmtBytes(r.beforeWalBytes)} → ${fmtBytes(r.afterWalBytes)}）`,
      'success',
      5200
    )
    await reloadStats()
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    busy.value = ''
  }
}

async function runArchiveBackups(): Promise<void> {
  if (!props.isAdmin || busy.value) return
  busy.value = 'backups'
  try {
    const r = await post<BackupCompressionResult>('/storage/archive-backups', {})
    const pruned = r.prunedDirs ? `，清理过期目录 ${r.prunedDirs} 个` : ''
    toast(
      `历史备份压缩完成：压缩 ${r.compressedFiles} 个文件${pruned}，释放 ${formatSize(r.freedBytes)}`,
      'success',
      5600
    )
    await reloadStats()
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    busy.value = ''
  }
}

async function runArchiveSessions(): Promise<void> {
  if (!props.isAdmin || busy.value) return
  busy.value = 'sessions'
  try {
    const r = await post<SessionArchiveResult>('/storage/archive-sessions', {})
    toast(
      `历史自主日志归档完成：清理异常中断记录 ${r.archivedEmptyCount} 条，压缩 ${r.compactedSessionsCount} 个会话，释放约 ${formatSize(r.freedApproxBytes)}`,
      'success',
      6200
    )
    await reloadStats()
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    busy.value = ''
  }
}

async function runMaintenance(): Promise<void> {
  if (!props.isAdmin || busy.value) return
  busy.value = 'maintenance'
  try {
    const r = await post<{ result: DailyMaintenanceResult; stats: StorageStats }>('/storage/maintenance', {
      vacuum: false
    })
    if (r?.stats) stats.value = r.stats
    else await reloadStats()
    const result = r?.result
    const freed =
      Number(result?.checkpoint?.freedBytes || 0) +
      Number(result?.backups?.freedBytes || 0) +
      Number(result?.sessions?.freedApproxBytes || 0)
    const compressedFiles = Number(result?.backups?.compressedFiles || 0)
    const archivedEmpty = Number(result?.sessions?.archivedEmptyCount || 0)
    const compactedSessions = Number(result?.sessions?.compactedSessionsCount || 0)
    const errors = Array.isArray(result?.errors) ? result.errors : []
    if (errors.length) {
      toast(
        `综合维护完成（${errors.length} 项子任务异常）：共释放约 ${formatSize(freed)}，压缩备份 ${compressedFiles} 个，归档中断记录 ${archivedEmpty} 条；${errors[0]}`,
        'warn',
        7200
      )
    } else {
      toast(
        `综合维护完成：共释放约 ${formatSize(freed)}，压缩备份 ${compressedFiles} 个、归档中断记录 ${archivedEmpty} 条、压缩 ${compactedSessions} 个旧自主日志`,
        'success',
        6200
      )
    }
  } catch (e) {
    toast((e as Error).message, 'error', 6000)
  } finally {
    busy.value = ''
  }
}

onMounted(() => {
  void loadStats()
})
</script>

<template>
  <div class="card storage-card">
    <div class="card-head">
      <HardDrive :size="14" class="accent" />
      <div class="card-title">存储空间与归档</div>
      <span class="spacer"></span>
      <span class="tiny faint num">
        最近维护：{{ stats?.lastMaintenanceAt ? fmtDateTime(stats.lastMaintenanceAt) : '尚未运行' }}
      </span>
      <button class="btn btn-sm" type="button" :disabled="!!busy || loading" @click="refreshStats">
        <RefreshCw :size="12" :class="{ spin: busy === 'refresh' || loading }" />
        {{ busy === 'refresh' ? '刷新中…' : '刷新' }}
      </button>
    </div>

    <div class="card-body">
      <div v-if="loading && !stats" class="loading" style="height: 120px">
        <span class="spinner"></span> 读取本地存储用量…
      </div>

      <EmptyState
        v-else-if="!stats && loadError"
        :icon="AlertTriangle"
        title="无法读取存储空间统计"
        :description="loadError"
        compact
      >
        <button type="button" class="btn btn-sm btn-primary" :disabled="loading" @click="loadStats">
          <RefreshCw :size="12" /> 重试
        </button>
      </EmptyState>

      <template v-else-if="stats">
        <div class="storage-hero">
          <div class="hero-main">
            <div class="hero-label">本地磁盘总占用</div>
            <div class="hero-value num">{{ totalLabel }}</div>
            <div class="hero-sub tiny faint">核心数据库 + 认知记忆库 + 备份库 + 无损归档</div>
          </div>
          <div class="hero-meta">
            <span class="badge accent num">共 {{ stats.sessions?.total ?? 0 }} 个会话</span>
            <span v-if="(stats.sessions?.oldHeartbeatCount ?? 0) > 0" class="badge info num">
              14 天前旧日志 {{ stats.sessions?.oldHeartbeatCount }}
            </span>
            <span v-if="(stats.sessions?.emptyFailedHeartbeat ?? 0) > 0" class="badge warn num">
              异常中断记录 {{ stats.sessions?.emptyFailedHeartbeat }}
            </span>
          </div>
        </div>

        <div class="usage-bar" role="img" aria-label="存储占用构成">
          <span
            v-for="seg in segments"
            :key="seg.key"
            class="usage-seg"
            :class="[`seg-${seg.key}`, { 'has-bytes': seg.bytes > 0 }]"
            :style="{ width: `${seg.pct}%` }"
            :title="`${seg.label} · ${seg.size}`"
          ></span>
        </div>
        <div class="usage-legend">
          <span v-for="seg in segments" :key="seg.key" class="legend-item">
            <i class="legend-dot" :class="`seg-${seg.key}`"></i>
            {{ seg.label }}
            <span class="num faint">{{ seg.size }}</span>
          </span>
        </div>

        <div class="kpi-grid">
          <div class="kpi-cell">
            <div class="kpi-head">
              <span>核心数据库</span>
              <span class="badge" :class="walState.tone">{{ walState.label }}</span>
            </div>
            <div class="kpi-value num">
              {{ fmtBytes((stats.dbBytes || 0) + (stats.walBytes || 0) + (stats.shmBytes || 0)) }}
            </div>
            <div class="kpi-sub tiny faint num">
              主库 {{ fmtBytes(stats.dbBytes) }} · 日志 {{ fmtBytes(stats.walBytes) }} · 缓存 {{ fmtBytes(stats.shmBytes) }}
            </div>
          </div>

          <div class="kpi-cell">
            <div class="kpi-head">
              <span>认知记忆库</span>
              <span class="badge ok">永久保留</span>
            </div>
            <div class="kpi-value num">{{ fmtBytes(stats.brainBytes) }}</div>
            <div class="kpi-sub tiny faint">长期记忆、研究档案与演进快照</div>
          </div>

          <div class="kpi-cell">
            <div class="kpi-head">
              <span>备份库</span>
              <span class="badge num" :class="(stats.compressedBackupCount ?? 0) > 0 ? 'ok' : 'flat'">
                {{ stats.compressedBackupCount ?? 0 }} 份已压缩
              </span>
            </div>
            <div class="kpi-value num">{{ fmtBytes(stats.backupsBytes) }}</div>
            <div class="kpi-sub tiny faint num" title="原始 .db 与压缩 .db.gz 备份">
              原件 {{ stats.rawBackupCount ?? 0 }} 份 · 已压缩 {{ stats.compressedBackupCount ?? 0 }} 份 · 自动备份
              {{ stats.autoBackupCount ?? 0 }} 组 · 升级快照 {{ fmtBytes(stats.upgradeBackupBytes) }}
            </div>
          </div>

          <div class="kpi-cell">
            <div class="kpi-head">
              <span>无损归档</span>
              <span class="badge info" title="以 .jsonl.gz 格式无损保存">Gzip 日志</span>
            </div>
            <div class="kpi-value num">{{ fmtBytes(stats.archivesBytes) }}</div>
            <div class="kpi-sub tiny faint">历史自主日志与工具结果无损压缩</div>
          </div>

          <div class="kpi-cell">
            <div class="kpi-head">
              <span>会话分布</span>
              <span class="badge flat num">{{ stats.sessions?.total ?? 0 }} 总数</span>
            </div>
            <div class="kpi-dist">
              <span>我的对话 <b class="num">{{ stats.sessions?.human ?? 0 }}</b></span>
              <span class="sep">·</span>
              <span>自主日志 <b class="num">{{ stats.sessions?.heartbeat ?? 0 }}</b></span>
              <span class="sep">·</span>
              <span>异常中断记录 <b class="num">{{ stats.sessions?.emptyFailedHeartbeat ?? 0 }}</b></span>
            </div>
            <div class="kpi-sub tiny faint num">
              <template v-if="(stats.sessions?.backfill ?? 0) > 0">
                历史补录 {{ stats.sessions?.backfill }} ·
              </template>
              消息 {{ fmtBytes(stats.sessions?.messagesBytes) }} · 工具 {{ fmtBytes(stats.sessions?.toolCallsBytes) }}
            </div>
          </div>
        </div>

        <div class="actions-row">
          <button
            class="btn"
            type="button"
            :disabled="!isAdmin || !!busy"
            :title="!isAdmin ? '仅管理员可执行存储维护' : '截断数据库 WAL 日志并释放空间'"
            @click="runCheckpoint"
          >
            <span v-if="busy === 'checkpoint'" class="spinner sm"></span>
            <Database v-else :size="13" />
            {{ busy === 'checkpoint' ? '整理中…' : '整理数据库日志' }}
          </button>
          <button
            class="btn"
            type="button"
            :disabled="!isAdmin || !!busy"
            :title="!isAdmin ? '仅管理员可执行存储维护' : '将保留窗口外的历史 .db 备份无损压缩为 .db.gz'"
            @click="runArchiveBackups"
          >
            <span v-if="busy === 'backups'" class="spinner sm"></span>
            <Archive v-else :size="13" />
            {{ busy === 'backups' ? '压缩中…' : '压缩历史备份' }}
          </button>
          <button
            class="btn"
            type="button"
            :disabled="!isAdmin || !!busy"
            :title="!isAdmin ? '仅管理员可执行存储维护' : '归档异常中断记录，并将 14 天前自主日志工具输出压缩为 .jsonl.gz'"
            @click="runArchiveSessions"
          >
            <span v-if="busy === 'sessions'" class="spinner sm"></span>
            <Sparkles v-else :size="13" />
            {{ busy === 'sessions' ? '归档中…' : '归档历史自主日志' }}
          </button>
          <button
            class="btn btn-primary"
            type="button"
            :disabled="!isAdmin || !!busy"
            :title="!isAdmin ? '仅管理员可执行存储维护' : '依次整理日志、压缩历史备份并归档历史自主日志'"
            @click="runMaintenance"
          >
            <span v-if="busy === 'maintenance'" class="spinner sm"></span>
            <ShieldCheck v-else :size="13" />
            {{ busy === 'maintenance' ? '维护中…' : '一键综合维护' }}
          </button>
        </div>
        <div v-if="!isAdmin" class="tiny faint" style="margin-top: 6px">
          当前账户没有存储维护权限；仅管理员可执行整理、压缩归档与综合维护。
        </div>

        <div class="storage-note">
          <ShieldCheck :size="13" />
          <span>
            所有归档均采用无损压缩保存于本地备份与归档目录，<b>永不删除你的对话记录、长期记忆或交易账本</b>。
          </span>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.storage-card {
  overflow: hidden;
}
.storage-hero {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 10px 16px;
}
.hero-main {
  min-width: 0;
}
.hero-label {
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--muted);
}
.hero-value {
  font-size: 30px;
  line-height: 1.15;
  font-weight: 650;
  color: var(--text);
  margin-top: 2px;
}
.hero-sub {
  margin-top: 2px;
}
.hero-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-left: auto;
  justify-content: flex-end;
  min-width: 0;
}
.usage-bar {
  display: flex;
  height: 9px;
  margin-top: 12px;
  border-radius: var(--r-sm);
  overflow: hidden;
  background: var(--bg-soft);
  border: 1px solid var(--line);
}
.usage-seg {
  display: block;
  height: 100%;
  min-width: 0;
  transition: width 0.25s ease;
}
.usage-seg.has-bytes {
  min-width: 3px;
}
.usage-seg + .usage-seg {
  box-shadow: inset 1px 0 0 rgba(0, 0, 0, 0.35);
}
.seg-db {
  background: var(--accent);
}
.seg-brain {
  background: var(--status-info);
}
.seg-backups {
  background: var(--status-ok);
}
.seg-archives {
  background: var(--status-warn);
}
.usage-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  margin-top: 7px;
}
.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
}
.legend-dot {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  display: inline-block;
  flex: none;
}
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 8px;
  margin-top: 12px;
}
.kpi-cell {
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--panel-2);
  padding: 9px 10px;
  min-width: 0;
}
.kpi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--muted);
  min-width: 0;
}
.kpi-head > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kpi-head .badge {
  height: 18px;
  padding: 0 5px;
  font-size: 10.5px;
  flex: none;
}
.kpi-value {
  font-size: 17px;
  font-weight: 650;
  color: var(--text);
  margin-top: 5px;
  line-height: 1.2;
}
.kpi-dist {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 5px;
  margin-top: 6px;
  font-size: 11px;
  color: var(--text-2);
  line-height: 1.45;
}
.kpi-dist b {
  color: var(--text);
  font-weight: 600;
}
.kpi-dist .sep {
  color: var(--faint);
}
.kpi-sub {
  margin-top: 3px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}
.storage-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px dashed var(--line);
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, 0.015);
  color: var(--muted);
  font-size: 11px;
  line-height: 1.65;
}
.storage-note svg {
  flex: none;
  margin-top: 2px;
  color: var(--status-ok);
}
.storage-note b {
  color: var(--text-2);
  font-weight: 600;
}
.spinner.sm {
  width: 11px;
  height: 11px;
  border-width: 1.5px;
}
</style>
