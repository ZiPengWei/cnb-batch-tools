import { computed, onUnmounted, ref, type Ref } from 'vue'

const COL_RATIOS_STORAGE_KEY = 'cnb-col-ratios'
const DEFAULT_RATIOS: [number, number, number] = [1.2, 1, 1.1]
const MIN_RATIO = 0.65

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n))
}

function readStoredRatios(): [number, number, number] {
  try {
    const raw = localStorage.getItem(COL_RATIOS_STORAGE_KEY)
    if (!raw) return [...DEFAULT_RATIOS]
    const parsed = JSON.parse(raw)
    if (
      Array.isArray(parsed) &&
      parsed.length === 3 &&
      parsed.every((v) => Number.isFinite(v) && v >= MIN_RATIO && v <= 4)
    ) {
      return [parsed[0], parsed[1], parsed[2]]
    }
  } catch {
    /* ignore */
  }
  return [...DEFAULT_RATIOS]
}

function saveRatios(ratios: [number, number, number]) {
  try {
    localStorage.setItem(COL_RATIOS_STORAGE_KEY, JSON.stringify(ratios))
  } catch {
    /* ignore */
  }
}

/**
 * 三栏工作台列宽拖拽调节（持久化至 localStorage，双击分割线恢复默认比例）。
 */
export function useColumnResize(gridRef: Ref<HTMLElement | null>) {
  const ratios = ref<[number, number, number]>(readStoredRatios())
  const draggingIndex = ref<0 | 1 | null>(null)

  const gridTemplateColumns = computed(() => {
    const [a, b, c] = ratios.value
    return `minmax(200px, ${a}fr) minmax(180px, ${b}fr) minmax(200px, ${c}fr)`
  })

  // 供两侧透明拖拽手柄精准对齐两道 1px 分割线位置（%）
  const splitterLeftPercent = computed(() => {
    const [a, b, c] = ratios.value
    const sum = a + b + c
    return [((a / sum) * 100).toFixed(3), (((a + b) / sum) * 100).toFixed(3)] as [
      string,
      string,
    ]
  })

  let cleanupMove: (() => void) | null = null

  function stopDrag() {
    if (cleanupMove) {
      cleanupMove()
      cleanupMove = null
    }
    draggingIndex.value = null
  }

  function startDrag(index: 0 | 1, e: MouseEvent) {
    const grid = gridRef.value
    if (!grid) return
    e.preventDefault()
    stopDrag()

    const totalWidth = grid.getBoundingClientRect().width || 1000
    const startX = e.clientX
    const startRatios: [number, number, number] = [...ratios.value]
    const totalRatio = startRatios[0] + startRatios[1] + startRatios[2]

    draggingIndex.value = index
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX
      const deltaRatio = (dx / totalWidth) * totalRatio
      const next: [number, number, number] = [...startRatios]
      const pairSum = startRatios[index] + startRatios[index + 1]
      const nextLeft = clamp(
        startRatios[index] + deltaRatio,
        MIN_RATIO,
        Math.max(MIN_RATIO, pairSum - MIN_RATIO),
      )
      next[index] = Number(nextLeft.toFixed(4))
      next[index + 1] = Number((pairSum - nextLeft).toFixed(4))
      ratios.value = next
    }

    const onUp = () => {
      saveRatios(ratios.value)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      stopDrag()
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    cleanupMove = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }

  function resetRatios() {
    ratios.value = [...DEFAULT_RATIOS]
    saveRatios(ratios.value)
  }

  onUnmounted(() => stopDrag())

  return {
    ratios,
    draggingIndex,
    gridTemplateColumns,
    splitterLeftPercent,
    startDrag,
    resetRatios,
  }
}
