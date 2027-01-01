<script setup lang="ts">
withDefaults(
  defineProps<{
    dragging?: boolean
    collapsed?: boolean
    side?: 'left' | 'right'
    title?: string
  }>(),
  {
    dragging: false,
    collapsed: false,
    side: 'left',
    title: '拖动调整宽度 · 双击重置 · 方向键微调'
  }
)

const emit = defineEmits<{
  dragstart: [e: PointerEvent]
  reset: []
  keydown: [e: KeyboardEvent]
  toggle: []
}>()
</script>

<template>
  <div
    class="split-handle"
    :class="{ dragging, collapsed, [`side-${side}`]: true }"
    role="separator"
    aria-orientation="vertical"
    tabindex="0"
    :title="title"
    :aria-label="title"
    @pointerdown="emit('dragstart', $event)"
    @dblclick="emit('reset')"
    @keydown="emit('keydown', $event)"
  >
    <span class="split-handle-line" aria-hidden="true"></span>
    <span class="split-handle-grip" aria-hidden="true"></span>
  </div>
</template>

<style scoped>
.split-handle {
  width: 9px;
  flex: none;
  cursor: col-resize;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  z-index: 4;
  outline: none;
}

.split-handle-line {
  position: absolute;
  top: 4px;
  bottom: 4px;
  left: 50%;
  width: 1px;
  transform: translateX(-50%);
  background: var(--line-subtle);
  border-radius: 1px;
  transition: background var(--dur-fast) var(--ease-out-expo), opacity var(--dur-fast) var(--ease-out-expo);
}

.split-handle-grip {
  position: relative;
  width: 3px;
  height: 28px;
  border-radius: var(--r-pill);
  background: rgba(255, 255, 255, 0.14);
  opacity: 0.45;
  transition:
    background var(--dur-fast) var(--ease-out-expo),
    height var(--dur-fast) var(--ease-out-expo),
    opacity var(--dur-fast) var(--ease-out-expo),
    box-shadow var(--dur-fast) var(--ease-out-expo);
}

.split-handle:hover .split-handle-line,
.split-handle:focus-visible .split-handle-line,
.split-handle.dragging .split-handle-line {
  background: var(--accent);
}

.split-handle:hover .split-handle-grip,
.split-handle:focus-visible .split-handle-grip,
.split-handle.dragging .split-handle-grip {
  background: var(--accent);
  height: 36px;
  opacity: 1;
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.split-handle.dragging .split-handle-grip {
  height: 44px;
  box-shadow: 0 0 0 3px var(--accent-soft);
}
</style>
