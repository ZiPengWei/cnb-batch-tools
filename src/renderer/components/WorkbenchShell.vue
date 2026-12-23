<template>
  <div
    class="app-root workbench-page"
    :class="{ 'is-mac': isMac }"
  >
    <AppHeader
      v-model:auth-tab="authTab"
      v-model:is-auth-expanded="isAuthExpanded"
      v-model:shortcut-help-open="isShortcutHelpOpen"
      :close-action="closeAction"
      :close-action-options="closeActionOptions"
      :current-version="currentVersion"
      :has-update="hasUpdate"
      :history="merge.history"
      :installing-update="installingUpdate"
      :is-mac="isMac"
      :is-windows="isWindows"
      :latest-version="latestVersion"
      :merge-running="merge.running"
      :project-count="projects.items.length"
      :projects-loading="projects.loading"
      :release-notes="releaseNotes"
      :selected-repo="projects.selectedRepo"
      :theme-mode="themeMode"
      :update-checking="updateChecking"
      :update-download-error="updateDownloadError"
      :update-download-percent="updateDownloadPercent"
      :update-download-phase="updateDownloadPhase"
      :update-error="updateError"
      :watch-enabled-count="watchStore.enabledCount"
      :watch-has-alert="watchStore.hasUnreadFailure"
      :watch-running="watchStore.runningCount > 0"
      @apply-history="onApplyHistory"
      @check-update="runCheckUpdate"
      @clear-history="merge.clearHistory()"
      @cycle-theme="emit('cycle-theme')"
      @download-update="startUpdateDownload"
      @install-update="installNowUpdate"
      @open-release="openReleasePage"
      @open-watch="openWatchModal"
      @update:close-action="onChangeCloseAction"
    />

    <div class="workbench-body">
      <main
        ref="gridRef"
        class="workbench-grid triple-row"
        :style="{ gridTemplateColumns }"
      >
        <RepoColumn
          ref="repoColRef"
          v-model:filter="projects.filter"
          :can-use-content="canUseContent"
          :error="projects.error"
          :items="projects.sortedItems"
          :kbd-active-key="kbd.repo"
          :loading="projects.loading"
          :pin-error="projects.pinError"
          :pinned-repos="projects.pinnedRepos"
          :selected-project-name="projects.selectedProjectName"
          :selected-repo="projects.selectedRepo"
          :shortcut="`${modSymbol}1`"
          :sort-mode="projects.sortMode"
          :step-state="repoStepState"
          :total-count="projects.items.length"
          @keydown="onListKeydown('repo', $event)"
          @open-web="openRepoInBrowser"
          @refresh="projects.loadProjects()"
          @select="onClickProject"
          @toggle-pin="projects.togglePin($event)"
          @toggle-sort="projects.toggleSortMode()"
        />

        <SourceBranchColumn
          ref="sourceColRef"
          v-model:filter="sourceFilter"
          :branches="displaySourceBranches"
          :error="projects.sourceBranchesError"
          :has-pending-sort="hasPendingSort"
          :kbd-active-key="kbd.source"
          :loading="projects.sourceBranchesLoading"
          :selected-branch="projects.selectedSourceBranch"
          :selected-repo="projects.selectedRepo"
          :shortcut="`${modSymbol}2`"
          :sorting="projects.branchesSorting"
          :step-state="sourceStepState"
          :total-count="projects.sourceBranches.length"
          @apply-pending-sort="projects.applyPendingSortedBranches()"
          @interact="projects.setUserInteractingWithBranches($event)"
          @keydown="onListKeydown('source', $event)"
          @refresh="projects.loadAllBranches()"
          @select="onClickSourceBranch"
        />

        <TargetBranchColumn
          ref="targetColRef"
          v-model:filter="merge.targetFilter"
          :core-branches="merge.coreBranches"
          :error="projects.targetBranchesError"
          :kbd-active-key="kbd.target"
          :loading="projects.targetBranchesLoading"
          :rows="displayTargetRows"
          :selected-repo="projects.selectedRepo"
          :selected-source-branch="projects.selectedSourceBranch"
          :selected-targets="merge.selectedTargets"
          :shortcut="`${modSymbol}3`"
          :step-state="targetStepState"
          @clear="merge.clearTargets()"
          @click-row="onClickTargetRow"
          @keydown="onListKeydown('target', $event)"
          @refresh="projects.loadAllBranches()"
          @reset-core-branches="merge.resetCoreBranches()"
          @select-core="selectCoreTargets"
          @select-visible="selectVisibleTargets"
          @update:core-branches="merge.setCoreBranches($event)"
        />

        <!-- 三栏列宽拖拽热区（双击恢复默认比例） -->
        <div
          aria-label="调整仓库列与源分支列宽度"
          class="col-splitter"
          :class="{ 'is-dragging': draggingIndex === 0 }"
          role="separator"
          :style="{ left: `${splitterLeftPercent[0]}%` }"
          title="拖拽调整列宽，双击恢复默认比例"
          @dblclick="resetRatios"
          @mousedown="startDrag(0, $event)"
        />
        <div
          aria-label="调整源分支列与目标分支列宽度"
          class="col-splitter"
          :class="{ 'is-dragging': draggingIndex === 1 }"
          role="separator"
          :style="{ left: `${splitterLeftPercent[1]}%` }"
          title="拖拽调整列宽，双击恢复默认比例"
          @dblclick="resetRatios"
          @mousedown="startDrag(1, $event)"
        />

        <!-- 未登录时的首屏毛玻璃引导层（底层三栏仍保留以维持结构与无障碍语义） -->
        <div
          v-if="!auth.connected"
          class="unauth-guide-overlay"
        >
          <div class="unauth-guide-card">
            <div class="unauth-guide-title">
              连接 CNB 后开始批量合并
            </div>
            <div class="unauth-guide-steps">
              <div class="guide-step">
                <span class="guide-step-num wb-mono">1</span>
                <span>选择仓库（支持置顶双向同步）</span>
              </div>
              <div class="guide-step">
                <span class="guide-step-num wb-mono">2</span>
                <span>选择源分支（按最新提交时间智能排序）</span>
              </div>
              <div class="guide-step">
                <span class="guide-step-num wb-mono">3</span>
                <span>多选目标分支并一键独立合并</span>
              </div>
            </div>
            <n-button
              :loading="auth.loggingIn"
              type="primary"
              @click="onQuickStartLogin"
            >
              立即登录 CNB
            </n-button>
          </div>
        </div>
      </main>

      <MergeDock
        :is-mac="isMac"
        :merge-style="merge.mergeStyle"
        :running="merge.running"
        :selected-project-name="projects.selectedProjectName"
        :selected-repo="projects.selectedRepo"
        :selected-source-branch="projects.selectedSourceBranch"
        :selected-targets="merge.selectedTargets"
        @clear-targets="merge.clearTargets()"
        @merge="onClickBatch"
        @remove-target="merge.toggleTarget($event)"
        @update:merge-style="merge.setMergeStyle($event)"
      />
    </div>

    <BatchMergeFlowDialog
      ref="batchMergeFlowDialogRef"
      @confirm-close="isConfirmOpen = false"
      @confirm-open="isConfirmOpen = true"
      @finish-close="isFinishOpen = false"
      @finish-open="isFinishOpen = true"
    />

    <GitWatchModal
      v-model:show="isWatchModalOpen"
      @open-result="onOpenAutoMergeResult"
    />

    <n-modal
      :mask-closable="false"
      preset="dialog"
      :show="!!auth.expiredMessage"
    >
      <template #header>
        {{ auth.expiredMode === 'token' ? '认证已失效' : '登录已过期' }}
      </template>
      <n-space vertical>
        <n-text>{{ auth.expiredMessage }}</n-text>
        <n-text depth="3">
          {{
            auth.expiredMode === 'token'
              ? '当前访问令牌已失效，是否展开认证面板重新配置令牌？'
              : '是否立即重新登录？确认后将自动打开 CNB 登录窗口。'
          }}
        </n-text>
      </n-space>
      <template #action>
        <n-space justify="end">
          <n-button
            :disabled="auth.loggingIn"
            @click="auth.dismissRelogin()"
          >
            暂不
          </n-button>
          <n-button
            :loading="auth.loggingIn"
            type="primary"
            @click="auth.confirmRelogin()"
          >
            {{ auth.expiredMode === 'token' ? '重新配置令牌' : '重新登录' }}
          </n-button>
        </n-space>
      </template>
    </n-modal>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useAuthStore } from '../store/auth'
