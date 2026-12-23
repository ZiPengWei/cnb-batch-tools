<template>
  <n-modal
    :auto-focus="false"
    :closable="!disableCloseWhenRunning || !confirmRunning"
    :mask-closable="!disableCloseWhenRunning || !confirmRunning"
    preset="dialog"
    :show="show"
    :style="modalStyle"
    :title="confirmRunning ? runningTitle : confirmTitle"
    @after-leave="onAfterLeave"
    @update:show="setShow"
  >
    <div class="confirm-body">
      <div class="confirm-summary-card">
        <div class="summary-row">
          <span class="summary-label">仓库：</span>
          <span class="summary-value wb-mono">{{ repo || '未选择' }}</span>
        </div>
        <div class="summary-row">
          <span class="summary-label">源分支：</span>
          <span
            class="summary-source-chip wb-mono"
            :title="sourceBranches.join('、') || '未选择'"
          >
            <AppIcon
              name="git-branch"
              :size="12"
            />
            <span class="wb-ellipsis">{{ sourceBranches.join('、') || '未选择' }}</span>
          </span>
        </div>
        <div class="summary-targets-block">
          <div class="summary-targets-head">
            <span class="summary-label">目标分支：</span>
            <span class="summary-target-count wb-mono">
              <template v-if="confirmRunning && progress.total > 0">
                已完成 {{ progress.completed }} / {{ progress.total }}
              </template>
              <template v-else>
                {{ targetCount }} 个
              </template>
            </span>
          </div>

          <div
            v-if="targetBranches.length && !confirmRunning"
            class="target-tag-pool"
          >
            <n-tag
              v-for="target in targetBranches"
              :key="target"
              closable
              :type="precheckMap[target]?.totalCommits === 0 ? 'default' : 'primary'"
              @close="emit('remove-target', target)"
            >
              <span class="target-tag-inner wb-mono">
                <span
                  class="target-tag-name wb-ellipsis"
                  :title="target"
                >{{ target }}</span>
                <span
                  v-if="precheckLoading && !(target in precheckMap)"
                  class="precheck-pill is-loading"
                  title="正在预检领先提交数..."
                >…</span>
                <span
                  v-else-if="precheckMap[target] && precheckMap[target]!.totalCommits > 0"
                  class="precheck-pill is-ahead"
                  :title="`源分支领先 ${precheckMap[target]!.totalCommits} 个提交`"
                >+{{ precheckMap[target]!.totalCommits }}</span>
                <span
                  v-else-if="precheckMap[target] && precheckMap[target]!.totalCommits === 0"
                  class="precheck-pill is-noop"
                  title="与源分支无新增提交，执行时将自动跳过"
                >无变更</span>
                <span
                  v-if="repo && primarySource"
                  :aria-label="`查看 ${primarySource} 到 ${target} 的代码差异`"
                  class="diff-link-btn"
                  role="button"
                  tabindex="0"
                  :title="`在浏览器对比 ${target}...${primarySource}`"
                  @click.stop="openCompareDiff(target)"
                  @keydown.enter.stop.prevent="openCompareDiff(target)"
                >
                  <AppIcon
                    name="external-link"
                    :size="10"
                  />
                </span>
              </span>
            </n-tag>
          </div>

          <div
            v-else-if="targetBranches.length && confirmRunning"
            class="target-tag-pool"
          >
            <span
              v-for="target in targetBranches"
              :key="target"
              class="live-target-chip wb-mono"
              :class="`is-${progress.statuses[target] || 'pending'}`"
            >
              <span
                v-if="(progress.statuses[target] || 'pending') === 'running'"
                class="live-dot is-running"
              />
              <AppIcon
                v-else-if="progress.statuses[target] === 'merged'"
                name="check"
                :size="11"
                :stroke-width="2.4"
              />
              <AppIcon
                v-else-if="progress.statuses[target] === 'conflict'"
                name="alert-triangle"
                :size="11"
              />
              <AppIcon
                v-else-if="progress.statuses[target] === 'failed'"
                name="x"
                :size="11"
                :stroke-width="2.4"
              />
              <AppIcon
                v-else-if="progress.statuses[target] === 'noop'"
                name="minus"
                :size="11"
              />
              <span
                v-else
                class="live-dot is-pending"
              />
              <span>{{ target }}</span>
            </span>
          </div>
        </div>
        <div
          v-if="!confirmRunning"
          class="summary-row summary-style-row"
        >
          <span class="summary-label">合并方式：</span>
          <n-radio-group
            :value="mergeStyle"
            @update:value="emit('update:mergeStyle', $event)"
          >
            <n-radio-button value="merge">
              普通合并
            </n-radio-button>
            <n-radio-button value="squash">
              压缩合并
            </n-radio-button>
            <n-radio-button value="rebase">
              变基合并
            </n-radio-button>
          </n-radio-group>
        </div>
      </div>

      <div
        v-if="allTargetsNoop && !confirmRunning"
        class="precheck-noop-note"
      >
        预检提示：所选目标分支均无新增提交，执行合并将自动跳过。
      </div>

      <div class="pr-plan-note">
        将为每个目标分支分别创建 PR，共 <strong class="wb-mono">{{ targetCount }}</strong> 个。
      </div>

      <div
        v-if="lastRun"
        class="history-box"
      >
        <div
          class="last-run"
          :title="`上次合并于 ${new Date(lastRun.ts).toLocaleString('zh-CN')}`"
        >
          <AppIcon
            class="history-icon"
            name="history"
            :size="13"
          />
          <n-text depth="3">
            上次合并：{{ formatRelativeTime(lastRun.ts) }} · {{ lastRun.source }} →
            {{ lastRun.targets.join('、') }} · 成功 {{ lastRun.merged }} / 冲突
            {{ lastRun.conflicts }} / 失败 {{ lastRun.failures }}
          </n-text>
        </div>

        <details
          v-if="recentRuns.length > 1"
          class="history-details"
        >
          <summary>
            <n-text depth="3">
              该仓库最近 {{ recentRuns.length }} 次合并
            </n-text>
          </summary>
          <div class="history-list">
            <div
              v-for="h in recentRuns"
              :key="h.ts"
              class="history-item"
            >
              <span
                class="history-dot"
                :class="h.ok ? 'is-ok' : 'is-warn'"
              />
              <n-text depth="3">
                {{ formatRelativeTime(h.ts) }} · {{ h.source }} →
                {{ h.targets.join('、') }}（成功 {{ h.merged }} / 冲突
                {{ h.conflicts }} / 失败 {{ h.failures }}）
              </n-text>
            </div>
          </div>
        </details>
      </div>

      <n-alert
        :show-icon="true"
        type="warning"
      >
        {{ warningText }}
      </n-alert>

      <n-collapse-transition :show="confirmRunning">
        <div
          v-if="confirmRunning"
          ref="confirmLogEl"
          class="log-wrapper"
          data-testid="confirm-log-wrapper"
        >
          <div class="terminal-body wb-mono">
            <TerminalLogView
              :auto-scroll="true"
              :empty-text="confirmLogHint || '暂无日志输出'"
              :lines="displayLogEntries"
              :max-height="220"
              :progress-percent="progress.percent"
              :right-meta="`${progress.percent}% · ${logLines.length} lines`"
              :show-count="false"
            >
              <template #toolbar-left>
                <div class="terminal-title">
                  <span class="terminal-live-dot" />
                  <AppIcon
                    name="terminal"
                    :size="13"
                  />
                  <span>实时执行日志</span>
                </div>
              </template>
            </TerminalLogView>
          </div>
        </div>
      </n-collapse-transition>
    </div>

    <template #action>
      <div class="dialog-actions">
        <template v-if="!confirmRunning">
          <n-button @click="close">
            取消
          </n-button>
          <n-button
            :disabled="!canSubmit"
            type="primary"
            @click="confirmRun"
          >
            确认
            <kbd class="confirm-kbd wb-mono">{{ confirmShortcutLabel }}</kbd>
          </n-button>
        </template>
        <template v-else>
          <n-button
            :disabled="cancelling"
            type="warning"
            @click="emit('cancel-run')"
          >
            {{ cancelling ? '正在停止...' : '停止后续分支' }}
          </n-button>
          <n-button
            disabled
            loading
          >
            合并中...
          </n-button>
        </template>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
