<template>
  <div class="watch-group-card">
    <div class="watch-group-head">
      <div class="watch-group-meta">
        <AppIcon
          name="folder-git"
          :size="14"
        />
        <span class="watch-group-name">{{ bucket.label }}</span>
        <span class="watch-group-count wb-mono">
          {{ bucket.enabledCount }}/{{ bucket.rules.length }} 监听中
        </span>
      </div>
      <div class="watch-group-actions">
        <n-popover
          v-if="bucket.group"
          placement="bottom-end"
          trigger="click"
        >
          <template #trigger>
            <button
              class="watch-group-btn"
              type="button"
              @click="prepareGroupTargets"
            >
              同步目标分支
            </button>
          </template>
          <div class="group-targets-pop">
            <div class="group-targets-title">
              为「{{ bucket.group }}」统一设置目标分支
            </div>
            <n-select
              filterable
              multiple
              :options="groupTargetOptions"
              placeholder="输入或选择目标分支"
              tag
              :value="draftTargets"
              @update:value="draftTargets = $event"
            />
            <div class="group-targets-footer">
              <n-button
                type="primary"
                @click="emit('apply-group-targets', bucket.group, draftTargets)"
              >
                应用到整组
              </n-button>
            </div>
          </div>
        </n-popover>
        <button
          class="watch-group-btn"
          type="button"
          @click="emit('toggle-group', bucket.group, bucket.enabledCount < bucket.rules.length)"
        >
          {{ bucket.enabledCount < bucket.rules.length ? '全部启用' : '全部暂停' }}
        </button>
      </div>
    </div>

    <div class="watch-rules-stack">
      <div
        v-for="rule in bucket.rules"
        :key="rule.id"
        class="watch-rule-row"
        :class="{ 'is-disabled': !rule.enabled }"
      >
        <div class="watch-rule-main">
          <div class="watch-rule-top">
            <span
              class="watch-state-dot"
              :class="ruleDotClass(rule)"
            />
            <span class="watch-rule-name">{{ rule.name }}</span>
            <span
              class="watch-rule-repo wb-mono wb-ellipsis"
              :title="rule.repo"
            >
              {{ rule.repo }}
            </span>
          </div>

          <!-- 路径文本单独使用 wb-ellipsis，避免 flex 覆盖 display:block 导致省略号失效 -->
          <div class="watch-rule-path wb-mono">
            <span
              class="watch-path-text wb-ellipsis"
              :title="rule.localPath"
            >{{ rule.localPath }}</span>
            <span
              v-if="rule.remoteName && rule.remoteName !== 'origin'"
              class="watch-remote-pill"
            >
              remote: {{ rule.remoteName }}
            </span>
          </div>

          <div class="watch-rule-tags">
            <span class="watch-arrow-label">自动合并 →</span>
            <span
              v-for="target in rule.targets"
              :key="target"
              class="watch-target-pill wb-mono"
            >
              {{ target }}
            </span>
            <span
              v-if="rule.mergeStyle !== 'merge'"
              class="watch-meta-pill wb-mono"
            >
              {{ formatMergeStyle(rule.mergeStyle) }}
            </span>
            <span
              v-if="rule.sourceBranchPrefixes?.length"
              class="watch-meta-pill wb-mono"
              :title="`仅匹配前缀：${rule.sourceBranchPrefixes.join(', ')}`"
            >
              前缀: {{ rule.sourceBranchPrefixes.join(', ') }}
            </span>
            <span
              v-if="rule.notifyOnSuccess"
              class="watch-meta-pill"
            >
              成功通知
            </span>
          </div>

          <div
            v-if="rule.lastStatus"
            class="watch-rule-status"
            :class="`is-${rule.lastStatus}`"
          >
            <span class="watch-status-text">
              {{ rule.lastSummaryText || statusFallbackText(rule.lastStatus) }}
            </span>
            <span
              v-if="rule.lastTriggeredAt"
              class="watch-status-time"
            >
              {{ formatRelativeTime(rule.lastTriggeredAt) }}
            </span>
            <button
              v-if="hasEventSummary(rule.id)"
              class="watch-view-result-btn"
              type="button"
              @click="emit('open-result', rule.id)"
            >
              查看结果
            </button>
          </div>
        </div>

        <div class="watch-rule-controls">
          <button
            :aria-checked="rule.enabled"
            :aria-label="rule.enabled ? `暂停监听 ${rule.name}` : `启用监听 ${rule.name}`"
            class="watch-switch"
            :class="{ 'is-on': rule.enabled }"
            role="switch"
            type="button"
            @click="emit('toggle-rule', rule, !rule.enabled)"
          >
            <span class="watch-switch-thumb" />
          </button>
          <button
            aria-label="编辑规则"
            class="watch-icon-btn"
            title="编辑"
            type="button"
            @click="emit('edit-rule', rule)"
          >
            <AppIcon
              name="edit"
              :size="13"
            />
          </button>
          <button
            v-if="confirmingDeleteId === rule.id"
            aria-label="确认删除规则"
            class="watch-confirm-del-btn"
            type="button"
            @blur="clearDeleteConfirm"
            @click="confirmDelete(rule)"
          >
            确认删除
          </button>
          <button
            v-else
            aria-label="删除规则"
            class="watch-icon-btn is-danger"
            title="删除（再次点击确认）"
            type="button"
            @click="armDelete(rule.id)"
          >
            <AppIcon
              name="trash"
              :size="13"
            />
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import type { GitWatchRule, GitWatchRuleStatus } from '../../shared/cnb/types'
import { formatRelativeTime } from '../store/merge'
import type { WatchRuleGroupBucket } from '../store/watch'
import { NButton, NPopover, NSelect } from '../ui/naive'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  bucket: WatchRuleGroupBucket
  runningRuleIds: string[]
  hasEventSummary: (ruleId: string) => boolean
}>()

