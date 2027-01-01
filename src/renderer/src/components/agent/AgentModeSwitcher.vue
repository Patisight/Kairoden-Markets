<script setup lang="ts">
import { ref } from 'vue'
import { Check } from 'lucide-vue-next'
import { AGENT_MODES } from './modes'
import type { AgentMode } from '../../types/cognitive'

const props = withDefaults(
  defineProps<{
    modelValue: AgentMode
    compact?: boolean
    disabled?: boolean
  }>(),
  { compact: false, disabled: false }
)
const emit = defineEmits<{ 'update:modelValue': [value: AgentMode] }>()

const tabRefs = ref<(HTMLButtonElement | null)[]>([])

function setTabRef(el: unknown, index: number): void {
  tabRefs.value[index] = el instanceof HTMLButtonElement ? el : null
}

function pick(mode: AgentMode): void {
  if (props.disabled || mode === props.modelValue) return
  emit('update:modelValue', mode)
}

function onTabKeydown(e: KeyboardEvent, index: number): void {
  if (props.disabled) return
  const count = AGENT_MODES.length
  let nextIdx = -1
  if (e.key === 'ArrowRight') nextIdx = (index + 1) % count
  else if (e.key === 'ArrowLeft') nextIdx = (index - 1 + count) % count
  else if (e.key === 'Home') nextIdx = 0
  else if (e.key === 'End') nextIdx = count - 1
  if (nextIdx < 0) return
  e.preventDefault()
  const target = AGENT_MODES[nextIdx]
  if (target) {
    emit('update:modelValue', target.id)
    tabRefs.value[nextIdx]?.focus()
  }
}
</script>

<template>
  <div v-if="compact" class="mode-switch" role="tablist" aria-label="会话模式">
    <button
      v-for="(m, idx) in AGENT_MODES"
      :key="m.id"
      :ref="(el) => setTabRef(el, idx)"
      type="button"
      class="mode-switch-btn"
      :class="[`tone-${m.tone}`, { on: modelValue === m.id }]"
      :disabled="disabled"
      role="tab"
      :aria-selected="modelValue === m.id"
      :tabindex="modelValue === m.id ? 0 : -1"
      :title="m.badge ? `${m.label}（${m.badge}）：${m.desc}` : `${m.label}：${m.desc}`"
      @click="pick(m.id)"
      @keydown="onTabKeydown($event, idx)"
    >
      <component :is="m.icon" :size="13" />
      <span>{{ m.short }}</span>
    </button>
  </div>

  <div v-else class="mode-cards" role="radiogroup" aria-label="选择会话模式">
    <button
      v-for="m in AGENT_MODES"
      :key="m.id"
      type="button"
      class="mode-card"
      :class="[`tone-${m.tone}`, { on: modelValue === m.id }]"
      :disabled="disabled"
      role="radio"
      :aria-checked="modelValue === m.id"
      @click="pick(m.id)"
    >
      <div class="mode-card-top">
        <span class="mode-card-icon"><component :is="m.icon" :size="16" /></span>
        <span class="mode-card-label">{{ m.label }}</span>
        <span v-if="m.badge" class="mode-card-badge">{{ m.badge }}</span>
        <Check v-if="modelValue === m.id" :size="14" class="mode-card-check" />
      </div>
      <span class="mode-card-tag">{{ m.tagline }}</span>
      <span class="mode-card-desc">{{ m.desc }}</span>
    </button>
  </div>
</template>

<style scoped>
.mode-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg-soft);
}
.mode-switch-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}
.mode-switch-btn:hover:not(:disabled) {
  color: var(--text);
}
.mode-switch-btn:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
.mode-switch-btn.on.tone-accent {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent-2);
}
.mode-switch-btn.on.tone-info {
  background: var(--status-info-soft);
  border-color: color-mix(in srgb, var(--status-info) 36%, transparent);
  color: var(--status-info-text);
}
.mode-switch-btn.on.tone-ok {
  background: var(--status-ok-soft);
  border-color: color-mix(in srgb, var(--status-ok) 36%, transparent);
  color: var(--status-ok-text);
}
.mode-cards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.mode-card {
  display: flex;
  flex-direction: column;
  gap: 5px;
  text-align: left;
  padding: 12px 13px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-soft);
  color: var(--text-2);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.mode-card:hover:not(:disabled) {
  border-color: var(--line-strong);
  background: var(--panel-2);
}
.mode-card:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
.mode-card.on.tone-accent {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.mode-card.on.tone-info {
  border-color: color-mix(in srgb, var(--status-info) 42%, transparent);
  background: var(--status-info-soft);
}
.mode-card.on.tone-ok {
  border-color: color-mix(in srgb, var(--status-ok) 42%, transparent);
  background: var(--status-ok-soft);
}
.mode-card-top {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.mode-card-icon {
  display: inline-flex;
  color: var(--muted);
  flex: none;
}
.mode-card.on.tone-accent .mode-card-icon {
  color: var(--accent);
}
.mode-card.on.tone-info .mode-card-icon {
  color: var(--status-info);
}
.mode-card.on.tone-ok .mode-card-icon {
  color: var(--status-ok);
}
.mode-card-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
}
.mode-card-badge {
  font-size: 11px;
  line-height: 1.3;
  padding: 0 5px;
  border-radius: var(--r-xs);
  border: 1px solid color-mix(in srgb, var(--status-ok) 36%, transparent);
  background: var(--status-ok-soft);
  color: var(--status-ok-text);
  white-space: nowrap;
}
.mode-card-check {
  margin-left: auto;
  color: var(--accent);
  flex: none;
}
.mode-card.tone-info .mode-card-check {
  color: var(--status-info);
}
.mode-card.tone-ok .mode-card-check {
  color: var(--status-ok);
}
.mode-card-tag {
  font-size: 11px;
  font-weight: 500;
  color: var(--accent-2);
}
.mode-card.tone-info .mode-card-tag {
  color: var(--status-info-text);
}
.mode-card.tone-ok .mode-card-tag {
  color: var(--status-ok-text);
}
.mode-card-desc {
  font-size: 11px;
  line-height: 1.55;
  color: var(--muted);
}
@media (max-width: 960px) {
  .mode-cards {
    grid-template-columns: 1fr;
  }
}
</style>
