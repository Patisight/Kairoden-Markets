import { computed, onBeforeUnmount, ref, type ComputedRef, type Ref } from 'vue'

export interface SplitPaneOptions {
  storageKey: string
  defaultSize: number
  min: number
  max: number
  side: 'left' | 'right'
  unit?: 'px' | '%'
  defaultCollapsed?: boolean
  containerRef?: Ref<HTMLElement | null>
}

export interface SplitPaneState {
  size: Ref<number>
  collapsed: Ref<boolean>
  dragging: Ref<boolean>
  effectiveSize: ComputedRef<number>
  styleWidth: ComputedRef<string>
  startDrag: (e: PointerEvent) => void
  onKeydown: (e: KeyboardEvent) => void
  toggle: () => void
  collapse: () => void
  expand: () => void
  reset: () => void
}

interface PersistedSplitState {
  size?: unknown
  collapsed?: unknown
}

export function useSplitPane(options: SplitPaneOptions): SplitPaneState {
  const unit = options.unit ?? 'px'
  const key = `kairoden.split.${options.storageKey}`

  const clamp = (value: number): number => Math.min(options.max, Math.max(options.min, value))
  const round = (value: number): number => (unit === '%' ? Math.round(value * 10) / 10 : Math.round(value))

  function loadInitial(): { size: number; collapsed: boolean } {
    try {
      const raw = localStorage.getItem(key)
      if (raw) {
        const parsed = JSON.parse(raw) as PersistedSplitState
        const parsedSize = typeof parsed.size === 'number' && Number.isFinite(parsed.size) ? clamp(round(parsed.size)) : clamp(options.defaultSize)
        const parsedCollapsed = typeof parsed.collapsed === 'boolean' ? parsed.collapsed : Boolean(options.defaultCollapsed)
        return { size: parsedSize, collapsed: parsedCollapsed }
      }
    } catch {
      /* ignore corrupted or inaccessible storage */
    }
    return {
      size: clamp(options.defaultSize),
      collapsed: Boolean(options.defaultCollapsed)
    }
  }

  const initial = loadInitial()
  const size = ref<number>(initial.size)
  const collapsed = ref<boolean>(initial.collapsed)
  const dragging = ref<boolean>(false)

  const effectiveSize = computed<number>(() => (collapsed.value ? 0 : size.value))
  const styleWidth = computed<string>(() => (collapsed.value ? '0px' : `${size.value}${unit}`))

  function persist(): void {
    try {
      localStorage.setItem(key, JSON.stringify({ size: size.value, collapsed: collapsed.value }))
    } catch {
      /* ignore storage quota errors */
    }
  }

  let activeCleanup: (() => void) | null = null

  function cleanupDrag(): void {
    if (activeCleanup) {
      activeCleanup()
      activeCleanup = null
    }
  }

  function startDrag(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    cleanupDrag()

    const pointerId = e.pointerId
    const startX = e.clientX
    const startSize = size.value
    const startedCollapsed = collapsed.value
    const dir = options.side === 'left' ? 1 : -1

    dragging.value = true
    document.body.classList.add('is-resizing-col')

    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return
      const signedDeltaPx = (ev.clientX - startX) * dir
      let delta: number
      if (unit === '%') {
        const containerWidth = options.containerRef?.value?.getBoundingClientRect().width ?? 0
        if (containerWidth <= 0) return
        delta = (signedDeltaPx / containerWidth) * 100
      } else {
        delta = signedDeltaPx
      }

      if (startedCollapsed) {
        if (signedDeltaPx > 6) {
          collapsed.value = false
          size.value = clamp(round(delta))
        }
        return
      }

      size.value = clamp(round(startSize + delta))
    }

    const onEnd = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return
      cleanupDrag()
      persist()
    }

    const detach = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      document.body.classList.remove('is-resizing-col')
      dragging.value = false
    }

    activeCleanup = detach
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
  }

  function onKeydown(e: KeyboardEvent): void {
    const step = unit === '%' ? 3 : 24
    const dir = options.side === 'left' ? 1 : -1

    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      collapsed.value = false
      size.value = clamp(round(size.value - step * dir))
      persist()
      return
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      collapsed.value = false
      size.value = clamp(round(size.value + step * dir))
      persist()
      return
    }
    if (e.key === 'Home') {
      e.preventDefault()
      collapsed.value = false
      size.value = clamp(round(options.min))
      persist()
      return
    }
    if (e.key === 'End') {
      e.preventDefault()
      collapsed.value = false
      size.value = clamp(round(options.max))
      persist()
      return
    }
    if (e.key === 'Enter' || e.key === '0') {
      e.preventDefault()
      reset()
    }
  }

  function collapse(): void {
    if (collapsed.value) return
    collapsed.value = true
    persist()
  }

  function expand(): void {
    if (!collapsed.value) return
    collapsed.value = false
    persist()
  }

  function toggle(): void {
    collapsed.value = !collapsed.value
    persist()
  }

  function reset(): void {
    collapsed.value = false
    size.value = clamp(round(options.defaultSize))
    persist()
  }

  onBeforeUnmount(() => {
    cleanupDrag()
  })

  return {
    size,
    collapsed,
    dragging,
    effectiveSize,
    styleWidth,
    startDrag,
    onKeydown,
    toggle,
    collapse,
    expand,
    reset
  }
}
