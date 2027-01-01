<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { Archive, Download, RefreshCw, RotateCcw, Upload } from 'lucide-vue-next'
import EmptyState from '../ui/EmptyState.vue'
import { get, post } from '../../api'
import { confirmDialog, toast } from '../../store'
import { revealInFolder } from '../../utils/desktop'
import { bjToday, fmtBytes, fmtDateTime } from '../../utils/format'

const emit = defineEmits<{ refresh: [] }>()

const dirs = ['identity', 'theses', 'knowledge', 'world', 'facts', 'insights', 'journal', 'system', 'skills', 'visualizations', 'assets']
const exportForm = reactive({
  exportType: 'full' as 'full' | 'user' | 'selected',
  selectedDirs: [] as string[],
  includeObsidian: true,
  password: '',
  destination: ''
})
const exporting = ref(false)
const exportResult = ref<any>(null)
const importForm = reactive({ sourcePath: '', password: '', mode: 'merge' as 'replace' | 'merge' | 'fill-missing' })
const importPreview = ref<any>(null)
const importing = ref(false)
const importResult = ref<any>(null)
const uploadInput = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const dragActive = ref(false)
const cleansing = ref(false)
const cleanseResult = ref<any>(null)
const rollingBackId = ref<number | null>(null)
const resolutions = reactive<Record<string, 'current' | 'incoming' | 'both'>>({})
const backups = ref<any[]>([])
const backupsLoading = ref(false)

const modifiedItems = computed(() =>
  ((importPreview.value?.items || []) as any[]).filter((i) => i.change === 'modified').slice(0, 80)
)
const previewHashErrors = computed<string[]>(() =>
  Array.isArray(importPreview.value?.hashErrors) ? importPreview.value.hashErrors : []
)
const previewSummary = computed(() => importPreview.value?.summary || {})

async function loadBackups(): Promise<void> {
  backupsLoading.value = true
  try {
    const res = await get<any[]>('/brain/backups')
    backups.value = Array.isArray(res) ? res : []
  } catch (e) {
    backups.value = []
    toast(`读取备份列表失败：${(e as Error).message}`, 'error')
  } finally {
    backupsLoading.value = false
  }
}

async function chooseExportDest(): Promise<void> {
  const p = await window.kairoden?.saveFile({
    title: '导出记忆归档包',
    defaultPath: `Kairoden_Markets_Brain_${bjToday()}.zip`,
    filters: [{ name: '记忆归档包', extensions: ['zip', 'enc'] }]
  })
  if (p) exportForm.destination = p
}

async function doExport(): Promise<void> {
  if (exporting.value) return
  if (exportForm.password && exportForm.password.length < 8) {
    toast('加密密码至少需要 8 位字符', 'warn')
    return
  }
  if (exportForm.exportType === 'selected' && !exportForm.selectedDirs.length) {
    toast('请至少选择一个要导出的目录', 'warn')
    return
  }
  exporting.value = true
  exportResult.value = null
  try {
    const r = await post<any>('/brain/export', {
      destination: exportForm.destination || undefined,
      exportType: exportForm.exportType,
      selectedDirs: exportForm.selectedDirs,
      includeObsidian: exportForm.includeObsidian,
      password: exportForm.password || undefined
    })
    exportResult.value = r
    toast(`导出完成：${r.files} 个文件 · ${fmtBytes(r.bytes)}`, 'success', 6000)
  } catch (e) {
    toast((e as Error).message, 'error', 7000)
  } finally {
    exporting.value = false
  }
}

function revealExport(): void {
  revealInFolder(exportResult.value?.path)
}

async function chooseImportFile(): Promise<void> {
  const p = await window.kairoden?.openFile({
    title: '选择记忆归档包',
    filters: [
      { name: '记忆归档包', extensions: ['zip', 'enc', 'km-brain'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  })
  if (p) importForm.sourcePath = p
}

async function chooseImportFolder(): Promise<void> {
  const p = await window.kairoden?.openDirectory({ title: '选择记忆库文件夹' })
  if (p) importForm.sourcePath = p
}

function triggerUpload(): void {
  uploadInput.value?.click()
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '')
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

async function uploadPackage(file: File): Promise<void> {
  if (uploading.value) return
  const lower = file.name.toLowerCase()
  if (!/\.(zip|enc|km-brain)$/.test(lower)) {
    toast('仅支持 .zip / .enc / .km-brain 格式', 'warn')
    return
  }
  uploading.value = true
  importPreview.value = null
  try {
    const contentBase64 = await readFileAsBase64(file)
    const r = await post<any>('/brain/import/upload', { name: file.name, contentBase64 })
    importForm.sourcePath = r.sourcePath
    toast(`已上传 ${r.name}（${fmtBytes(r.bytes)}），正在生成预览…`, 'success', 5000)
    await previewImport()
  } catch (e) {
    toast((e as Error).message, 'error', 8000)
  } finally {
    uploading.value = false
  }
}

async function onUploadChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) await uploadPackage(file)
  input.value = ''
}

function onDragOver(event: DragEvent): void {
  event.preventDefault()
  dragActive.value = true
}

function onDragLeave(): void {
  dragActive.value = false
}

async function onDrop(event: DragEvent): Promise<void> {
  event.preventDefault()
  dragActive.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file) await uploadPackage(file)
}