const emit = defineEmits<{
  (e: 'toggle-group', group: string, enabled: boolean): void
  (e: 'apply-group-targets', group: string, targets: string[]): void
  (e: 'toggle-rule', rule: GitWatchRule, enabled: boolean): void
  (e: 'edit-rule', rule: GitWatchRule): void
  (e: 'delete-rule', rule: GitWatchRule): void
  (e: 'open-result', ruleId: string): void
}>()

const draftTargets = ref<string[]>([])
const confirmingDeleteId = ref<string | null>(null)
let deleteResetTimer: ReturnType<typeof setTimeout> | null = null

const groupTargetOptions = computed(() => {
  const seen = new Set<string>()
  const names = ['dev', 'test', 'gray', ...props.bucket.rules.flatMap((r) => r.targets)]
  const out: Array<{ label: string; value: string }> = []
  for (const n of names) {
    const clean = String(n || '').trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push({ label: clean, value: clean })
  }
  return out
})

function prepareGroupTargets() {
  const initial = props.bucket.rules[0]?.targets
    ? [...props.bucket.rules[0].targets]
    : ['dev', 'test']
  draftTargets.value = initial
}

function clearDeleteConfirm() {
  confirmingDeleteId.value = null
  if (deleteResetTimer) {
    clearTimeout(deleteResetTimer)
    deleteResetTimer = null
  }
}

function armDelete(id: string) {
  clearDeleteConfirm()
  confirmingDeleteId.value = id
  deleteResetTimer = setTimeout(() => {
    confirmingDeleteId.value = null
    deleteResetTimer = null
  }, 3000)
}

function confirmDelete(rule: GitWatchRule) {
  clearDeleteConfirm()
  emit('delete-rule', rule)
}

function ruleDotClass(rule: GitWatchRule): string {
  if (rule.lastStatus === 'running' || props.runningRuleIds.includes(rule.id)) {
    return 'is-running'
  }
  if (!rule.enabled) return 'is-off'
  if (rule.lastStatus === 'conflict') return 'is-warn'
  if (rule.lastStatus === 'failure') return 'is-err'
  return 'is-on'
}

function formatMergeStyle(style: GitWatchRule['mergeStyle']): string {
  if (style === 'squash') return 'Squash'
  if (style === 'rebase') return 'Rebase'
  return 'Merge'
}

function statusFallbackText(status: GitWatchRuleStatus): string {
  if (status === 'running') return '正在自动合并...'
  if (status === 'success') return '最近一次自动合并成功'
  if (status === 'conflict') return '最近一次自动合并存在冲突'
  if (status === 'failure') return '最近一次自动合并失败'
  return '最近一次无变更跳过'
}

onUnmounted(() => {
  clearDeleteConfirm()
})
</script>

<style scoped>
.watch-group-card {
  border-radius: var(--wb-radius-md);
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-elevated);
  overflow: hidden;
}

.watch-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--wb-divider);
  background-color: var(--wb-bg-sunken);
}

.watch-group-meta {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  color: var(--wb-text-2);
}

.watch-group-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.watch-group-count {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background-color: var(--wb-bg-subtle);
  color: var(--wb-text-3);
}

.watch-group-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.watch-group-btn {
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-elevated);
  color: var(--wb-text-2);
  border-radius: var(--wb-radius-sm);
  padding: 3px 8px;
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition:
    border-color var(--wb-transition),
    color var(--wb-transition),
    background-color var(--wb-transition),
    transform 120ms var(--wb-ease-out);
}

.watch-group-btn:hover {
  border-color: var(--wb-accent-border);
  color: var(--wb-text-1);
  background-color: var(--wb-accent-hover);
}

.watch-group-btn:active {
  transform: scale(0.96);
}

.watch-group-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--wb-accent-ring);
}

.group-targets-pop {
  width: 280px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.group-targets-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.group-targets-footer {
  display: flex;
  justify-content: flex-end;
}

.watch-rules-stack {
  display: flex;
  flex-direction: column;
}

.watch-rule-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--wb-divider);
  transition: background-color var(--wb-transition);
}