/**
 * BatchMergeConfirmDialog
 * 用途：批量合并前的确认弹窗，合并过程中实时点亮目标分支状态、推进进度条并滚动终端日志。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { compareBranchesBatch, getPlatform, openExternal } from '../ipc/bridge'
import type {
  MergeHistoryEntry,
  MergeLogLine,
  MergeRunSummary,
  MergeStyle,
  MergeTargetStatus,
} from '../store/merge'
import { formatRelativeTime } from '../store/merge'
import { parseMergeProgress } from '../utils/branchMatch'
import {
  NAlert,
  NButton,
  NCollapseTransition,
  NModal,
  NRadioButton,
  NRadioGroup,
  NTag,
  NText,
} from '../ui/naive'
import AppIcon from './AppIcon.vue'
import TerminalLogView, { type TerminalLogEntry } from './TerminalLogView.vue'

export type BatchMergeConfirmDialogExposed = {
  confirmRun: () => Promise<void>
  stopRunning: () => void
}

const props = withDefaults(
  defineProps<{
    show: boolean
    repo: string | null | undefined
    sourceBranches: string[]
    targetCount: number
    targetBranches?: string[]
    logLines: Array<string | MergeLogLine>
    targetProgress?: Record<string, MergeTargetStatus>
    run: (repo: string, sourceBranches: string[]) => Promise<MergeRunSummary | null>
    disableCloseWhenRunning?: boolean
    history?: MergeHistoryEntry[]
    modalWidth?: string
    confirmTitle?: string
    runningTitle?: string
    warningText?: string
    mergeStyle?: MergeStyle
    cancelling?: boolean
  }>(),
  {
    disableCloseWhenRunning: true,
    targetBranches: () => [],
    targetProgress: () => ({}),
    history: () => [],
    modalWidth: 'min(620px, 92vw)',
    confirmTitle: '确认合并',
    runningTitle: '正在合并...',
    warningText:
      '注意：每个目标分支独立处理；检测到冲突时将跳过该分支并自动取消对应 PR，其余分支继续合并。',
    mergeStyle: 'merge',
    cancelling: false,
  },
)

const emit = defineEmits<{
  (e: 'update:show', val: boolean): void
  (e: 'update:mergeStyle', val: MergeStyle): void
  (e: 'run-start'): void
  (e: 'run-finish', summary: MergeRunSummary | null): void
  (e: 'remove-target', name: string): void
  (e: 'cancel-run'): void
  (e: 'after-leave'): void
}>()

const confirmRunning = ref(false)
const confirmLogEl = ref<HTMLDivElement | null>(null)
const precheckMap = ref<Record<string, { totalCommits: number } | null>>({})
const precheckLoading = ref(false)
let precheckSeq = 0

const primarySource = computed(() => props.sourceBranches[0] || '')
const isWindows = getPlatform() === 'win32'
const confirmShortcutLabel = computed(() => (isWindows ? 'Ctrl+↵' : '⌘↵'))

const canSubmit = computed(() => {
  if (!props.repo || !props.sourceBranches.length) return false
  if (props.targetBranches.length > 0) return true
  // 兼容旧单测：未显式传 targetBranches 数组但传入 targetCount > 0 的情形
  return props.targetCount > 0 && !didClearTargets.value
})

const didClearTargets = ref(false)
watch(
  () => props.targetBranches.length,
  (len, prev) => {
    if (len === 0 && (prev ?? 0) > 0) didClearTargets.value = true
    else if (len > 0) didClearTargets.value = false
  },
)
watch(
  () => props.show,
  (open) => {
    if (open) didClearTargets.value = false
  },
)

const displayLogEntries = computed<TerminalLogEntry[]>(() =>
  props.logLines.map((item) => (typeof item === 'string' ? { text: item } : item)),
)

const rawLogTexts = computed(() =>
  props.logLines.map((item) => (typeof item === 'string' ? item : item.text)),
)

const allTargetsNoop = computed(() => {
  if (precheckLoading.value || !props.targetBranches.length) return false
  return props.targetBranches.every((t) => {
    const item = precheckMap.value[t]
    return Boolean(item) && item!.totalCommits === 0
  })
})

async function runPrecheck() {
  const seq = ++precheckSeq
  if (
    !props.show ||
    confirmRunning.value ||
    !props.repo ||
    !primarySource.value ||
    !props.targetBranches.length
  ) {
    precheckLoading.value = false
    if (!props.show) precheckMap.value = {}
    return
  }
  precheckLoading.value = true
  try {
    const res = await compareBranchesBatch({
      repo: props.repo,
      source: primarySource.value,
      targets: [...props.targetBranches],
    })
    if (seq !== precheckSeq) return
    if (res && typeof res === 'object') {
      precheckMap.value = res
    }
  } catch {
    /* 预检失败静默降级，不阻塞正常合并 */
  } finally {
    if (seq === precheckSeq) precheckLoading.value = false
  }
}

