<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { pushOverlay, removeOverlay, resolveConfirm, state } from '../store'
import { t } from '../i18n'

const overlayId = 'confirm-host'
const cancelBtn = ref<HTMLButtonElement | null>(null)
const confirmBtn = ref<HTMLButtonElement | null>(null)
let prevFocus: HTMLElement | null = null

function restoreFocus(): void {
  if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
    prevFocus.focus()
  }
  prevFocus = null
}

watch(
  () => state.confirm.open,
  async (open) => {
    if (open) {
      prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      pushOverlay(overlayId, () => resolveConfirm(false), 140)
      await nextTick()
      if (state.confirm.danger) cancelBtn.value?.focus()
      else confirmBtn.value?.focus()
    } else {
      removeOverlay(overlayId)
      restoreFocus()
    }
  }
)

onBeforeUnmount(() => {
  removeOverlay(overlayId)
  restoreFocus()
})
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-pop">
      <div v-if="state.confirm.open" class="overlay center" style="z-index: calc(var(--z-toast) - 10)" @click.self="resolveConfirm(false)">
        <div
          class="modal narrow"
          role="alertdialog"
          aria-modal="true"
          :aria-label="state.confirm.title || t('common.actionConfirm')"
        >
          <div class="modal-head">
            <div class="modal-title">{{ state.confirm.title }}</div>
          </div>
          <div class="modal-body">
            <div class="small" style="color: var(--text-2); line-height: 1.75; white-space: pre-wrap">{{ state.confirm.message }}</div>
          </div>
          <div class="modal-foot">
            <button ref="cancelBtn" type="button" class="btn" @click="resolveConfirm(false)">{{ state.confirm.cancelText }}</button>
            <button
              ref="confirmBtn"
              type="button"
              class="btn"
              :class="state.confirm.danger ? 'btn-danger' : 'btn-primary'"
              @click="resolveConfirm(true)"
            >
              {{ state.confirm.confirmText }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
