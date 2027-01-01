<script setup lang="ts">
import { ref } from 'vue'
import AgentChatHeader from './AgentChatHeader.vue'
import AgentMessageList from './AgentMessageList.vue'
import AgentTodoStrip from './AgentTodoStrip.vue'
import AgentComposer from './AgentComposer.vue'
import type { AgentComposerAttachment } from '../../api'
import type { AgentMode } from '../../types/cognitive'

withDefaults(
  defineProps<{
    title: string
    providerName: string
    providerModel: string
    providerReady: boolean
    mode: AgentMode
    streaming: boolean
    loading: boolean
    messages: any[]
    streamText: string
    streamReasoning?: string
    toolEvents: any[]
    suggestions: { title: string; prompt: string }[]
    todos: any[]
    usage: { input: number; output: number } | null
    sendMode: 'enter' | 'mod-enter'
    attachments: AgentComposerAttachment[]
    uploadingAttachments?: boolean
    sessionsOpen?: boolean
    inspectorOpen?: boolean
  }>(),
  { streamReasoning: '', uploadingAttachments: false, sessionsOpen: true, inspectorOpen: false }
)
const emit = defineEmits<{
  compact: []
  mentor: []
  'update:mode': [mode: AgentMode]
  'toggle-sessions': []
  'toggle-inspector': []
  prompt: [text: string]
  open: [target: string]
  external: [url: string]
  send: []
  stop: []
  attachFiles: [files: File[]]
  removeAttachment: [id: string]
  'update:sendMode': [mode: 'enter' | 'mod-enter']
  config: []
}>()

const input = defineModel<string>('modelValue', { required: true })
const listRef = ref<InstanceType<typeof AgentMessageList> | null>(null)
const composerRef = ref<InstanceType<typeof AgentComposer> | null>(null)

defineExpose({
  scrollToBottom: () => listRef.value?.scrollToBottom(),
  focusComposer: () => composerRef.value?.focus(),
  resetComposerHeight: () => composerRef.value?.resetHeight()
})
</script>

<template>
  <section class="card chat">
    <AgentChatHeader
      :title="title"
      :provider-name="providerName"
      :provider-model="providerModel"
      :mode="mode"
      :streaming="streaming"
      :sessions-open="sessionsOpen"
      :inspector-open="inspectorOpen"
      @compact="emit('compact')"
      @mentor="emit('mentor')"
      @update:mode="(m) => emit('update:mode', m)"
      @toggle-sessions="emit('toggle-sessions')"
      @toggle-inspector="emit('toggle-inspector')"
    />

    <div v-if="!providerReady" class="notice warn provider-notice">
      <span class="provider-notice-text">
        尚未连接可用的模型服务。请前往「设置 → 模型服务」配置云端 API 或本地模型（如 Ollama / LM Studio）；配置前仍可正常浏览行情、持仓与记忆。
      </span>
      <button type="button" class="btn btn-sm" @click="emit('config')">去配置模型</button>
    </div>

    <AgentMessageList
      ref="listRef"
      :messages="messages"
      :loading="loading"
      :streaming="streaming"
      :stream-text="streamText"
      :stream-reasoning="streamReasoning"
      :tool-events="toolEvents"
      :suggestions="suggestions"
      :mode="mode"
      @prompt="(t) => emit('prompt', t)"
      @open="(t) => emit('open', t)"
      @external="(u) => emit('external', u)"
    />

    <AgentTodoStrip :todos="todos" />

    <AgentComposer
      ref="composerRef"
      v-model="input"
      :streaming="streaming"
      :provider-ready="providerReady"
      :usage="usage"
      :send-mode="sendMode"
      :mode="mode"
      :attachments="attachments"
      :uploading-attachments="uploadingAttachments"
      @send="emit('send')"
      @stop="emit('stop')"
      @attach-files="(files) => emit('attachFiles', files)"
      @remove-attachment="(id) => emit('removeAttachment', id)"
      @update:send-mode="(m) => emit('update:sendMode', m)"
    />
  </section>
</template>

<style scoped>
.chat {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.provider-notice {
  margin: 10px 14px 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.provider-notice-text {
  flex: 1 1 240px;
  min-width: 0;
  line-height: 1.55;
}
.provider-notice .btn {
  flex: none;
}
</style>
