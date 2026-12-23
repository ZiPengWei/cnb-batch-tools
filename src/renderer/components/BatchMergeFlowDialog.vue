<template>
  <BatchMergeConfirmDialog
    ref="confirmRef"
    v-model:show="showConfirm"
    :cancelling="merge.cancelling"
    :history="merge.history"
    :log-lines="merge.logLines"
    :merge-style="merge.mergeStyle"
    :repo="projects.selectedRepo"
    :run="merge.run"
    :source-branches="projects.selectedSourceBranch ? [projects.selectedSourceBranch] : []"
    :target-branches="merge.selectedTargets"
    :target-count="merge.selectedTargets.length"
    :target-progress="merge.targetProgress"
    @after-leave="onConfirmAfterLeave"
    @cancel-run="merge.cancel()"
    @remove-target="onRemoveTarget"
    @run-finish="onMergeFinished"
    @update:merge-style="merge.setMergeStyle($event)"
  />

  <BatchMergeFinishDialog
    v-model:show="showFinish"
    :log-lines="effectiveFinishLogs"
    :repo="effectiveFinishRepo"
    :summary="finishSummary"
    @after-leave="onFinishAfterLeave"
    @retry-failed="onRetryFailed"
  />
</template>

<script setup lang="ts">
/**
 * BatchMergeFlowDialog
 * 用途：封装“确认合并弹窗 + 合并结果弹窗”的整体流程与状态管理，避免父组件直接控制弹窗显隐。
 *
 * Emits：
 * - confirm-open/confirm-close: 确认弹窗显隐变更
 * - finish-open/finish-close: 结果弹窗显隐变更
 */
import { computed, onUnmounted, ref, watch } from 'vue'
import type { MergeLogLine, MergeRunSummary } from '../store/merge'
import { useMergeStore } from '../store/merge'
import { useProjectsStore } from '../store/projects'
import BatchMergeConfirmDialog, { type BatchMergeConfirmDialogExposed } from './BatchMergeConfirmDialog.vue'
import BatchMergeFinishDialog from './BatchMergeFinishDialog.vue'

export type BatchMergeFlowDialogExposed = {
  openConfirm: () => void
  confirmRun: () => Promise<void>
  closeAll: () => void
  openExternalResult: (payload: {
    repo: string
    summary: MergeRunSummary
    logLines?: string[]
  }) => void
}

const emit = defineEmits<{
  (e: 'confirm-open'): void
  (e: 'confirm-close'): void
  (e: 'finish-open'): void
  (e: 'finish-close'): void
}>()

const projects = useProjectsStore()
const merge = useMergeStore()

const showConfirm = ref(false)
const showFinish = ref(false)
const finishSummary = ref<MergeRunSummary | null>(null)
const finishRepoOverride = ref<string | null>(null)
const finishLogsOverride = ref<Array<string | MergeLogLine> | null>(null)
const confirmRef = ref<BatchMergeConfirmDialogExposed | null>(null)
const pendingOpenFinish = ref(false)
const pendingOpenConfirm = ref(false)
let transitionFallbackTimer: ReturnType<typeof setTimeout> | null = null
const MODAL_LEAVE_FALLBACK_MS = 420

function clearTransitionPending() {
  pendingOpenFinish.value = false
  pendingOpenConfirm.value = false
  if (transitionFallbackTimer) {
    clearTimeout(transitionFallbackTimer)
    transitionFallbackTimer = null
  }
}

function scheduleTransitionFallback(fn: () => void) {
  if (transitionFallbackTimer) clearTimeout(transitionFallbackTimer)
  transitionFallbackTimer = setTimeout(() => {
    transitionFallbackTimer = null
    fn()
  }, MODAL_LEAVE_FALLBACK_MS)
}

function revealPendingFinish() {
  if (!pendingOpenFinish.value) return
  clearTransitionPending()
  showFinish.value = true
}

function revealPendingConfirm() {
  if (!pendingOpenConfirm.value) return
  clearTransitionPending()
  showConfirm.value = true
}

function onConfirmAfterLeave() {
  revealPendingFinish()
}

function onFinishAfterLeave() {
  revealPendingConfirm()
}

