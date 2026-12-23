import { acceptHMRUpdate, defineStore } from 'pinia'
import { clearAuth, loadSavedAuth, setAuth, webLogin } from '../ipc/bridge'
import { useMergeStore } from './merge'
import { useProjectsStore } from './projects'

const isE2E =
  (import.meta as any).env?.VITE_E2E === '1' ||
  String((import.meta as any).env?.MODE || '').toLowerCase() === 'e2e'

export const CNB_AUTH_STORAGE_KEY = 'cnb-auth'

const COOKIE_BASE_URL = 'https://cnb.cool'

export const useAuthStore = defineStore('auth', {
  state: () => ({
    baseUrl: 'https://api.cnb.cool',
    token: '',
    /** cnb.cool 网页会话 Cookie（网页登录后获得，用于置顶同步或 Cookie 模式认证） */
    webCookie: '',
    /** 认证模式：token=访问令牌，cookie=网页登录（无需令牌） */
    mode: 'token' as 'token' | 'cookie',
    rememberToken: false,
    connected: false,
    userName: '',
    error: '',
    busy: false,
    loggingIn: false,
    /** 登录过期提示文案（非空 = 展示"是否重新登录"弹窗） */
    expiredMessage: '',
    /** 触发过期提示时的认证模式，用于 confirmRelogin 分流 */
    expiredMode: 'cookie' as 'cookie' | 'token',
    /** 递增信号：通知顶栏展开认证抽屉并切换到访问令牌页签 */
    reconfigTokenRequested: 0,
  }),
  actions: {
    async loadLocal() {
      let loadedFromSecureStorage = false
      if (!isE2E && typeof loadSavedAuth === 'function') {
        try {
          const saved = await loadSavedAuth()
          if (saved && (saved.webCookie || saved.token)) {
            this.baseUrl = saved.baseUrl
            this.token = saved.token
            this.webCookie = saved.webCookie
            this.mode = saved.mode
            this.rememberToken = saved.rememberToken
            loadedFromSecureStorage = true
            // 已迁入主进程加密存储，顺手清理历史明文 localStorage
            localStorage.removeItem(CNB_AUTH_STORAGE_KEY)
          }
        } catch {
          /* ignore */
        }
      }
      if (!loadedFromSecureStorage) {
        try {
          const raw = localStorage.getItem(CNB_AUTH_STORAGE_KEY)
          if (raw) {
            const data = JSON.parse(raw) as any
            if (typeof data.baseUrl === 'string') this.baseUrl = data.baseUrl
            if (typeof data.token === 'string') this.token = data.token
            if (typeof data.webCookie === 'string') this.webCookie = data.webCookie
            if (data.mode === 'cookie' || data.mode === 'token') this.mode = data.mode
            if (typeof data.rememberToken === 'boolean') this.rememberToken = data.rememberToken
          }
        } catch {}
      }
      if (isE2E) {
        this.connected = true
        this.userName = 'E2E'
        const projects = useProjectsStore()
        projects.loadProjects()
        return
      }
      // 有已保存的凭证时静默重连，恢复登录状态
      await this.restoreSession(loadedFromSecureStorage)
    },
    /** 判断当前运行是否处于可调用主进程加密存储的 Electron 环境 */
    canUseSecureStorage(): boolean {
      return typeof (globalThis as any)?.window?.ipcRenderer?.invoke === 'function'
    },
    /**
     * 静默重连：用已持久化的凭证向主进程重新认证并恢复 connected 状态。
     * 成功则恢复用户名并加载仓库列表；若来源于旧 localStorage，自动迁入主进程加密存储。
     */
    async restoreSession(alreadyInSecureStorage = false) {
      if (this.connected) return
      const hasCredentials =
        this.mode === 'cookie' ? Boolean(this.webCookie) : Boolean(this.token)
      if (!hasCredentials) return
      const shouldPersist = this.mode === 'cookie' ? true : this.rememberToken
      this.busy = true
      let expired = ''
      try {
        const res = await setAuth({
          baseUrl: this.baseUrl,
          token: this.token,
          webCookie: this.webCookie,
          mode: this.mode,
          ...(this.canUseSecureStorage() && !alreadyInSecureStorage && shouldPersist
            ? { persist: true }
            : {}),
        })
        if (res?.ok) {
          this.connected = true
          this.userName = res.user?.nickname || res.user?.username || ''
          // 旧明文迁移成功后再清理 localStorage
          if (this.canUseSecureStorage() && shouldPersist) {
            localStorage.removeItem(CNB_AUTH_STORAGE_KEY)
          }
          const projects = useProjectsStore()
          projects.loadProjects()
        } else if (res?.error?.status === 401) {
          // 保存的凭证已被服务端拒绝（网络异常时 status 为 0，不打扰用户）
          expired = '保存的登录已过期'
        }
      } catch {
        /* 静默失败：网络异常等场景不打扰用户 */
      } finally {
        this.busy = false
      }
      if (expired) this.promptRelogin(expired, this.mode)
    },
    /**
     * 登录过期：记录提示文案与失效模式，由 WorkbenchShell 展示提示弹窗。
     * 正在登录/连接流程中忽略（表单已展示错误），已展示时忽略重复通知。
     */
    promptRelogin(message?: string, modeHint?: 'cookie' | 'token') {
      if (isE2E) return
      if (this.loggingIn || this.busy) return
      if (this.expiredMessage) return
      const trimmed = (message || '').trim()
      const resolvedMode: 'cookie' | 'token' =
        modeHint === 'cookie' || modeHint === 'token'
          ? modeHint
          : trimmed.includes('令牌')
            ? 'token'
            : trimmed.includes('网页登录')
              ? 'cookie'
              : this.mode
      const fallback =
        resolvedMode === 'cookie' ? '网页登录会话已过期' : '访问令牌已失效'
      this.expiredMode = resolvedMode
      this.expiredMessage = trimmed || fallback
    },
    /** 暂不重新登录：关闭过期提示弹窗（凭证保留，可稍后手动登录） */
    dismissRelogin() {
      this.expiredMessage = ''
    },
    /**
     * 同意重新登录：关闭提示弹窗并按失效模式分流：
     * - Cookie 模式：自动弹出 CNB 全新网页登录窗口；
     * - 令牌模式：回到未连接态并请求展开顶栏令牌配置面板。
     */
    async confirmRelogin() {
      const mode = this.expiredMode
      this.expiredMessage = ''
      if (mode === 'token') {
        this.connected = false
        this.mode = 'token'
        this.reconfigTokenRequested += 1
        return
      }
      await this.loginViaWeb(true)
    },
    saveLocal() {
      // Electron 环境下凭证由主进程 safeStorage 加密保存，不再明文落入 localStorage
      if (this.canUseSecureStorage()) {
        localStorage.removeItem(CNB_AUTH_STORAGE_KEY)
        return
      }
      // 网页登录（Cookie 模式）始终记住会话，不受"保存登录状态"控制；
      // "保存登录状态"仅对访问令牌生效。
      if (this.mode === 'cookie') {
        localStorage.setItem(
          CNB_AUTH_STORAGE_KEY,
          JSON.stringify({
            baseUrl: this.baseUrl,
            token: '',
            webCookie: this.webCookie,
            mode: this.mode,
            rememberToken: this.rememberToken,
          }),
        )
        return
      }
      if (!this.rememberToken) {
        localStorage.removeItem(CNB_AUTH_STORAGE_KEY)
        return
      }
      localStorage.setItem(
        CNB_AUTH_STORAGE_KEY,
        JSON.stringify({
          baseUrl: this.baseUrl,
          token: this.token,
          webCookie: this.webCookie,
          mode: this.mode,
          rememberToken: this.rememberToken,
        }),
      )
    },
    /** 应用内网页登录：弹出 CNB 登录窗口，成功后以 Cookie 模式连接（无需令牌） */
    async loginViaWeb(forceFresh = false) {
      this.error = ''
      this.loggingIn = true
      try {
        const res = await webLogin({ forceFresh })
        if (!res.ok) {
          if (res.error !== '登录窗口已关闭') this.error = res.error
          return false
        }
        this.webCookie = res.cookie
        this.mode = 'cookie'
        this.baseUrl = COOKIE_BASE_URL
        this.token = ''
        this.expiredMessage = ''
        const r = await setAuth({
          baseUrl: COOKIE_BASE_URL,
          token: '',
          webCookie: res.cookie,
          mode: 'cookie',
          ...(this.canUseSecureStorage() ? { persist: true } : {}),
        })
        if (r?.ok) {
          this.saveLocal()
          this.connected = true
          this.userName =
            r.user?.nickname || r.user?.username || res.user?.nickname || res.user?.username || ''
          const projects = useProjectsStore()
          projects.loadProjects()
          return true
        }
        this.connected = false
        this.error = r?.error?.message || '网页登录会话验证失败'
        return false
      } catch (e) {
        this.error = String(e)
        return false
      } finally {
        this.loggingIn = false
      }
    },
    /**
     * 切换账号：弹出全新登录窗口（清空网页会话，不会自动复用上一次登录的账号）。
     * 切换期间保持当前账号状态不变；登录成功后才更新为新账号，
     * 关闭登录窗（取消）或登录失败则维持原状。
     */
    async switchAccount() {
      this.error = ''
      return this.loginViaWeb(true)
    },
    /**
     * 退出登录：清空本地持久化凭证与主进程认证，回到未连接状态。
     * 不清除 CNB 网页会话本身（partition），下次网页登录可能一键恢复，
     * 需彻底换号请使用"切换账号"（强制全新登录）。
     */
    async logout() {
      this.connected = false
      this.userName = ''
      this.error = ''
      this.token = ''
      this.webCookie = ''
      this.mode = 'token'
      this.rememberToken = false
      this.expiredMessage = ''
      localStorage.removeItem(CNB_AUTH_STORAGE_KEY)
      useProjectsStore().reset()
      useMergeStore().reset()
      try {
        await clearAuth()
      } catch {
        /* 主进程清理失败不阻塞本地退出 */
      }
    },
    async connect() {
      this.error = ''
      if (!this.baseUrl.trim() || !this.token.trim()) {
        this.error = '请输入 CNB API 地址和访问令牌'
        return
      }
      if (isE2E) {
        this.connected = true
        this.userName = 'E2E'
        const projects = useProjectsStore()
        projects.loadProjects()
        return
      }
      this.busy = true
      try {
        const res = await setAuth({
          baseUrl: this.baseUrl.trim(),
          token: this.token.trim(),
          webCookie: this.webCookie.trim(),
          mode: 'token',
          ...(this.canUseSecureStorage() ? { persist: this.rememberToken } : {}),
        })
        if (res?.ok) {
          this.connected = true
          this.userName = res.user?.nickname || res.user?.username || ''
          this.expiredMessage = ''
          this.saveLocal()
          const projects = useProjectsStore()
          projects.loadProjects()
        } else {
          this.connected = false
          this.error = res?.error?.message || '认证失败'
        }
      } catch (e) {
        this.connected = false
        this.error = String(e)
      } finally {
        this.busy = false
      }
    },
  },
})

// 开发模式下支持 store 热更新（否则 HMR 后仍复用旧 store 实例）
if (import.meta.hot) {
  acceptHMRUpdate(useAuthStore, import.meta.hot)
}
