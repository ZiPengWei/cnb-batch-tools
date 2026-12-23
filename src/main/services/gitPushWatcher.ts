import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type {
  AutoMergeEventPayload,
  GitWatchRule,
  GitWatchRuleInput,
  GitWatchRuleStatus,
  InspectLocalGitRemote,
  InspectLocalGitResult,
  WatchMergeStyle,
} from "../../shared/cnb/types";
import type { MergePair, MergeResult } from "./mergeTypes";

export type WatchNotifyPayload = {
  title: string;
  body: string;
  urgent: boolean;
  event: AutoMergeEventPayload;
};

export type ParsedReflogPush = {
  oldSha: string;
  newSha: string;
  tsMs: number;
  isPush: boolean;
  action: string;
};

export type GitPushWatchOptions = {
  /** 规则 JSON 持久化路径 */
  storageFile: string;
  /** 检查当前 CNB 客户端是否已持有有效凭证 */
  hasCredentials: () => boolean;
  /** 执行单次批量合并的回调 */
  runMerge: (
    repo: string,
    pairs: MergePair[],
    opts?: {
      mergeStyle?: WatchMergeStyle;
      onLog?: (msg: string, error?: boolean) => void;
    }
  ) => Promise<MergeResult>;
  /** 规则列表发生变更（含增删改与运行状态刷新）时回调 */
  onRulesChanged?: (rules: GitWatchRule[]) => void;
  /** 自动合并开始/结束时回调 */
  onAutoMergeEvent?: (ev: AutoMergeEventPayload) => void;
  /** 需要向用户弹系统通知时回调 */
  onNotify?: (payload: WatchNotifyPayload) => void;
  /** 同一仓库同分支连续 push 合并防抖时间（毫秒，默认 2000） */
  debounceMs?: number;
  /** 兜底巡检间隔（毫秒，默认 4000；设为 0 关闭定时巡检） */
  pollIntervalMs?: number;
  /** 仅触发该时间窗口内的 reflog 推送记录（毫秒，默认 120_000；设为 0 不限） */
  maxReflogAgeMs?: number;
};

const ZERO_SHA_RE = /^0+$/;
const PROTECTED_SOURCE_BRANCHES = new Set(["main", "master"]);
const DEFAULT_DEBOUNCE_MS = 2000;
const DEFAULT_POLL_INTERVAL_MS = 4000;
const DEFAULT_MAX_REFLOG_AGE_MS = 120_000;
const SCAN_DEBOUNCE_MS = 120;

/**
 * 解析本地目录的 Git 元数据目录：
 * - 普通仓库：`<localPath>/.git` 即 `gitDir` 与 `commonDir`
 * - Worktree / Submodule：`.git` 为包含 `gitdir: ...` 的文件，且若存在 `commondir` 则指向共享的 commonDir
 */
export function resolveGitDirs(
  localPath: string
): { gitDir: string; commonDir: string } | null {
  const root = String(localPath || "").trim();
  if (!root) return null;
  const dotGit = path.join(root, ".git");
  try {
    const stat = fs.statSync(dotGit);
    let gitDir = "";
    if (stat.isDirectory()) {
      gitDir = dotGit;
    } else if (stat.isFile()) {
      const text = fs.readFileSync(dotGit, "utf-8");
      const match = text.match(/^\s*gitdir:\s*(.+?)\s*$/m);
      if (!match?.[1]) return null;
      gitDir = path.resolve(root, match[1]);
      if (!fs.existsSync(gitDir) || !fs.statSync(gitDir).isDirectory()) {
        return null;
      }
    } else {
      return null;
    }

    let commonDir = gitDir;
    const commonDirFile = path.join(gitDir, "commondir");
    try {
      if (fs.existsSync(commonDirFile) && fs.statSync(commonDirFile).isFile()) {
        const rel = fs.readFileSync(commonDirFile, "utf-8").trim();
        if (rel) {
          const resolved = path.resolve(gitDir, rel);
          if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
            commonDir = resolved;
          }
        }
      }
    } catch {
      // ignore commondir read failure
    }

    return { gitDir, commonDir };
  } catch {
    return null;
  }
}

/**
 * 从 Git remote URL 中解析 CNB 仓库完整路径（支持多级组织路径，如 `org/sub/repo`）。
 * 支持格式：
 * - `https://cnb.cool/org/repo.git` / `http://...`
 * - `git@cnb.cool:org/sub/repo.git`
 * - `ssh://git@cnb.cool:22/org/repo.git`
 */