const effectiveFinishRepo = computed(
  () => finishRepoOverride.value ?? projects.selectedRepo,
)
const effectiveFinishLogs = computed(
  () => finishLogsOverride.value ?? merge.logLines,
)

function openConfirm() {
  clearTransitionPending()
  finishSummary.value = null
  finishRepoOverride.value = null
  finishLogsOverride.value = null
  showFinish.value = false
  showConfirm.value = true
}

function openExternalResult(payload: {
  repo: string
  summary: MergeRunSummary
  logLines?: string[]
}) {
  clearTransitionPending()
  showConfirm.value = false
  finishRepoOverride.value = payload.repo
  finishLogsOverride.value = payload.logLines ? [...payload.logLines] : []
  finishSummary.value = payload.summary
  showFinish.value = true
}

async function confirmRun() {
  await confirmRef.value?.confirmRun()
}

function closeAll() {
  clearTransitionPending()
  showConfirm.value = false
  showFinish.value = false
  finishSummary.value = null
  finishRepoOverride.value = null
  finishLogsOverride.value = null
  confirmRef.value?.stopRunning()
}

function onMergeFinished(summary: MergeRunSummary | null) {
  clearTransitionPending()
  finishRepoOverride.value = null
  finishLogsOverride.value = null
  finishSummary.value = summary
  // 若确认弹窗刚刚请求关闭，等其退场动画结束（或兜底 260ms）后再弹结果弹窗，消除双弹窗交叠
  if (!showConfirm.value) {
    // showConfirm 已被 v-model 置为 false，但 DOM 退场动画仍在进行，通过 pending + after-leave 顺序衔接
    pendingOpenFinish.value = true
    scheduleTransitionFallback(revealPendingFinish)
    return
  }
  showConfirm.value = false
  pendingOpenFinish.value = true
  scheduleTransitionFallback(revealPendingFinish)
}

/** 确认弹窗里直接移除误选的目标分支（就地修正，无需回到列表重选） */
function onRemoveTarget(name: string) {
  merge.setSelectedTargets(merge.selectedTargets.filter((t) => t !== name))
}

/**
 * 仅重试失败：把冲突/失败分支对的目标分支（去重、过滤已不存在的）
 * 回填为当前选择，关闭结果弹窗并等其退场后再回到确认弹窗重跑（防双弹窗叠影）。
 * 若结果来自其他仓库的后台自动合并，先切换到对应仓库并选中原源分支。
 */
async function onRetryFailed(pairs: Array<{ source: string; target: string }>) {
  if (!pairs.length) return
  clearTransitionPending()
  const targetRepo = finishRepoOverride.value
  if (targetRepo && targetRepo !== projects.selectedRepo) {
    const matched = projects.items.find((i) => i.id === targetRepo)
    await projects.selectProject({
      id: targetRepo,
      display: matched?.display || targetRepo,
    })
  }
  const primarySource = pairs[0]?.source
  if (primarySource && projects.sourceBranches.includes(primarySource)) {
    projects.chooseSourceBranch(primarySource)
  }
  const valid = new Set(projects.targetBranches)
  const targets = [...new Set(pairs.map((p) => p.target))].filter((t) =>
    valid.has(t),
  )
  if (!targets.length) return
  merge.setSelectedTargets(targets)
  finishSummary.value = null
  finishRepoOverride.value = null
  finishLogsOverride.value = null
  if (showFinish.value) {
    showFinish.value = false
    pendingOpenConfirm.value = true
    scheduleTransitionFallback(revealPendingConfirm)
  } else {
    showConfirm.value = true
  }
}

onUnmounted(() => {
  clearTransitionPending()
})

watch(
  () => showConfirm.value,
  (val) => {
    if (val) emit('confirm-open')
    else emit('confirm-close')
  },
)

watch(
  () => showFinish.value,
  (val) => {
    if (val) emit('finish-open')
    else emit('finish-close')
  },
)

defineExpose<BatchMergeFlowDialogExposed>({
  openConfirm,
  confirmRun,
  closeAll,
  openExternalResult,
})
</script>

<style scoped>
</style>