import { useProjectsStore } from '../store/projects'
import { useMergeStore, type MergeHistoryEntry } from '../store/merge'
import { useWatchStore } from '../store/watch'
import type { AutoMergeEventPayload } from '../../shared/cnb/types'
import type { ThemeMode } from '../ui/theme'
import { scoreBranchMatch } from '../utils/branchMatch'
import { useAppUpdater } from '../composables/useAppUpdater'
import { useColumnResize } from '../composables/useColumnResize'
import { useWorkbenchKeyboard } from '../composables/useWorkbenchKeyboard'
import {
  consumePendingEvents,
  getCloseAction,
  getPlatform,
  onAuthExpired,
  onAutoMergeEvent,
  onBranchesSorted,
  onBranchesSorting,
  onWatchOpenResult,
  onWatchRulesUpdated,
  openExternal,
  setCloseAction,
  type CloseAction,
} from '../ipc/bridge'
import { NButton, NModal, NSpace, NText, useMessage } from '../ui/naive'
import AppHeader from './AppHeader.vue'
import GitWatchModal from './GitWatchModal.vue'
import RepoColumn, { type RepoColumnExposed } from './RepoColumn.vue'
import SourceBranchColumn, {
  type SourceBranchColumnExposed,
} from './SourceBranchColumn.vue'
import TargetBranchColumn, {
  type TargetBranchColumnExposed,
  type TargetRow,
} from './TargetBranchColumn.vue'
import MergeDock from './MergeDock.vue'
import BatchMergeFlowDialog, {
  type BatchMergeFlowDialogExposed,
} from './BatchMergeFlowDialog.vue'

