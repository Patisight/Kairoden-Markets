<script setup lang="ts">
import { computed } from 'vue'
import { BookOpen, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Sparkles, Zap } from 'lucide-vue-next'
import AgentModeSwitcher from './AgentModeSwitcher.vue'
import { modeMeta } from './modes'
import type { AgentMode } from '../../types/cognitive'

const props = withDefaults(
  defineProps<{
    title: string
    providerName: string
    providerModel: string
    mode: AgentMode
    streaming: boolean
    sessionsOpen?: boolean
    inspectorOpen?: boolean
  }>(),
  { sessionsOpen: true, inspectorOpen: false }
)
const emit = defineEmits<{
  compact: []
  mentor: []
  'update:mode': [mode: AgentMode]
  'toggle-sessions': []
  'toggle-inspector': []
}>()

const meta = computed(() => modeMeta(props.mode))
</script>

<template>
  <div class="card-head chat-head">
    <button
      type="button"
      class="icon-btn panel-header-btn"
      :class="{ active: sessionsOpen }"
      :title="sessionsOpen ? '收起会话列表' : '展开会话列表'"
      :aria-label="sessionsOpen ? '收起会话列表' : '展开会话列表'"
      :aria-expanded="sessionsOpen"
      @click="emit('toggle-sessions')"
    >
      <PanelLeftClose v-if="sessionsOpen" :size="16" />
      <PanelLeftOpen v-else :size="16" />
    </button>
    <div class="chat-orb" aria-hidden="true"><Sparkles :size="16" /></div>
    <div class="grow chat-head-meta">
      <div class="chat-title-row">
        <div class="card-title chat-title" :title="title">{{ title }}</div>
        <span class="mode-badge" :class="`tone-${meta.tone}`">
          <component :is="meta.icon" :size="11" />
          {{ meta.label }}
        </span>
        <span v-if="meta.badge" class="badge ok mode-extra-badge">{{ meta.badge }}</span>
        <span v-if="streaming" class="badge accent">
          <span class="spinner" style="width: 10px; height: 10px"></span> 生成中
        </span>
      </div>
      <div class="chat-provider-line ellipsis" :title="`${providerName} · ${providerModel}`">
        {{ providerName }} · {{ providerModel }}
      </div>
    </div>

    <div class="chat-head-actions">
      <AgentModeSwitcher
        :model-value="mode"
        compact
        :disabled="streaming"
        @update:model-value="(m) => emit('update:mode', m)"
      />
      <button type="button" class="btn btn-sm" @click="emit('mentor')">
        <BookOpen :size="13" />
        <span>长期指引</span>
      </button>
      <button type="button" class="btn btn-sm" :disabled="streaming" @click="emit('compact')">
        <Zap :size="13" />
        <span>压缩上下文</span>
      </button>
      <button
        type="button"
        class="icon-btn inspector-header-btn"
        :class="{ active: inspectorOpen }"
        :title="inspectorOpen ? '收起研究面板' : '展开研究面板'"
        :aria-label="inspectorOpen ? '收起研究面板' : '展开研究面板'"
        :aria-expanded="inspectorOpen"
        @click="emit('toggle-inspector')"
      >
        <PanelRightClose v-if="inspectorOpen" :size="16" />
        <PanelRightOpen v-else :size="16" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.chat-head {
  flex-wrap: wrap;
  gap: 8px 10px;
  padding: 10px 14px;
}
.chat-orb {
  width: 28px;
  height: 28px;
  border-radius: var(--r-sm);
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  color: var(--accent);
}
.chat-head-meta {
  min-width: 150px;
}
.chat-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.chat-title {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chat-provider-line {
  margin-top: 2px;
  font-size: 11px;
  color: var(--faint);
}
.chat-head-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-left: auto;
}
.mode-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 6px;
  border-radius: var(--r-xs);
  font-size: 11px;
  border: 1px solid var(--line);
  color: var(--muted);
  white-space: nowrap;
}
.mode-badge.tone-accent {
  color: var(--accent-2);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.mode-badge.tone-info {
  color: var(--status-info-text);
  border-color: color-mix(in srgb, var(--status-info) 34%, transparent);
  background: var(--status-info-soft);
}
.mode-badge.tone-ok {
  color: var(--status-ok-text);
  border-color: color-mix(in srgb, var(--status-ok) 34%, transparent);
  background: var(--status-ok-soft);
}
.mode-extra-badge {
  height: 20px;
  font-size: 11px;
}
.panel-header-btn,
.inspector-header-btn {
  flex: none;
  border: 1px solid var(--line);
  background: var(--bg-soft);
}
</style>