function openCompareDiff(target: string) {
  if (!props.repo || !primarySource.value || !target) return
  const baseHead = `${encodeURIComponent(target)}...${encodeURIComponent(primarySource.value)}`
  void openExternal(`https://cnb.cool/${props.repo}/-/compare/${baseHead}`)
}

watch(
  [
    () => props.show,
    () => props.repo,
    primarySource,
    () => props.targetBranches.join('\0'),
  ],
  () => {
    void runPrecheck()
  },
  { immediate: true },
)

const repoRuns = computed(() =>
  props.history.filter((h) => h.repo === props.repo),
)
const lastRun = computed(() => repoRuns.value[0] || null)
const recentRuns = computed(() => repoRuns.value.slice(0, 5))

const progress = computed(() => {
  const structured = props.targetProgress || {}
  const targets = props.targetBranches
  const hasStructured = targets.some((t) => t in structured)
  if (!hasStructured || !targets.length) {
    return parseMergeProgress(targets, rawLogTexts.value)
  }
  const statuses: Record<string, MergeTargetStatus> = {}
  let completed = 0
  let runningCount = 0
  for (const t of targets) {
    const st: MergeTargetStatus = structured[t] || 'pending'
    statuses[t] = st
    if (st === 'merged' || st === 'conflict' || st === 'noop' || st === 'failed') {
      completed += 1
    } else if (st === 'running') {
      runningCount += 1
    }
  }
  const percent = Math.min(
    100,
    Math.round(((completed + runningCount * 0.45) / targets.length) * 100),
  )
  return { statuses, completed, total: targets.length, percent }
})

