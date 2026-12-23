import {
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  Notification,
  safeStorage,
  shell,
} from "electron";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { CnbClient } from "../../src/main/services/cnbClient";
import type { MergeService } from "../../src/main/services/mergeService";
import {
  inspectLocalGitRepo,
  type GitPushWatchService,
} from "../../src/main/services/gitPushWatcher";
import {
  isSafeExternalUrl,
} from "../../src/main/services/updateChecker";
import {
  downloadUpdateAsset,
  installUpdate,
  type DownloadProgress,
} from "../../src/main/services/updateInstaller";
import type {
  AutoMergeEventPayload,
  CnbBranch,
  GitWatchRuleInput,
} from "../../src/shared/cnb/types";
import type {
  BatchMergeRequest,
  BatchMergeResponse,
  ListBranchesResponse,
  ListProjectsResponse,
} from "../../src/renderer/ipc/types";
import {
  clearSavedAuth,
  loadSavedAuth,
  saveSavedAuth,
} from "../authStorage";
import {
  getCloseAction,
  saveCloseAction,
  type CloseAction,
} from "../tray";
import { openWebLoginWindow, syncWindowBackground } from "../window";

export interface UpdateStatus {
  checking: boolean;
  current: string;
  latest: string;
  hasUpdate: boolean;
  releaseUrl: string;
  releaseNotes?: string;
  error: string;
}

export interface UpdateDownloadState {
  phase: "idle" | "downloading" | "downloaded" | "error";
  received: number;
  total: number;
  percent: number;
  filePath: string;
  error: string;
}

export interface RegisterIpcDeps {
  cnb: CnbClient;
  mergeService: MergeService;
  authFilePath: string;
  getWin: () => BrowserWindow | null;
  showMainWindow: () => void;
  ensureGitWatcher: () => GitPushWatchService;
  setManualMergeRunning: (running: boolean) => void;
  getUpdateStatus: () => UpdateStatus | null;
  runUpdateCheck: () => Promise<void>;
  consumePendingEvents: () => {
    autoMergeEvents: AutoMergeEventPayload[];
    authExpired: { mode: "cookie" | "token"; message: string } | null;
  };
}

