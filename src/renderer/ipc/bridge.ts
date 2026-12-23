import type { ListBranchesResponse, ListProjectsResponse } from "./types";
import type {
  BatchMergeLogEvent,
  BatchMergeProgressEvent,
  BatchMergeRequest,
  BatchMergeResponse,
} from "./types";
import type {
  AutoMergeEventPayload,
  GitWatchRule,
  GitWatchRuleInput,
  InspectLocalGitResult,
} from "../../shared/cnb/types";

type IpcInvoke = (channel: string, ...args: any[]) => Promise<any>;

function invoke(): IpcInvoke {
  return (
    (window.ipcRenderer?.invoke?.bind(window.ipcRenderer) as any) ??
    (async () => {
      throw new Error("ipcRenderer 不可用（请确认已在 Electron 环境运行）");
    })
  );
}

export interface SavedAuthPayload {
  baseUrl: string;
  token: string;
  webCookie: string;
  mode: "token" | "cookie";
  rememberToken: boolean;
}

/** 从主进程加密存储读取已保存的 CNB 凭证（非 Electron 环境返回 null） */
export async function loadSavedAuth(): Promise<SavedAuthPayload | null> {
  if (!window.ipcRenderer?.invoke) return null;
  try {
    return (await invoke()("cnb:load-saved-auth")) as SavedAuthPayload | null;
  } catch {
    return null;
  }
}

export async function setAuth(payload: {
  baseUrl: string;
  token: string;
  /** cnb.cool 网页会话 Cookie（可选，用于置顶双向同步或 Cookie 模式认证） */
  webCookie?: string;
  /** 认证模式：token=访问令牌（api.cnb.cool），cookie=网页登录会话（cnb.cool） */
  mode?: "token" | "cookie";
  /** 是否持久化到主进程加密存储（true=写入，false=清除，undefined=不变） */
  persist?: boolean;
}) {
  return invoke()("cnb:set-auth", payload) as Promise<any>;
}

/** 清空主进程持有的认证凭证（令牌与网页 Cookie），用于退出登录。 */
export async function clearAuth() {
  return invoke()("cnb:clear-auth");
}

/**
 * 打开内嵌网页登录窗口，用户登录 CNB 后自动返回会话 Cookie。
 * forceFresh=true 时清空持久化网页会话，强制全新登录（用于切换账号）。
 */
export async function webLogin(opts?: { forceFresh?: boolean }): Promise<
  | { ok: true; cookie: string; user?: { name?: string; username?: string; nickname?: string } }
  | { ok: false; error: string }
> {
  return invoke()("cnb:web-login", opts);
}

/**
 * 置顶/取消置顶仓库（写回 CNB 网页 dashboard）。
 * 需要在认证时提供有效的网页会话 Cookie。
 */
export async function setRepoPinned(payload: {
  repo: string;
  pinned: boolean;
}): Promise<
  { ok: true } | { ok: false; error: { status: number; message: string } }
> {
  return invoke()("cnb:set-repo-pinned", payload);
}

export async function listProjects(): Promise<ListProjectsResponse> {
  return invoke()("cnb:list-projects") as Promise<ListProjectsResponse>;
}

export async function listBranches(payload: {
  repo: string;
  /** 辅助场景（如监听配置弹窗）传 true，避免打断主工作台后台排序 */
  skipSort?: boolean;
}): Promise<ListBranchesResponse> {
  return invoke()("cnb:list-branches", payload) as Promise<ListBranchesResponse>;
}

/** 订阅主进程后台分支提交时间排序开始/结束状态 */
export function onBranchesSorting(
  callback: (payload: { repo: string; sorting: boolean }) => void
) {
  const ipc = window.ipcRenderer;
  if (!ipc?.on || !ipc?.off) return () => {};
  const handler = (
    _event: any,
    payload: { repo: string; sorting: boolean }
  ) => callback(payload);
  ipc.on("cnb:branches-sorting", handler);
  return () => {
    ipc.off("cnb:branches-sorting", handler);
  };
}

