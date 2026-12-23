import {
  app,
  BrowserWindow,
  dialog,
  nativeTheme,
  net,
  Notification,
  safeStorage,
} from "electron";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { CnbClient } from "../src/main/services/cnbClient";
import { MergeService } from "../src/main/services/mergeService";
import { GitPushWatchService } from "../src/main/services/gitPushWatcher";
import {
  RELEASES_PAGE_URL,
  fetchLatestRelease,
  isNewerVersion,
} from "../src/main/services/updateChecker";
import { cleanupMacOldBundle } from "../src/main/services/updateInstaller";
import type { AutoMergeEventPayload } from "../src/shared/cnb/types";
import { loadSavedAuth } from "./authStorage";
import { registerIpcHandlers, type UpdateStatus } from "./ipc/registerIpc";
import {
  getIsQuitting,
  handleCloseRequest,
  loadCloseAction,
  setIsQuitting,
} from "./tray";
import {
  createMainWindow,
  isLoginWindowOpen,
  saveWindowBounds,
  syncWindowBackground,
} from "./window";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

process.env.APP_ROOT = path.join(__dirname, "..");

export const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;
export const MAIN_DIST = path.join(process.env.APP_ROOT, "dist-electron");
export const RENDERER_DIST = path.join(process.env.APP_ROOT, "dist");

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, "public")
  : RENDERER_DIST;

/** 与 electron-builder.json5 的 appId 保持一致，供 Windows 通知与任务栏分组识别 */
const APP_ID = "cool.cnb.batch-merge-tools";

let win: BrowserWindow | null = null;
let manualMergeRunning = false;
let forceQuitConfirmed = false;
let gitWatcher: GitPushWatchService | null = null;
let updateStatus: UpdateStatus | null = null;

/** 点击后台自动合并通知时若窗口刚新建，暂存待打开的结果事件并在页面就绪后补发 */
let pendingOpenWatchResult: AutoMergeEventPayload | null = null;
/** 关窗驻留期间缓冲的后台事件，避免 macOS 关窗后丢失合并历史与登录过期提示 */
let pendingAutoMergeEvents: AutoMergeEventPayload[] = [];
let pendingAuthExpired: { mode: "cookie" | "token"; message: string } | null =
  null;
const MAX_PENDING_AUTO_EVENTS = 30;

const cnb = new CnbClient();
const mergeService = new MergeService(cnb);

function authCredentialsFile() {
  return path.join(app.getPath("userData"), "auth-credentials.json");
}

function isMergeBusy(): boolean {
  return manualMergeRunning || Boolean(gitWatcher?.isBusy());
}

// 单实例锁：防止 Windows 便携版多开导致规则文件互踩与重复触发自动合并
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    showMainWindow();
  });
}

// 登录过期通知：凭证失效确认后推送渲染层；若当前无窗口则暂存待重开补发
cnb.onAuthExpired = (info) => {
  if (isLoginWindowOpen()) return;
  if (!win || win.isDestroyed()) {
    pendingAuthExpired = info;
    return;
  }
  try {
    win.webContents.send("cnb:auth-expired", info);
  } catch {
    pendingAuthExpired = info;
  }
};

function pushUpdateStatus(status: UpdateStatus) {
  updateStatus = status;
  try {
    win?.webContents?.send?.("cnb:update-status", status);
  } catch {
    /* 窗口可能尚未创建/已销毁，忽略 */
  }
}

async function runUpdateCheck() {
  const current = app.getVersion();
  pushUpdateStatus({
    checking: true,
    current,
    latest: updateStatus?.latest || "",
    hasUpdate: updateStatus?.hasUpdate || false,
    releaseUrl: updateStatus?.releaseUrl || RELEASES_PAGE_URL,
    releaseNotes: updateStatus?.releaseNotes || "",
    error: "",
  });
  try {
    const rel = await fetchLatestRelease({
      fetchImpl: (url, init) => net.fetch(url, init),
    });
    pushUpdateStatus({
      checking: false,
      current,
      latest: rel.version,
      hasUpdate: isNewerVersion(current, rel.version),
      releaseUrl: rel.htmlUrl,
      releaseNotes: rel.body || "",
      error: "",
    });
  } catch (err: any) {
    pushUpdateStatus({
      checking: false,
      current,
      latest: updateStatus?.latest || "",
      hasUpdate: updateStatus?.hasUpdate || false,
      releaseUrl: updateStatus?.releaseUrl || RELEASES_PAGE_URL,
      releaseNotes: updateStatus?.releaseNotes || "",
      error: err?.message ? `检查更新失败: ${err.message}` : "检查更新失败",
    });
  }
}