export function parseCnbRepoFromRemoteUrl(remoteUrl: string): string {
  const raw = String(remoteUrl || "").trim();
  if (!raw) return "";

  let repoPath = "";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
    try {
      const parsed = new URL(raw);
      repoPath = parsed.pathname || "";
    } catch {
      return "";
    }
  } else {
    // SCP-like SSH: [user@]host:org/repo(.git)
    const scpMatch = raw.match(/^(?:[^@\s]+@)?[^:\s]+:(.+)$/);
    if (!scpMatch?.[1]) return "";
    repoPath = scpMatch[1];
  }

  const normalized = repoPath
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");

  if (!normalized || !normalized.includes("/")) return "";
  return normalized;
}

/** 从 `.git/config` 文本中提取全部 `[remote "<name>"]` 及其 `url` */
function parseGitConfigRemotes(configText: string): InspectLocalGitRemote[] {
  const remotes: InspectLocalGitRemote[] = [];
  const lines = configText.split(/\r?\n/);
  let currentRemote: string | null = null;
  const urlByRemote = new Map<string, string>();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;

    if (trimmed.startsWith("[")) {
      const secMatch = trimmed.match(/^\[remote\s+"([^"]+)"\]$/i);
      currentRemote = secMatch ? secMatch[1] : null;
      continue;
    }

    if (currentRemote && !urlByRemote.has(currentRemote)) {
      const urlMatch = trimmed.match(/^url\s*=\s*(.+)$/i);
      if (urlMatch?.[1]) {
        urlByRemote.set(currentRemote, urlMatch[1].trim());
      }
    }
  }

  for (const [name, url] of urlByRemote.entries()) {
    remotes.push({
      name,
      url,
      repo: parseCnbRepoFromRemoteUrl(url),
    });
  }
  return remotes;
}

/** 检测本地目录是否为 Git 仓库，并提取 CNB 仓库路径、remote 名与当前分支 */
export function inspectLocalGitRepo(localPath: string): InspectLocalGitResult {
  const trimmed = String(localPath || "").trim();
  if (!trimmed) {
    return { ok: false, localPath: trimmed, error: "请选择有效的本地目录" };
  }
  const dirs = resolveGitDirs(trimmed);
  if (!dirs) {
    return {
      ok: false,
      localPath: trimmed,
      error: "该目录不是有效的 Git 仓库（未找到 .git）",
    };
  }

  let remotes: InspectLocalGitRemote[] = [];
  try {
    const configPath = path.join(dirs.commonDir, "config");
    if (fs.existsSync(configPath)) {
      const configText = fs.readFileSync(configPath, "utf-8");
      remotes = parseGitConfigRemotes(configText);
    }
  } catch {
    remotes = [];
  }

  // 优先选 origin（且能解析出 repo），其次 cnb.cool 域名，其次 origin，其次首个 remote
  const chosen =
    remotes.find((r) => r.name === "origin" && r.repo) ||
    remotes.find((r) => r.url.toLowerCase().includes("cnb.cool") && r.repo) ||
    remotes.find((r) => Boolean(r.repo)) ||
    remotes.find((r) => r.name === "origin") ||
    remotes[0];

  let currentBranch = "";
  try {
    const headPath = path.join(dirs.gitDir, "HEAD");
    if (fs.existsSync(headPath)) {
      const headText = fs.readFileSync(headPath, "utf-8").trim();
      const refMatch = headText.match(/^ref:\s*refs\/heads\/(.+)$/);
      if (refMatch?.[1]) currentBranch = refMatch[1].trim();
    }
  } catch {
    // ignore HEAD read error
  }

  const repo = chosen?.repo || "";
  const fallbackName = path.basename(trimmed) || trimmed;
  const name = repo ? repo.split("/").pop() || fallbackName : fallbackName;

  return {
    ok: true,
    localPath: trimmed,
    name,
    repo,
    remoteName: chosen?.name || "origin",
    remoteUrl: chosen?.url || "",
    currentBranch: currentBranch || undefined,
    remotes,
  };
}

/**
 * 解析 Git remote reflog 文件的最后一条记录：
 * 格式：`<oldSha> <newSha> <name> <<email>> <unixSec> <tz>\t<action>`
 * 仅当动作以 `update by push` 开头且 `newSha` 非全 `0`（排除删分支）时标记 `isPush = true`。
 */