defineProps<{
  themeMode: ThemeMode
}>()

const emit = defineEmits<{
  (e: 'cycle-theme'): void
}>()

const auth = useAuthStore()
const projects = useProjectsStore()
const merge = useMergeStore()
const watchStore = useWatchStore()
const message = useMessage()

const canUseContent = computed(() => auth.connected)
const sourceFilter = ref('')

const gridRef = ref<HTMLElement | null>(null)
const repoColRef = ref<RepoColumnExposed | null>(null)
const sourceColRef = ref<SourceBranchColumnExposed | null>(null)
const targetColRef = ref<TargetBranchColumnExposed | null>(null)
const isConfirmOpen = ref(false)
const isFinishOpen = ref(false)
const isWatchModalOpen = ref(false)
const isShortcutHelpOpen = ref(false)
const batchMergeFlowDialogRef = ref<BatchMergeFlowDialogExposed | null>(null)
const isAuthExpanded = ref(true)
const authTab = ref<'login' | 'token'>('login')

const {
  draggingIndex,
  gridTemplateColumns,
  splitterLeftPercent,
  startDrag,
  resetRatios,
} = useColumnResize(gridRef)

const {
  currentVersion,
  latestVersion,
  hasUpdate,
  updateChecking,
  updateError,
  releaseNotes,
  updateDownloadPhase,
  updateDownloadPercent,
  updateDownloadError,
  installingUpdate,
  runCheckUpdate,
  openReleasePage,
  startUpdateDownload,
  installNowUpdate,
} = useAppUpdater()

