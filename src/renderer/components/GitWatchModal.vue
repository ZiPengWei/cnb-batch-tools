<template>
  <n-modal
    :auto-focus="false"
    preset="card"
    :show="show"
    :style="modalStyle"
    title="本地项目 Push 自动合并"
    @update:show="emit('update:show', $event)"
  >
    <div class="watch-modal-body">
      <div class="watch-intro-bar">
        <div class="watch-intro-text">
          <span class="watch-intro-title">
            零侵入监听本地 <code class="wb-mono">git push</code>（通过 Git reflog，不修改项目 hooks）
          </span>
          <span class="watch-intro-sub">
            推送后自动合并到所选目标分支；合并冲突或失败时始终发送系统通知，点击通知直达明细。
          </span>
        </div>
        <div class="watch-intro-actions">
          <n-button
            v-if="!formOpen"
            type="primary"
            @click="openCreateForm"
          >
            添加监听项目
          </n-button>
        </div>
      </div>

      <div
        v-if="!auth.connected"
        class="watch-auth-warn"
      >
        <n-alert type="warning">
          当前尚未登录 CNB：您可以先配置监听规则，登录 CNB 后本地 Push 将自动生效。
        </n-alert>
      </div>

      <!-- 添加 / 编辑规则表单 -->
      <section
        v-if="formOpen"
        class="watch-form-card"
      >
        <div class="watch-form-head">
          <span class="watch-form-title">
            {{ editingId ? '编辑监听项目' : '添加本地监听项目' }}
          </span>
          <button
            aria-label="关闭表单"
            class="watch-close-form-btn"
            type="button"
            @click="closeForm"
          >
            <AppIcon
              name="x"
              :size="14"
            />
          </button>
        </div>

        <div class="watch-form-grid">
          <div class="watch-field is-full">
            <label class="watch-label">本地项目目录</label>
            <div class="watch-path-row">
              <div class="watch-path-input">
                <n-input
                  v-model:value="form.localPath"
                  placeholder="选择或粘贴本地 Git 仓库目录（支持 worktree）"
                  @blur="onLocalPathBlur"
                />
              </div>
              <n-button
                secondary
                @click="onPickDirectory"
              >
                选择目录
              </n-button>
              <n-button
                :disabled="!form.localPath.trim()"
                :loading="inspecting"
                secondary
                @click="inspectCurrentPath"
              >
                识别
              </n-button>
            </div>
            <div
              v-if="inspectHint"
              class="watch-field-hint"
              :class="inspectError ? 'is-error' : 'is-ok'"
            >
              {{ inspectHint }}
            </div>
          </div>

          <div class="watch-field">
            <label class="watch-label">关联 CNB 仓库（org/repo）</label>
            <n-select
              filterable
              :options="repoOptions"
              placeholder="自动识别或选择 CNB 仓库"
              tag
              :value="form.repo || null"
              @update:value="onRepoChange"
            />
          </div>

          <div class="watch-field">
            <label class="watch-label">分组名称（可选，留空为单项目）</label>
            <n-input
              v-model:value="form.group"
              placeholder="例如：前端核心组 / 支付服务"
            />
            <div
              v-if="watchStore.existingGroups.length"
              class="watch-group-chips"
            >
              <span class="watch-chips-label">已有分组：</span>
              <button
                v-for="g in watchStore.existingGroups"
                :key="g"
                class="watch-group-chip"
                :class="{ 'is-active': form.group.trim() === g }"
                type="button"
                @click="form.group = g"
              >
                {{ g }}
              </button>
            </div>
          </div>

          <div class="watch-field is-full">
            <div class="watch-label-row">
              <label class="watch-label">Push 后自动合并到目标分支（可多选，支持手输）</label>
              <div class="watch-quick-actions">
                <button
                  class="watch-text-btn"
                  type="button"
                  @click="setDefaultTargets"
                >
                  默认 dev + test
                </button>
                <button
                  class="watch-text-btn"
                  type="button"
                  @click="form.targets = []"
                >
                  清空
                </button>
              </div>
            </div>
            <n-select
              filterable
              :loading="branchesLoading"
              multiple
              :options="targetBranchOptions"
              placeholder="选择或输入目标分支（默认 dev、test）"
              tag
              :value="form.targets"
              @update:value="form.targets = $event"
            />
          </div>

          <div class="watch-field">
            <label class="watch-label">合并方式</label>
            <n-radio-group
              :value="form.mergeStyle"
              @update:value="form.mergeStyle = $event"
            >
              <n-radio-button value="merge">
                Merge
              </n-radio-button>
              <n-radio-button value="squash">
                Squash
              </n-radio-button>
              <n-radio-button value="rebase">
                Rebase
              </n-radio-button>
            </n-radio-group>
          </div>

          <div class="watch-field">
            <label class="watch-label">仅监听这些源分支前缀（可选，逗号分隔）</label>
            <n-input
              v-model:value="form.prefixText"
              placeholder="留空则全部触发（自动排除 main/master 与目标分支）"
            />
          </div>

          <div class="watch-field is-full watch-notify-row">
            <n-checkbox
              :checked="form.notifyOnSuccess"
              @update:checked="form.notifyOnSuccess = $event"
            >
              合并成功时也发送系统通知
            </n-checkbox>
            <span class="watch-field-hint is-muted">
              注：合并发生冲突或失败时始终弹出系统通知
            </span>
          </div>
        </div>

        <div
          v-if="formError"
          class="watch-form-error"
        >
          {{ formError }}
        </div>

        <div class="watch-form-footer">
          <n-button
            @click="closeForm"
          >
            取消
          </n-button>
          <n-button
            :loading="saving"
            type="primary"
            @click="onSubmitForm"
          >
            {{ editingId ? '保存修改' : '保存并启用监听' }}
          </n-button>
        </div>
      </section>

      <!-- 已配置规则列表（按分组聚合） -->
      <div
        v-if="watchStore.groupedRules.length"
        class="watch-groups-list"
      >
        <div
          v-for="bucket in watchStore.groupedRules"
          :key="bucket.group || '__ungrouped__'"
          class="watch-group-card"
        >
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
                    @click="prepareGroupTargets(bucket.group, bucket.rules)"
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
                    :options="groupTargetOptions(bucket.rules)"
                    placeholder="输入或选择目标分支"
                    tag
                    :value="groupTargetsDraft[bucket.group] || []"
                    @update:value="groupTargetsDraft[bucket.group] = $event"
                  />
                  <div class="group-targets-footer">
                    <n-button
                      type="primary"
                      @click="onApplyGroupTargets(bucket.group)"
                    >
                      应用到整组
                    </n-button>
                  </div>
                </div>
              </n-popover>
              <button
                class="watch-group-btn"
                type="button"
                @click="onToggleGroup(bucket.group, bucket.enabledCount < bucket.rules.length)"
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

                <div
                  class="watch-rule-path wb-mono wb-ellipsis"
                  :title="rule.localPath"
                >
                  {{ rule.localPath }}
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
                    {{ rule.mergeStyle }}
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
                    v-if="watchStore.latestEventForRule(rule.id)?.summary"
                    class="watch-view-result-btn"
                    type="button"
                    @click="onOpenRuleResult(rule.id)"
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
                  @click="watchStore.toggleRule(rule, !rule.enabled)"
                >
                  <span class="watch-switch-thumb" />
                </button>
                <button
                  aria-label="编辑规则"
                  class="watch-icon-btn"
                  title="编辑"
                  type="button"
                  @click="openEditForm(rule)"
                >
                  <AppIcon
                    name="edit"
                    :size="13"
                  />
                </button>
                <button
                  aria-label="删除规则"
                  class="watch-icon-btn is-danger"
                  title="删除"
                  type="button"
                  @click="onDeleteRule(rule)"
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
      </div>

      <div
        v-else-if="!formOpen"
        class="watch-empty"
      >
        <AppIcon
          name="radar"
          :size="24"
        />
        <div class="watch-empty-title">
          尚未配置本地监听项目
        </div>
        <div class="watch-empty-sub">
          添加本地 Git 仓库后，每次执行 <code class="wb-mono">git push</code> 将自动触发合并到所选目标分支（如 dev、test），支持分组统一管理。
        </div>
        <n-button
          type="primary"
          @click="openCreateForm"
        >
          立即添加本地项目
        </n-button>
      </div>
    </div>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import type {
  AutoMergeEventPayload,
  GitWatchRule,
  GitWatchRuleStatus,
  WatchMergeStyle,
} from '../../shared/cnb/types'
import {
  inspectLocalGitDir,
  listBranches,
  pickDirectory,
} from '../ipc/bridge'
import { useAuthStore } from '../store/auth'
import { formatRelativeTime } from '../store/merge'
import { useProjectsStore } from '../store/projects'
import { useWatchStore } from '../store/watch'
import {
  NAlert,
  NButton,
  NCheckbox,
  NInput,
  NModal,
  NPopover,
  NRadioButton,
  NRadioGroup,
  NSelect,
  useMessage,
} from '../ui/naive'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', val: boolean): void
  (e: 'open-result', event: AutoMergeEventPayload): void
}>()

