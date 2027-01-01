<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { FileText, Paperclip, Send, ShieldCheck, Square, X } from 'lucide-vue-next'
import { modeMeta } from './modes'
import { isMacPlatform } from '../../utils/desktop'
import type { AgentComposerAttachment } from '../../api'
import type { AgentMode } from '../../types/cognitive'

const props = defineProps<{
  streaming: boolean
  providerReady: boolean
  usage: { input: number; output: number } | null
  sendMode: 'enter' | 'mod-enter'
  mode: AgentMode
  attachments: AgentComposerAttachment[]
  uploadingAttachments?: boolean
}>()
const emit = defineEmits<{
  send: []
  stop: []
  attachFiles: [files: File[]]
  removeAttachment: [id: string]
  'update:sendMode': [mode: 'enter' | 'mod-enter']
}>()

const text = defineModel<string>('modelValue', { required: true })
const inputRef = ref<HTMLTextAreaElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)
const composing = ref(false)
const dragging = ref(false)
let compositionEndedAt = 0

const meta = computed(() => modeMeta(props.mode))

const canSend = computed(() => {
  if (!props.providerReady || props.streaming || props.uploadingAttachments) return false
  return text.value.trim().length > 0 || props.attachments.length > 0
})

const placeholder = computed(() => {
  if (props.mode === 'mentor') return `以「${meta.value.label}」模式交流：提出质疑、校验逻辑或分享观察…`
  if (props.mode === 'aide') return `以「${meta.value.label}」模式提问：起草研报、财务对比或事件梳理…`
  return `以「${meta.value.label}」模式指令：深研标的、复盘组合或安排节律…`
})

const capabilitiesText = computed(() => {
  if (props.mode === 'aide') {
    return '隔离只读：行情 · 财报 · 公告 · 研报 · 联网检索 · 研究草稿'
  }
  if (props.mode === 'mentor') {
    return '思辨工具：行情 · 财报 · 记忆检索 · 历史病例 · 联网检索 · 并行核验'
  }
  return '自主工具：行情 · 持仓 · 交易 · 研报 · 记忆 · 联网检索 · 并行专家'
})

const attachTitle = computed(() =>
  props.mode === 'mentor'
    ? '上传文件（可附持仓/流水供Kairoden核验与基准对照，不直接干预其决策）'
    : props.mode === 'aide'
      ? '上传文件（仅限当前隔离研参会话分析）'
      : '上传文件'
)

const usageLabel = computed(() => {
  if (!props.usage) return ''
  const inp = Number(props.usage.input || 0).toLocaleString('zh-CN')
  const out = Number(props.usage.output || 0).toLocaleString('zh-CN')
  return `上下文约 ${inp} / ${out}`
})

const KIND_LABELS: Record<string, string> = {
  pdf: 'PDF',
  csv: 'CSV',
  tsv: 'TSV',
  json: 'JSON',
  markdown: 'MD',
  md: 'MD',
  text: 'TXT',
  txt: 'TXT',
  log: 'LOG',
  htm: 'HTML',
  html: 'HTML'
}

function kindLabel(kind: string): string {
  const key = String(kind || '').toLowerCase()
  return KIND_LABELS[key] || (key ? key.toUpperCase().slice(0, 6) : 'FILE')
}

function onCompositionStart(): void {
  composing.value = true
}

function onCompositionEnd(): void {
  composing.value = false
  // Some IMEs dispatch the confirming Enter right after compositionend with
  // isComposing already false. Ignore keys for a short grace window.
  compositionEndedAt = Date.now()
}

function onKeydown(e: KeyboardEvent): void {
  const native = e as KeyboardEvent & { isComposing?: boolean; keyCode?: number }
  if (composing.value || native.isComposing || native.keyCode === 229) return
  if (e.key !== 'Enter' || e.shiftKey) return
  if (Date.now() - compositionEndedAt < 80) return
  const withMod = e.metaKey || e.ctrlKey
  if (props.sendMode === 'mod-enter' && !withMod) return
  if (!canSend.value) return
  e.preventDefault()
  emit('send')
}