const platform = getPlatform()
const isWindows = platform === 'win32'
const isMac = platform === 'darwin'
const modSymbol = computed(() => (isWindows ? 'Ctrl+' : '⌘'))

const hasPendingSort = computed(() =>
  Boolean(
    projects.pendingSortedBranches &&
      projects.pendingSortedBranches.repo === projects.selectedRepo &&
      projects.pendingSortedBranches.branches.length > 0,
  ),
)

const repoStepState = computed<'pending' | 'active' | 'done'>(() =>
  projects.selectedRepo ? 'done' : 'active',
)
const sourceStepState = computed<'pending' | 'active' | 'done'>(() => {
  if (projects.selectedSourceBranch) return 'done'
  return projects.selectedRepo ? 'active' : 'pending'
})
const targetStepState = computed<'pending' | 'active' | 'done'>(() => {
  if (merge.selectedTargets.length > 0) return 'done'
  return projects.selectedSourceBranch ? 'active' : 'pending'
})

const closeAction = ref<CloseAction>('ask')
const closeActionOptions: Array<{ label: string; value: CloseAction }> = [
  { label: '每次询问', value: 'ask' },
  { label: '最小化到系统托盘', value: 'tray' },
  { label: '直接退出', value: 'exit' },
]

async function onChangeCloseAction(v: CloseAction) {
  closeAction.value = v
  try {
    await setCloseAction(v)
  } catch {
    /* ignore */
  }
}

function openWatchModal() {
  watchStore.clearUnreadFailure()
  isWatchModalOpen.value = true
}

function onOpenAutoMergeResult(ev: AutoMergeEventPayload) {
  if (!ev?.summary) return
  watchStore.clearUnreadFailure()
  isWatchModalOpen.value = false
  batchMergeFlowDialogRef.value?.openExternalResult({
    repo: ev.repo,
    summary: ev.summary,
    logLines: ev.logLines,
  })
}

function onQuickStartLogin() {
  isAuthExpanded.value = true
  if (authTab.value === 'login') {
    void auth.loginViaWeb()
  }
}

watch(
  () => projects.selectedRepo,
  () => {
    sourceFilter.value = ''
    merge.targetFilter = ''
    lastTargetKey.value = ''
  },
)

watch(
  [
    () => projects.selectedRepo,
    () => projects.selectedSourceBranch,
    () => merge.selectedTargets.length,
  ],
  ([repo, source, targetCount]) => {
    document.title = repo
      ? `${repo} · ${source || '未选源'} → ${targetCount} 个目标`
      : 'CNB 批量合并工具'
  },
  { immediate: true },
)

const displaySourceBranches = computed(() => {
  const list = projects.sourceBranches || []
  const q = sourceFilter.value.trim()
  if (!q) return list
  const scored: Array<{ name: string; score: number; idx: number }> = []
  for (let idx = 0; idx < list.length; idx++) {
    const name = list[idx]
    const score = scoreBranchMatch(q, name)
    if (score > 0) scored.push({ name, score, idx })
  }
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx)
  return scored.map((entry) => entry.name)
})

const coreTargetOrder = computed(() =>
  (merge.coreBranches || [])
    .map((b) => b.trim().toLowerCase())
    .filter(Boolean),
)
const coreTargetSet = computed(() => new Set<string>(coreTargetOrder.value))

