<template>
  <header
    class="app-header-shell"
    :class="{ 'is-mac': isMac }"
  >
    <div class="header-bar">
      <div class="header-brand">
        <div class="brand-logo-wrap">
          <img
            alt="CNB Tools"
            class="brand-logo"
            src="/icon.png"
          >
        </div>
        <div class="brand-meta">
          <span class="brand-name">CNB Merge</span>
          <UpdatePopover
            :current-version="currentVersion"
            :has-update="hasUpdate"
            :installing-update="installingUpdate"
            :latest-version="latestVersion"
            :merge-running="mergeRunning"
            :release-notes="releaseNotes"
            :update-checking="updateChecking"
            :update-download-error="updateDownloadError"
            :update-download-percent="updateDownloadPercent"
            :update-download-phase="updateDownloadPhase"
            :update-error="updateError"
            @check-update="emit('check-update')"
            @download-update="emit('download-update')"
            @install-update="emit('install-update')"
            @open-release="emit('open-release')"
          />
        </div>
      </div>

      <div class="header-actions no-drag">
        <div
          v-if="isWindows"
          class="win-close-pref"
        >
          <span class="win-close-label">关闭窗口时</span>
          <div class="win-close-select">
            <n-select
              :options="closeActionOptions"
              :value="closeAction"
              @update:value="emit('update:closeAction', $event)"
            />
          </div>
        </div>

        <button
          aria-label="本地项目 Push 监听"
          class="watch-trigger-btn"
          :class="{
            'is-active': watchEnabledCount > 0,
            'is-running': watchRunning,
            'has-alert': watchHasAlert,
          }"
          title="本地项目 Push 监听（自动合并到可选目标分支）"
          type="button"
          @click="emit('open-watch')"
        >
          <AppIcon
            name="radar"
            :size="14"
          />
          <span class="watch-trigger-label">本地监听</span>
          <span
            v-if="watchEnabledCount > 0"
            class="watch-trigger-count wb-mono"
          >{{ watchEnabledCount }}</span>
          <span
            v-if="watchHasAlert"
            aria-hidden="true"
            class="wb-dot-badge is-danger watch-corner-dot"
          />
          <span
            v-else-if="watchRunning"
            aria-hidden="true"
            class="wb-dot-badge is-accent watch-corner-dot"
          />
        </button>

        <ShortcutHelpPopover
          :is-windows="isWindows"
          :show="shortcutHelpOpen"
          @update:show="emit('update:shortcutHelpOpen', $event)"
        />

        <MergeHistoryPopover
          :history="history"
          :selected-repo="selectedRepo"
          @apply-history="emit('apply-history', $event)"
          @clear-history="emit('clear-history')"
        />

        <button
          :aria-label="themeTooltip"
          class="header-icon-btn"
          :title="themeTooltip"
          type="button"
          @click="emit('cycle-theme')"
        >
          <Transition
            mode="out-in"
            name="wb-icon-swap"
          >
            <AppIcon
              :key="themeIcon"
              :name="themeIcon"
              :size="15"
            />
          </Transition>
        </button>

        <button
          :aria-expanded="isAuthExpanded"
          class="account-pill"
          :class="{ 'is-connected': auth.connected, 'is-open': isAuthExpanded }"
          type="button"
          @click="emit('update:isAuthExpanded', !isAuthExpanded)"
        >
          <span
            class="status-dot"
            :class="auth.connected ? 'is-online' : 'is-offline'"
          />
          <span class="account-pill-label">
            <template v-if="auth.connected">
              {{ auth.userName || '已连接' }}
            </template>
            <template v-else>
              未连接
            </template>
          </span>
          <span
            v-if="auth.connected && projectCount > 0"
            class="account-pill-count wb-mono"
          >
            {{ projectCount }}
          </span>
          <span class="account-pill-sep" />
          <span class="account-pill-toggle">
            {{ isAuthExpanded ? '收起' : '配置' }}
          </span>
          <AppIcon
            class="account-chevron"
            :class="{ rotated: isAuthExpanded }"
            name="chevron-down"
            :size="13"
          />
        </button>
      </div>
    </div>

    <AuthDrawer
      :auth-tab="authTab"
      :projects-loading="projectsLoading"
      :show="isAuthExpanded"
      @update:auth-tab="emit('update:authTab', $event)"
    />
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useAuthStore } from '../store/auth'
import type { MergeHistoryEntry } from '../store/merge'
import type { CloseAction } from '../ipc/bridge'
import type { ThemeMode } from '../ui/theme'
import { NSelect } from '../ui/naive'
import AppIcon, { type AppIconName } from './AppIcon.vue'
import AuthDrawer from './AuthDrawer.vue'
import MergeHistoryPopover from './MergeHistoryPopover.vue'
import ShortcutHelpPopover from './ShortcutHelpPopover.vue'
import UpdatePopover from './UpdatePopover.vue'

