<script setup lang="ts">
import { List } from 'lucide-vue-next'

export interface TocHeading {
  id: string
  text: string
  level: number
}

withDefaults(
  defineProps<{
    items: TocHeading[]
    activeId?: string
    title?: string
    variant?: 'sidebar' | 'inline'
  }>(),
  {
    activeId: '',
    title: '目录',
    variant: 'sidebar'
  }
)

const emit = defineEmits<{ select: [id: string] }>()
</script>

<template>
  <nav v-if="items.length >= 2" class="report-toc" :class="`variant-${variant}`" :aria-label="title">
    <div class="report-toc-title">
      <List :size="12" />
      <span>{{ title }}</span>
      <span class="toc-count num">{{ items.length }}</span>
    </div>
    <div class="report-toc-list">
      <button
        v-for="heading in items"
        :key="heading.id"
        type="button"
        class="report-toc-item"
        :class="[`lvl-${heading.level}`, { active: activeId === heading.id }]"
        :title="heading.text"
        @click="emit('select', heading.id)"
      >
        {{ heading.text }}
      </button>
    </div>
  </nav>
</template>

<style scoped>
.report-toc {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.report-toc-title {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--faint);
  flex: none;
}
.toc-count {
  margin-left: auto;
  font-weight: 500;
  opacity: 0.8;
}
.report-toc-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow-y: auto;
  min-height: 0;
}
.report-toc-item {
  display: block;
  width: 100%;
  padding: 5px 9px;
  border: none;
  border-left: 2px solid transparent;
  border-radius: 0 var(--r-sm) var(--r-sm) 0;
  background: none;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: background 0.13s ease, color 0.13s ease, border-color 0.13s ease;
}
.report-toc-item:hover {
  color: var(--text);
  background: var(--panel-2);
}
.report-toc-item.active {
  color: var(--accent-2);
  border-left-color: var(--accent);
  background: var(--accent-soft);
  font-weight: 600;
}
.report-toc-item.lvl-2 {
  padding-left: 12px;
}
.report-toc-item.lvl-3 {
  padding-left: 22px;
  font-size: 11.5px;
}
.variant-inline {
  margin-bottom: 14px;
  padding: 10px 10px 8px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-soft);
}
.variant-inline .report-toc-list {
  max-height: 220px;
}
</style>