const displayTargetRows = computed<TargetRow[]>(() => {
  const list = merge.targets || []
  const q = (merge.targetFilter || '').trim()

  const lowerToName = new Map<string, string>()
  const scoreMap = new Map<string, number>()
  const orderMap = new Map<string, number>()

  for (let idx = 0; idx < list.length; idx++) {
    const b = list[idx]
    const k = b.toLowerCase()
    if (lowerToName.has(k)) continue
    const score = q ? scoreBranchMatch(q, b) : 1
    if (score <= 0) continue
    lowerToName.set(k, b)
    scoreMap.set(b, score)
    orderMap.set(b, idx)
  }

  const core: string[] = []
  for (const n of coreTargetOrder.value) {
    const v = lowerToName.get(n)
    if (v) core.push(v)
  }
  if (q && core.length > 1) {
    core.sort((a, b) => (scoreMap.get(b) || 0) - (scoreMap.get(a) || 0))
  }

  const others: string[] = []
  const coreSet = coreTargetSet.value
  for (const [k, v] of lowerToName) {
    if (coreSet.has(k)) continue
    others.push(v)
  }
  if (q) {
    others.sort(
      (a, b) =>
        (scoreMap.get(b) || 0) - (scoreMap.get(a) || 0) ||
        (orderMap.get(a) || 0) - (orderMap.get(b) || 0),
    )
  }

  const rows: TargetRow[] = []
  rows.push(...core.map((name) => ({ type: 'branch' as const, name, isCore: true })))
  if (core.length && others.length) rows.push({ type: 'separator' })
  rows.push(...others.map((name) => ({ type: 'branch' as const, name, isCore: false })))
  return rows
})

const targetRowNames = computed(() =>
  displayTargetRows.value
    .filter(
      (row): row is { type: 'branch'; name: string; isCore: boolean } =>
        row.type === 'branch',
    )
    .filter((row) => row.name !== projects.selectedSourceBranch)
    .map((row) => row.name),
)

const lastTargetKey = ref('')

function scrollEventTargetIntoView(e: MouseEvent) {
  const el = e.currentTarget as HTMLElement | null
  if (!el) return
  const fn = (el as any).scrollIntoView as undefined | ((options?: any) => void)
  if (typeof fn !== 'function') return
  fn.call(el, { block: 'nearest' })
}

function chooseSourceWithNotice(name: string) {
  const removed = projects.chooseSourceBranch(name)
  if (removed) {
    message.info(`已自动排除与源分支同名的目标分支「${name}」`)
  }
}

function onClickProject(p: { id: string; display: string }, e: MouseEvent) {
  projects.selectProject({ id: p.id, display: p.display })
  scrollEventTargetIntoView(e)
}

function openRepoInBrowser(p: { id: string }) {
  void openExternal(`https://cnb.cool/${p.id}`)
}

function onClickSourceBranch(name: string, e: MouseEvent) {
  chooseSourceWithNotice(name)
  scrollEventTargetIntoView(e)
}

function onClickTargetRow(name: string, e: MouseEvent) {
  if (e.shiftKey && lastTargetKey.value) {
    const keys = targetRowNames.value
    const a = keys.indexOf(lastTargetKey.value)
    const b = keys.indexOf(name)
    if (a >= 0 && b >= 0) {
      const [s, t] = a <= b ? [a, b] : [b, a]
      merge.addSelectedTargets(keys.slice(s, t + 1))
      lastTargetKey.value = name
      scrollEventTargetIntoView(e)
      return
    }
  }
  merge.toggleTarget(name)
  lastTargetKey.value = name
  scrollEventTargetIntoView(e)
}

function selectVisibleTargets() {
  const visible = targetRowNames.value
  if (!visible.length) return
  const allSelected = visible.every((n) => merge.selectedTargets.includes(n))
  if (allSelected) {
    merge.removeSelectedTargets(visible)
  } else {
    merge.addSelectedTargets(visible)
  }
}

function selectCoreTargets() {
  const cores = displayTargetRows.value
    .filter(
      (row): row is { type: 'branch'; name: string; isCore: boolean } =>
        row.type === 'branch' &&
        row.isCore &&
        row.name !== projects.selectedSourceBranch,
    )
    .map((row) => row.name)
  if (!cores.length) return
  const allSelected = cores.every((n) => merge.selectedTargets.includes(n))
  if (allSelected) {
    merge.removeSelectedTargets(cores)
  } else {
    merge.addSelectedTargets(cores)
  }
}