const props = withDefaults(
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
    isAuthExpanded: boolean
    authTab: 'login' | 'token'
    projectCount: number
    projectsLoading: boolean
    isWindows: boolean
    isMac?: boolean
    closeAction: CloseAction
    closeActionOptions: Array<{ label: string; value: CloseAction }>
    themeMode: ThemeMode
    history?: MergeHistoryEntry[]
    releaseNotes?: string
    mergeRunning?: boolean
    watchEnabledCount?: number
    watchRunning?: boolean
    watchHasAlert?: boolean
    selectedRepo?: string
    shortcutHelpOpen?: boolean
  }>(),
  {
    isMac: false,
    history: () => [],
    releaseNotes: '',
    mergeRunning: false,
    watchEnabledCount: 0,
    watchRunning: false,
    watchHasAlert: false,
    selectedRepo: '',
    shortcutHelpOpen: false,
  },
)

const emit = defineEmits<{
  (e: 'update:isAuthExpanded', val: boolean): void
  (e: 'update:authTab', val: 'login' | 'token'): void
  (e: 'update:closeAction', val: CloseAction): void
  (e: 'update:shortcutHelpOpen', val: boolean): void
  (e: 'check-update'): void
  (e: 'download-update'): void
  (e: 'install-update'): void
  (e: 'open-release'): void
  (e: 'cycle-theme'): void
  (e: 'apply-history', item: MergeHistoryEntry): void
  (e: 'clear-history'): void
  (e: 'open-watch'): void
}>()

const auth = useAuthStore()

const themeIcon = computed<AppIconName>(() => {
  if (props.themeMode === 'dark') return 'moon'
  if (props.themeMode === 'light') return 'sun'
  return 'monitor'
})

const themeTooltip = computed(() => {
  if (props.themeMode === 'dark') return '外观：深色（点击切换为浅色）'
  if (props.themeMode === 'light') return '外观：浅色（点击切换为跟随系统）'
  return '外观：跟随系统（点击切换为深色）'
})
</script>

<style scoped>
.app-header-shell {
  flex: 0 0 auto;
  border-radius: var(--wb-radius-lg);
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-elevated);
  box-shadow: var(--wb-shadow-shell);
  overflow: hidden;
}

.app-header-shell.is-mac {
  border-radius: 0;
  border-left: none;
  border-right: none;
  border-top: none;
  box-shadow: none;
}

.app-header-shell.is-mac .header-bar {
  min-height: 44px;
  padding: 6px 16px 6px 82px;
  -webkit-app-region: drag;
}

.no-drag {
  -webkit-app-region: no-drag;
}

.header-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 46px;
  padding: 6px 14px;
}

.header-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.brand-logo-wrap {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  overflow: hidden;
  flex: 0 0 auto;
  box-shadow: 0 0 0 1px var(--wb-border);
}

.brand-logo {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.brand-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}

.brand-name {
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--wb-text-1);
  user-select: none;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.win-close-pref {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-right: 4px;
}

.win-close-label {
  font-size: 12px;
  color: var(--wb-text-3);
  white-space: nowrap;
}

.win-close-select {
  width: 146px;
}