export function parseLastReflogPush(content: string): ParsedReflogPush | null {
  if (!content) return null;
  const lines = content.split(/\r?\n/);
  let lastLine = "";
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const candidate = lines[i]?.trim();
    if (candidate) {
      lastLine = candidate;
      break;
    }
  }
  if (!lastLine) return null;

  const tabIdx = lastLine.indexOf("\t");
  const meta = tabIdx >= 0 ? lastLine.slice(0, tabIdx) : lastLine;
  const action = tabIdx >= 0 ? lastLine.slice(tabIdx + 1).trim() : "";

  const shaMatch = meta.match(/^([0-9a-f]{7,64})\s+([0-9a-f]{7,64})\s+(.+)$/i);
  if (!shaMatch) return null;
  const oldSha = shaMatch[1];
  const newSha = shaMatch[2];
  const tail = shaMatch[3];

  const tsMatch = tail.match(/(\d{9,12})\s+[+-]\d{4}\s*$/);
  const tsMs = tsMatch ? Number(tsMatch[1]) * 1000 : Date.now();
  const isPush =
    action.toLowerCase().startsWith("update by push") && !ZERO_SHA_RE.test(newSha);

  return { oldSha, newSha, tsMs, isPush, action };
}

/**
 * 以 O(1) 方式从 reflog 文件末尾读取最后一条记录并解析，
 * 避免大仓库长期积累的数 MB reflog 被整文件同步读入主进程。
 * 默认先读最后 4KB，若未找到完整末行则倍增重试至 64KB 兜底。
 */
export function readLastReflogPushFromFile(
  filePath: string
): ParsedReflogPush | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const stat = fs.fstatSync(fd);
    const size = stat.size;
    if (size <= 0) return null;

    let readSize = Math.min(size, 4096);
    const maxReadSize = Math.min(size, 65536);

    for (;;) {
      const start = size - readSize;
      const buf = Buffer.allocUnsafe(readSize);
      const bytesRead = fs.readSync(fd, buf, 0, readSize, start);
      const chunk = buf.toString("utf-8", 0, bytesRead);
      const firstNewline = chunk.indexOf("\n");
      // 若从文件中间开始读，丢弃可能被截断的第一行残片（除非整段只有一行）
      const trimmedTail =
        start > 0 && firstNewline >= 0
          ? chunk.slice(firstNewline + 1)
          : chunk;
      const parsed = parseLastReflogPush(trimmedTail);
      if (parsed) return parsed;
      if (readSize >= maxReadSize || start === 0) break;
      readSize = Math.min(maxReadSize, readSize * 2);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore close error */
      }
    }
  }
}

/**
 * 判断被 push 的源分支是否应触发自动合并：
 * 1. 自动排除 `main` / `master` 保护分支
 * 2. 自动排除当前规则配置的目标分支自身
 * 3. 若配置了 `sourceBranchPrefixes`（非空），仅放行匹配其中任一前缀的分支
 */
export function shouldTriggerAutoMergeForBranch(
  branch: string,
  rule: Pick<GitWatchRule, "targets" | "sourceBranchPrefixes">
): boolean {
  const b = String(branch || "").trim();
  if (!b) return false;
  if (PROTECTED_SOURCE_BRANCHES.has(b)) return false;

  const targetSet = new Set(
    (rule.targets || []).map((t) => String(t || "").trim()).filter(Boolean)
  );
  if (targetSet.has(b)) return false;

  const prefixes = (rule.sourceBranchPrefixes || [])
    .map((p) => String(p || "").trim())
    .filter(Boolean);
  if (prefixes.length > 0) {
    return prefixes.some((prefix) => b.startsWith(prefix));
  }
  return true;
}