function autoGrow(): void {
  const el = inputRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(180, el.scrollHeight)}px`
}

watch(text, async (val) => {
  await nextTick()
  if (!val) resetHeight()
  else autoGrow()
})

function resetHeight(): void {
  if (inputRef.value) inputRef.value.style.height = 'auto'
}

function focus(): void {
  inputRef.value?.focus()
}

function openFilePicker(): void {
  if (props.uploadingAttachments) return
  fileInputRef.value?.click()
}

function onFilesPicked(e: Event): void {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  if (files.length) emit('attachFiles', files)
  input.value = ''
}

function onDragOver(): void {
  dragging.value = true
}

function onDragLeave(e: DragEvent): void {
  const related = e.relatedTarget as Node | null
  const current = e.currentTarget as HTMLElement | null
  if (!related || !current || !current.contains(related)) dragging.value = false
}

function onDrop(e: DragEvent): void {
  dragging.value = false
  const files = Array.from(e.dataTransfer?.files || [])
  if (files.length) emit('attachFiles', files)
}

defineExpose({ focus, resetHeight, autoGrow })
</script>

<template>
  <div
    class="composer composer-box"
    :class="{ dragging }"
    @dragover.prevent="onDragOver"
    @dragleave="onDragLeave"
    @drop.prevent="onDrop"
  >
    <div v-if="attachments.length || uploadingAttachments" class="attach-list">
      <div v-if="uploadingAttachments" class="attach-pill uploading">
        <span class="spinner" style="width: 11px; height: 11px"></span>
        <span>解析附件中…</span>
      </div>
      <div v-for="a in attachments" :key="a.id" class="attach-pill" :title="a.name">
        <FileText :size="12" class="attach-icon" />
        <span class="attach-name">{{ a.name }}</span>
        <span class="attach-kind">{{ kindLabel(a.kind) }}</span>
        <span class="attach-meta num">{{ a.chars.toLocaleString('zh-CN') }} 字</span>
        <span v-if="a.pages" class="attach-meta num">{{ a.pages }} 页</span>
        <span v-if="a.encoding" class="attach-meta">{{ a.encoding }}</span>
        <span v-if="a.truncated" class="attach-warn">截断</span>
        <button type="button" class="attach-remove" title="移除附件" aria-label="移除附件" @click="emit('removeAttachment', a.id)">
          <X :size="11" />
        </button>
      </div>
    </div>

    <textarea
      ref="inputRef"
      v-model="text"
      class="composer-input"
      rows="1"
      :placeholder="placeholder"
      @keydown="onKeydown"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
      @input="autoGrow"
    ></textarea>

    <input
      ref="fileInputRef"
      class="file-input"
      type="file"
      multiple
      accept=".csv,.tsv,.txt,.md,.markdown,.json,.pdf,.log,.htm,.html"
      @change="onFilesPicked"
    />

    <div class="composer-row">
      <button
        type="button"
        class="icon-btn composer-attach"
        :class="{ active: attachments.length > 0 || uploadingAttachments }"
        :title="attachTitle"
        :aria-label="attachTitle"
        :disabled="uploadingAttachments"
        @click="openFilePicker"
      >
        <Paperclip :size="14" />
      </button>

      <span class="composer-caps" :class="{ isolated: mode === 'aide' }" :title="capabilitiesText">
        <ShieldCheck v-if="mode === 'aide'" :size="12" class="caps-icon" />
        <span class="ellipsis">{{ capabilitiesText }}</span>
      </span>

      <div class="composer-controls">
        <select
          :value="sendMode"
          class="select composer-sendmode"
          title="发送快捷键"
          aria-label="发送快捷键"
          @change="emit('update:sendMode', ($event.target as HTMLSelectElement).value as 'enter' | 'mod-enter')"
        >
          <option value="enter">Enter 发送</option>
          <option value="mod-enter">{{ isMacPlatform ? '⌘+Enter' : 'Ctrl+Enter' }} 发送</option>
        </select>
        <span class="composer-hint">{{ sendMode === 'enter' ? 'Shift+Enter 换行' : 'Enter 换行' }}</span>
        <span
          v-if="usage"
          class="composer-usage num"
          title="最近一次模型调用的输入 / 输出 token 用量"
        >
          {{ usageLabel }}
        </span>
        <button v-if="streaming" type="button" class="btn btn-sm btn-danger" @click="emit('stop')">
          <Square :size="13" /> 停止
        </button>
        <button v-else type="button" class="btn btn-sm btn-primary" :disabled="!canSend" @click="emit('send')">
          <Send :size="13" /> 发送
        </button>
      </div>
    </div>

    <div v-if="mode === 'mentor'" class="mode-foot-hint">
      观点思辨：可分享理念或上传参考持仓/流水供核验对照；Kairoden独立判断，不直接干预自主决策。
    </div>
    <div v-else-if="mode === 'aide'" class="mode-foot-hint isolated">
      独立研参：当前处于隔离只读状态，不改写核心记忆、自选池与模拟盘；产出草稿仅保存至「研究草稿」。
    </div>
  </div>
</template>

<style scoped>
.composer {
  border-top: 1px solid var(--line);
  padding: 9px 12px 9px;
  background: var(--bg-soft);
  position: relative;
}
.composer-box.dragging {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px var(--accent-line);
}
.attach-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-bottom: 7px;
}
.attach-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--panel);
  padding: 3px 5px 3px 8px;
  font-size: 11px;
  color: var(--text-2);
}
.attach-pill.uploading {
  border-style: dashed;
  color: var(--muted);
  padding-right: 9px;
}
.attach-icon {
  flex: none;
  color: var(--muted);
}
.attach-name {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 550;
}
.attach-kind {
  flex: none;
  border: 1px solid var(--line);
  border-radius: var(--r-xs);
  padding: 0 4px;
  font-size: 11px;
  line-height: 1.3;
  letter-spacing: 0.03em;
  color: var(--accent-2);
  font-family: var(--mono);
}
.attach-meta {
  flex: none;
  color: var(--faint);
  font-size: 11px;
}
.attach-warn {
  flex: none;
  color: var(--status-warn-text);
  font-size: 11px;
}
.attach-remove {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--faint);
  cursor: pointer;
}
.attach-remove:hover {
  color: var(--status-err-text);
  background: var(--status-err-soft);
}
.composer-input {
  width: 100%;
  resize: none;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--panel);
  color: var(--text);
  padding: 9px 11px;
  outline: none;
  font-size: 12.5px;
  line-height: 1.6;
  max-height: 180px;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.composer-input::placeholder {
  color: var(--faint);
}
.composer-input:focus {
  border-color: var(--accent-line);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.file-input {
  display: none;
}
.composer-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  margin-top: 7px;
  min-width: 0;
}
.composer-attach {
  flex: none;
  width: 26px;
  height: 26px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--panel);
  color: var(--muted);
  cursor: pointer;
}
.composer-attach:hover:not(:disabled),
.composer-attach.active {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.composer-attach:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.composer-caps {
  flex: 1 1 160px;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--faint);
}
.composer-caps.isolated {
  color: var(--status-ok-text);
}
.caps-icon {
  flex: none;
  color: var(--status-ok);
}
.composer-controls {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  margin-left: auto;
}
.composer-sendmode {
  width: 138px;
  height: 26px;
  font-size: 11px;
  padding: 0 24px 0 7px;
  background-position: calc(100% - 12px) 10px, calc(100% - 7px) 10px;
}
.composer-hint,
.composer-usage {
  font-size: 11px;
  color: var(--faint);
  white-space: nowrap;
}
.mode-foot-hint {
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--faint);
}
.mode-foot-hint.isolated {
  color: var(--status-ok-text);
  opacity: 0.9;
}
</style>
