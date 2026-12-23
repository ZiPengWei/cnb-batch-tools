<template>
  <n-popover
    placement="bottom-start"
    trigger="click"
  >
    <template #trigger>
      <button
        class="version-pill wb-mono no-drag"
        :class="{ 'has-update': hasUpdate }"
        type="button"
      >
        <span>v{{ currentVersion || '?' }}</span>
        <span
          v-if="hasUpdate"
          aria-hidden="true"
          class="version-update-dot"
        />
      </button>
    </template>
    <div class="update-popover">
      <n-space vertical>
        <div class="update-pop-head">
          <span class="update-pop-title">应用版本</span>
          <span class="update-pop-ver wb-mono">v{{ currentVersion || '?' }}</span>
        </div>
        <n-space
          v-if="updateChecking"
          align="center"
        >
          <n-spin />
          <n-text depth="3">
            正在检查更新...
          </n-text>
        </n-space>
        <template v-else-if="hasUpdate">
          <div class="update-new-banner">
            <n-text type="warning">
              发现新版本 v{{ latestVersion }}
            </n-text>
          </div>
          <div
            v-if="releaseNotes.trim()"
            class="update-notes-box"
          >
            {{ releaseNotes.trim() }}
          </div>
          <template v-if="updateDownloadPhase === 'downloading'">
            <n-progress
              :border-radius="6"
              :height="12"
              indicator-placement="inside"
              :percentage="updateDownloadPercent"
              processing
              type="line"
            />
            <n-text depth="3">
              正在下载更新… {{ updateDownloadPercent }}%
            </n-text>
          </template>
          <template v-else-if="updateDownloadPhase === 'downloaded'">
            <n-button
              block
              :disabled="installingUpdate || mergeRunning"
              :loading="installingUpdate"
              type="success"
              @click="emit('install-update')"
            >
              重启并安装
            </n-button>
            <n-text depth="3">
              {{
                mergeRunning
                  ? '合并进行中，请等待合并完成后再重启安装'
                  : '已就绪，点击后自动替换并重启'
              }}
            </n-text>
          </template>
          <n-button
            v-else
            block
            type="primary"
            @click="emit('download-update')"
          >
            下载并自动安装
          </n-button>
          <n-text
            v-if="updateDownloadPhase === 'error'"
            type="error"
          >
            {{ updateDownloadError }}
          </n-text>
          <n-button
            text
            type="primary"
            @click="emit('open-release')"
          >
            前往 Release 页下载
          </n-button>
        </template>
        <template v-else-if="updateError">
          <n-text depth="3">
            {{ updateError }}
          </n-text>
          <n-button
            secondary
            @click="emit('check-update')"
          >
            重试
          </n-button>
        </template>
        <n-text
          v-else
          depth="3"
        >
          已是最新版本
        </n-text>
        <n-button
          :disabled="updateChecking"
          text
          @click="emit('check-update')"
        >
          检查更新
        </n-button>
      </n-space>
    </div>
  </n-popover>
</template>

<script setup lang="ts">
import {
  NButton,
  NPopover,
  NProgress,
  NSpace,
  NSpin,
  NText,
} from '../ui/naive'

withDefaults(
  defineProps<{
    currentVersion: string
    latestVersion: string
    hasUpdate: boolean
    updateChecking: boolean
    updateError: string
    updateDownloadPhase: 'idle' | 'downloading' | 'downloaded' | 'error'
    updateDownloadPercent: number
    updateDownloadError: string
    installingUpdate: boolean
    releaseNotes?: string
    mergeRunning?: boolean
  }>(),
  {
    releaseNotes: '',
    mergeRunning: false,
  },
)

const emit = defineEmits<{
  (e: 'check-update'): void
  (e: 'download-update'): void
  (e: 'install-update'): void
  (e: 'open-release'): void
}>()
</script>

<style scoped>
.version-pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 21px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-subtle);
  color: var(--wb-text-2);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  transition:
    border-color var(--wb-transition),
    color var(--wb-transition),
    background-color var(--wb-transition),
    transform 140ms var(--wb-ease-out);
}

.version-pill:active {
  transform: scale(0.97);
}

.version-pill:hover {
  border-color: var(--wb-accent-border);
  color: var(--wb-accent-text);
  background-color: var(--wb-accent-soft);
}

.version-pill.has-update {
  border-color: var(--wb-warning-border);
  color: var(--wb-warning);
  background-color: var(--wb-warning-soft);
}

.version-update-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background-color: var(--wb-warning);
  flex: 0 0 auto;
}

.update-popover {
  width: 268px;
}

.update-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--wb-divider);
}

.update-pop-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.update-pop-ver {
  font-size: 12px;
  color: var(--wb-text-2);
}

.update-new-banner {
  padding: 6px 10px;
  border-radius: var(--wb-radius-sm);
  background-color: var(--wb-warning-soft);
  border: 1px solid var(--wb-warning-border);
  font-size: 12px;
}

.update-notes-box {
  max-height: 140px;
  overflow-y: auto;
  padding: 8px 10px;
  border-radius: var(--wb-radius-sm);
  border: 1px solid var(--wb-divider);
  background-color: var(--wb-bg-sunken);
  color: var(--wb-text-2);
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
