import { onMounted, onUnmounted, ref } from 'vue'
import {
  checkForUpdate,
  downloadUpdate,
  getAppVersion,
  getUpdateDownload,
  getUpdateStatus,
  installUpdate,
  onUpdateDownloadProgress,
  onUpdateStatus,
  openExternal,
  type UpdateDownloadState,
  type UpdateStatus,
} from '../ipc/bridge'

/**
 * 应用更新检查、下载与安装状态编排 composable（从 WorkbenchShell 抽离）。
 */
export function useAppUpdater() {
  const currentVersion = ref('')
  const latestVersion = ref('')
  const hasUpdate = ref(false)
  const updateChecking = ref(false)
  const updateError = ref('')
  const releaseNotes = ref('')
  const releaseUrl = ref(
    'https://github.com/ZiPengWei/cnb-batch-tools/releases/latest',
  )

  const updateDownloadPhase = ref<
    'idle' | 'downloading' | 'downloaded' | 'error'
  >('idle')
  const updateDownloadPercent = ref(0)
  const updateDownloadError = ref('')
  const installingUpdate = ref(false)

  let offUpdateStatus: (() => void) | null = null
  let offUpdateDownload: (() => void) | null = null

  function applyUpdateStatus(s: UpdateStatus | null | undefined) {
    if (!s) return
    updateChecking.value = !!s.checking
    if (s.current) currentVersion.value = s.current
    if (s.latest) latestVersion.value = s.latest
    hasUpdate.value = !!s.hasUpdate
    if (s.releaseUrl) releaseUrl.value = s.releaseUrl
    if (typeof s.releaseNotes === 'string') releaseNotes.value = s.releaseNotes
    updateError.value = s.error || ''
  }

  function applyUpdateDownload(s: UpdateDownloadState | null | undefined) {
    if (!s) return
    updateDownloadPhase.value = s.phase
    updateDownloadPercent.value = s.percent || 0
    if (s.error) updateDownloadError.value = s.error
  }

  async function runCheckUpdate() {
    if (updateChecking.value) return
    updateChecking.value = true
    try {
      applyUpdateStatus(await checkForUpdate())
    } catch {
      updateChecking.value = false
      updateError.value = '检查更新失败'
    }
  }

  function openReleasePage() {
    if (!releaseUrl.value) return
    void openExternal(releaseUrl.value)
  }

  async function startUpdateDownload() {
    if (updateDownloadPhase.value === 'downloading') return
    updateDownloadError.value = ''
    try {
      applyUpdateDownload(await downloadUpdate())
    } catch {
      updateDownloadPhase.value = 'error'
      updateDownloadError.value = '下载更新失败，请前往 Release 页手动下载'
    }
  }

  async function installNowUpdate() {
    if (installingUpdate.value) return
    installingUpdate.value = true
    try {
      const r = await installUpdate()
      if (r?.ok) return
      updateDownloadPhase.value = 'error'
      updateDownloadError.value =
        r?.message || '自动安装失败，请按提示手动完成更新'
    } catch {
      updateDownloadPhase.value = 'error'
      updateDownloadError.value = '安装更新失败，请前往 Release 页手动下载'
    } finally {
      installingUpdate.value = false
    }
  }

  onMounted(async () => {
    try {
      currentVersion.value = await getAppVersion()
    } catch {
      /* ignore */
    }
    offUpdateStatus = onUpdateStatus(applyUpdateStatus)
    try {
      applyUpdateStatus(await getUpdateStatus())
    } catch {
      /* ignore */
    }
    offUpdateDownload = onUpdateDownloadProgress(applyUpdateDownload)
    try {
      applyUpdateDownload(await getUpdateDownload())
    } catch {
      /* ignore */
    }
  })

  onUnmounted(() => {
    offUpdateStatus?.()
    offUpdateStatus = null
    offUpdateDownload?.()
    offUpdateDownload = null
  })

  return {
    currentVersion,
    latestVersion,
    hasUpdate,
    updateChecking,
    updateError,
    releaseNotes,
    updateDownloadPhase,
    updateDownloadPercent,
    updateDownloadError,
    installingUpdate,
    runCheckUpdate,
    openReleasePage,
    startUpdateDownload,
    installNowUpdate,
  }
}