function normalizeTargets(list: string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list || []) {
    const val = String(item || "").trim();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

function normalizePrefixes(list: string[] | undefined): string[] | undefined {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list || []) {
    const val = String(item || "").trim();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out.length > 0 ? out : undefined;
}

function normalizeMergeStyle(style: unknown): WatchMergeStyle {
  if (style === "squash" || style === "rebase") return style;
  return "merge";
}

function normalizeRule(raw: Partial<GitWatchRule>): GitWatchRule | null {
  const localPath = String(raw.localPath || "").trim();
  const repo = String(raw.repo || "").trim();
  if (!localPath || !repo) return null;

  const id = String(raw.id || "").trim() || crypto.randomUUID();
  const fallbackName = repo.split("/").pop() || path.basename(localPath) || repo;
  const name = String(raw.name || "").trim() || fallbackName;
  const group = String(raw.group || "").trim();
  const remoteName = String(raw.remoteName || "").trim() || "origin";
  const targets = normalizeTargets(raw.targets);
  const sourceBranchPrefixes = normalizePrefixes(raw.sourceBranchPrefixes);
  const mergeStyle = normalizeMergeStyle(raw.mergeStyle);
  const enabled = raw.enabled !== false;
  const notifyOnSuccess = Boolean(raw.notifyOnSuccess);

  // 重启加载时若上次停在 running，复位为 undefined 避免假性运行中状态
  const lastStatus: GitWatchRuleStatus | undefined =
    raw.lastStatus && raw.lastStatus !== "running" ? raw.lastStatus : undefined;

  return {
    id,
    localPath,
    repo,
    name,
    group,
    enabled,
    remoteName,
    targets,
    sourceBranchPrefixes,
    mergeStyle,
    notifyOnSuccess,
    lastTriggeredAt:
      typeof raw.lastTriggeredAt === "number" ? raw.lastTriggeredAt : undefined,
    lastSourceBranch:
      typeof raw.lastSourceBranch === "string" ? raw.lastSourceBranch : undefined,
    lastStatus,
    lastSummaryText:
      lastStatus && typeof raw.lastSummaryText === "string"
        ? raw.lastSummaryText
        : undefined,
  };
}

/** 递归收集某个目录下所有普通文件的 POSIX 相对路径（分支名可包含 `/`） */
function collectRelativeFiles(baseDir: string, prefix = ""): string[] {
  const out: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(baseDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectRelativeFiles(full, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

function summarizeMergeResult(
  source: string,
  summary: MergeResult
): { status: GitWatchRuleStatus; summaryText: string } {
  const mergedCount = summary.merged.length;
  const conflictTargets = summary.conflicts.map((c) => c.target);
  const failureTargets = summary.failures.map((f) => f.target);

  if (conflictTargets.length > 0) {
    const parts = [`${conflictTargets.join("、")} 冲突`];
    if (failureTargets.length > 0) parts.push(`${failureTargets.join("、")} 失败`);
    if (mergedCount > 0) parts.push(`已合并 ${mergedCount} 个`);
    return { status: "conflict", summaryText: `${source}：${parts.join("，")}` };
  }
  if (failureTargets.length > 0 || !summary.ok) {
    const reason = summary.failures[0]?.reason;
    const detail = failureTargets.length
      ? `${failureTargets.join("、")} 失败`
      : reason || "自动合并失败";
    const suffix = mergedCount > 0 ? `，已合并 ${mergedCount} 个` : "";
    return { status: "failure", summaryText: `${source}：${detail}${suffix}` };
  }
  if (mergedCount > 0) {
    const mergedTargets = summary.merged.map((m) => m.target).join("、");
    return {
      status: "success",
      summaryText: `${source} → ${mergedTargets} 已合并`,
    };
  }
  return {
    status: "noop",
    summaryText: `${source}：所有目标分支均无新变更`,
  };
}

type ActiveWatcher = {
  ruleId: string;
  remoteName: string;
  remoteLogsDir: string;
  watcher: fs.FSWatcher | null;
  lastSeenSha: Map<string, string>;
  /** 按分支缓存上次扫描的文件 (mtimeMs, size)，未变化时跳过文件读取 */
  fileStats: Map<string, { mtimeMs: number; size: number }>;
  scanTimer: ReturnType<typeof setTimeout> | null;
};

type QueuedMergeTask = {
  ruleId: string;
  branch: string;
  sha: string;
};

/**
 * 本地 Git 项目 Push 监听与自动合并服务。
 * 通过零侵入监听 `.git/logs/refs/remotes/<remote>/` reflog 变化触发自动批量合并。
 */
export class GitPushWatchService {
  private rules: GitWatchRule[] = [];
  private activeWatchers = new Map<string, ActiveWatcher>();
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private pendingTasks: QueuedMergeTask[] = [];
  private isDraining = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  private readonly debounceMs: number;
  private readonly pollIntervalMs: number;
  private readonly maxReflogAgeMs: number;

  constructor(private readonly opts: GitPushWatchOptions) {
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.maxReflogAgeMs = opts.maxReflogAgeMs ?? DEFAULT_MAX_REFLOG_AGE_MS;

    this.loadFromDisk();
    this.syncAllWatchers();
    this.startPollingIfNeeded();
  }

  listRules(): GitWatchRule[] {
    return this.rules.map((r) => ({
      ...r,
      targets: [...r.targets],
      sourceBranchPrefixes: r.sourceBranchPrefixes
        ? [...r.sourceBranchPrefixes]
        : undefined,
    }));
  }

  /** 新增或更新单条监听规则 */
  upsertRule(input: GitWatchRuleInput): GitWatchRule {
    const existing = input.id
      ? this.rules.find((r) => r.id === input.id)
      : this.rules.find(
          (r) =>
            path.resolve(r.localPath) === path.resolve(input.localPath) &&
            r.remoteName === (input.remoteName || "origin")
        );

    const normalized = normalizeRule({
      ...existing,
      ...input,
      id: existing?.id || input.id || crypto.randomUUID(),
      // 编辑时保留最近运行状态（除非路径或仓库发生改变）
      lastTriggeredAt:
        existing && existing.localPath === input.localPath
          ? existing.lastTriggeredAt
          : undefined,
      lastSourceBranch:
        existing && existing.localPath === input.localPath
          ? existing.lastSourceBranch
          : undefined,
      lastStatus:
        existing && existing.localPath === input.localPath
          ? existing.lastStatus
          : undefined,
      lastSummaryText:
        existing && existing.localPath === input.localPath
          ? existing.lastSummaryText
          : undefined,
    });

    if (!normalized) {
      throw new Error("本地目录与 CNB 仓库路径不能为空");
    }

    const idx = this.rules.findIndex((r) => r.id === normalized.id);
    if (idx >= 0) {
      this.rules[idx] = normalized;
    } else {
      this.rules.unshift(normalized);
    }

    this.persistToDisk();
    this.syncRuleWatcher(normalized);
    this.emitRulesChanged();
    return { ...normalized, targets: [...normalized.targets] };
  }

  /** 删除一条监听规则 */
  deleteRule(id: string): boolean {
    const idx = this.rules.findIndex((r) => r.id === id);
    if (idx < 0) return false;
    this.rules.splice(idx, 1);
    this.teardownWatcher(id);
    this.clearPendingForRule(id);
    this.persistToDisk();
    this.emitRulesChanged();
    return true;
  }

  /** 按分组批量切换启停或同步目标分支 */
  updateGroup(
    group: string,
    patch: { enabled?: boolean; targets?: string[] }
  ): GitWatchRule[] {
    const groupName = String(group || "").trim();
    const nextTargets =
      patch.targets !== undefined ? normalizeTargets(patch.targets) : undefined;
    let changed = false;

    for (const rule of this.rules) {
      if (rule.group !== groupName) continue;
      if (typeof patch.enabled === "boolean" && rule.enabled !== patch.enabled) {
        rule.enabled = patch.enabled;
        changed = true;
      }
      if (nextTargets !== undefined) {
        rule.targets = [...nextTargets];
        changed = true;
      }
      this.syncRuleWatcher(rule);
    }

    if (changed) {
      this.persistToDisk();
      this.emitRulesChanged();
    }
    return this.listRules();
  }

  /** 立刻扫描指定规则（或全部活跃规则）的 reflog，便于测试与兜底触发 */
  scanRuleNow(ruleId?: string): void {
    if (this.disposed) return;
    if (ruleId) {
      this.scanSingleRule(ruleId);
      return;
    }
    for (const id of this.activeWatchers.keys()) {
      this.scanSingleRule(id);
    }
  }

  /** 当前是否有正在执行或排队中的后台自动合并任务 */
  isBusy(): boolean {
    return this.isDraining || this.pendingTasks.length > 0;
  }

  /** 释放所有文件监听句柄与定时器 */
  dispose(): void {
    this.disposed = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    for (const id of Array.from(this.activeWatchers.keys())) {
      this.teardownWatcher(id);
    }
    this.pendingTasks.length = 0;
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.opts.storageFile)) {
        this.rules = [];
        return;
      }
      const raw = fs.readFileSync(this.opts.storageFile, "utf-8");
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        this.rules = [];
        return;
      }
      const loaded: GitWatchRule[] = [];
      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const normalized = normalizeRule(item as Partial<GitWatchRule>);
        if (normalized) loaded.push(normalized);
      }
      this.rules = loaded;
    } catch {
      this.rules = [];
    }
  }

  private persistToDisk(): void {
    try {
      const dir = path.dirname(this.opts.storageFile);
      fs.mkdirSync(dir, { recursive: true });
      const tmpFile = `${this.opts.storageFile}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(this.rules, null, 2), "utf-8");
      fs.renameSync(tmpFile, this.opts.storageFile);
    } catch {
      // 落盘失败不阻塞内存监听流程
    }
  }

  private emitRulesChanged(): void {
    try {
      this.opts.onRulesChanged?.(this.listRules());
    } catch {
      // ignore listener errors
    }
  }

  private startPollingIfNeeded(): void {
    if (this.pollIntervalMs <= 0) return;
    this.pollTimer = setInterval(() => {
      if (this.disposed) return;
      for (const id of this.activeWatchers.keys()) {
        this.scanSingleRule(id);
      }
    }, this.pollIntervalMs);
    if (typeof this.pollTimer.unref === "function") {
      this.pollTimer.unref();
    }
  }

  private syncAllWatchers(): void {
    const activeIds = new Set(this.rules.map((r) => r.id));
    for (const id of Array.from(this.activeWatchers.keys())) {
      if (!activeIds.has(id)) this.teardownWatcher(id);
    }
    for (const rule of this.rules) {
      this.syncRuleWatcher(rule);
    }
  }

  private syncRuleWatcher(rule: GitWatchRule): void {
    if (this.disposed) return;
    if (!rule.enabled || rule.targets.length === 0 || !rule.repo.trim()) {
      this.teardownWatcher(rule.id);
      return;
    }

    const dirs = resolveGitDirs(rule.localPath);
    if (!dirs) {
      this.teardownWatcher(rule.id);
      return;
    }

    const remoteName = rule.remoteName || "origin";
    const remoteLogsDir = path.join(
      dirs.commonDir,
      "logs",
      "refs",
      "remotes",
      remoteName
    );
    const existing = this.activeWatchers.get(rule.id);
    if (existing && existing.remoteLogsDir === remoteLogsDir) {
      return;
    }

    // 路径或 remote 变了，重建 watcher 与基线
    this.teardownWatcher(rule.id);

    const { lastSeenSha, fileStats } = this.buildBaselineSnapshot(remoteLogsDir);
    const logsDir = path.join(dirs.commonDir, "logs");
    const watchTarget = fs.existsSync(logsDir) ? logsDir : dirs.commonDir;

    let watcher: fs.FSWatcher | null = null;
    const normalizedRemote = remoteName.toLowerCase();
    const onFsEvent = (_eventType: string, filename: string | Buffer | null) => {
      if (this.disposed) return;
      const nameStr = filename ? String(filename).replace(/\\/g, "/").toLowerCase() : "";
      // 精准过滤：日常 commit / checkout / HEAD 变动不触发扫描
      if (nameStr) {
        if (watchTarget === logsDir) {
          if (
            !nameStr.includes("remotes") &&
            !nameStr.includes(normalizedRemote)
          ) {
            return;
          }
          // 若明确带有 remotes/ 前缀但不是目标 remote，直接跳过
          if (
            nameStr.includes("remotes/") &&
            !nameStr.includes(`remotes/${normalizedRemote}`)
          ) {
            return;
          }
        } else if (!nameStr.includes("logs") && !nameStr.includes("remotes")) {
          return;
        }
      }
      this.scheduleScan(rule.id);
    };

    try {
      watcher = fs.watch(watchTarget, { recursive: true }, onFsEvent);
    } catch {
      try {
        watcher = fs.watch(watchTarget, onFsEvent);
      } catch {
        watcher = null;
      }
    }
    if (watcher) {
      watcher.on("error", () => {
        // 忽略偶发目录移除/重建错误，后续由定时巡检兜底
      });
    }

    this.activeWatchers.set(rule.id, {
      ruleId: rule.id,
      remoteName,
      remoteLogsDir,
      watcher,
      lastSeenSha,
      fileStats,
      scanTimer: null,
    });
  }

  private teardownWatcher(ruleId: string): void {
    const entry = this.activeWatchers.get(ruleId);
    if (!entry) return;
    if (entry.scanTimer) {
      clearTimeout(entry.scanTimer);
      entry.scanTimer = null;
    }
    try {
      entry.watcher?.close();
    } catch {
      // ignore close error
    }
    this.activeWatchers.delete(ruleId);
  }

  private clearPendingForRule(ruleId: string): void {
    const prefix = `${ruleId}::`;
    for (const [key, timer] of this.debounceTimers.entries()) {
      if (key.startsWith(prefix)) {
        clearTimeout(timer);
        this.debounceTimers.delete(key);
      }
    }
    this.pendingTasks = this.pendingTasks.filter((t) => t.ruleId !== ruleId);
  }

  private buildBaselineSnapshot(remoteLogsDir: string): {
    lastSeenSha: Map<string, string>;
    fileStats: Map<string, { mtimeMs: number; size: number }>;
  } {
    const lastSeenSha = new Map<string, string>();
    const fileStats = new Map<string, { mtimeMs: number; size: number }>();
    if (!fs.existsSync(remoteLogsDir)) return { lastSeenSha, fileStats };
    const files = collectRelativeFiles(remoteLogsDir);
    for (const branch of files) {
      const fullPath = path.join(remoteLogsDir, ...branch.split("/"));
      try {
        const stat = fs.statSync(fullPath);
        fileStats.set(branch, { mtimeMs: stat.mtimeMs, size: stat.size });
        const parsed = readLastReflogPushFromFile(fullPath);
        if (parsed?.newSha) {
          lastSeenSha.set(branch, parsed.newSha);
        }
      } catch {
        // ignore unreadable file
      }
    }
    return { lastSeenSha, fileStats };
  }

  private scheduleScan(ruleId: string): void {
    const active = this.activeWatchers.get(ruleId);
    if (!active || this.disposed) return;
    if (active.scanTimer) clearTimeout(active.scanTimer);
    active.scanTimer = setTimeout(() => {
      active.scanTimer = null;
      this.scanSingleRule(ruleId);
    }, SCAN_DEBOUNCE_MS);
  }

  private scanSingleRule(ruleId: string): void {
    if (this.disposed) return;
    const active = this.activeWatchers.get(ruleId);
    const rule = this.rules.find((r) => r.id === ruleId);
    if (!active || !rule || !rule.enabled) return;
    if (!fs.existsSync(active.remoteLogsDir)) return;

    const now = Date.now();
    const files = collectRelativeFiles(active.remoteLogsDir);

    for (const branch of files) {
      const fullPath = path.join(active.remoteLogsDir, ...branch.split("/"));
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      const prevStat = active.fileStats.get(branch);
      if (
        prevStat &&
        prevStat.mtimeMs === stat.mtimeMs &&
        prevStat.size === stat.size
      ) {
        continue;
      }
      active.fileStats.set(branch, { mtimeMs: stat.mtimeMs, size: stat.size });

      const parsed = readLastReflogPushFromFile(fullPath);
      if (!parsed) continue;

      const prevSha = active.lastSeenSha.get(branch);
      if (prevSha === parsed.newSha) continue;

      // 无论后续是否触发，立刻记录已见 SHA，确保同一次推送严格幂等且非 push 记录不反复读取
      active.lastSeenSha.set(branch, parsed.newSha);

      if (!parsed.isPush) continue;
      if (
        this.maxReflogAgeMs > 0 &&
        now - parsed.tsMs > this.maxReflogAgeMs
      ) {
        continue;
      }
      if (!shouldTriggerAutoMergeForBranch(branch, rule)) continue;

      this.schedulePushTask(rule.id, branch, parsed.newSha);
    }
  }

  private schedulePushTask(ruleId: string, branch: string, sha: string): void {
    if (this.disposed) return;
    const key = `${ruleId}::${branch}`;
    const existingTimer = this.debounceTimers.get(key);
    if (existingTimer) clearTimeout(existingTimer);

    const runEnqueue = () => {
      this.debounceTimers.delete(key);
      if (this.disposed) return;
      // 若队列里已有同 (ruleId, branch) 等待中任务，替换为最新 sha
      const existingIdx = this.pendingTasks.findIndex(
        (t) => t.ruleId === ruleId && t.branch === branch
      );
      if (existingIdx >= 0) {
        this.pendingTasks[existingIdx] = { ruleId, branch, sha };
      } else {
        this.pendingTasks.push({ ruleId, branch, sha });
      }
      void this.drainQueue();
    };

    if (this.debounceMs <= 0) {
      runEnqueue();
      return;
    }

    const timer = setTimeout(runEnqueue, this.debounceMs);
    this.debounceTimers.set(key, timer);
  }

  private async drainQueue(): Promise<void> {
    if (this.isDraining || this.disposed) return;
    this.isDraining = true;
    try {
      while (!this.disposed && this.pendingTasks.length > 0) {
        const task = this.pendingTasks.shift();
        if (!task) continue;
        await this.executeTask(task);
      }
    } finally {
      this.isDraining = false;
    }
  }

  private async executeTask(task: QueuedMergeTask): Promise<void> {
    const rule = this.rules.find((r) => r.id === task.ruleId);
    if (!rule || !rule.enabled) return;

    const targets = rule.targets.filter((t) => t && t !== task.branch);
    if (targets.length === 0) return;

    const runId = `auto-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const now = Date.now();

    if (!this.opts.hasCredentials()) {
      const reason = "尚未登录 CNB，无法自动合并，请打开工具完成登录";
      const summary: MergeResult = {
        ok: false,
        merged: [],
        conflicts: [],
        noop: [],
        failures: targets.map((target) => ({
          type: "failure",
          source: task.branch,
          target,
          reason,
        })),
      };
      const logLines = [`[错误] ${reason}`];
      rule.lastTriggeredAt = now;
      rule.lastSourceBranch = task.branch;
      rule.lastStatus = "failure";
      rule.lastSummaryText = `${task.branch}：未登录 CNB`;
      this.persistToDisk();
      this.emitRulesChanged();

      const event: AutoMergeEventPayload = {
        runId,
        ruleId: rule.id,
        ruleName: rule.name,
        group: rule.group,
        repo: rule.repo,
        sourceBranch: task.branch,
        targets,
        sha: task.sha,
        phase: "finished",
        timestamp: now,
        summary,
        logLines,
        error: reason,
      };
      this.emitAutoMergeEvent(event);
      this.emitNotify({
        title: `自动合并失败：${rule.name}`,
        body: `${task.branch} → ${targets.join("、")}：${reason}`,
        urgent: true,
        event,
      });
      return;
    }

    // 标记开始执行
    rule.lastTriggeredAt = now;
    rule.lastSourceBranch = task.branch;
    rule.lastStatus = "running";
    rule.lastSummaryText = `正在合并 ${task.branch} → ${targets.join("、")}`;
    this.emitRulesChanged();

    this.emitAutoMergeEvent({
      runId,
      ruleId: rule.id,
      ruleName: rule.name,
      group: rule.group,
      repo: rule.repo,
      sourceBranch: task.branch,
      targets,
      sha: task.sha,
      phase: "started",
      timestamp: now,
    });

    const logLines: string[] = [
      `检测到本地 Push：${task.branch} (${task.sha.slice(0, 7)}) → 目标 ${targets.join("、")}`,
    ];
    const pairs: MergePair[] = targets.map((target) => ({
      source: task.branch,
      target,
    }));

    let summary: MergeResult;
    let errorMsg: string | undefined;

    try {
      summary = await this.opts.runMerge(rule.repo, pairs, {
        mergeStyle: rule.mergeStyle,
        onLog: (msg, isError) => {
          logLines.push(isError ? `[错误] ${msg}` : msg);
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || "自动合并异常");
      errorMsg = msg;
      logLines.push(`[错误] ${msg}`);
      summary = {
        ok: false,
        merged: [],
        conflicts: [],
        noop: [],
        failures: targets.map((target) => ({
          type: "failure",
          source: task.branch,
          target,
          reason: msg,
        })),
      };
    }

    const { status, summaryText } = summarizeMergeResult(task.branch, summary);
    const finishedAt = Date.now();
    // 规则可能在合并期间被删除，仅在仍存在时写回状态
    const latestRule = this.rules.find((r) => r.id === task.ruleId);
    if (latestRule) {
      latestRule.lastTriggeredAt = finishedAt;
      latestRule.lastSourceBranch = task.branch;
      latestRule.lastStatus = status;
      latestRule.lastSummaryText = summaryText;
      this.persistToDisk();
      this.emitRulesChanged();
    }

    const finishedEvent: AutoMergeEventPayload = {
      runId,
      ruleId: rule.id,
      ruleName: rule.name,
      group: rule.group,
      repo: rule.repo,
      sourceBranch: task.branch,
      targets,
      sha: task.sha,
      phase: "finished",
      timestamp: finishedAt,
      summary,
      logLines,
      error: errorMsg,
    };
    this.emitAutoMergeEvent(finishedEvent);

    // 通知策略：冲突或失败始终通知；成功仅在勾选 notifyOnSuccess 且确实合并了分支时通知
    if (!summary.ok) {
      const isConflict = summary.conflicts.length > 0;
      const title = isConflict
        ? `自动合并冲突：${rule.name}`
        : `自动合并失败：${rule.name}`;
      const detailParts: string[] = [];
      if (summary.conflicts.length > 0) {
        detailParts.push(
          `冲突：${summary.conflicts.map((c) => c.target).join("、")}`
        );
      }
      if (summary.failures.length > 0) {
        detailParts.push(
          `失败：${summary.failures
            .map((f) => `${f.target}${f.reason ? `(${f.reason})` : ""}`)
            .join("、")}`
        );
      }
      if (summary.merged.length > 0) {
        detailParts.push(
          `已合并：${summary.merged.map((m) => m.target).join("、")}`
        );
      }
      this.emitNotify({
        title,
        body: `分支 ${task.branch} — ${detailParts.join("；") || summaryText}`,
        urgent: true,
        event: finishedEvent,
      });
    } else if (summary.merged.length > 0 && rule.notifyOnSuccess) {
      this.emitNotify({
        title: `自动合并成功：${rule.name}`,
        body: `${task.branch} → ${summary.merged.map((m) => m.target).join("、")}`,
        urgent: false,
        event: finishedEvent,
      });
    }
  }

  private emitAutoMergeEvent(event: AutoMergeEventPayload): void {
    try {
      this.opts.onAutoMergeEvent?.(event);
    } catch {
      // ignore listener errors
    }
  }

  private emitNotify(payload: WatchNotifyPayload): void {
    try {
      this.opts.onNotify?.(payload);
    } catch {
      // ignore listener errors
    }
  }
}