function ensureGitWatcher(): GitPushWatchService {
  if (gitWatcher) return gitWatcher;
  gitWatcher = new GitPushWatchService({
    storageFile: path.join(app.getPath("userData"), "git-watch-rules.json"),
    hasCredentials: () => cnb.hasCredentials(),
    runMerge: (repo, pairs, opts) =>
      mergeService.runBatchMerge(repo, pairs, {
        mergeStyle: opts?.mergeStyle,
        onLog: opts?.onLog,
        concurrency: 2,
      }),
    onRulesChanged: (rules) => {
      try {
        win?.webContents?.send?.("cnb:watch-rules-updated", rules);
      } catch {
        /* 窗口可能未创建或已销毁，忽略 */
      }
    },
    onAutoMergeEvent: (ev) => {
      if (!win || win.isDestroyed()) {
        if (ev.phase === "finished") {
          pendingAutoMergeEvents.push(ev);
          if (pendingAutoMergeEvents.length > MAX_PENDING_AUTO_EVENTS) {
            pendingAutoMergeEvents.splice(
              0,
              pendingAutoMergeEvents.length - MAX_PENDING_AUTO_EVENTS
            );
          }
        }
        return;
      }
      try {
        win.webContents.send("cnb:watch-auto-merge-event", ev);
      } catch {
        if (ev.phase === "finished") pendingAutoMergeEvents.push(ev);
      }
    },
    onNotify: (payload) => {
      try {
        if (!Notification.isSupported()) return;
        const n = new Notification({
          title: payload.title,
          body: payload.body.slice(0, 220),
          silent: false,
        });
        n.on("click", () => {
          const hadReadyWindow = Boolean(
            win && !win.isDestroyed() && !win.webContents.isLoading()
          );
          showMainWindow();
          if (hadReadyWindow && win && !win.isDestroyed()) {
            win.webContents.send("cnb:watch-open-result", payload.event);
          } else {
            pendingOpenWatchResult = payload.event;
          }
        });
        n.show();
      } catch {
        /* 通知异常不影响监听主流程 */
      }
    },
  });
  return gitWatcher;
}

function showMainWindow() {
  if (!win || win.isDestroyed()) {
    openMainWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function openMainWindow() {
  win = createMainWindow({
    preloadPath: path.join(__dirname, "preload.mjs"),
    devServerUrl: VITE_DEV_SERVER_URL,
    rendererDist: RENDERER_DIST,
    publicDir: process.env.VITE_PUBLIC || "",
    onCloseRequest: (e, currentWin) => {
      saveWindowBounds(currentWin);
      if (process.platform === "win32" && !getIsQuitting()) {
        e.preventDefault();
        void handleCloseRequest({
          win: currentWin,
          isMergeBusy,
          showMainWindow,
          onForceQuit: () => {
            forceQuitConfirmed = true;
          },
        });
      }
    },
    onClosed: () => {
      if (win && win.isDestroyed()) win = null;
    },
    onDidFinishLoad: (currentWin) => {
      if (pendingOpenWatchResult && !currentWin.isDestroyed()) {
        const ev = pendingOpenWatchResult;
        pendingOpenWatchResult = null;
        setTimeout(() => {
          if (!currentWin.isDestroyed()) {
            currentWin.webContents.send("cnb:watch-open-result", ev);
          }
        }, 400);
      }
    },
  });
}

async function confirmQuitDuringMerge() {
  if (!win || win.isDestroyed()) {
    forceQuitConfirmed = true;
    app.quit();
    return;
  }
  win.show();
  win.focus();
  const { response } = await dialog.showMessageBox(win, {
    type: "warning",
    title: "批量合并进行中",
    message: "批量合并或后台自动合并正在进行，退出会中断未完成的合并。",
    detail: "已开始的 PR 会保留；未处理的目标分支可稍后重试。",
    buttons: ["取消", "退出并中断"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (response === 1) {
    forceQuitConfirmed = true;
    app.quit();
  }
}

nativeTheme.on("updated", () => syncWindowBackground(win));

app.on("before-quit", (e) => {
  if (isMergeBusy() && !forceQuitConfirmed) {
    e.preventDefault();
    void confirmQuitDuringMerge();
    return;
  }
  setIsQuitting(true);
  cnb.flushCommitTimeCache();
  gitWatcher?.dispose();
  gitWatcher = null;
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
    win = null;
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    openMainWindow();
  }
});

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
    if (process.platform === "win32") {
      app.setAppUserModelId(APP_ID);
    }
    cleanupMacOldBundle();
    loadCloseAction();

    // 挂载持久化提交时间缓存（大仓库重启无需重新探测历史分支提交时间）
    cnb.attachCommitTimeCacheFile(
      path.join(app.getPath("userData"), "commit-times-cache.json")
    );

    // 主进程冷启动直接从加密存储恢复凭证，让后台 Push 监听无需等待窗口加载即可生效
    const savedAuth = loadSavedAuth(authCredentialsFile(), safeStorage);
    if (savedAuth) {
      if (savedAuth.mode === "cookie" && savedAuth.webCookie) {
        cnb.setBaseUrl(savedAuth.baseUrl || "https://cnb.cool");
        cnb.setCookieAuth(savedAuth.webCookie);
      } else if (savedAuth.token) {
        cnb.setBaseUrl(savedAuth.baseUrl || "https://api.cnb.cool");
        cnb.setToken(savedAuth.token);
        if (savedAuth.webCookie) cnb.setWebCookie(savedAuth.webCookie);
      }
    }

    registerIpcHandlers({
      cnb,
      mergeService,
      authFilePath: authCredentialsFile(),
      getWin: () => win,
      showMainWindow,
      ensureGitWatcher,
      setManualMergeRunning: (running) => {
        manualMergeRunning = running;
      },
      getUpdateStatus: () => updateStatus,
      runUpdateCheck,
      consumePendingEvents: () => {
        const autoMergeEvents = pendingAutoMergeEvents;
        const authExpired = pendingAuthExpired;
        pendingAutoMergeEvents = [];
        pendingAuthExpired = null;
        return { autoMergeEvents, authExpired };
      },
    });

    ensureGitWatcher();
    openMainWindow();

    setTimeout(() => void runUpdateCheck().catch(() => {}), 3000);
    setInterval(
      () => void runUpdateCheck().catch(() => {}),
      6 * 60 * 60 * 1000
    );
  });
}
