import { nextTick, reactive, watch, type Ref } from 'vue'

export type KbdList = 'repo' | 'source' | 'target'

/**
 * 工作台全局快捷键与三栏键盘流导航 composable。
 */
export function useWorkbenchKeyboard(opts: {
  getRepoKeys: () => string[]
  getSourceKeys: () => string[]
  getTargetKeys: () => string[]
  getRepoFilter: () => string
  getSourceFilter: () => string
  getTargetFilter: () => string
  canFocusSource: () => boolean
  canLaunchMerge: () => boolean
  isAnyModalOpen: () => boolean
  isMergeRunning: () => boolean
  focusRepoFilter: () => void
  focusSourceFilter: () => void
  focusTargetFilter: () => void
  onSelectRepo: (key: string) => void
  onSelectSource: (key: string) => void
  onToggleTarget: (key: string) => void
  onTogglePinRepo: (key: string) => void
  onSelectAllTargets: () => void
  onLaunchMerge: () => void
  onToggleShortcutHelp: () => void
  onKbdScrollTo?: (list: KbdList, key: string, index: number) => void
  watchedDeps: {
    repoFilter: Ref<string>
    repoItems: Ref<unknown[]>
    sourceFilter: Ref<string>
    sourceItems: Ref<unknown[]>
    targetFilter: Ref<string>
    targetItems: Ref<unknown[]>
  }
}) {
  const kbd = reactive<Record<KbdList, string>>({
    repo: '',
    source: '',
    target: '',
  })

  function kbdKeys(list: KbdList): string[] {
    if (list === 'repo') return opts.getRepoKeys()
    if (list === 'source') return opts.getSourceKeys()
    return opts.getTargetKeys()
  }

  function moveKbd(list: KbdList, delta: number) {
    const keys = kbdKeys(list)
    if (!keys.length) return
    const idx = keys.indexOf(kbd[list])
    const next =
      idx < 0
        ? delta > 0
          ? 0
          : keys.length - 1
        : Math.min(keys.length - 1, Math.max(0, idx + delta))
    kbd[list] = keys[next]
    opts.onKbdScrollTo?.(list, keys[next], next)
  }

  function activateKbd(list: KbdList) {
    const key = kbd[list]
    if (!key) return
    if (list === 'repo') {
      opts.onSelectRepo(key)
      return
    }
    if (list === 'source') {
      opts.onSelectSource(key)
      return
    }
    opts.onToggleTarget(key)
  }

  function onListKeydown(list: KbdList, e: KeyboardEvent) {
    if (
      (e.ctrlKey || e.metaKey) &&
      e.key.toLowerCase() === 'a' &&
      list === 'target'
    ) {
      e.preventDefault()
      opts.onSelectAllTargets()
      return
    }
    if (
      list === 'repo' &&
      !(e.target instanceof HTMLInputElement) &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      e.key.toLowerCase() === 'p'
    ) {
      if (kbd.repo) {
        e.preventDefault()
        opts.onTogglePinRepo(kbd.repo)
      }
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      moveKbd(list, e.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const keys = kbdKeys(list)
      if (!keys.length) return
      if (!kbd[list] || !keys.includes(kbd[list])) {
        kbd[list] = keys[0]
      }
      activateKbd(list)
      return
    }
    if (e.key === ' ') {
      if (e.target instanceof HTMLInputElement) return
      e.preventDefault()
      if (list === 'target') activateKbd(list)
    }
  }

  function onKeyDownGlobal(e: KeyboardEvent) {
    if (!(e.ctrlKey || e.metaKey)) return
    const key = e.key.toLowerCase()
    if (key === '/') {
      e.preventDefault()
      opts.onToggleShortcutHelp()
      return
    }
    if (key === 'f') {
      e.preventDefault()
      const colEl = (document.activeElement as HTMLElement | null)?.closest?.(
        '[data-col]',
      )
      const col = colEl?.getAttribute('data-col')
      if (col === 'source' && opts.canFocusSource()) {
        opts.focusSourceFilter()
      } else if (col === 'target') {
        opts.focusTargetFilter()
      } else {
        opts.focusRepoFilter()
      }
      return
    }
    if (key === '1') {
      e.preventDefault()
      opts.focusRepoFilter()
      return
    }
    if (key === '2' && opts.canFocusSource()) {
      e.preventDefault()
      opts.focusSourceFilter()
      return
    }
    if (key === '3') {
      e.preventDefault()
      opts.focusTargetFilter()
      return
    }
    if (
      e.key === 'Enter' &&
      !opts.isAnyModalOpen() &&
      !opts.isMergeRunning() &&
      opts.canLaunchMerge()
    ) {
      e.preventDefault()
      opts.onLaunchMerge()
    }
  }

  function syncKbdOnFilter(list: KbdList, query: string) {
    const keys = kbdKeys(list)
    if (query.trim()) {
      kbd[list] = keys[0] || ''
    } else if (kbd[list] && !keys.includes(kbd[list])) {
      kbd[list] = ''
    }
  }

  watch([opts.watchedDeps.repoFilter, opts.watchedDeps.repoItems], ([q]) =>
    syncKbdOnFilter('repo', String(q || '')),
  )
  watch([opts.watchedDeps.sourceFilter, opts.watchedDeps.sourceItems], ([q]) =>
    syncKbdOnFilter('source', String(q || '')),
  )
  watch([opts.watchedDeps.targetFilter, opts.watchedDeps.targetItems], ([q]) =>
    syncKbdOnFilter('target', String(q || '')),
  )

  watch(kbd, async () => {
    await nextTick()
    const labels: Record<KbdList, string> = {
      repo: '项目列表',
      source: '源分支列表',
      target: '目标分支列表',
    }
    for (const list of ['repo', 'source', 'target'] as KbdList[]) {
      const key = kbd[list]
      if (!key) continue
      try {
        const el = document.querySelector(
          `[aria-label="${labels[list]}"] [data-item-key="${CSS.escape(key)}"]`,
        )
        el?.scrollIntoView({ block: 'nearest' })
      } catch {
        /* ignore */
      }
    }
  })

  return {
    kbd,
    onListKeydown,
    onKeyDownGlobal,
  }
}
