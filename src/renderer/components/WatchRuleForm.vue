<template>
  <n-collapse-transition :show="show">
    <section
      v-if="show"
      class="watch-form-card"
    >
      <div class="watch-form-head">
        <div class="watch-form-head-left">
          <span class="watch-form-title">
            {{ editingId ? '编辑监听项目' : '添加本地监听项目' }}
          </span>
          <button
            v-if="!editingId && canFillFromWorkbench"
            class="watch-fill-btn"
            title="带入主工作台当前选中的 CNB 仓库与目标分支"
            type="button"
            @click="fillFromWorkbench"
          >
            带入当前工作台
          </button>
        </div>
        <button
          aria-label="关闭表单"
          class="watch-close-form-btn"
          type="button"
          @click="emit('close')"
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
            v-if="existingGroups.length"
            class="watch-group-chips"
          >
            <span class="watch-chips-label">已有分组：</span>
            <button
              v-for="g in existingGroups"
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
        <n-button @click="emit('close')">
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
  </n-collapse-transition>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import type { GitWatchRule, WatchMergeStyle } from '../../shared/cnb/types'
import {
  inspectLocalGitDir,
  listBranches,
  pickDirectory,
} from '../ipc/bridge'
import { useAuthStore } from '../store/auth'
import { useMergeStore } from '../store/merge'
import { useProjectsStore } from '../store/projects'
import {
  NButton,
  NCheckbox,
  NCollapseTransition,
  NInput,
  NRadioButton,
  NRadioGroup,
  NSelect,
} from '../ui/naive'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  show: boolean
  editingRule: GitWatchRule | null
  existingGroups: string[]
  saving: boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (
    e: 'submit',
    payload: {
      id?: string
      localPath: string
      repo: string
      name: string
      group: string
      enabled: boolean
      remoteName: string
      targets: string[]
      sourceBranchPrefixes?: string[]
      mergeStyle: WatchMergeStyle
      notifyOnSuccess: boolean
    },
  ): void
}>()

const auth = useAuthStore()
const projects = useProjectsStore()
const merge = useMergeStore()

const inspecting = ref(false)
const inspectHint = ref('')
const inspectError = ref(false)
const branchesLoading = ref(false)
const fetchedBranches = ref<string[]>([])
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

const editingId = computed(() => props.editingRule?.id || null)

const canFillFromWorkbench = computed(() => Boolean(projects.selectedRepo))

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

function resetForm() {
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

function hydrateFromRule(rule: GitWatchRule) {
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
  if (rule.repo) {
    void loadRepoBranches(rule.repo)
  }
}

watch(
  [() => props.show, () => props.editingRule],
  ([visible, rule]) => {
    if (!visible) return
    if (rule) hydrateFromRule(rule)
    else resetForm()
  },
  { immediate: true },
)

function fillFromWorkbench() {
  if (!projects.selectedRepo) return
  form.repo = projects.selectedRepo
  form.name = projects.selectedRepo.split('/').pop() || projects.selectedRepo
  if (merge.selectedTargets.length > 0) {
    form.targets = [...merge.selectedTargets]
  }
  form.mergeStyle = merge.mergeStyle
  void loadRepoBranches(projects.selectedRepo)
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
    // 传 skipSort: true，避免打断主工作台正在进行的后台提交时间排序
    const res = await listBranches({ repo: clean, skipSort: true })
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

function onSubmitForm() {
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
  const name = form.name.trim() || repo.split('/').pop() || repo
  emit('submit', {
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
}

defineExpose({
  setError(msg: string) {
    formError.value = msg
  },
})
</script>

<style scoped>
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
  gap: 8px;
}

.watch-form-head-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.watch-form-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.watch-fill-btn {
  border: 1px solid var(--wb-accent-border);
  background-color: var(--wb-accent-soft);
  color: var(--wb-accent-text);
  border-radius: 999px;
  padding: 1px 8px;
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition:
    background-color var(--wb-transition),
    transform 120ms var(--wb-ease-out);
}

.watch-fill-btn:hover {
  background-color: var(--wb-accent-active);
}

.watch-fill-btn:active {
  transform: scale(0.96);
}

.watch-fill-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--wb-accent-ring);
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
  transition:
    background-color var(--wb-transition),
    color var(--wb-transition),
    transform 120ms var(--wb-ease-out);
}

.watch-close-form-btn:hover {
  background-color: var(--wb-row-hover);
  color: var(--wb-text-1);
}

.watch-close-form-btn:active {
  transform: scale(0.94);
}

.watch-close-form-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--wb-accent-ring);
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
    color var(--wb-transition),
    transform 120ms var(--wb-ease-out);
}

.watch-group-chip:hover,
.watch-group-chip.is-active {
  border-color: var(--wb-accent-border);
  background-color: var(--wb-accent-soft);
  color: var(--wb-accent-text);
}

.watch-group-chip:active {
  transform: scale(0.96);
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

@media (max-width: 640px) {
  .watch-form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
