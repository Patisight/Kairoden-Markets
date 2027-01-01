<script setup lang="ts">
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-vue-next'
import { dismissToast, state } from '../store'
</script>

<template>
  <TransitionGroup name="toast-slide" tag="div" class="toast-host" role="status" aria-live="polite" aria-relevant="additions">
    <div v-for="t in state.toasts" :key="t.id" class="toast" :class="t.type">
      <CheckCircle2 v-if="t.type === 'success'" :size="15" style="color: var(--status-ok); flex: none; margin-top: 2px" />
      <XCircle v-else-if="t.type === 'error'" :size="15" style="color: var(--status-err); flex: none; margin-top: 2px" />
      <AlertTriangle v-else-if="t.type === 'warn'" :size="15" style="color: var(--status-warn); flex: none; margin-top: 2px" />
      <Info v-else :size="15" style="color: var(--status-info); flex: none; margin-top: 2px" />
      <span class="toast-msg grow">{{ t.message }}</span>
      <button type="button" class="toast-close" aria-label="关闭通知" @click="dismissToast(t.id)">
        <X :size="13" />
      </button>
    </div>
  </TransitionGroup>
</template>

<style scoped>
.toast-msg {
  line-height: 1.5;
  word-break: break-word;
}
.toast-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin-left: 2px;
  border: none;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--faint);
  cursor: pointer;
  flex: none;
  transition: background var(--dur-fast) var(--ease-out-expo), color var(--dur-fast) var(--ease-out-expo);
}
.toast-close:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--text);
}
</style>
