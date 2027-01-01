<script setup lang="ts">
import { ChevronDown, ChevronRight, FileText, Folder, Lock } from 'lucide-vue-next'

defineOptions({ name: 'BrainTreeNode' })

const props = defineProps<{
  node: any
  selected: string
  expanded: Set<string>
  depth?: number
}>()
const emit = defineEmits<{ select: [id: string]; toggle: [path: string] }>()

function isOpen(path: string): boolean {
  return props.expanded.has(path)
}

function clickDir(): void {
  if (props.node?.path != null) emit('toggle', String(props.node.path))
}

function clickFile(): void {
  emit('select', String(props.node?.id || props.node?.path || ''))
}

function displayName(name: unknown): string {
  return String(name || '').replace(/\.md$/i, '')
}

function isRootFile(path: unknown): boolean {
  return String(path || '').startsWith('root/')
}
</script>

<template>
  <div v-if="node?.type === 'dir'" role="none">
    <button
      type="button"
      role="treeitem"
      :aria-expanded="isOpen(String(node.path || ''))"
      class="tree-row dir"
      :style="{ paddingLeft: (depth || 0) * 12 + 6 + 'px' }"
      @click="clickDir"
    >
      <component :is="isOpen(String(node.path || '')) ? ChevronDown : ChevronRight" :size="12" class="faint" />
      <Folder :size="13" class="muted" />
      <span class="tree-name">{{ node.name }}</span>
    </button>
    <div v-if="isOpen(String(node.path || ''))" role="group">
      <BrainTreeNode
        v-for="child in node.children || []"
        :key="child.path"
        :node="child"
        :selected="selected"
        :expanded="expanded"
        :depth="(depth || 0) + 1"
        @select="(p) => emit('select', p)"
        @toggle="(p) => emit('toggle', p)"
      />
    </div>
  </div>
  <button
    v-else-if="node"
    type="button"
    role="treeitem"
    :aria-selected="selected === node.path"
    class="tree-row file"
    :class="{ active: selected === node.path }"
    :style="{ paddingLeft: (depth || 0) * 12 + 20 + 'px' }"
    @click="clickFile"
  >
    <FileText :size="12" class="faint" />
    <span class="tree-name">{{ displayName(node.name) }}</span>
    <Lock v-if="isRootFile(node.path)" :size="10" class="faint tree-lock" title="核心基座（只读）" />
  </button>
</template>

<style scoped>
.tree-row {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  height: 26px;
  padding-right: 6px;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  cursor: pointer;
  color: var(--text-2);
  font-size: 11.5px;
  text-align: left;
  user-select: none;
  transition: background 0.12s ease, color 0.12s ease;
}
.tree-row:hover {
  background: rgba(255, 255, 255, 0.045);
  color: var(--text);
}
.tree-row.active {
  background: var(--accent-soft);
  color: var(--accent-2);
}
.tree-row.dir {
  color: var(--muted);
  font-weight: 500;
}
.tree-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tree-lock {
  margin-left: auto;
  flex: none;
}
</style>