async function runCleanse(): Promise<void> {
  if (cleansing.value) return
  cleansing.value = true
  try {
    const r = await post<any>('/brain/cleanse')
    cleanseResult.value = r?.summary || r
    toast('记忆库整理完成，索引已重建', 'success', 6000)
    emit('refresh')
  } catch (e) {
    toast((e as Error).message, 'error', 8000)
  } finally {
    cleansing.value = false
  }
}

async function previewImport(): Promise<void> {
  if (importing.value) return
  if (!importForm.sourcePath.trim()) {
    toast('请先选择归档包或记忆库文件夹', 'warn')
    return
  }
  importing.value = true
  importPreview.value = null
  try {
    const p = await post<any>('/brain/import/preview', {
      sourcePath: importForm.sourcePath.trim(),
      password: importForm.password || undefined
    })
    importPreview.value = p
    for (const k of Object.keys(resolutions)) delete resolutions[k]
    for (const item of p.items || []) if (item.change === 'modified') resolutions[item.path] = 'current'
    const s = p.summary || {}
    toast(`预览完成：新增 ${s.added ?? 0} / 修改 ${s.modified ?? 0} / 相同 ${s.same ?? 0}`, 'info', 6000)
  } catch (e) {
    toast((e as Error).message, 'error', 7000)
  } finally {
    importing.value = false
  }
}

async function applyImport(): Promise<void> {
  if (!importPreview.value || importing.value) return
  const mode = importForm.mode
  if (mode === 'replace') {
    const yes = await confirmDialog({
      title: '替换整个记忆库？',
      message: '会先完整备份当前记忆库，再用导入包替换用户内容（核心基座仍以当前版本为准）。随时可从备份回滚。',
      confirmText: '替换导入',
      danger: true
    })
    if (!yes) return
  }
  importing.value = true
  try {
    const r = await post<any>('/brain/import/apply', {
      sourcePath: importForm.sourcePath.trim(),
      password: importForm.password || undefined,
      mode,
      resolutions
    })
    importResult.value = r
    importPreview.value = null
    toast(`导入完成：应用 ${r.applied}，跳过 ${r.skipped}，双方保留 ${r.both}`, 'success', 7000)
    emit('refresh')
    await loadBackups()
  } catch (e) {
    toast((e as Error).message, 'error', 8000)
  } finally {
    importing.value = false
  }
}

async function rollback(id: number): Promise<void> {
  if (rollingBackId.value !== null) return
  const yes = await confirmDialog({
    title: '回滚到此次备份？',
    message: '会先把当前记忆库再次备份，然后恢复所选快照并重建索引。',
    confirmText: '确认回滚',
    danger: true
  })
  if (!yes) return
  rollingBackId.value = id
  try {
    const r = await post<any>('/brain/rollback', { backupId: id })
    toast(`已回滚，当前文档 ${r.documents} 篇`, 'success', 6000)
    emit('refresh')
    await loadBackups()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    rollingBackId.value = null
  }
}

function toggleExportDir(d: string): void {
  if (exportForm.selectedDirs.includes(d)) exportForm.selectedDirs = exportForm.selectedDirs.filter((x) => x !== d)
  else exportForm.selectedDirs = [...exportForm.selectedDirs, d]
}

onMounted(() => {
  void loadBackups()
})
</script>