/** 分支提交时间排序在主进程后台计算完成后的推送（快速路径先返回名称序） */
export function onBranchesSorted(
  callback: (payload: { repo: string; branches: string[] }) => void
) {
  const ipc = window.ipcRenderer;
  if (!ipc?.on || !ipc?.off) return () => {};
  const handler = (_event: any, payload: { repo: string; branches: string[] }) =>
    callback(payload);
  ipc.on("cnb:branches-sorted", handler);
  return () => {
    ipc.off("cnb:branches-sorted", handler);
  };
}

export async function compareBranchesBatch(payload: {
  repo: string;
  source: string;
  targets: string[];
}): Promise<Record<string, { totalCommits: number } | null>> {
  return invoke()("cnb:compare-branches", payload) as Promise<
    Record<string, { totalCommits: number } | null>
  >;
}

export async function cancelBatchMerge(payload?: {
  runId?: string;
}): Promise<{ ok: boolean }> {
  return invoke()("cnb:cancel-batch-merge", payload) as Promise<{
    ok: boolean;
  }>;
}

export async function batchMerge(
  payload: BatchMergeRequest
): Promise<BatchMergeResponse> {
  return invoke()("cnb:batch-merge", payload) as Promise<BatchMergeResponse>;
}

export function onBatchMergeLog(callback: (e: BatchMergeLogEvent) => void) {
  const ipc = window.ipcRenderer;
  if (!ipc?.on || !ipc?.off) return () => {};
  (ipc as any).removeAllListeners?.("cnb:batch-merge-log");
  const handler = (_event: any, payload: BatchMergeLogEvent) => {
    callback(payload);
  };
  ipc.on("cnb:batch-merge-log", handler);
  return () => {
    ipc.off("cnb:batch-merge-log", handler);
  };
}

/** 订阅结构化批量合并进度事件（按目标分支直接驱动 UI 状态胶囊） */
export function onBatchMergeProgress(
  callback: (e: BatchMergeProgressEvent) => void
) {
  const ipc = window.ipcRenderer;
  if (!ipc?.on || !ipc?.off) return () => {};
  (ipc as any).removeAllListeners?.("cnb:batch-merge-progress");
  const handler = (_event: any, payload: BatchMergeProgressEvent) => {
    callback(payload);
  };
  ipc.on("cnb:batch-merge-progress", handler);
  return () => {
    ipc.off("cnb:batch-merge-progress", handler);
  };
}

/** 窗口创建加载后拉取关窗驻留期间缓冲的后台事件与过期提醒 */
export async function consumePendingEvents(): Promise<{
  autoMergeEvents: AutoMergeEventPayload[];
  authExpired: AuthExpiredInfo | null;
}> {
  if (!window.ipcRenderer?.invoke) {
    return { autoMergeEvents: [], authExpired: null };
  }
  try {
    return (await invoke()("cnb:consume-pending-events")) as {
      autoMergeEvents: AutoMergeEventPayload[];
      authExpired: AuthExpiredInfo | null;
    };
  } catch {
    return { autoMergeEvents: [], authExpired: null };
  }
}

export async function openExternal(url: string) {
  return invoke()("shell:open-external", url);
}

/** 发送系统通知（主窗口聚焦时主进程会跳过不打扰；点击通知唤起主窗口） */
export async function notify(payload: {
  title: string;
  body: string;
}): Promise<{ ok: boolean; skipped?: string }> {
  return invoke()("app:notify", payload);
}

/** 复制文本到系统剪贴板 */
export async function copyText(text: string): Promise<{ ok: boolean }> {
  return invoke()("app:copy-text", text);
}

/** 同步批量合并运行状态到主进程（用于合并中的退出保护） */
export async function setMergeRunning(running: boolean): Promise<{ ok: boolean }> {
  return invoke()("app:set-merge-running", running);
}

/** 同步应用主题模式到 Electron 主进程（驱动原生标题栏/系统弹窗与窗口底色） */
export async function setNativeThemeMode(
  mode: "system" | "dark" | "light"
): Promise<{ ok: boolean; dark?: boolean }> {
  return invoke()("app:set-theme-mode", mode) as Promise<{
    ok: boolean;
    dark?: boolean;
  }>;
}