const auth = useAuthStore()
const projects = useProjectsStore()
const watchStore = useWatchStore()
const message = useMessage()

const modalStyle = { width: 'min(760px, 94vw)' }

const formOpen = ref(false)
const editingId = ref<string | null>(null)
const inspecting = ref(false)
const inspectHint = ref('')
const inspectError = ref(false)
const branchesLoading = ref(false)
const fetchedBranches = ref<string[]>([])
const saving = ref(false)
const formError = ref('')

const form = reactive({
  localPath: '',
  repo: '',
  name: '',
  group: '',
  remoteName: 'origin',
  targets: ['dev', 'test'] as string[],
  mergeStyle: 'merge' as WatchMergeStyle,
  prefixText: '',
  notifyOnSuccess: false,
  enabled: true,
})

const groupTargetsDraft = reactive<Record<string, string[]>>({})

const repoOptions = computed(() => {
  const seen = new Set<string>()
  const opts: Array<{ label: string; value: string }> = []
  for (const item of projects.items) {
    if (!item.id || seen.has(item.id)) continue
    seen.add(item.id)
    opts.push({ label: item.display || item.id, value: item.id })
  }
  if (form.repo && !seen.has(form.repo)) {
    opts.unshift({ label: form.repo, value: form.repo })
  }
  return opts
})