<template>
  <div class="transfer-grid">
    <div class="card">
      <div class="card-head">
        <Download :size="14" class="accent" />
        <div class="card-title">导出记忆归档包</div>
      </div>
      <div class="card-body">
        <div class="form-grid" style="gap: 12px">
          <div class="field">
            <span class="field-label">范围</span>
            <select v-model="exportForm.exportType" class="select">
              <option value="full">完整记忆库（基座 + 用户档案 + 附件）</option>
              <option value="user">仅用户档案</option>
              <option value="selected">自定义目录</option>
            </select>
          </div>
          <div class="field">
            <span class="field-label">目标路径（留空则写入默认导出目录）</span>
            <div class="row gap6">
              <input v-model="exportForm.destination" class="input grow" placeholder="选择 .zip 保存位置" />
              <button type="button" class="btn btn-sm" @click="chooseExportDest">选择</button>
            </div>
          </div>
          <div v-if="exportForm.exportType === 'selected'" class="field full">
            <span class="field-label">目录</span>
            <div class="row wrap gap6">
              <label v-for="d in dirs" :key="d" class="check">
                <input type="checkbox" :checked="exportForm.selectedDirs.includes(d)" @change="toggleExportDir(d)" />
                {{ d }}
              </label>
            </div>
          </div>
          <label class="check"><input v-model="exportForm.includeObsidian" type="checkbox" /> 包含笔记软件配置</label>
          <div class="field">
            <span class="field-label">加密密码（可选，≥8 位）</span>
            <input v-model="exportForm.password" class="input" type="password" placeholder="不填则不加密" />
          </div>
        </div>
        <div class="row wrap mt12">
          <button type="button" class="btn btn-primary" :disabled="exporting" @click="doExport">
            <span v-if="exporting" class="spinner" style="width: 12px; height: 12px"></span>
            {{ exporting ? '导出中…' : '导出归档包' }}
          </button>
          <span class="tiny faint">默认排除 API Key、密码、登录凭证与历史备份。</span>
        </div>
        <div v-if="exportResult" class="notice success mt12">
          <div><b>导出完成</b> · {{ exportResult.files }} 文件 / {{ exportResult.markdown }} 篇文档 / {{ fmtBytes(exportResult.bytes) }}</div>
          <div class="mono tiny mt8" style="word-break: break-all">{{ exportResult.path }}</div>
          <div class="row wrap mt8">
            <button type="button" class="btn btn-sm" @click="revealExport">打开所在文件夹</button>
            <span v-if="exportResult.manifestSha256" class="tiny faint mono">校验指纹 {{ String(exportResult.manifestSha256).slice(0, 16) }}…</span>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <Upload :size="14" class="accent" />
        <div class="card-title">导入 / 合并记忆库</div>
      </div>
      <div class="card-body">
        <div class="col" style="gap: 10px">
          <div class="field">
            <span class="field-label">来源（.zip / .enc / 文件夹）</span>
            <div class="row gap6">
              <input v-model="importForm.sourcePath" class="input grow" placeholder="选择归档包或记忆库文件夹" />
              <button type="button" class="btn btn-sm" @click="chooseImportFile">文件</button>
              <button type="button" class="btn btn-sm" @click="chooseImportFolder">文件夹</button>
            </div>
          </div>
          <input ref="uploadInput" type="file" accept=".zip,.enc,.km-brain" class="hidden-upload" @change="onUploadChange" />
          <div
            class="upload-drop"
            :class="{ active: dragActive, busy: uploading }"
            role="button"
            tabindex="0"
            @click="triggerUpload"
            @keydown.enter.prevent="triggerUpload"
            @dragover.prevent="onDragOver"
            @dragleave.prevent="onDragLeave"
            @drop.prevent="onDrop"
          >
            <Upload :size="18" class="accent" />
            <div class="upload-title">
              <span v-if="uploading" class="spinner" style="width: 12px; height: 12px"></span>
              {{ uploading ? '上传并解析中…' : '拖拽归档包到此处，或点击上传' }}
            </div>
            <div class="tiny faint">支持 .zip / .enc / .km-brain，上传后自动生成导入预览。</div>
          </div>
          <div class="row">
            <div class="field grow">
              <span class="field-label">包密码（加密包必填）</span>
              <input v-model="importForm.password" class="input" type="password" />
            </div>
            <div class="field" style="width: 150px">
              <span class="field-label">导入模式</span>
              <select v-model="importForm.mode" class="select">
                <option value="merge">合并（默认）</option>
                <option value="fill-missing">仅补缺</option>
                <option value="replace">替换</option>
              </select>
            </div>
          </div>
          <div class="row wrap">
            <button type="button" class="btn" :disabled="importing" @click="previewImport">预览变更</button>
            <button type="button" class="btn btn-primary" :disabled="!importPreview || importing" @click="applyImport">
              <span v-if="importing" class="spinner" style="width: 12px; height: 12px"></span>
              {{ importing ? '处理中…' : '应用导入' }}
            </button>
            <button type="button" class="btn" :disabled="cleansing" @click="runCleanse">
              <span v-if="cleansing" class="spinner" style="width: 12px; height: 12px"></span>
              <RefreshCw v-else :size="13" /> 整理记忆库并重建索引
            </button>
          </div>
          <div class="notice mt8">
            <b>跨平台兼容与历史迁移</b>
            <div class="tiny muted mt8" style="line-height: 1.7">
              自动兼容 Windows 导出包与历史数据结构，导入后自动整理并重建索引。
            </div>
          </div>
        </div>

        <div v-if="importPreview" class="mt12">
          <div class="notice">
            <div class="row wrap gap6">
              <b>{{ importPreview.packageName }}</b>
              <span class="badge flat">包格式 v{{ importPreview.formatVersion }}</span>
              <span class="badge flat">基座 v{{ importPreview.rootVersion || '?' }}</span>
              <span class="spacer"></span>
              <span class="badge" :class="importPreview.manifestValid ? 'ok' : 'warn'">
                {{ importPreview.manifestValid ? '完整性校验通过' : '未包含校验清单' }}
              </span>
            </div>
            <div class="row mt8 wrap gap6">
              <span class="badge info num">新增 {{ previewSummary.added ?? 0 }}</span>
              <span class="badge warn num">修改 {{ previewSummary.modified ?? 0 }}</span>
              <span class="badge flat num">相同 {{ previewSummary.same ?? 0 }}</span>
              <span class="badge flat num">当前独有 {{ previewSummary.deleted ?? 0 }}</span>
              <span class="badge flat num">忽略基座 {{ previewSummary.ignoredRoot ?? 0 }}</span>
            </div>
            <div v-if="previewHashErrors.length" class="notice danger mt8">
              完整性校验异常 {{ previewHashErrors.length }} 项（前 3 项：{{ previewHashErrors.slice(0, 3).join('；') }}）
            </div>
          </div>

          <div v-if="modifiedItems.length" class="conflict-box">
            <div class="row wrap mb8 gap6">
              <b class="small">冲突文件（默认保留当前）</b>
              <span class="spacer"></span>
              <button type="button" class="btn btn-xs" @click="modifiedItems.forEach((i) => (resolutions[i.path] = 'current'))">全部保留当前</button>
              <button type="button" class="btn btn-xs" @click="modifiedItems.forEach((i) => (resolutions[i.path] = 'incoming'))">全部用导入</button>
              <button type="button" class="btn btn-xs" @click="modifiedItems.forEach((i) => (resolutions[i.path] = 'both'))">全部双方保留</button>
            </div>
            <div v-for="item in modifiedItems" :key="item.path" class="conflict-row">
              <div class="grow ellipsis mono tiny">{{ item.path }}</div>
              <select v-model="resolutions[item.path]" class="select" style="width: 116px; height: 26px">
                <option value="current">保留当前</option>
                <option value="incoming">用导入</option>
                <option value="both">双方保留</option>
              </select>
            </div>
            <div v-if="(previewSummary.modified ?? 0) > modifiedItems.length" class="tiny faint mt8">
              还有 {{ (previewSummary.modified ?? 0) - modifiedItems.length }} 个冲突项，默认保留当前。
            </div>
          </div>
          <div class="notice warn mt8">导入前会自动完整备份当前记忆库；如需撤销，可在下方历史备份中回滚。</div>
        </div>

        <div v-if="importResult" class="notice success mt12">
          <b>导入完成</b> · 应用 {{ importResult.applied }} / 跳过 {{ importResult.skipped }} / 双方保留 {{ importResult.both }}；当前 {{ importResult.documents }} 篇。
          <div v-if="importResult.backupPath" class="tiny faint mt8 mono">导入前备份：{{ importResult.backupPath }}</div>
          <div v-if="importResult.cleansed" class="notice mt8">
            <b>导入后自动整理摘要</b>
            <div class="row wrap mt8 gap6">
              <span class="badge info num">论点整形 {{ importResult.cleansed.thesesTrimmed }}</span>
              <span class="badge info num">预测迁移 {{ importResult.cleansed.predictionsMigrated }}</span>
              <span class="badge accent num">案例补齐 {{ importResult.cleansed.caseMemoriesSeeded }}</span>
              <span class="badge flat num">旧评价结清 {{ importResult.cleansed.legacyEvaluationsSettled }}</span>
              <span class="badge flat num">噪音资讯归档 {{ importResult.cleansed.noisyIntelArchived }}</span>
              <span class="badge flat num">低权重标记 {{ importResult.cleansed.cGradeIntelMarked }}</span>
              <span class="badge flat num">旧研究归档 {{ importResult.cleansed.clauseResearchArchived }}</span>
              <span class="badge flat num">历史数据补齐 {{ importResult.cleansed.backfillV1Archived }}</span>
            </div>
            <div v-if="importResult.cleansed.warnings?.length" class="tiny warn mt8">
              {{ importResult.cleansed.warnings.slice(0, 3).join('；') }}
            </div>
          </div>
          <div v-if="importResult.warnings?.length" class="tiny warn mt8">{{ importResult.warnings.slice(0, 3).join('；') }}</div>
        </div>

        <div v-if="cleanseResult" class="notice mt12">
          <b>记忆库整理完成</b> · 索引已重建
          <div class="row wrap mt8 gap6">
            <span class="badge info num">论点整形 {{ cleanseResult.thesesTrimmed }}</span>
            <span class="badge info num">预测迁移 {{ cleanseResult.predictionsMigrated }}</span>
            <span class="badge accent num">案例补齐 {{ cleanseResult.caseMemoriesSeeded }}</span>
            <span class="badge flat num">旧评价结清 {{ cleanseResult.legacyEvaluationsSettled }}</span>
            <span class="badge flat num">噪音资讯归档 {{ cleanseResult.noisyIntelArchived }}</span>
            <span class="badge flat num">低权重标记 {{ cleanseResult.cGradeIntelMarked }}</span>
            <span class="badge flat num">旧研究归档 {{ cleanseResult.clauseResearchArchived }}</span>
            <span class="badge flat num">历史数据补齐 {{ cleanseResult.backfillV1Archived }}</span>
          </div>
          <div v-if="cleanseResult.warnings?.length" class="tiny warn mt8">{{ cleanseResult.warnings.slice(0, 3).join('；') }}</div>
        </div>
      </div>
    </div>

    <div class="card backups-card">
      <div class="card-head">
        <RotateCcw :size="14" class="warn" />
        <div class="card-title">备份与回滚</div>
        <span class="badge flat num">{{ backups.length }}</span>
        <span class="spacer"></span>
        <button type="button" class="btn btn-sm" :disabled="backupsLoading" @click="loadBackups">
          <RefreshCw :size="12" :class="{ spin: backupsLoading }" /> 刷新
        </button>
      </div>
      <div class="table-wrap">
        <table v-if="backups.length" class="tbl">
          <thead>
            <tr><th>时间</th><th>类型</th><th>说明</th><th>路径</th><th class="right">操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="b in backups" :key="b.id">
              <td class="num tiny">{{ fmtDateTime(b.created_at) }}</td>
              <td><span class="badge flat">{{ b.kind }}</span></td>
              <td class="small">{{ b.label }}</td>
              <td class="mono tiny ellipsis" style="max-width: 320px" :title="b.path">{{ b.path }}</td>
              <td class="right">
                <button
                  type="button"
                  class="btn btn-sm"
                  :disabled="rollingBackId !== null"
                  @click="rollback(b.id)"
                >
                  <span v-if="rollingBackId === b.id" class="spinner" style="width: 11px; height: 11px"></span>
                  {{ rollingBackId === b.id ? '回滚中…' : '回滚' }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <EmptyState
          v-else
          :icon="Archive"
          title="还没有导入备份"
          description="每次导入或整理前，系统都会自动创建一份可回滚快照。"
          compact
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.transfer-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  align-items: start;
}
.backups-card {
  grid-column: 1 / -1;
}
.hidden-upload {
  display: none;
}
.upload-drop {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 16px 14px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, 0.014);
  cursor: pointer;
  text-align: center;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.upload-drop:hover,
.upload-drop.active {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.upload-drop.busy {
  cursor: progress;
  opacity: 0.8;
}
.upload-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--text-2);
}
.conflict-box {
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  padding: 10px;
  margin-top: 10px;
  max-height: 260px;
  overflow: auto;
}
.conflict-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  border-bottom: 1px solid var(--line-subtle);
}
@media (max-width: 1400px) {
  .transfer-grid {
    grid-template-columns: 1fr;
  }
}
</style>