/** 当前平台标识（Electron preload 注入；非 Electron 环境返回空字符串） */
export function getPlatform(): string {
  return (window.ipcRenderer?.platform as string) || "";
}

// ---------- Windows 关闭行为设置 ----------

/** 关闭窗口的默认行为：ask=每次询问 / tray=最小化到系统托盘 / exit=直接退出 */
export type CloseAction = "ask" | "tray" | "exit";

/** 读取已保存的关闭行为偏好 */
export async function getCloseAction(): Promise<CloseAction> {
  return invoke()("app:get-close-action") as Promise<CloseAction>;
}

/** 保存关闭行为偏好（Windows 设置项） */
export async function setCloseAction(action: CloseAction): Promise<CloseAction> {
  return invoke()("app:set-close-action", action) as Promise<CloseAction>;
}

// ---------- 应用更新检查 ----------

export interface UpdateStatus {
  checking: boolean;
  current: string;
  latest: string;
  hasUpdate: boolean;
  releaseUrl: string;
  releaseNotes?: string;
  error: string;
}

/** 当前应用版本号（主进程 app.getVersion()） */
export async function getAppVersion(): Promise<string> {
  return invoke()("cnb:app-version") as Promise<string>;
}

/** 主进程最近一次检查的更新状态（可能为 null：尚未检查过） */
export async function getUpdateStatus(): Promise<UpdateStatus | null> {
  return invoke()("cnb:get-update-status") as Promise<UpdateStatus | null>;
}

/** 主动触发一次更新检查（结果同样会通过 onUpdateStatus 推送） */
export async function checkForUpdate(): Promise<UpdateStatus | null> {
  return invoke()("cnb:check-update") as Promise<UpdateStatus | null>;
}

/** 订阅主进程的更新状态推送（自动检查/定时检查的结果） */
export function onUpdateStatus(callback: (status: UpdateStatus) => void) {
  const ipc = window.ipcRenderer;
  if (!ipc?.on || !ipc?.off) return () => {};
  const handler = (_event: any, payload: UpdateStatus) => callback(payload);
  ipc.on("cnb:update-status", handler);
  return () => {
    ipc.off("cnb:update-status", handler);
  };
}

// ---------- 应用内更新：下载与安装 ----------

export interface UpdateDownloadState {
  phase: "idle" | "downloading" | "downloaded" | "error";
  received: number;
  total: number;
  percent: number;
  filePath: string;
  error: string;
}

export interface InstallUpdateResult {
  ok: boolean;
  /** 安装失败时的说明（已自动降级：mac 挂载镜像 / win 打开所在文件夹） */
  message?: string;
}

/** 主进程当前的更新下载状态 */
export async function getUpdateDownload(): Promise<UpdateDownloadState | null> {
  return invoke()("cnb:get-update-download") as Promise<UpdateDownloadState | null>;
}

/** 开始下载当前平台的更新包（下载中重复调用会被忽略；进度经 onUpdateDownloadProgress 推送） */
export async function downloadUpdate(): Promise<UpdateDownloadState | null> {
  return invoke()("app:download-update") as Promise<UpdateDownloadState | null>;
}

/** 安装已下载的更新（启动替换脚本后应用自动退出重启；失败时主进程已做降级动作） */
export async function installUpdate(): Promise<InstallUpdateResult> {
  return invoke()("app:install-update") as Promise<InstallUpdateResult>;
}

/** 订阅更新下载进度/阶段推送 */
export function onUpdateDownloadProgress(
  callback: (state: UpdateDownloadState) => void,
) {
  const ipc = window.ipcRenderer;
  if (!ipc?.on || !ipc?.off) return () => {};
  const handler = (_event: any, payload: UpdateDownloadState) => callback(payload);
  ipc.on("cnb:update-download", handler);
  return () => {
    ipc.off("cnb:update-download", handler);
  };
}

// ---------- 登录过期通知（主进程确认凭证失效后推送，渲染层弹窗询问重新登录） ----------

export interface AuthExpiredInfo {
  /** 失效的认证模式：cookie=网页登录会话，token=访问令牌 */
  mode: "cookie" | "token";
  message: string;
}

