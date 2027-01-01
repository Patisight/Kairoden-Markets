<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    grade?: string | null
  }>(),
  { grade: '' }
)

const normalized = computed(() => {
  const raw = String(props.grade || '').trim().toUpperCase()
  if (raw.startsWith('A')) return 'A'
  if (raw.startsWith('B')) return 'B'
  if (raw.startsWith('C')) return 'C'
  return ''
})

const label = computed(() => {
  if (normalized.value === 'A') return 'A级'
  if (normalized.value === 'B') return 'B级'
  if (normalized.value === 'C') return 'C级'
  return String(props.grade || '').trim() || '—'
})

const tierClass = computed(() => {
  if (normalized.value === 'A') return 'is-a'
  if (normalized.value === 'B') return 'is-b'
  return 'is-c'
})
</script>

<template>
  <span class="signal-grade" :class="tierClass">{{ label }}</span>
</template>

<style scoped>
.signal-grade {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 20px;
  min-width: 34px;
  padding: 0 7px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  flex: none;
}
.signal-grade.is-a {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent);
}
.signal-grade.is-b {
  background: var(--status-info-soft);
  border-color: color-mix(in srgb, var(--status-info) 34%, transparent);
  color: var(--status-info-text);
}
.signal-grade.is-c {
  background: var(--panel-3);
  border-color: var(--line);
  color: var(--muted);
}
</style>
