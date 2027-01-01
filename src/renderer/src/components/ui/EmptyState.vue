<script setup lang="ts">
import type { Component } from 'vue'

withDefaults(
  defineProps<{
    icon?: Component
    title: string
    description?: string
    compact?: boolean
  }>(),
  { icon: undefined, description: '', compact: false }
)
</script>

<template>
  <div class="empty-state" :class="{ compact }">
    <div v-if="icon" class="empty-state-icon" aria-hidden="true">
      <component :is="icon" :size="compact ? 22 : 28" :stroke-width="1.4" />
    </div>
    <div class="empty-state-title">{{ title }}</div>
    <div v-if="description" class="empty-state-desc">{{ description }}</div>
    <div v-if="$slots.default" class="empty-state-actions">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 6px;
  padding: 40px 24px;
  color: var(--faint);
}
.empty-state.compact {
  padding: 24px 16px;
  gap: 4px;
}
.empty-state-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 46px;
  margin-bottom: 4px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.02);
  color: var(--muted);
}
.empty-state.compact .empty-state-icon {
  width: 36px;
  height: 36px;
  margin-bottom: 2px;
}
.empty-state-title {
  font-size: 13px;
  font-weight: 550;
  color: var(--text-2);
}
.empty-state.compact .empty-state-title {
  font-size: 12px;
}
.empty-state-desc {
  max-width: 360px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--faint);
}
.empty-state-actions {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: center;
}
</style>