.watch-rule-row:last-child {
  border-bottom: none;
}

.watch-rule-row.is-disabled {
  opacity: 0.65;
}

.watch-rule-main {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  flex: 1 1 auto;
}

.watch-rule-top {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.watch-state-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex: 0 0 auto;
}

.watch-state-dot.is-on {
  background-color: var(--wb-success);
  box-shadow: 0 0 0 3px var(--wb-success-soft);
}

.watch-state-dot.is-off {
  background-color: var(--wb-text-3);
}

.watch-state-dot.is-running {
  background-color: var(--wb-accent);
  box-shadow: 0 0 0 3px var(--wb-accent-soft);
  animation: wb-pulse 1.3s ease-in-out infinite;
}

.watch-state-dot.is-warn {
  background-color: var(--wb-warning);
}

.watch-state-dot.is-err {
  background-color: var(--wb-danger);
}

.watch-rule-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--wb-text-1);
  flex: 0 0 auto;
}

.watch-rule-repo {
  font-size: 11.5px;
  color: var(--wb-text-3);
}

.watch-rule-path {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11.5px;
  color: var(--wb-text-3);
}

.watch-path-text {
  flex: 1 1 auto;
  min-width: 0;
}

.watch-remote-pill {
  flex: 0 0 auto;
  padding: 0 5px;
  border-radius: 4px;
  background-color: var(--wb-bg-subtle);
  color: var(--wb-text-2);
  font-size: 10.5px;
}

.watch-rule-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.watch-arrow-label {
  font-size: 11px;
  color: var(--wb-text-3);
}

.watch-target-pill {
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--wb-accent-border);
  background-color: var(--wb-accent-soft);
  color: var(--wb-accent-text);
  font-size: 11px;
  font-weight: 500;
}

.watch-meta-pill {
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-sunken);
  color: var(--wb-text-3);
  font-size: 11px;
}

.watch-rule-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 11.5px;
  margin-top: 2px;
}

.watch-rule-status.is-running {
  color: var(--wb-accent-text);
}

.watch-rule-status.is-success {
  color: var(--wb-success);
}

.watch-rule-status.is-conflict {
  color: var(--wb-warning);
}

.watch-rule-status.is-failure {
  color: var(--wb-danger);
}

.watch-rule-status.is-noop {
  color: var(--wb-text-3);
}

.watch-status-time {
  color: var(--wb-text-3);
  font-size: 11px;
}

.watch-view-result-btn {
  border: none;
  background: transparent;
  padding: 0;
  color: var(--wb-accent-text);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}

.watch-view-result-btn:hover {
  text-decoration: underline;
}

.watch-rule-controls {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  padding-top: 2px;
}

.watch-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 34px;
  height: 19px;
  padding: 2px;
  border: 1px solid var(--wb-border-strong);
  border-radius: 999px;
  background-color: var(--wb-bg-subtle);
  cursor: pointer;
  transition:
    background-color var(--wb-transition),
    border-color var(--wb-transition),
    transform 120ms var(--wb-ease-out);
}

.watch-switch:active {
  transform: scale(0.95);
}

.watch-switch:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--wb-accent-ring);
}

.watch-switch.is-on {
  border-color: var(--wb-accent);
  background-color: var(--wb-accent);
}

.watch-switch-thumb {
  width: 13px;
  height: 13px;
  border-radius: 999px;
  background-color: #ffffff;
  transform: translateX(0);
  transition:
    transform 160ms var(--wb-ease-out),
    background-color var(--wb-transition);
}

.watch-switch.is-on .watch-switch-thumb {
  transform: translateX(15px);
}

/* 深色模式开启态滑块改为深墨色，与电光青底色形成清晰对比 */
:root[data-theme='dark'] .watch-switch.is-on .watch-switch-thumb {
  background-color: #04121c;
}

.watch-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: var(--wb-radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--wb-text-3);
  cursor: pointer;
  transition:
    background-color var(--wb-transition),
    color var(--wb-transition),
    transform 120ms var(--wb-ease-out);
}

.watch-icon-btn:active {
  transform: scale(0.94);
}

.watch-icon-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--wb-accent-ring);
}

.watch-icon-btn:hover {
  background-color: var(--wb-row-hover);
  color: var(--wb-text-1);
}

.watch-icon-btn.is-danger:hover {
  background-color: var(--wb-danger-soft);
  color: var(--wb-danger);
}

.watch-confirm-del-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: var(--wb-radius-sm);
  border: 1px solid var(--wb-danger-border);
  background-color: var(--wb-danger-soft);
  color: var(--wb-danger);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--wb-transition),
    transform 120ms var(--wb-ease-out);
}

.watch-confirm-del-btn:active {
  transform: scale(0.95);
}

.watch-confirm-del-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--wb-danger-border);
}
</style>