async function onApplyHistory(entry: MergeHistoryEntry) {
  if (!entry?.repo) return
  if (
    projects.items.length > 0 &&
    !projects.items.some((i) => i.id === entry.repo)
  ) {
    message.warning(`仓库 ${entry.repo} 不在当前可访问列表中`)
    return
  }
  if (projects.selectedRepo !== entry.repo) {
    const matched = projects.items.find((i) => i.id === entry.repo)
    await projects.selectProject({
      id: entry.repo,
      display: matched?.display || entry.repo,
    })
  }
  const primarySource = entry.source.split('、')[0]?.trim() || ''
  const sourceExists = Boolean(
    primarySource && projects.sourceBranches.includes(primarySource),
  )
  if (sourceExists) {
    projects.chooseSourceBranch(primarySource)
  }
  const available = new Set(merge.targets)
  const activeSource = projects.selectedSourceBranch
  const validTargets = entry.targets.filter(
    (t) => available.has(t) && t !== activeSource,
  )
  if (validTargets.length) {
    merge.setSelectedTargets(validTargets)
  }
  if (primarySource && !sourceExists) {
    message.warning(`原源分支「${primarySource}」已不存在，请重新选择源分支`)
  } else if (entry.targets.length > 0 && validTargets.length === 0) {
    message.warning('历史目标分支均已不存在，请重新勾选目标分支')
  } else {
    message.success(`已回填 ${entry.repo} 的合并配置`)
  }
}

const repoFilterRef = computed(() => projects.filter)
const repoSortedItemsRef = computed(() => projects.sortedItems)
const targetFilterRef = computed(() => merge.targetFilter)

const { kbd, onListKeydown, onKeyDownGlobal } = useWorkbenchKeyboard({
  getRepoKeys: () => projects.sortedItems.map((p) => String(p.id)),
  getSourceKeys: () => displaySourceBranches.value,
  getTargetKeys: () => targetRowNames.value,
  getRepoFilter: () => projects.filter,
  getSourceFilter: () => sourceFilter.value,
  getTargetFilter: () => merge.targetFilter,
  canFocusSource: () => Boolean(projects.selectedRepo),
  canLaunchMerge: () =>
    Boolean(
      projects.selectedRepo &&
        projects.selectedSourceBranch &&
        merge.selectedTargets.length > 0,
    ),
  isAnyModalOpen: () =>
    isConfirmOpen.value || isFinishOpen.value || isWatchModalOpen.value,
  isMergeRunning: () => merge.running,
  focusRepoFilter: () => repoColRef.value?.focusFilter(),
  focusSourceFilter: () => sourceColRef.value?.focusFilter(),
  focusTargetFilter: () => targetColRef.value?.focusFilter(),
  onSelectRepo: (key) => {
    const p = projects.sortedItems.find((i) => String(i.id) === key)
    if (p) projects.selectProject({ id: p.id, display: p.display })
  },
  onSelectSource: (key) => chooseSourceWithNotice(key),
  onToggleTarget: (key) => merge.toggleTarget(key),
  onTogglePinRepo: (key) => projects.togglePin(key),
  onSelectAllTargets: selectVisibleTargets,
  onLaunchMerge: onClickBatch,
  onToggleShortcutHelp: () => {
    isShortcutHelpOpen.value = !isShortcutHelpOpen.value
  },
  onKbdScrollTo: (list, key) => {
    if (list === 'repo') repoColRef.value?.scrollToKey(key)
    else if (list === 'source') sourceColRef.value?.scrollToKey(key)
    else targetColRef.value?.scrollToKey(key)
  },
  watchedDeps: {
    repoFilter: repoFilterRef,
    repoItems: repoSortedItemsRef,
    sourceFilter,
    sourceItems: displaySourceBranches,
    targetFilter: targetFilterRef,
    targetItems: targetRowNames,
  },
})