const targetBranchOptions = computed(() => {
  const seen = new Set<string>()
  const merged = ['dev', 'test', 'gray', ...fetchedBranches.value, ...form.targets]
  const out: Array<{ label: string; value: string }> = []
  for (const b of merged) {
    const clean = String(b || '').trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push({ label: clean, value: clean })
  }
  return out
})

function groupTargetOptions(rules: GitWatchRule[]) {
  const seen = new Set<string>()
  const names = ['dev', 'test', 'gray', ...rules.flatMap((r) => r.targets)]
  const out: Array<{ label: string; value: string }> = []
  for (const n of names) {
    const clean = String(n || '').trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push({ label: clean, value: clean })
  }
  return out
}

function resetForm() {
  editingId.value = null
  form.localPath = ''
  form.repo = ''
  form.name = ''
  form.group = ''
  form.remoteName = 'origin'
  form.targets = ['dev', 'test']
  form.mergeStyle = 'merge'
  form.prefixText = ''
  form.notifyOnSuccess = false
  form.enabled = true
  inspectHint.value = ''
  inspectError.value = false
  formError.value = ''
  fetchedBranches.value = []
}

function openCreateForm() {
  resetForm()
  formOpen.value = true
}

function openEditForm(rule: GitWatchRule) {
  editingId.value = rule.id
  form.localPath = rule.localPath
  form.repo = rule.repo
  form.name = rule.name
  form.group = rule.group || ''
  form.remoteName = rule.remoteName || 'origin'
  form.targets = [...rule.targets]
  form.mergeStyle = rule.mergeStyle || 'merge'
  form.prefixText = (rule.sourceBranchPrefixes || []).join(', ')
  form.notifyOnSuccess = Boolean(rule.notifyOnSuccess)
  form.enabled = rule.enabled
  inspectHint.value = ''
  inspectError.value = false
  formError.value = ''
  formOpen.value = true
  if (rule.repo) {
    void loadRepoBranches(rule.repo)
  }
}

function closeForm() {
  formOpen.value = false
  formError.value = ''
}

function setDefaultTargets() {
  form.targets = ['dev', 'test']
}

async function loadRepoBranches(repo: string) {
  const clean = String(repo || '').trim()
  if (!clean || !auth.connected) {
    fetchedBranches.value = []
    return
  }
  branchesLoading.value = true
  try {
    const res = await listBranches({ repo: clean })
    fetchedBranches.value = Array.isArray(res?.branches) ? res.branches : []
  } catch {
    fetchedBranches.value = []
  } finally {
    branchesLoading.value = false
  }
}

function onRepoChange(val: string | null) {
  const repo = String(val || '').trim()
  form.repo = repo
  if (!form.name && repo) {
    form.name = repo.split('/').pop() || repo
  }
  void loadRepoBranches(repo)
}

