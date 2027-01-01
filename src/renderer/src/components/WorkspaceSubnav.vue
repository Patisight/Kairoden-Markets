<script setup lang="ts">
import { t } from '../i18n'
import { ref } from 'vue'
import { useRouter } from 'vue-router'

export interface SubnavTab {
  key: string
  label: string
  to?: string | { path: string; query?: Record<string, string> }
  active?: boolean
  badge?: string | number
  badgeTone?: '' | 'accent' | 'warn'
}

const props = defineProps<{
  title?: string
  tabs: SubnavTab[]
  modelValue?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [key: string]
  select: [key: string]
}>()

const router = useRouter()
const tablistRef = ref<HTMLElement | null>(null)

function isActive(tab: SubnavTab): boolean {
  return tab.active ?? props.modelValue === tab.key
}

function pick(tab: SubnavTab): void {
  if (tab.to) {
    void router.push(tab.to)
  } else {
    emit('update:modelValue', tab.key)
  }
  emit('select', tab.key)
}

function onKeydown(e: KeyboardEvent, idx: number): void {
  const len = props.tabs.length
  if (!len) return
  let nextIdx = -1
  if (e.key === 'ArrowRight') nextIdx = (idx + 1) % len
  else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + len) % len
  else if (e.key === 'Home') nextIdx = 0
  else if (e.key === 'End') nextIdx = len - 1
  if (nextIdx < 0) return
  e.preventDefault()
  const buttons = tablistRef.value?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
  const targetTab = props.tabs[nextIdx]
  buttons?.[nextIdx]?.focus()
  if (targetTab) pick(targetTab)
}
</script>

<template>
  <div class="ws-nav">
    <div v-if="title" class="ws-nav-title">{{ title }}</div>
    <div ref="tablistRef" class="ws-nav-tabs" role="tablist" :aria-label="title || t('nav.ariaSubnav')">
      <button
        v-for="(tab, idx) in tabs"
        :key="tab.key"
        type="button"
        role="tab"
        class="ws-nav-tab"
        :class="{ on: isActive(tab) }"
        :aria-selected="isActive(tab)"
        :tabindex="isActive(tab) || (!tabs.some(isActive) && idx === 0) ? 0 : -1"
        @click="pick(tab)"
        @keydown="onKeydown($event, idx)"
      >
        <span>{{ tab.label }}</span>
        <span v-if="tab.badge !== undefined && tab.badge !== ''" class="ws-nav-badge" :class="tab.badgeTone || ''">
          {{ tab.badge }}
        </span>
      </button>
    </div>
    <div class="ws-nav-actions">
      <slot name="actions" />
    </div>
  </div>
</template>
