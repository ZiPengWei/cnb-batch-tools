import {
  computed,
  onMounted,
  onUnmounted,
  ref,
  watch,
  type Ref,
} from 'vue'

/**
 * 智能按需虚拟滚动：
 * - 仅在容器存在真实高度（> 0）且行数超过阈值（默认 80）时启用切片渲染，
 *   大仓库（上千仓库/分支）下 DOM 节点恒定几十个，滚动与过滤保持满帧；
 * - 在 jsdom 单元测试（容器高度为 0）或小列表下自动退回全量渲染，
 *   确保原有 DOM 查询与全量交互断言 100% 兼容。
 */
export function useVirtualRows<T>(opts: {
  rows: Ref<T[]>
  containerRef: Ref<HTMLElement | null>
  rowHeight: number
  threshold?: number
  overscan?: number
}) {
  const threshold = opts.threshold ?? 80
  const overscan = opts.overscan ?? 10

  const scrollTop = ref(0)
  const containerHeight = ref(0)
  let observer: ResizeObserver | null = null

  function measure() {
    const el = opts.containerRef.value
    if (!el) {
      containerHeight.value = 0
      return
    }
    containerHeight.value = el.clientHeight || 0
  }

  function onScroll(e: Event) {
    const el = e.target as HTMLElement | null
    if (!el) return
    scrollTop.value = el.scrollTop || 0
  }

  const isVirtualized = computed(
    () => containerHeight.value > 0 && opts.rows.value.length > threshold,
  )

  const range = computed(() => {
    const total = opts.rows.value.length
    if (!isVirtualized.value) {
      return { start: 0, end: total, topPad: 0, bottomPad: 0 }
    }
    const rawStart = Math.floor(scrollTop.value / opts.rowHeight) - overscan
    const start = Math.max(0, rawStart)
    const visibleCount =
      Math.ceil(containerHeight.value / opts.rowHeight) + overscan * 2
    const end = Math.min(total, start + visibleCount)
    const topPad = start * opts.rowHeight
    const bottomPad = Math.max(0, (total - end) * opts.rowHeight)
    return { start, end, topPad, bottomPad }
  })

  const visibleSlice = computed(() =>
    opts.rows.value.slice(range.value.start, range.value.end),
  )

  const spacerStyle = computed(() => {
    if (!isVirtualized.value) return undefined
    return {
      paddingTop: `${range.value.topPad}px`,
      paddingBottom: `${range.value.bottomPad}px`,
    }
  })

  function scrollToIndex(index: number) {
    const el = opts.containerRef.value
    if (!el || index < 0) return
    if (!isVirtualized.value) return
    const top = index * opts.rowHeight
    const bottom = top + opts.rowHeight
    const viewTop = el.scrollTop
    const viewBottom = viewTop + el.clientHeight
    if (top < viewTop) {
      el.scrollTop = top
      scrollTop.value = top
    } else if (bottom > viewBottom) {
      const next = Math.max(0, bottom - el.clientHeight)
      el.scrollTop = next
      scrollTop.value = next
    }
  }

  watch(
    () => opts.rows.value.length,
    () => {
      const el = opts.containerRef.value
      if (!el) return
      const maxScroll = Math.max(
        0,
        opts.rows.value.length * opts.rowHeight - el.clientHeight,
      )
      if (scrollTop.value > maxScroll) {
        scrollTop.value = maxScroll
      }
    },
  )

  onMounted(() => {
    measure()
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => measure())
      if (opts.containerRef.value) observer.observe(opts.containerRef.value)
    }
  })

  watch(
    () => opts.containerRef.value,
    (el, prev) => {
      if (observer && prev) observer.unobserve(prev)
      if (observer && el) observer.observe(el)
      measure()
    },
  )

  onUnmounted(() => {
    observer?.disconnect()
    observer = null
  })

  return {
    isVirtualized,
    visibleSlice,
    range,
    spacerStyle,
    onScroll,
    scrollToIndex,
  }
}