const modalStyle = computed(() => ({
  width: props.modalWidth,
}))

const ipcAvailable = computed(() => {
  const ipc = (window as any)?.ipcRenderer
  return Boolean(ipc?.on && ipc?.invoke)
})

const confirmLogHint = computed(() => {
  if (!confirmRunning.value) return ''
  if (props.logLines.length) return ''
  if (!ipcAvailable.value) return '无法接收日志：ipcRenderer 不可用，请确认在 Electron 环境运行。'
  return '暂无日志输出，正在等待后台任务输出...'
})

function setShow(val: boolean) {
  emit('update:show', val)
}

function close() {
  setShow(false)
}

function stopRunning() {
  confirmRunning.value = false
}

function onAfterLeave() {
  confirmRunning.value = false
  emit('after-leave')
}

async function confirmRun() {
  if (!canSubmit.value) return
  const repo = props.repo
  if (!repo) return
  if (!props.sourceBranches.length) return

  confirmRunning.value = true
  emit('run-start')
  await nextTick()

  const summary = await props.run(repo, props.sourceBranches)
  // 退场期间保持运行态视图（不把 confirmRunning 提前复位，防止闪烁回确认表单）
  setShow(false)
  emit('run-finish', summary)
}

watch(
  () => props.show,
  (val) => {
    // 仅在重新打开时确保回到干净的确认态；关闭退场期间由 onAfterLeave 复位
    if (val) confirmRunning.value = false
  },
)

function onModalKeydown(e: KeyboardEvent) {
  if (!props.show || confirmRunning.value || !canSubmit.value) return
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault()
    e.stopPropagation()
    void confirmRun()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onModalKeydown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onModalKeydown)
})

defineExpose<BatchMergeConfirmDialogExposed>({
  confirmRun,
  stopRunning,
})
</script>

<style scoped>
.confirm-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.confirm-summary-card {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 12px 14px;
  border-radius: var(--wb-radius-md);
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-sunken);
}

.summary-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  min-width: 0;
}

.summary-label {
  color: var(--wb-text-3);
  flex: 0 0 auto;
}

.summary-value {
  color: var(--wb-text-1);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.summary-source-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  padding: 2px 8px;
  border-radius: 5px;
  background-color: var(--wb-bg-subtle);
  border: 1px solid var(--wb-border);
  color: var(--wb-text-1);
  font-size: 12px;
  font-weight: 500;
}

.summary-targets-block {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-top: 6px;
  border-top: 1px solid var(--wb-divider);
}

.summary-targets-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
}

.summary-target-count {
  font-size: 12px;
  color: var(--wb-accent-text);
  font-weight: 600;
}

.target-tag-pool {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 116px;
  overflow-y: auto;
  padding: 2px 0;
}

.target-tag-inner {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
}