async function onPickDirectory() {
  try {
    const picked = await pickDirectory()
    if (picked.canceled || !picked.path) return
    form.localPath = picked.path
    await inspectCurrentPath()
  } catch {
    inspectError.value = true
    inspectHint.value = '无法打开系统目录选择器，请手动粘贴本地路径'
  }
}

async function onLocalPathBlur() {
  if (form.localPath.trim() && !form.repo.trim()) {
    await inspectCurrentPath()
  }
}

async function inspectCurrentPath() {
  const p = form.localPath.trim()
  if (!p) return
  inspecting.value = true
  inspectHint.value = ''
  inspectError.value = false
  try {
    const info = await inspectLocalGitDir({ localPath: p })
    if (!info.ok) {
      inspectError.value = true
      inspectHint.value = info.error || '未能识别为有效的 Git 仓库'
      return
    }
    if (info.remoteName) form.remoteName = info.remoteName
    if (info.repo) {
      form.repo = info.repo
      form.name = info.name || info.repo.split('/').pop() || form.name
      void loadRepoBranches(info.repo)
    } else if (info.name && !form.name) {
      form.name = info.name
    }
    const detail = [
      info.repo ? `已识别仓库 ${info.repo}` : '已识别 Git 目录（请手动选择 CNB 仓库）',
      info.remoteName ? `remote: ${info.remoteName}` : '',
      info.currentBranch ? `当前分支: ${info.currentBranch}` : '',
    ]
      .filter(Boolean)
      .join(' · ')
    inspectError.value = !info.repo
    inspectHint.value = detail
  } catch (e) {
    inspectError.value = true
    inspectHint.value =
      e instanceof Error ? e.message : '识别本地目录失败，请确认路径有效'
  } finally {
    inspecting.value = false
  }
}

function parsePrefixes(raw: string): string[] | undefined {
  const list = raw
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
  return list.length > 0 ? Array.from(new Set(list)) : undefined
}

async function onSubmitForm() {
  formError.value = ''
  const localPath = form.localPath.trim()
  const repo = form.repo.trim()
  const targets = Array.from(
    new Set(form.targets.map((t) => String(t || '').trim()).filter(Boolean)),
  )
  if (!localPath) {
    formError.value = '请选择或填写本地 Git 项目目录'
    return
  }
  if (!repo) {
    formError.value = '请选择或填写对应的 CNB 仓库路径（如 org/repo）'
    return
  }
  if (targets.length === 0) {
    formError.value = '请至少选择一个自动合并目标分支（例如 dev、test）'
    return
  }

  saving.value = true
  try {
    const name = form.name.trim() || repo.split('/').pop() || repo
    const res = await watchStore.saveRule({
      id: editingId.value || undefined,
      localPath,
      repo,
      name,
      group: form.group.trim(),
      enabled: editingId.value ? form.enabled : true,
      remoteName: form.remoteName.trim() || 'origin',
      targets,
      sourceBranchPrefixes: parsePrefixes(form.prefixText),
      mergeStyle: form.mergeStyle,
      notifyOnSuccess: form.notifyOnSuccess,
    })
    if (!res.ok) {
      formError.value = res.error || '保存失败'
      return
    }
    message.success(editingId.value ? '已更新监听规则' : '已添加并启用本地 Push 监听')
    closeForm()
  } finally {
    saving.value = false
  }
}

function prepareGroupTargets(group: string, rules: GitWatchRule[]) {
  const initial = rules[0]?.targets ? [...rules[0].targets] : ['dev', 'test']
  groupTargetsDraft[group] = initial
}

async function onApplyGroupTargets(group: string) {
  const targets = groupTargetsDraft[group] || []
  if (!targets.length) {
    message.warning('请至少保留一个目标分支')
    return
  }
  await watchStore.applyGroupTargets(group, targets)
  message.success(`已将分组「${group}」的目标分支同步为 ${targets.join('、')}`)
}

async function onToggleGroup(group: string, enabled: boolean) {
  await watchStore.toggleGroup(group, enabled)
  message.success(
    `${group ? `分组「${group}」` : '未分组项目'}已全部${enabled ? '启用' : '暂停'}`,
  )
}

async function onDeleteRule(rule: GitWatchRule) {
  const ok = await watchStore.removeRule(rule.id)
  if (ok) {
    if (editingId.value === rule.id) closeForm()
    message.success(`已移除「${rule.name}」的监听规则`)
  }
}