// 自动恢复历史工作现场后将选中仓库与源分支滚动入视口，避免列表停在顶部找不到高亮项
watch(
  () => projects.restoredScrollSeq,
  async () => {
    await nextTick()
    if (projects.selectedRepo) {
      repoColRef.value?.scrollToKey(projects.selectedRepo)
    }
    if (projects.selectedSourceBranch) {
      sourceColRef.value?.scrollToKey(projects.selectedSourceBranch)
    }
    try {
      const repoEl = document.querySelector(
        '[aria-label="项目列表"] [data-selected="true"]',
      )
      repoEl?.scrollIntoView({ block: 'center' })
      const srcEl = document.querySelector(
        '[aria-label="源分支列表"] [data-selected="true"]',
      )
      srcEl?.scrollIntoView({ block: 'center' })
    } catch {
      /* ignore */
    }
  },
)

watch(
  () => auth.connected,
  (val) => {
    isAuthExpanded.value = !val
    if (val && auth.mode === 'token') authTab.value = 'token'
  },
  { immediate: true },
)

watch(
  () => auth.error,
  (val) => {
    if (val) isAuthExpanded.value = true
  },
)

watch(
  () => auth.reconfigTokenRequested,
  (n) => {
    if (n > 0) {
      isAuthExpanded.value = true
      authTab.value = 'token'
    }
  },
)

let pinErrorTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => projects.pinError,
  (val) => {
    if (pinErrorTimer) clearTimeout(pinErrorTimer)
    pinErrorTimer = null
    if (val) {
      pinErrorTimer = setTimeout(() => {
        projects.clearPinError()
        pinErrorTimer = null
      }, 6000)
    }
  },
)

function onClickBatch() {
  if (!projects.selectedRepo) return
  if (!projects.selectedSourceBranch) return
  if (!merge.selectedTargets.length) return
  batchMergeFlowDialogRef.value?.openConfirm()
}

// store 每次整数组替换，无需 deep: true 深度遍历大数组
watch(
  () => projects.targetBranches,
  (b) => {
    merge.setTargets(b)
  },
)

let offAuthExpired: (() => void) | null = null
let offBranchesSorted: (() => void) | null = null
let offBranchesSorting: (() => void) | null = null
let offWatchRules: (() => void) | null = null
let offAutoMerge: (() => void) | null = null
let offWatchOpenResult: (() => void) | null = null

onMounted(async () => {
  void auth.loadLocal()

  if (isWindows) {
    try {
      closeAction.value = await getCloseAction()
    } catch {
      /* ignore */
    }
  }

  offAuthExpired = onAuthExpired((info) => {
    auth.promptRelogin(info?.message, info?.mode)
  })

  offBranchesSorted = onBranchesSorted((payload) => {
    projects.applySortedBranches(payload?.repo || '', payload?.branches || [])
  })

  offBranchesSorting = onBranchesSorting((payload) => {
    projects.setBranchesSorting(payload?.repo || '', Boolean(payload?.sorting))
  })

  offWatchRules = onWatchRulesUpdated((rules) => {
    watchStore.applyRules(rules)
  })

  offAutoMerge = onAutoMergeEvent((ev) => {
    watchStore.handleAutoMergeEvent(ev)
    if (ev?.phase === 'finished' && ev.summary) {
      if (!ev.summary.ok) {
        const reason = ev.summary.conflicts.length
          ? `${ev.summary.conflicts.map((c) => c.target).join('、')} 发生冲突`
          : ev.error || '部分目标分支合并失败'
        message.error(`自动合并异常（${ev.ruleName} · ${ev.sourceBranch}）：${reason}`)
      } else if (ev.summary.merged.length > 0) {
        message.success(
          `自动合并完成（${ev.ruleName}）：${ev.sourceBranch} → ${ev.summary.merged
            .map((m) => m.target)
            .join('、')}`,
        )
      }
    }
  })

  offWatchOpenResult = onWatchOpenResult((ev) => {
    onOpenAutoMergeResult(ev)
  })

  void watchStore.loadRules()

  // 补领关窗驻留期间主进程缓冲的自动合并结果与过期提醒
  if (typeof consumePendingEvents === 'function') {
    void consumePendingEvents().then((pending) => {
      if (pending?.autoMergeEvents?.length) {
        watchStore.replayPendingEvents(pending.autoMergeEvents)
      }
      if (pending?.authExpired) {
        auth.promptRelogin(pending.authExpired.message, pending.authExpired.mode)
      }
    })
  }

  window.addEventListener('keydown', onKeyDownGlobal)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDownGlobal)
  offAuthExpired?.()
  offAuthExpired = null
  offBranchesSorted?.()
  offBranchesSorted = null
  offBranchesSorting?.()
  offBranchesSorting = null
  offWatchRules?.()
  offWatchRules = null
  offAutoMerge?.()
  offAutoMerge = null
  offWatchOpenResult?.()
  offWatchOpenResult = null
  if (pinErrorTimer) {
    clearTimeout(pinErrorTimer)
    pinErrorTimer = null
  }
})
</script>