/** 订阅登录过期推送（一次过期只推送一次，重新登录成功后重新武装） */
export function onAuthExpired(callback: (info: AuthExpiredInfo) => void) {
  const ipc = window.ipcRenderer;
  if (!ipc?.on || !ipc?.off) return () => {};
  const handler = (_event: any, payload: AuthExpiredInfo) => callback(payload);
  ipc.on("cnb:auth-expired", handler);
  return () => {
    ipc.off("cnb:auth-expired", handler);
  };
}

// ---------- 本地 Git Push 监听与自动合并 ----------

/** 打开系统目录选择对话框，返回所选目录路径 */
export async function pickDirectory(): Promise<{ canceled: boolean; path: string }> {
  return invoke()("app:pick-directory") as Promise<{
    canceled: boolean;
    path: string;
  }>;
}

/** 识别本地目录是否为 Git 仓库并提取 CNB 仓库路径、remote 与当前分支 */
export async function inspectLocalGitDir(payload: {
  localPath: string;
}): Promise<InspectLocalGitResult> {
  return invoke()("cnb:watch-inspect-dir", payload) as Promise<InspectLocalGitResult>;
}

/** 获取全部本地 Push 监听规则 */
export async function listWatchRules(): Promise<GitWatchRule[]> {
  return invoke()("cnb:watch-list-rules") as Promise<GitWatchRule[]>;
}

/** 新增或更新单条监听规则 */
export async function saveWatchRule(
  payload: GitWatchRuleInput
): Promise<
  | { ok: true; rule: GitWatchRule; rules: GitWatchRule[] }
  | { ok: false; error: string }
> {
  return invoke()("cnb:watch-save-rule", payload) as Promise<
    | { ok: true; rule: GitWatchRule; rules: GitWatchRule[] }
    | { ok: false; error: string }
  >;
}

/** 删除监听规则 */
export async function deleteWatchRule(payload: {
  id: string;
}): Promise<{ ok: boolean; rules: GitWatchRule[] }> {
  return invoke()("cnb:watch-delete-rule", payload) as Promise<{
    ok: boolean;
    rules: GitWatchRule[];
  }>;
}

/** 按分组批量启用/暂停或同步目标分支 */
export async function updateWatchGroup(payload: {
  group: string;
  enabled?: boolean;
  targets?: string[];
}): Promise<{ ok: boolean; rules: GitWatchRule[] }> {
  return invoke()("cnb:watch-update-group", payload) as Promise<{
    ok: boolean;
    rules: GitWatchRule[];
  }>;
}

/** 订阅主进程推送的最新监听规则列表 */
export function onWatchRulesUpdated(callback: (rules: GitWatchRule[]) => void) {
  const ipc = window.ipcRenderer;
  if (!ipc?.on || !ipc?.off) return () => {};
  const handler = (_event: any, payload: GitWatchRule[]) => callback(payload);
  ipc.on("cnb:watch-rules-updated", handler);
  return () => {
    ipc.off("cnb:watch-rules-updated", handler);
  };
}

/** 订阅后台自动合并的开始/完成事件 */
export function onAutoMergeEvent(
  callback: (event: AutoMergeEventPayload) => void
) {
  const ipc = window.ipcRenderer;
  if (!ipc?.on || !ipc?.off) return () => {};
  const handler = (_event: any, payload: AutoMergeEventPayload) =>
    callback(payload);
  ipc.on("cnb:watch-auto-merge-event", handler);
  return () => {
    ipc.off("cnb:watch-auto-merge-event", handler);
  };
}

/** 订阅用户点击后台自动合并系统通知后要求打开的结果详情事件 */
export function onWatchOpenResult(
  callback: (event: AutoMergeEventPayload) => void
) {
  const ipc = window.ipcRenderer;
  if (!ipc?.on || !ipc?.off) return () => {};
  const handler = (_event: any, payload: AutoMergeEventPayload) =>
    callback(payload);
  ipc.on("cnb:watch-open-result", handler);
  return () => {
    ipc.off("cnb:watch-open-result", handler);
  };
}
