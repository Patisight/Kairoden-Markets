<script setup lang="ts">
import { ref } from 'vue'
import { HelpCircle } from 'lucide-vue-next'

withDefaults(
  defineProps<{
    label: string
    tip?: string
    unit?: string
  }>(),
  { tip: '', unit: '' }
)

const open = ref(false)
const tooltipId = `ml-${Math.random().toString(36).slice(2, 9)}`
</script>

<template>
  <span class="metric-label">
    <span class="metric-label-text">{{ label }}</span>
    <span v-if="unit" class="metric-label-unit">({{ unit }})</span>
    <span
      v-if="tip"
      class="metric-tip-wrap"
      tabindex="0"
      :title="tip"
      :aria-describedby="open ? tooltipId : undefined"
      @mouseenter="open = true"
      @mouseleave="open = false"
      @focus="open = true"
      @blur="open = false"
    >
      <HelpCircle :size="12" class="metric-tip-icon" :stroke-width="1.65" aria-hidden="true" />
      <span v-if="open" :id="tooltipId" class="metric-tip-popover" role="tooltip">{{ tip }}</span>
    </span>
  </span>
</template>

<style scoped>
.metric-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  color: inherit;
  font-size: inherit;
  line-height: 1.3;
}
.metric-label-text {
  white-space: nowrap;
}
.metric-label-unit {
  color: var(--faint);
  font-size: 0.92em;
  font-weight: 400;
  white-space: nowrap;
}
.metric-tip-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--faint);
  cursor: help;
  outline: none;
  border-radius: var(--r-pill);
}
.metric-tip-wrap:hover,
.metric-tip-wrap:focus-visible {
  color: var(--accent-2);
}
.metric-tip-icon {
  display: block;
}
.metric-tip-popover {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 7px);
  transform: translateX(-50%);
  width: max-content;
  max-width: 240px;
  padding: 7px 10px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line-strong);
  background: var(--panel-3);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 400;
  line-height: 1.5;
  text-align: left;
  white-space: normal;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
  z-index: var(--z-dropdown);
  pointer-events: none;
}
</style>
