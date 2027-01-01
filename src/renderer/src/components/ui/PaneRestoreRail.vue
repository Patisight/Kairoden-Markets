<script setup lang="ts">
import { PanelLeftOpen, PanelRightOpen } from 'lucide-vue-next'

defineProps<{
  side: 'left' | 'right'
  label: string
  badge?: string | number
}>()

const emit = defineEmits<{
  restore: []
}>()
</script>

<template>
  <button
    type="button"
    class="pane-restore-rail"
    :class="`side-${side}`"
    :title="`展开${label}`"
    :aria-label="`展开${label}`"
    @click="emit('restore')"
  >
    <PanelLeftOpen v-if="side === 'left'" :size="14" class="pane-restore-icon" />
    <PanelRightOpen v-else :size="14" class="pane-restore-icon" />
    <span class="pane-restore-label">{{ label }}</span>
    <span v-if="badge !== undefined && badge !== ''" class="pane-restore-badge num">{{ badge }}</span>
  </button>
</template>

<style scoped>
.pane-restore-rail {
  width: 30px;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  padding: 12px 0;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--panel);
  color: var(--muted);
  cursor: pointer;
  user-select: none;
  min-height: 0;
  overflow: hidden;
  transition:
    background var(--dur-fast) var(--ease-out-expo),
    border-color var(--dur-fast) var(--ease-out-expo),
    color var(--dur-fast) var(--ease-out-expo),
    transform var(--dur-fast) var(--ease-out-expo);
}

.pane-restore-rail:hover,
.pane-restore-rail:focus-visible {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent-2);
}

.pane-restore-rail:active {
  transform: scale(0.97);
}

.pane-restore-icon {
  flex: none;
  opacity: 0.9;
}

.pane-restore-label {
  writing-mode: vertical-rl;
  font-size: 11px;
  letter-spacing: 0.16em;
  line-height: 1;
  white-space: nowrap;
}

.pane-restore-badge {
  font-size: 10px;
  line-height: 1;
  min-width: 18px;
  padding: 3px 4px;
  border-radius: var(--r-pill);
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-2);
  text-align: center;
  transition: background var(--dur-fast) var(--ease-out-expo), color var(--dur-fast) var(--ease-out-expo);
}

.pane-restore-rail:hover .pane-restore-badge,
.pane-restore-rail:focus-visible .pane-restore-badge {
  background: color-mix(in srgb, var(--accent) 24%, transparent);
  color: var(--accent-2);
}
</style>
