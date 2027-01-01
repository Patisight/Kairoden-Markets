<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import { pushOverlay, removeOverlay } from '../store'

const props = withDefaults(
  defineProps<{
    open: boolean
    title?: string
    wide?: boolean
    narrow?: boolean
    closable?: boolean
  }>(),
  { title: '', wide: false, narrow: false, closable: true }
)
const emit = defineEmits<{ close: [] }>()

const overlayId = `modal-${Math.random().toString(36).slice(2, 10)}`
const modalRef = ref<HTMLDivElement | null>(null)
let prevFocus: HTMLElement | null = null

function requestClose(): void {
  if (props.closable) emit('close')
}

function restoreFocus(): void {
  if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
    prevFocus.focus()
  }
  prevFocus = null
}

watch(
  () => props.open,
  async (open) => {
    if (open) {
      prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      pushOverlay(overlayId, requestClose, 90)
      await nextTick()
      const focusable = modalRef.value?.querySelector<HTMLElement>(
        'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
      ;(focusable || modalRef.value)?.focus()
    } else {
      removeOverlay(overlayId)
      restoreFocus()
    }
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  removeOverlay(overlayId)
  restoreFocus()
})
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-pop">
      <div v-if="open" class="overlay" :class="{ center: narrow }" @click.self="requestClose">
        <div
          ref="modalRef"
          class="modal"
          :class="{ wide, narrow }"
          role="dialog"
          aria-modal="true"
          :aria-label="title || undefined"
          tabindex="-1"
        >
          <div class="modal-head">
            <div class="modal-title grow">{{ title }}</div>
            <button v-if="closable" type="button" class="icon-btn" aria-label="关闭" @click="requestClose">
              <X :size="16" />
            </button>
          </div>
          <div class="modal-body">
            <slot />
          </div>
          <div v-if="$slots.footer" class="modal-foot">
            <slot name="footer" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
