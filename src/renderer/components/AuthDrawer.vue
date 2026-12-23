<template>
  <n-collapse-transition :show="show">
    <div
      v-if="show"
      class="auth-drawer no-drag"
    >
      <div class="auth-drawer-top">
        <div class="auth-drawer-title">
          <AppIcon
            name="key"
            :size="14"
          />
          <span>CNB 认证</span>
          <span
            v-if="auth.connected"
            class="auth-endpoint wb-mono"
          >
            {{ auth.baseUrl || 'https://cnb.cool' }}
          </span>
        </div>
        <div class="auth-drawer-tabs">
          <n-radio-group
            :value="authTab"
            @update:value="emit('update:authTab', $event)"
          >
            <n-radio-button value="login">
              网页登录
            </n-radio-button>
            <n-radio-button value="token">
              访问令牌
            </n-radio-button>
          </n-radio-group>
        </div>
      </div>

      <div class="auth-drawer-body">
        <template v-if="authTab === 'token'">
          <div class="token-grid">
            <label class="field-group">
              <span class="field-label">CNB API 地址</span>
              <n-input
                v-model:value="auth.baseUrl"
                placeholder="https://api.cnb.cool"
              />
            </label>
            <label class="field-group">
              <span class="field-label">访问令牌 (Access Token)</span>
              <n-input
                v-model:value="auth.token"
                placeholder="在 cnb.cool 个人设置中创建访问令牌"
                show-password-on="click"
                type="password"
              />
            </label>
          </div>
          <div class="auth-action-row">
            <div class="auth-action-left">
              <n-button
                :disabled="auth.loggingIn || auth.busy"
                :loading="auth.busy"
                type="primary"
                @click="auth.connect()"
              >
                {{ auth.busy ? '验证中...' : '使用令牌连接' }}
              </n-button>
              <n-checkbox v-model:checked="auth.rememberToken">
                记住令牌（系统钥匙串加密保存，网页登录不受此项影响）
              </n-checkbox>
            </div>
            <n-button
              v-if="auth.connected"
              :disabled="auth.loggingIn || auth.busy"
              quaternary
              type="error"
              @click="auth.logout()"
            >
              退出登录
            </n-button>
          </div>
        </template>

        <template v-else>
          <div class="auth-action-row">
            <div class="auth-action-left">
              <n-button
                :disabled="auth.loggingIn || auth.busy"
                :loading="auth.loggingIn"
                type="primary"
                @click="auth.connected ? auth.switchAccount() : auth.loginViaWeb()"
              >
                {{
                  auth.loggingIn
                    ? '等待登录...'
                    : auth.connected
                      ? '切换账号'
                      : '网页账号登录（推荐）'
                }}
              </n-button>
              <span class="auth-hint">
                弹出 CNB 登录窗口，无需创建令牌；登录状态自动加密保存，并支持仓库置顶双向同步。
              </span>
            </div>
            <n-button
              v-if="auth.connected"
              :disabled="auth.loggingIn || auth.busy"
              quaternary
              type="error"
              @click="auth.logout()"
            >
              退出登录
            </n-button>
          </div>
        </template>

        <div
          v-if="(auth.connected && projectsLoading) || auth.error"
          class="auth-feedback-row"
        >
          <div
            v-if="auth.connected && projectsLoading"
            class="auth-loading-hint"
          >
            <n-spin />
            <span>正在刷新项目列表...</span>
          </div>
          <span
            v-if="auth.error"
            :key="auth.error"
            class="auth-error-shake"
          >
            <n-text type="error">
              {{ auth.error }}
            </n-text>
          </span>
        </div>
      </div>
    </div>
  </n-collapse-transition>
</template>

<script setup lang="ts">
import { useAuthStore } from '../store/auth'
import {
  NButton,
  NCheckbox,
  NCollapseTransition,
  NInput,
  NRadioButton,
  NRadioGroup,
  NSpin,
  NText,
} from '../ui/naive'
import AppIcon from './AppIcon.vue'

defineProps<{
  show: boolean
  authTab: 'login' | 'token'
  projectsLoading: boolean
}>()

const emit = defineEmits<{
  (e: 'update:authTab', val: 'login' | 'token'): void
}>()

const auth = useAuthStore()
</script>

<style scoped>
.auth-drawer {
  border-top: 1px solid var(--wb-divider);
  background-color: var(--wb-bg-surface);
  padding: 12px 16px 14px;
}

.auth-drawer-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.auth-drawer-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.auth-endpoint {
  font-size: 11px;
  font-weight: 400;
  color: var(--wb-text-3);
  padding: 2px 7px;
  border-radius: 4px;
  background-color: var(--wb-bg-subtle);
}

.auth-drawer-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.token-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.field-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.field-label {
  font-size: 12px;
  color: var(--wb-text-2);
}

.auth-action-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.auth-action-left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.auth-hint {
  font-size: 12px;
  color: var(--wb-text-3);
}

.auth-feedback-row {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 12px;
}

.auth-loading-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--wb-text-3);
}

.auth-error-shake {
  display: inline-block;
  animation: wb-error-shake 260ms var(--wb-ease-out);
}

@media (max-width: 720px) {
  .token-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
