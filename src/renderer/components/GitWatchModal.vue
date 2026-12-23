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

      <WatchRuleForm
        ref="formRef"
        :editing-rule="editingRule"
        :existing-groups="watchStore.existingGroups"
        :saving="saving"
        :show="formOpen"
        @close="closeForm"
        @submit="onSubmitForm"
      />

      <div
        v-if="watchStore.groupedRules.length"
        class="watch-groups-list"
      >
        <WatchRuleGroupCard
          v-for="bucket in watchStore.groupedRules"
          :key="bucket.group || '__ungrouped__'"
          :bucket="bucket"
          :has-event-summary="hasEventSummary"
          :running-rule-ids="watchStore.runningRuleIds"
          @apply-group-targets="onApplyGroupTargets"
          @delete-rule="onDeleteRule"
          @edit-rule="openEditForm"
          @open-result="onOpenRuleResult"
          @toggle-group="onToggleGroup"
          @toggle-rule="(rule, enabled) => watchStore.toggleRule(rule, enabled)"
        />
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
import { ref, watch } from 'vue'
import type {
  AutoMergeEventPayload,
  GitWatchRule,
  GitWatchRuleInput,
} from '../../shared/cnb/types'
import { useAuthStore } from '../store/auth'
import { useWatchStore } from '../store/watch'
import { NAlert, NButton, NModal, useMessage } from '../ui/naive'
import AppIcon from './AppIcon.vue'
import WatchRuleForm from './WatchRuleForm.vue'
import WatchRuleGroupCard from './WatchRuleGroupCard.vue'

const props = defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', val: boolean): void
  (e: 'open-result', event: AutoMergeEventPayload): void
}>()

const auth = useAuthStore()
const watchStore = useWatchStore()
const message = useMessage()

const modalStyle = { width: 'min(760px, 94vw)' }

const formOpen = ref(false)
const editingRule = ref<GitWatchRule | null>(null)
const saving = ref(false)
const formRef = ref<InstanceType<typeof WatchRuleForm> | null>(null)

function openCreateForm() {
  editingRule.value = null
  formOpen.value = true
}

function openEditForm(rule: GitWatchRule) {
  editingRule.value = rule
  formOpen.value = true
}

function closeForm() {
  formOpen.value = false
  editingRule.value = null
}

async function onSubmitForm(payload: GitWatchRuleInput) {
  saving.value = true
  try {
    const isEdit = Boolean(payload.id)
    const res = await watchStore.saveRule(payload)
    if (!res.ok) {
      formRef.value?.setError(res.error || '保存失败')
      return
    }
    message.success(isEdit ? '已更新监听规则' : '已添加并启用本地 Push 监听')
    closeForm()
  } finally {
    saving.value = false
  }
}

async function onApplyGroupTargets(group: string, targets: string[]) {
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
    if (editingRule.value?.id === rule.id) closeForm()
    message.success(`已移除「${rule.name}」的监听规则`)
  }
}

function hasEventSummary(ruleId: string): boolean {
  return Boolean(watchStore.latestEventForRule(ruleId)?.summary)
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

.watch-groups-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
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
</style>
