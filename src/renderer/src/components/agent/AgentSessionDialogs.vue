<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import Modal from '../Modal.vue'
import AgentModeSwitcher from './AgentModeSwitcher.vue'
import { modeMeta } from './modes'
import type { AgentMode } from '../../types/cognitive'

const props = defineProps<{
  newOpen: boolean
  renameOpen: boolean
  mentorOpen: boolean
  mentorSaving: boolean
}>()
const emit = defineEmits<{
  'close:new': []
  'close:rename': []
  'close:mentor': []
  create: []
  rename: []
  'save-mentor': [closeAfter: boolean]
}>()

const newTitle = defineModel<string>('newTitle', { required: true })
const newMode = defineModel<AgentMode>('newMode', { required: true })
const renameText = defineModel<string>('renameText', { required: true })
const mentorText = defineModel<string>('mentorText', { required: true })

const newInputRef = ref<HTMLInputElement | null>(null)
const renameInputRef = ref<HTMLInputElement | null>(null)
const mentorInputRef = ref<HTMLTextAreaElement | null>(null)

function isImeEnter(e: KeyboardEvent): boolean {
  const native = e as KeyboardEvent & { isComposing?: boolean; keyCode?: number }
  return !!native.isComposing || native.keyCode === 229
}

function onNewEnter(e: KeyboardEvent): void {
  if (isImeEnter(e)) return
  e.preventDefault()
  emit('create')
}

function onRenameEnter(e: KeyboardEvent): void {
  if (isImeEnter(e)) return
  if (!renameText.value.trim()) return
  e.preventDefault()
  emit('rename')
}

function submitRename(): void {
  if (!renameText.value.trim()) return
  emit('rename')
}

watch(
  () => props.newOpen,
  async (open) => {
    if (!open) return
    await nextTick()
    newInputRef.value?.focus()
  }
)

watch(
  () => props.renameOpen,
  async (open) => {
    if (!open) return
    await nextTick()
    renameInputRef.value?.focus()
    renameInputRef.value?.select()
  }
)

watch(
  () => props.mentorOpen,
  async (open) => {
    if (!open) return
    await nextTick()
    mentorInputRef.value?.focus()
  }
)
</script>

<template>
  <Modal :open="newOpen" title="新建会话" wide @close="emit('close:new')">
    <div class="field">
      <span class="field-label">会话名称（可选）</span>
      <input
        ref="newInputRef"
        v-model="newTitle"
        class="input"
        :placeholder="`${modeMeta(newMode).label} · 新会话`"
        @keydown.enter="onNewEnter"
      />
    </div>
    <div class="mt12">
      <div class="field-label mb8">选择运行模式</div>
      <AgentModeSwitcher v-model="newMode" />
    </div>
    <div class="notice mt12">
      模式可随时在会话头部切换：<b>自主决策</b>可研究、更新记忆并独立交易；<b>观点思辨</b>聚焦理念交锋与反证；<b>独立研参</b>处于隔离只读状态，不改写Kairoden核心记忆与实盘。
    </div>
    <template #footer>
      <button type="button" class="btn" @click="emit('close:new')">取消</button>
      <button type="button" class="btn btn-primary" @click="emit('create')">创建会话</button>
    </template>
  </Modal>

  <Modal :open="renameOpen" title="重命名会话" narrow @close="emit('close:rename')">
    <div class="field">
      <span class="field-label">新名称</span>
      <input
        ref="renameInputRef"
        v-model="renameText"
        class="input"
        style="width: 100%"
        placeholder="输入会话名称"
        @keydown.enter="onRenameEnter"
      />
    </div>
    <template #footer>
      <button type="button" class="btn" @click="emit('close:rename')">取消</button>
      <button type="button" class="btn btn-primary" :disabled="!renameText.trim()" @click="submitRename">保存</button>
    </template>
  </Modal>

  <Modal :open="mentorOpen" title="给Kairoden的长期指引" wide @close="emit('close:mentor')">
    <div class="notice mb12">
      你只能影响它的思想，不能替它交易。这段文字会写入记忆库的
      <span class="mono">system/mentor-guidance.md</span>，在之后的对话、自主节律与复盘中被读取。
    </div>
    <textarea
      ref="mentorInputRef"
      v-model="mentorText"
      class="textarea mentor-input"
      rows="12"
      placeholder="例如：更重视现金流与回撤控制；不要追高拥挤赛道；每笔交易必须写清证伪条件；每 5 个交易日做一次风格复盘…"
    ></textarea>
    <template #footer>
      <button type="button" class="btn" @click="emit('close:mentor')">取消</button>
      <button type="button" class="btn btn-primary" :disabled="mentorSaving" @click="emit('save-mentor', true)">
        {{ mentorSaving ? '保存中…' : '写入长期指引' }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.mentor-input {
  width: 100%;
  resize: vertical;
  min-height: 160px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-2);
}
</style>
