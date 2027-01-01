<script setup lang="ts">
import { computed } from 'vue'
import { CheckCircle2, Circle, LoaderCircle } from 'lucide-vue-next'

const props = defineProps<{ todos: any[] }>()

const doneCount = computed(() => props.todos.filter((t) => t.status === 'completed' || t.status === 'done').length)
const activeCount = computed(() => props.todos.filter((t) => t.status === 'in_progress').length)

function statusOf(t: any): 'done' | 'active' | 'pending' {
  if (t?.status === 'completed' || t?.status === 'done') return 'done'
  if (t?.status === 'in_progress') return 'active'
  return 'pending'
}
</script>

<template>
  <div v-if="todos.length" class="todo-strip">
    <div class="todo-head">
      <span class="todo-title">任务清单</span>
      <span v-if="activeCount" class="todo-active-tag">{{ activeCount }} 进行中</span>
      <span class="spacer"></span>
      <span class="todo-count num">{{ doneCount }}/{{ todos.length }}</span>
    </div>
    <div class="todo-items">
      <span
        v-for="t in todos"
        :key="t.id"
        class="todo-item"
        :class="statusOf(t)"
        :title="statusOf(t) === 'done' ? '已完成' : statusOf(t) === 'active' ? '进行中' : '待处理'"
      >
        <CheckCircle2 v-if="statusOf(t) === 'done'" :size="12" class="todo-icon" />
        <LoaderCircle v-else-if="statusOf(t) === 'active'" :size="12" class="todo-icon spin" />
        <Circle v-else :size="12" class="todo-icon" />
        <span class="todo-text">{{ t.content }}</span>
      </span>
    </div>
  </div>
</template>

<style scoped>
.todo-strip {
  border-top: 1px solid var(--line);
  padding: 8px 0 6px;
  background: var(--bg-soft);
}
.todo-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 14px 5px;
}
.todo-title {
  font-size: 11px;
  font-weight: 550;
  color: var(--muted);
}
.todo-active-tag {
  font-size: 11px;
  color: var(--status-info-text);
  background: var(--status-info-soft);
  border: 1px solid color-mix(in srgb, var(--status-info) 32%, transparent);
  border-radius: var(--r-pill);
  padding: 0 7px;
  line-height: 1.5;
}
.todo-count {
  font-size: 11px;
  color: var(--faint);
}
.todo-items {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding: 0 14px 4px;
}
.todo-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--muted);
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--panel);
  padding: 3px 8px;
  white-space: nowrap;
  flex: none;
}
.todo-icon {
  flex: none;
}
.todo-item.pending {
  color: var(--muted);
}
.todo-item.pending .todo-icon {
  color: var(--faint);
}
.todo-item.active {
  color: var(--status-info-text);
  border-color: color-mix(in srgb, var(--status-info) 42%, transparent);
  background: var(--status-info-soft);
}
.todo-item.active .todo-icon {
  color: var(--status-info);
}
.todo-item.done {
  color: var(--faint);
  border-color: var(--line-subtle);
  background: transparent;
}
.todo-item.done .todo-icon {
  color: var(--status-ok);
}
.todo-item.done .todo-text {
  text-decoration: line-through;
}
</style>