.watch-trigger-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 9px;
  border-radius: var(--wb-radius-sm);
  border: 1px solid var(--wb-border);
  background-color: transparent;
  color: var(--wb-text-2);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition:
    background-color var(--wb-transition),
    border-color var(--wb-transition),
    color var(--wb-transition),
    transform 140ms var(--wb-ease-out);
}

.watch-trigger-btn:hover {
  background-color: var(--wb-row-hover);
  border-color: var(--wb-border-strong);
  color: var(--wb-text-1);
}

.watch-trigger-btn:active {
  transform: scale(0.97);
}

.watch-trigger-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--wb-accent-ring);
}

.watch-trigger-btn.is-active {
  border-color: var(--wb-accent-border);
  background-color: var(--wb-accent-soft);
  color: var(--wb-accent-text);
}

.watch-trigger-btn.is-running {
  box-shadow: 0 0 0 2px var(--wb-accent-ring);
  animation: wb-pulse 1.5s ease-in-out infinite;
}

.watch-trigger-btn.has-alert {
  border-color: var(--wb-danger-border);
}

.watch-corner-dot {
  top: 2px;
  right: 2px;
}

.watch-trigger-label {
  white-space: nowrap;
}

.watch-trigger-count {
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background-color: var(--wb-bg-elevated);
  color: var(--wb-accent-text);
  font-size: 10.5px;
  line-height: 16px;
  text-align: center;
}

.header-icon-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: var(--wb-radius-sm);
  border: 1px solid var(--wb-border);
  background-color: transparent;
  color: var(--wb-text-2);
  cursor: pointer;
  transition:
    background-color var(--wb-transition),
    border-color var(--wb-transition),
    color var(--wb-transition),
    transform 140ms var(--wb-ease-out);
}

.header-icon-btn:active {
  transform: scale(0.96);
}

.header-icon-btn:hover {
  background-color: var(--wb-row-hover);
  border-color: var(--wb-border-strong);
  color: var(--wb-text-1);
}

.header-icon-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--wb-accent-ring);
}

.account-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-sunken);
  color: var(--wb-text-1);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition:
    background-color var(--wb-transition),
    border-color var(--wb-transition),
    transform 140ms var(--wb-ease-out);
}

.account-pill:active {
  transform: scale(0.97);
}

.account-pill:hover,
.account-pill.is-open {
  border-color: var(--wb-accent-border);
  background-color: var(--wb-accent-hover);
}

.account-pill:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--wb-accent-ring);
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex: 0 0 auto;
}

.status-dot.is-online {
  background-color: var(--wb-success);
  box-shadow: 0 0 0 3px var(--wb-success-soft);
}

.status-dot.is-offline {
  background-color: var(--wb-text-3);
}

.account-pill-label {
  font-weight: 500;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.account-pill-count {
  padding: 1px 6px;
  border-radius: 999px;
  background-color: var(--wb-bg-subtle);
  color: var(--wb-text-2);
  font-size: 11px;
}

.account-pill-sep {
  width: 1px;
  height: 12px;
  background-color: var(--wb-border);
}

.account-pill-toggle {
  color: var(--wb-accent-text);
  font-weight: 500;
}

.account-chevron {
  color: var(--wb-text-3);
  transition: transform var(--wb-transition);
}

.account-chevron.rotated {
  transform: rotate(180deg);
}

.wb-icon-swap-enter-active {
  transition:
    opacity 140ms var(--wb-ease-out),
    transform 140ms var(--wb-ease-out),
    filter 140ms var(--wb-ease-out);
}

.wb-icon-swap-leave-active {
  transition:
    opacity 90ms var(--wb-ease-out),
    transform 90ms var(--wb-ease-out),
    filter 90ms var(--wb-ease-out);
}

.wb-icon-swap-enter-from {
  opacity: 0;
  transform: rotate(-18deg) scale(0.92);
  filter: blur(2px);
}

.wb-icon-swap-leave-to {
  opacity: 0;
  transform: rotate(16deg) scale(0.92);
  filter: blur(2px);
}
</style>