function ruleDotClass(rule: GitWatchRule): string {
  if (rule.lastStatus === 'running' || watchStore.runningRuleIds.includes(rule.id)) {
    return 'is-running'
  }
  if (!rule.enabled) return 'is-off'
  if (rule.lastStatus === 'conflict') return 'is-warn'
  if (rule.lastStatus === 'failure') return 'is-err'
  return 'is-on'
}

function statusFallbackText(status: GitWatchRuleStatus): string {
  if (status === 'running') return '正在自动合并...'
  if (status === 'success') return '最近一次自动合并成功'
  if (status === 'conflict') return '最近一次自动合并存在冲突'
  if (status === 'failure') return '最近一次自动合并失败'
  return '最近一次无变更跳过'
}

function onOpenRuleResult(ruleId: string) {
  const ev = watchStore.latestEventForRule(ruleId)
  if (!ev) return
  emit('open-result', ev)
}

watch(
  () => props.show,
  (visible) => {
    if (visible) {
      watchStore.clearUnreadFailure()
      void watchStore.loadRules()
    } else {
      closeForm()
    }
  },
)
</script>

<style scoped>
.watch-modal-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: min(74vh, 660px);
  overflow-y: auto;
  padding-right: 2px;
}

.watch-intro-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: var(--wb-radius-md);
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-sunken);
}

.watch-intro-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.watch-intro-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.watch-intro-sub {
  font-size: 11.5px;
  color: var(--wb-text-3);
}

.watch-intro-actions {
  flex: 0 0 auto;
}

.watch-form-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: var(--wb-radius-md);
  border: 1px solid var(--wb-accent-border);
  background-color: var(--wb-bg-sunken);
}

.watch-form-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.watch-form-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.watch-close-form-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: var(--wb-radius-sm);
  background: transparent;
  color: var(--wb-text-3);
  cursor: pointer;
}

.watch-close-form-btn:hover {
  background-color: var(--wb-row-hover);
  color: var(--wb-text-1);
}

.watch-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.watch-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.watch-field.is-full {
  grid-column: 1 / -1;
}

.watch-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.watch-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--wb-text-2);
}

.watch-quick-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.watch-text-btn {
  border: none;
  background: transparent;
  padding: 0;
  color: var(--wb-accent-text);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.watch-text-btn:hover {
  text-decoration: underline;
}

.watch-path-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.watch-path-input {
  flex: 1 1 auto;
  min-width: 0;
}

.watch-field-hint {
  font-size: 11.5px;
  line-height: 1.4;
}

.watch-field-hint.is-ok {
  color: var(--wb-success);
}

.watch-field-hint.is-error {
  color: var(--wb-warning);
}

.watch-field-hint.is-muted {
  color: var(--wb-text-3);
}

.watch-group-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 2px;
}

.watch-chips-label {
  font-size: 11px;
  color: var(--wb-text-3);
}

.watch-group-chip {
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-elevated);
  color: var(--wb-text-2);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  transition:
    border-color var(--wb-transition),
    background-color var(--wb-transition),
    color var(--wb-transition);
}

.watch-group-chip:hover,
.watch-group-chip.is-active {
  border-color: var(--wb-accent-border);
  background-color: var(--wb-accent-soft);
  color: var(--wb-accent-text);
}

.watch-notify-row {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.watch-form-error {
  font-size: 12px;
  color: var(--wb-danger);
}

.watch-form-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
}

.watch-groups-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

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
    background-color var(--wb-transition);
}

.watch-group-btn:hover {
  border-color: var(--wb-accent-border);
  color: var(--wb-text-1);
  background-color: var(--wb-accent-hover);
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
  font-size: 11.5px;
  color: var(--wb-text-3);
}

.watch-remote-pill {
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
    border-color var(--wb-transition);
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
  transition: transform 160ms var(--wb-ease-out);
}

.watch-switch.is-on .watch-switch-thumb {
  transform: translateX(15px);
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
    color var(--wb-transition);
}

.watch-icon-btn:hover {
  background-color: var(--wb-row-hover);
  color: var(--wb-text-1);
}

.watch-icon-btn.is-danger:hover {
  background-color: var(--wb-danger-soft);
  color: var(--wb-danger);
}

.watch-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  padding: 30px 20px;
  border-radius: var(--wb-radius-md);
  border: 1px dashed var(--wb-border-strong);
  color: var(--wb-text-3);
}

.watch-empty-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.watch-empty-sub {
  max-width: 460px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--wb-text-3);
}

@media (max-width: 640px) {
  .watch-form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