.target-tag-name {
  max-width: 180px;
}

.precheck-pill {
  display: inline-flex;
  align-items: center;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1;
}

.precheck-pill.is-ahead {
  background-color: var(--wb-success-soft);
  color: var(--wb-success);
}

.precheck-pill.is-noop {
  background-color: var(--wb-bg-subtle);
  color: var(--wb-text-3);
  font-weight: 500;
}

.precheck-pill.is-loading {
  color: var(--wb-text-3);
}

.diff-link-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 4px;
  color: currentColor;
  opacity: 0.65;
  cursor: pointer;
  transition:
    opacity var(--wb-transition),
    background-color var(--wb-transition);
}

.diff-link-btn:hover,
.diff-link-btn:focus-visible {
  opacity: 1;
  background-color: var(--wb-row-hover);
  outline: none;
}

.summary-style-row {
  padding-top: 6px;
  border-top: 1px solid var(--wb-divider);
  flex-wrap: wrap;
}

.precheck-noop-note {
  padding: 7px 11px;
  border-radius: var(--wb-radius-md);
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-sunken);
  color: var(--wb-text-2);
  font-size: 12px;
}

.live-target-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 12px;
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-subtle);
  color: var(--wb-text-3);
  transition:
    background-color var(--wb-transition),
    border-color var(--wb-transition),
    color var(--wb-transition);
}

.live-target-chip.is-running {
  border-color: var(--wb-accent-border);
  background-color: var(--wb-accent-soft);
  color: var(--wb-accent-text);
  font-weight: 600;
}

.live-target-chip.is-merged {
  border-color: var(--wb-success-border);
  background-color: var(--wb-success-soft);
  color: var(--wb-success);
  font-weight: 500;
}

.live-target-chip.is-conflict {
  border-color: var(--wb-warning-border);
  background-color: var(--wb-warning-soft);
  color: var(--wb-warning);
}

.live-target-chip.is-failed {
  border-color: var(--wb-danger-border);
  background-color: var(--wb-danger-soft);
  color: var(--wb-danger);
}

.live-target-chip.is-noop {
  border-color: var(--wb-border);
  background-color: var(--wb-bg-subtle);
  color: var(--wb-text-2);
}

.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
}

.live-dot.is-pending {
  background-color: var(--wb-text-3);
  opacity: 0.55;
}

.live-dot.is-running {
  background-color: var(--wb-accent);
  box-shadow: 0 0 0 3px var(--wb-accent-soft);
  animation: wb-pulse 1.2s ease-in-out infinite;
}

.pr-plan-note {
  font-size: 12px;
  color: var(--wb-text-2);
}

.history-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 12px;
  border-radius: var(--wb-radius-md);
  border: 1px solid var(--wb-divider);
  background-color: var(--wb-bg-sunken);
  font-size: 12px;
}

.last-run {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  line-height: 1.45;
}

.history-icon {
  margin-top: 2px;
  color: var(--wb-text-3);
}

.history-details {
  border-top: 1px solid var(--wb-divider);
  padding-top: 6px;
}

.history-details summary {
  cursor: pointer;
  user-select: none;
  font-size: 12px;
}

.history-details summary::marker {
  color: var(--wb-text-3);
}

.history-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 0 2px 14px;
}

.history-item {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
}

.history-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex: 0 0 auto;
}

.history-dot.is-ok {
  background-color: var(--wb-success);
}

.history-dot.is-warn {
  background-color: var(--wb-warning);
}

.log-wrapper {
  border-radius: var(--wb-radius-md);
  border: 1px solid var(--wb-terminal-border);
  background-color: var(--wb-terminal-bg);
  overflow: hidden;
}

.terminal-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.terminal-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background-color: var(--wb-accent);
  box-shadow: 0 0 0 3px var(--wb-accent-soft);
  animation: wb-pulse 1.5s ease-in-out infinite;
}

.terminal-body {
  padding: 0;
}

.confirm-kbd {
  display: inline-flex;
  align-items: center;
  margin-left: 6px;
  padding: 0 4px;
  border-radius: 3px;
  background-color: rgba(255, 255, 255, 0.22);
  font-size: 10.5px;
  line-height: 1.4;
  opacity: 0.92;
}

:root[data-theme='dark'] .confirm-kbd {
  background-color: rgba(0, 0, 0, 0.16);
}

.dialog-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

@keyframes wb-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.4;
  }
}
</style>