export function registerIpcHandlers(deps: RegisterIpcDeps) {
  const {
    cnb,
    mergeService,
    authFilePath,
    getWin,
    showMainWindow,
    ensureGitWatcher,
    setManualMergeRunning,
    getUpdateStatus,
    runUpdateCheck,
    consumePendingEvents,
  } = deps;

  // ---------- 认证与加密存储 ----------

  ipcMain.handle("cnb:load-saved-auth", () => {
    return loadSavedAuth(authFilePath, safeStorage);
  });

  ipcMain.handle(
    "cnb:set-auth",
    async (
      _event: IpcMainInvokeEvent,
      payload: {
        baseUrl: string;
        token: string;
        webCookie?: string;
        mode?: "token" | "cookie";
        persist?: boolean;
      }
    ) => {
      const mode: "token" | "cookie" =
        payload.mode === "cookie" && payload.webCookie ? "cookie" : "token";
      if (mode === "cookie" && payload.webCookie) {
        cnb.setBaseUrl(payload.baseUrl || "https://cnb.cool");
        cnb.setCookieAuth(payload.webCookie);
      } else {
        cnb.setBaseUrl(payload.baseUrl);
        cnb.setToken(payload.token);
        if (payload.webCookie) cnb.setWebCookie(payload.webCookie);
      }
      const res = await cnb.verifyToken();
      if (res.ok) {
        cnb.resetAuthExpiredFlag();
        if (payload.persist === true) {
          saveSavedAuth(
            authFilePath,
            {
              baseUrl:
                mode === "cookie"
                  ? payload.baseUrl || "https://cnb.cool"
                  : payload.baseUrl,
              token: mode === "cookie" ? "" : payload.token,
              webCookie: payload.webCookie || "",
              mode,
              rememberToken: mode === "token",
            },
            safeStorage
          );
        } else if (payload.persist === false) {
          clearSavedAuth(authFilePath);
        }
      }
      return res;
    }
  );

  ipcMain.handle("cnb:clear-auth", async () => {
    cnb.clearToken();
    cnb.setWebCookie("");
    clearSavedAuth(authFilePath);
    return { ok: true };
  });

  ipcMain.handle(
    "cnb:web-login",
    async (_event: IpcMainInvokeEvent, payload?: { forceFresh?: boolean }) => {
      return openWebLoginWindow(cnb, payload);
    }
  );

  // ---------- 关窗驻留期间缓冲的事件补发 ----------

  ipcMain.handle("cnb:consume-pending-events", () => {
    return consumePendingEvents();
  });

  // ---------- 应用更新检查、下载与安装 ----------

  let updateDownload: UpdateDownloadState = {
    phase: "idle",
    received: 0,
    total: 0,
    percent: 0,
    filePath: "",
    error: "",
  };

  function pushUpdateDownload(patch: Partial<UpdateDownloadState>) {
    updateDownload = { ...updateDownload, ...patch };
    try {
      getWin()?.webContents?.send?.("cnb:update-download", updateDownload);
    } catch {
      /* 窗口可能尚未创建/已销毁，忽略 */
    }
  }

  ipcMain.handle("cnb:app-version", () => app.getVersion());
  ipcMain.handle("cnb:get-update-status", () => getUpdateStatus());
  ipcMain.handle("cnb:check-update", async () => {
    await runUpdateCheck();
    return getUpdateStatus();
  });
  ipcMain.handle("cnb:get-update-download", () => updateDownload);

  ipcMain.handle("app:download-update", async () => {
    if (updateDownload.phase === "downloading") return updateDownload;
    pushUpdateDownload({ phase: "downloading", error: "", filePath: "" });
    try {
      const result = await downloadUpdateAsset(
        {
          preferredDir:
            process.platform === "win32"
              ? process.env.PORTABLE_EXECUTABLE_DIR ||
                path.dirname(process.execPath)
              : app.getPath("temp"),
          fallbackDir: app.getPath("downloads"),
          fetchImpl: (url, init) => net.fetch(url, init),
        },
        (p: DownloadProgress) => pushUpdateDownload(p)
      );
      pushUpdateDownload({
        phase: "downloaded",
        percent: 100,
        received: result.size,
        total: result.size,
        filePath: result.filePath,
      });
      return updateDownload;
    } catch (e: any) {
      pushUpdateDownload({
        phase: "error",
        error: e?.message ? `下载更新失败: ${e.message}` : "下载更新失败",
      });
      return updateDownload;
    }
  });

  ipcMain.handle("app:install-update", () => {
    const filePath = updateDownload.filePath;
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, message: "未找到已下载的更新文件，请重新下载" };
    }
    try {
      const result = installUpdate(filePath);
      if (result.migrated && result.installDir) {
        try {
          const n = new Notification({
            title: "更新已自动安装",
            body: `新版本已安装到 ${result.installDir}，即将从该位置启动。`,
            silent: false,
          });
          n.on("click", () => showMainWindow());
          n.show();
        } catch {
          /* 通知失败不影响安装 */
        }
      }
      setTimeout(() => {
        app.quit();
      }, 500);
      return { ok: true };
    } catch (e: any) {
      const message = e?.message
        ? `安装更新失败: ${e.message}`
        : "安装更新失败";
      try {
        if (process.platform === "darwin") {
          void shell.openPath(filePath);
        } else {
          shell.showItemInFolder(filePath);
        }
      } catch {
        /* 降级失败忽略 */
      }
      return { ok: false, message };
    }
  });

  // ---------- 仓库与分支 ----------

  ipcMain.handle(
    "cnb:set-repo-pinned",
    async (
      _event: IpcMainInvokeEvent,
      payload: { repo: string; pinned: boolean }
    ) => {
      return cnb.setRepoPinned(payload.repo, payload.pinned);
    }
  );

  ipcMain.handle(
    "cnb:list-projects",
    async (): Promise<ListProjectsResponse> => {
      const repos = await cnb.getAllRepos();
      const items = repos
        .map((r) => {
          const display = (r.path || r.name || "").toString();
          const id = display;
          if (!display) return null;
          return {
            id,
            display,
            search: display.toLowerCase(),
            pinned: r.pinned === true,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));
      return { items };
    }
  );

  /** 后台分支排序任务序号（仅保留最新一次请求的结果） */
  let branchSortToken = 0;

  function emitBranchesSorting(repo: string, sorting: boolean) {
    try {
      getWin()?.webContents?.send?.("cnb:branches-sorting", { repo, sorting });
    } catch {
      /* ignore */
    }
  }

  async function scheduleBranchSort(
    repo: string,
    prefetchedBranches?: CnbBranch[]
  ) {
    const token = ++branchSortToken;
    emitBranchesSorting(repo, true);
    try {
      const sorted = await cnb.getBranchesSortedByCommitTime(repo, {
        branches: prefetchedBranches,
      });
      if (token !== branchSortToken) return;
      const names = sorted
        .map((b) => b.name)
        .filter((x): x is string => Boolean(x));
      if (!names.length) return;
      getWin()?.webContents?.send?.("cnb:branches-sorted", {
        repo,
        branches: names,
      });
    } catch {
      /* 排序失败不提示，保持名称顺序 */
    } finally {
      if (token === branchSortToken) {
        emitBranchesSorting(repo, false);
      }
    }
  }

  ipcMain.handle(
    "cnb:list-branches",
    async (
      _event: IpcMainInvokeEvent,
      payload: { repo: string; skipSort?: boolean }
    ): Promise<ListBranchesResponse> => {
      try {
        const branches = await cnb.getBranchesFriendly(payload.repo);
        const names = branches
          .map((b) => b.name)
          .filter((x): x is string => Boolean(x));
        // GitWatchModal 等辅助场景传 skipSort: true，避免抢占主工作台的后台排序任务
        if (!payload.skipSort) {
          void scheduleBranchSort(payload.repo, branches);
        }
        return { branches: names };
      } catch (e) {
        return {
          branches: [],
          error: e instanceof Error ? e.message : String(e),
        };
      }
    }
  );

  // ---------- 预检与批量合并 ----------

  const cancelledMergeRuns = new Set<string>();

  ipcMain.handle(
    "cnb:compare-branches",
    async (
      _event: IpcMainInvokeEvent,
      payload: { repo: string; source: string; targets: string[] }
    ): Promise<Record<string, { totalCommits: number } | null>> => {
      const repo = String(payload?.repo || "");
      const source = String(payload?.source || "");
      const targets = Array.isArray(payload?.targets) ? payload.targets : [];
      const out: Record<string, { totalCommits: number } | null> = {};
      if (!repo || !source || !targets.length) return out;
      const CONCURRENCY = 4;
      let cursor = 0;
      const worker = async () => {
        for (;;) {
          const idx = cursor++;
          if (idx >= targets.length) return;
          const target = targets[idx];
          if (!target) continue;
          if (target === source) {
            out[target] = { totalCommits: 0 };
            continue;
          }
          out[target] = await cnb.compareBranches(repo, target, source);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker)
      );
      return out;
    }
  );

  ipcMain.handle(
    "cnb:cancel-batch-merge",
    (_event: IpcMainInvokeEvent, payload?: { runId?: string }) => {
      const id = String(payload?.runId || "unknown");
      cancelledMergeRuns.add(id);
      return { ok: true };
    }
  );

  ipcMain.handle(
    "cnb:batch-merge",
    async (
      event: IpcMainInvokeEvent,
      payload: BatchMergeRequest
    ): Promise<BatchMergeResponse> => {
      const runId = payload.runId || "unknown";
      cancelledMergeRuns.delete(runId);
      try {
        return await mergeService.runBatchMerge(payload.repo, payload.pairs, {
          mergeStyle: payload.mergeStyle,
          concurrency: 2,
          shouldCancel: () => cancelledMergeRuns.has(runId),
          onLog: (text, error) => {
            event.sender.send("cnb:batch-merge-log", { runId, text, error });
          },
          onProgress: (prog) => {
            event.sender.send("cnb:batch-merge-progress", { runId, ...prog });
          },
        });
      } finally {
        cancelledMergeRuns.delete(runId);
      }
    }
  );

  // ---------- 通用桌面能力 ----------

  ipcMain.handle("shell:open-external", async (_event, url: string) => {
    if (!isSafeExternalUrl(url)) {
      throw new Error("仅允许打开 http/https 协议的外部链接");
    }
    await shell.openExternal(url);
  });

  ipcMain.handle(
    "app:set-theme-mode",
    (_event: IpcMainInvokeEvent, mode: "system" | "dark" | "light") => {
      if (mode === "system" || mode === "dark" || mode === "light") {
        nativeTheme.themeSource = mode;
        syncWindowBackground(getWin());
      }
      return { ok: true, dark: nativeTheme.shouldUseDarkColors };
    }
  );

  ipcMain.handle(
    "app:notify",
    (
      _event: IpcMainInvokeEvent,
      payload: { title: string; body: string }
    ): { ok: boolean; skipped?: string } => {
      try {
        if (!Notification.isSupported())
          return { ok: false, skipped: "unsupported" };
        const win = getWin();
        if (win && !win.isDestroyed() && win.isFocused()) {
          return { ok: false, skipped: "focused" };
        }
        const n = new Notification({
          title: String(payload?.title || "CNB 批量合并工具"),
          body: String(payload?.body || "").slice(0, 200),
        });
        n.on("click", () => showMainWindow());
        n.show();
        return { ok: true };
      } catch {
        return { ok: false };
      }
    }
  );

  ipcMain.handle("app:copy-text", (_event, text: string) => {
    try {
      clipboard.writeText(String(text ?? ""));
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle("app:set-merge-running", (_event, running: boolean) => {
    setManualMergeRunning(Boolean(running));
    return { ok: true };
  });

  ipcMain.handle("app:get-close-action", () => getCloseAction());

  ipcMain.handle("app:set-close-action", (_event, action: CloseAction) => {
    return saveCloseAction(action);
  });

  // ---------- 本地 Git Push 监听与自动合并 ----------

  ipcMain.handle("app:pick-directory", async () => {
    const win = getWin();
    const options: Electron.OpenDialogOptions = {
      title: "选择本地 Git 仓库目录",
      properties: ["openDirectory"],
    };
    const res =
      win && !win.isDestroyed()
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options);
    if (res.canceled || !res.filePaths.length) {
      return { canceled: true, path: "" };
    }
    return { canceled: false, path: res.filePaths[0] };
  });

  ipcMain.handle(
    "cnb:watch-inspect-dir",
    (_event: IpcMainInvokeEvent, payload: { localPath: string }) => {
      return inspectLocalGitRepo(String(payload?.localPath || ""));
    }
  );

  ipcMain.handle("cnb:watch-list-rules", () => {
    return ensureGitWatcher().listRules();
  });

  ipcMain.handle(
    "cnb:watch-save-rule",
    (_event: IpcMainInvokeEvent, payload: GitWatchRuleInput) => {
      try {
        const svc = ensureGitWatcher();
        const rule = svc.upsertRule(payload);
        return { ok: true, rule, rules: svc.listRules() };
      } catch (e: any) {
        return {
          ok: false,
          error: e instanceof Error ? e.message : String(e || "保存规则失败"),
        };
      }
    }
  );

  ipcMain.handle(
    "cnb:watch-delete-rule",
    (_event: IpcMainInvokeEvent, payload: { id: string }) => {
      const svc = ensureGitWatcher();
      const ok = svc.deleteRule(String(payload?.id || ""));
      return { ok, rules: svc.listRules() };
    }
  );

  ipcMain.handle(
    "cnb:watch-update-group",
    (
      _event: IpcMainInvokeEvent,
      payload: { group: string; enabled?: boolean; targets?: string[] }
    ) => {
      const svc = ensureGitWatcher();
      const rules = svc.updateGroup(String(payload?.group || ""), {
        enabled: payload?.enabled,
        targets: payload?.targets,
      });
      return { ok: true, rules };
    }
  );
}
