<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Search } from 'lucide-vue-next'
import { get } from '../api'

const props = withDefaults(defineProps<{ modelValue?: string; placeholder?: string; width?: string; compact?: boolean }>(), {
  modelValue: '',
  placeholder: '代码 / 名称',
  width: '220px',
  compact: false
})
const emit = defineEmits<{ 'update:modelValue': [v: string]; select: [item: { code: string; name: string }] }>()

const query = ref(props.modelValue)
const items = ref<{ code: string; name: string; market: string; industry?: string }[]>([])
const open = ref(false)
const active = ref(0)
const userTyping = ref(false)
const root = ref<HTMLDivElement | null>(null)
const menuRef = ref<HTMLDivElement | null>(null)
let debounceTimer: number | null = null
let blurTimer: number | null = null
let reqSeq = 0

function clearTimers(): void {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (blurTimer !== null) {
    window.clearTimeout(blurTimer)
    blurTimer = null
  }
}

watch(
  () => props.modelValue,
  (v) => {
    userTyping.value = false
    if (!v) query.value = ''
    else if (!query.value.includes(v)) query.value = v
  }
)

watch(query, () => {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer)
    debounceTimer = null
  }
  const q = query.value.trim()
  if (!userTyping.value) return
  if (!q) {
    reqSeq++
    items.value = []
    open.value = false
    return
  }
  const seq = ++reqSeq
  debounceTimer = window.setTimeout(async () => {
    debounceTimer = null
    try {
      const r = await get<any[]>(`/market/search?q=${encodeURIComponent(q)}`)
      if (seq !== reqSeq) return
      items.value = Array.isArray(r) ? r.slice(0, 12) : []
      open.value = items.value.length > 0
      active.value = 0
    } catch {
      if (seq !== reqSeq) return
      items.value = []
      open.value = false
    }
  }, 180)
})

function choose(item: { code: string; name: string }): void {
  if (blurTimer !== null) {
    window.clearTimeout(blurTimer)
    blurTimer = null
  }
  userTyping.value = false
  query.value = `${item.name} ${item.code}`
  emit('update:modelValue', item.code)
  emit('select', item)
  open.value = false
}

function onInput(): void {
  userTyping.value = true
  if (!props.modelValue) return
  if (!query.value.trim().includes(props.modelValue)) {
    emit('update:modelValue', '')
    emit('select', { code: '', name: '' })
  }
}

function onBlur(): void {
  if (blurTimer !== null) window.clearTimeout(blurTimer)
  blurTimer = window.setTimeout(() => {
    blurTimer = null
    open.value = false
    if (!query.value.trim()) return
    if (props.modelValue && query.value.includes(props.modelValue)) return
    const exact = items.value.find((i) => i.code === query.value.trim() || i.name === query.value.trim())
    if (exact) choose(exact)
    else if (props.modelValue) {
      emit('update:modelValue', '')
      emit('select', { code: '', name: '' })
    }
  }, 120)
}

async function scrollActiveIntoView(): Promise<void> {
  await nextTick()
  const el = menuRef.value?.querySelector<HTMLElement>('.stock-search-item.active')
  el?.scrollIntoView({ block: 'nearest' })
}

function onKey(e: KeyboardEvent): void {
  const native = e as KeyboardEvent & { isComposing?: boolean; keyCode?: number }
  if (native.isComposing || native.keyCode === 229) return
  if (!open.value || !items.value.length) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    active.value = Math.min(items.value.length - 1, active.value + 1)
    void scrollActiveIntoView()
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault()
    active.value = Math.max(0, active.value - 1)
    void scrollActiveIntoView()
  }
  if (e.key === 'Enter') {
    e.preventDefault()
    const item = items.value[active.value]
    if (item) choose(item)
  }
  if (e.key === 'Escape') {
    e.stopPropagation()
    open.value = false
  }
}

function onDocClick(e: MouseEvent): void {
  if (root.value && !root.value.contains(e.target as Node)) open.value = false
}

onMounted(() => document.addEventListener('click', onDocClick))
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick)
  clearTimers()
  reqSeq++
})
</script>

<template>
  <div ref="root" class="stock-search" :style="{ width }">
    <div class="stock-search-box" :class="{ compact }">
      <Search :size="13" />
      <input
        v-model="query"
        :placeholder="placeholder"
        autocomplete="off"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="open && items.length > 0"
        @input="onInput"
        @focus="query && items.length && (open = true)"
        @blur="onBlur"
        @keydown="onKey"
      />
    </div>
    <div v-if="open && items.length" ref="menuRef" class="stock-search-menu" role="listbox">
      <button
        v-for="(item, i) in items"
        :key="item.code"
        type="button"
        role="option"
        :aria-selected="i === active"
        class="stock-search-item"
        :class="{ active: i === active }"
        @mousedown.prevent="choose(item)"
        @mouseenter="active = i"
      >
        <span class="semibold">{{ item.name }}</span>
        <span class="code-chip">{{ item.code }}</span>
        <span class="tiny faint">{{ item.industry || item.market }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.stock-search {
  position: relative;
  min-width: 0;
}
.stock-search-box {
  height: 32px;
  display: flex;
  align-items: center;
  gap: 7px;
  border: 1px solid var(--line);
  background: var(--bg-soft);
  border-radius: var(--r-sm);
  padding: 0 10px;
  color: var(--faint);
}
.stock-search-box:focus-within {
  border-color: var(--accent-line);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.stock-search-box.compact {
  height: 29px;
}
.stock-search-box input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 12px;
}
.stock-search-box input::placeholder {
  color: var(--faint);
}
.stock-search-menu {
  position: absolute;
  top: 36px;
  left: 0;
  right: 0;
  z-index: var(--z-dropdown);
  background: var(--panel);
  border: 1px solid var(--line-strong);
  border-radius: var(--r-md);
  box-shadow: var(--shadow);
  padding: 4px;
  max-height: 300px;
  overflow-y: auto;
}
.stock-search-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border-radius: var(--r-sm);
  background: transparent;
  border: none;
  color: var(--text-2);
  cursor: pointer;
  text-align: left;
  font-size: 12px;
}
.stock-search-item:hover,
.stock-search-item.active {
  background: var(--panel-2);
  color: var(--text);
}
</style>