<style scoped>
.workbench-page {
  width: min(1600px, 100vw);
  height: 100vh;
  margin: 0 auto;
  padding: 12px 16px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background-color: var(--wb-bg-canvas);
}

.workbench-page.is-mac {
  width: 100vw;
  padding: 0;
  gap: 0;
}

.workbench-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1 1 auto;
  min-height: 0;
}

.workbench-page.is-mac .workbench-body {
  width: min(1600px, 100%);
  margin: 0 auto;
  padding: 10px 16px 14px;
}

/* 一体化无缝三栏工作台：外框圆角 + 内部 1px 发丝分割线 + 隐形拖拽手柄 */
.workbench-grid {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 1.1fr);
  gap: 1px;
  flex: 1 1 auto;
  min-height: 0;
  border-radius: var(--wb-radius-lg);
  border: 1px solid var(--wb-border);
  background-color: var(--wb-border);
  box-shadow: var(--wb-shadow-shell);
  overflow: hidden;
}

.col-splitter {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 8px;
  margin-left: -4px;
  cursor: col-resize;
  z-index: 6;
  background: transparent;
  transition: background-color 140ms var(--wb-ease-out);
}

.col-splitter::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 3.5px;
  width: 1.5px;
  background-color: var(--wb-accent);
  opacity: 0;
  transition: opacity 140ms var(--wb-ease-out);
}

.col-splitter:hover::after,
.col-splitter.is-dragging::after {
  opacity: 0.72;
}

.unauth-guide-overlay {
  position: absolute;
  inset: 42px 0 0 0;
  z-index: 8;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background-color: rgba(244, 246, 249, 0.76);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}

:root[data-theme='dark'] .unauth-guide-overlay {
  background-color: rgba(12, 14, 18, 0.74);
}

.unauth-guide-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  max-width: 420px;
  padding: 24px 28px;
  border-radius: var(--wb-radius-lg);
  border: 1px solid var(--wb-border-strong);
  background-color: var(--wb-bg-elevated);
  box-shadow: var(--wb-shadow-shell);
  text-align: center;
}

.unauth-guide-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.unauth-guide-steps {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  text-align: left;
}

.guide-step {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 12.5px;
  color: var(--wb-text-2);
}

.guide-step-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  background-color: var(--wb-accent-soft);
  border: 1px solid var(--wb-accent-border);
  color: var(--wb-accent-text);
  font-size: 11px;
  font-weight: 600;
  flex: 0 0 auto;
}

@media (max-width: 960px) {
  .workbench-grid {
    grid-template-columns: minmax(0, 1fr) !important;
    overflow-y: auto;
  }

  .col-splitter {
    display: none;
  }

  .workbench-grid > :deep(*) {
    min-height: 300px;
  }
}
</style>
