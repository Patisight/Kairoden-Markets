<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    rating?: string | null
    compact?: boolean
  }>(),
  { rating: '', compact: false }
)

const text = computed(() => String(props.rating || '').trim() || '未评级')

const tierClass = computed(() => {
  const v = String(props.rating || '').trim()
  if (v === '核心' || v.includes('核心')) return 'is-core'
  if (v === '持有' || v.includes('持有')) return 'is-hold'
  if (v === '观察' || v.includes('观察')) return 'is-watch'
  if (v === '警惕' || v.includes('警惕')) return 'is-caution'
  if (v === '回避' || v.includes('回避')) return 'is-avoid'
  return 'is-none'
})
</script>

<template>
  <span class="rating-badge" :class="[tierClass, { compact }]">{{ text }}</span>
</template>

<style scoped>
.rating-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 21px;
  padding: 0 8px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.03);
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  flex: none;
}
.rating-badge.compact {
  height: 18px;
  padding: 0 6px;
  font-size: 10.5px;
}
.rating-badge.is-core {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
  font-weight: 600;
}
.rating-badge.is-hold {
  background: var(--status-ok-soft);
  border-color: color-mix(in srgb, var(--status-ok) 35%, transparent);
  color: var(--status-ok-text);
}
.rating-badge.is-watch {
  background: var(--status-info-soft);
  border-color: color-mix(in srgb, var(--status-info) 35%, transparent);
  color: var(--status-info-text);
}
.rating-badge.is-caution {
  background: var(--status-warn-soft);
  border-color: color-mix(in srgb, var(--status-warn) 35%, transparent);
  color: var(--status-warn-text);
}
.rating-badge.is-avoid {
  background: var(--status-err-soft);
  border-color: color-mix(in srgb, var(--status-err) 35%, transparent);
  color: var(--status-err-text);
}
.rating-badge.is-none {
  color: var(--faint);
  border-color: var(--line);
  background: rgba(255, 255, 255, 0.02);
}
</style>
