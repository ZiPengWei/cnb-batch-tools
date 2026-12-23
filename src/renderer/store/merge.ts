import { acceptHMRUpdate, defineStore } from "pinia";
import type {
  MergeStyle,
  MergeTargetStatus,
} from "../../main/services/mergeTypes";
import {
  batchMerge,
  cancelBatchMerge,
  notify,
  onBatchMergeLog,
  onBatchMergeProgress,
  setMergeRunning,
} from "../ipc/bridge";
import {
  registerSourceBranchSelectedHook,
  useProjectsStore,
} from "./projects";

export type { MergeStyle, MergeTargetStatus };

const isE2E =
  (import.meta as any).env?.VITE_E2E === "1" ||
  String((import.meta as any).env?.MODE || "").toLowerCase() === "e2e";

/** 按仓库记忆目标分支选择的持久化 key（LRU 上限内保留最近使用的仓库） */
const REPO_TARGETS_KEY = "cnb-repo-targets";
const REPO_TARGETS_CAP = 100;
/** 合并方式偏好持久化 key（merge / squash / rebase） */
const MERGE_STYLE_KEY = "cnb-merge-style";
/** 自定义核心环境分支持久化 key */
const CORE_BRANCHES_KEY = "cnb-core-branches";
export const DEFAULT_CORE_BRANCHES = ["dev", "test", "gray"] as const;

function sanitizeCoreBranches(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const clean = String(raw || "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function readCoreBranches(): string[] {
  try {
    const raw = localStorage.getItem(CORE_BRANCHES_KEY);
    if (raw === null) return [...DEFAULT_CORE_BRANCHES];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return sanitizeCoreBranches(
        parsed.filter((x): x is string => typeof x === "string"),
      );
    }
  } catch {
    /* ignore */
  }
  return [...DEFAULT_CORE_BRANCHES];
}

function readMergeStyle(): MergeStyle {
  try {
    const v = localStorage.getItem(MERGE_STYLE_KEY);
    if (v === "merge" || v === "squash" || v === "rebase") return v;
  } catch {
    /* ignore */
  }
  return "merge";
}

/** 合并历史记录（本地持久化，最近在前） */
export type MergeHistoryEntry = {
  ts: number;
  repo: string;
  /** 源分支（当前 UI 单源，多个时以"、"连接） */
  source: string;
  targets: string[];
  ok: boolean;
  merged: number;
  conflicts: number;
  failures: number;
  noop: number;
  message?: string;
  /** true 表示由本地 Git Push 监听自动触发 */
  auto?: boolean;
};

const MERGE_HISTORY_KEY = "cnb-merge-history";
const MERGE_HISTORY_CAP = 20;

function readMergeHistory(): MergeHistoryEntry[] {
  try {
    const raw = localStorage.getItem(MERGE_HISTORY_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr)
      ? arr.filter(
          (x): x is MergeHistoryEntry =>
            x && typeof x === "object" && typeof x.ts === "number",
        )
      : [];
  } catch {
    return [];
  }
}

/** 相对时间文案：刚刚 / N 分钟前 / N 小时前 / N 天前 / 具体日期 */
export function formatRelativeTime(ts: number, now = Date.now()): string {
  const diff = Math.max(0, now - ts);
  const MIN = 60_000;
  const HOUR = 3_600_000;
  const DAY = 86_400_000;
  if (diff < MIN) return "刚刚";
  if (diff < HOUR) return `${Math.floor(diff / MIN)} 分钟前`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} 小时前`;
  if (diff < 30 * DAY) return `${Math.floor(diff / DAY)} 天前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

function readRepoTargets(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(REPO_TARGETS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveRepoTargets(repo: string, targets: string[]) {
  try {
    const all = readRepoTargets();
    // 先删再写，保持 LRU 顺序（最近使用的仓库排在最后，超限时从最旧开始淘汰）
    delete all[repo];
    const keys = Object.keys(all);
    if (keys.length >= REPO_TARGETS_CAP) {
      for (const k of keys.slice(0, keys.length - REPO_TARGETS_CAP + 1)) {
        delete all[k];
      }
    }
    all[repo] = targets;
    localStorage.setItem(REPO_TARGETS_KEY, JSON.stringify(all));
  } catch {
    /* ignore */
  }
}

/**
 * 批量合并结果摘要（分支级明细）
 * - merged: 成功合并的分支对
 * - conflicts: 检测到冲突被跳过（PR 已取消）的分支对
 * - noop: 无变更跳过
 * - failures: 其他失败
 */
export type MergeRunSummary = {
  ok: boolean;
  merged: Array<{ source: string; target: string; prNumber?: string }>;
  conflicts: Array<{
    source: string;
    target: string;
    reason?: string;
    prNumber?: string;
    reused?: boolean;
  }>;
  noop: Array<{ source: string; target: string; reason?: string }>;
  failures: Array<{
    source: string;
    target: string;
    reason?: string;
    prNumber?: string;
    reused?: boolean;
  }>;
  message?: string;
  /** true 表示本次批量合并被用户中途手动停止 */
  cancelled?: boolean;
};

export type MergeLogLine = {
  ts: number;
  text: string;
  error?: boolean;
};

function normalizeLogText(text: string) {
  const normalized = String(text ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/^\n+|\n+$/g, "");
  return normalized.trim() ? normalized : "";
}

const MAX_RAW_LOG_LINES = 20000;

export const useMergeStore = defineStore("merge", {
  state: () => ({
    targetFilter: "",
    targets: [] as string[],
    selectedTargets: [] as string[],
    /** 上次 setTargets 时所属的仓库（用于识别仓库切换，强制走恢复分支） */
    lastTargetsRepo: "",
    logLines: [] as MergeLogLine[],
    /** 结构化各目标分支实时合并状态（由主进程 cnb:batch-merge-progress 直接推送） */
    targetProgress: {} as Record<string, MergeTargetStatus>,
    running: false,
    cancelling: false,
    activeRunId: "",
    /** 合并方式偏好（merge / squash / rebase），本地持久化 */
    mergeStyle: readMergeStyle() as MergeStyle,
    /** 自定义核心环境分支（置顶展示并支持一键勾选），本地持久化 */
    coreBranches: readCoreBranches() as string[],
    /** 合并历史（本地持久化，最近在前） */
    history: readMergeHistory(),
  }),
  getters: {
    /** 指定仓库的最近一次合并记录（无记录返回 null） */
    lastRunFor(state) {
      return (repo: string): MergeHistoryEntry | null =>
        state.history.find((h) => h.repo === repo) || null;
    },
  },
  actions: {
    /**
     * 更新目标分支候选列表。
     * - 分支集合未变（仅顺序变化，如后台提交时间排序完成）→ 保留当前选择；
     * - 分支集合变化（切换仓库/刷新）→ 恢复该仓库上次保存的目标分支选择
     *   （过滤已不存在的分支），省去重复勾选。
     */
    setTargets(branches: string[]) {
      const next = branches.slice();
      const repo = useProjectsStore().selectedRepo;
      // 仓库变化时集合比较无意义（新仓库分支可能与旧仓库恰好相同），强制走恢复
      const repoChanged = repo !== this.lastTargetsRepo;
      this.lastTargetsRepo = repo;
      const prevSet = new Set(this.targets);
      const sameSet =
        !repoChanged &&
        prevSet.size === next.length &&
        next.every((b) => prevSet.has(b));
      this.targets = next;
      const nextSet = new Set(next);
      if (sameSet) {
        this.selectedTargets = this.selectedTargets.filter((t) =>
          nextSet.has(t)
        );
        return;
      }
      const saved = readRepoTargets()[repo] || [];
      this.selectedTargets = saved.filter((t) => nextSet.has(t));
    },
    /** 覆盖式设置目标分支选择 */
    setSelectedTargets(list: string[]) {
      this.selectedTargets = [...new Set(list)];
      this.persistCurrentTargets();
    },
    /** 并集式追加目标分支选择（全选当前） */
    addSelectedTargets(list: string[]) {
      this.selectedTargets = [
        ...new Set([...this.selectedTargets, ...list]),
      ];
      this.persistCurrentTargets();
    },
    /** 差集式移除目标分支选择（再次点击核心环境/全选当前反选） */
    removeSelectedTargets(list: string[]) {
      const removeSet = new Set(list);
      this.selectedTargets = this.selectedTargets.filter(
        (t) => !removeSet.has(t),
      );
      this.persistCurrentTargets();
    },
    /** 自定义并持久化核心环境分支列表 */
    setCoreBranches(list: string[]) {
      this.coreBranches = sanitizeCoreBranches(list);
      try {
        localStorage.setItem(
          CORE_BRANCHES_KEY,
          JSON.stringify(this.coreBranches),
        );
      } catch {
        /* ignore */
      }
    },
    /** 恢复默认核心环境分支（dev / test / gray） */
    resetCoreBranches() {
      this.setCoreBranches([...DEFAULT_CORE_BRANCHES]);
    },
    /** 清空全部合并历史记录 */
    clearHistory() {
      this.history = [];
      try {
        localStorage.removeItem(MERGE_HISTORY_KEY);
      } catch {
        /* ignore */
      }
    },
    /** 清空目标分支选择 */
    clearTargets() {
      this.selectedTargets = [];
      this.persistCurrentTargets();
    },
    /** 设置并持久化合并方式（merge / squash / rebase） */
    setMergeStyle(style: MergeStyle) {
      if (style !== "merge" && style !== "squash" && style !== "rebase") return;
      this.mergeStyle = style;
      try {
        localStorage.setItem(MERGE_STYLE_KEY, style);
      } catch {
        /* ignore */
      }
    },
    /** 安全停止后续未开始的目标分支（不中断正在执行的单次 merge 调用） */
    async cancel() {
      if (!this.running || this.cancelling) return;
      this.cancelling = true;
      this.log("正在安全停止后续分支（等待当前分支收尾）...");
      if (isE2E) return;
      try {
        await cancelBatchMerge({ runId: this.activeRunId });
      } catch {
        /* 取消请求异常不阻塞界面 */
      }
    },
    /** 清空当前会话内存选择态（不写 localStorage，保留各仓库的目标分支记忆） */
    reset() {
      this.targetFilter = "";
      this.targets = [];
      this.selectedTargets = [];
      this.lastTargetsRepo = "";
      this.targetProgress = {};
    },
    toggleTarget(name: string) {
      if (this.selectedTargets.includes(name)) {
        this.selectedTargets = this.selectedTargets.filter((b) => b !== name);
      } else {
        this.selectedTargets = [...this.selectedTargets, name];
      }
      this.persistCurrentTargets();
    },
    /**
     * 按仓库持久化当前目标分支选择（分支列表已加载时才写，
     * 避免切换仓库的瞬时空态覆盖已有记忆）。
     */
    persistCurrentTargets() {
      const repo = useProjectsStore().selectedRepo;
      if (!repo || !this.targets.length) return;
      saveRepoTargets(repo, this.selectedTargets);
    },
    log(text: string, error = false) {
      const ts = Date.now();
      const norm = normalizeLogText(text);
      this.logLines.push({ ts, text: norm, error });
      if (this.logLines.length > MAX_RAW_LOG_LINES) {
        this.logLines.splice(0, this.logLines.length - MAX_RAW_LOG_LINES);
      }
    },
    /** 记录一次合并（最近在前，超限淘汰最旧） */
    recordRun(entry: MergeHistoryEntry) {
      this.history = [entry, ...this.history].slice(0, MERGE_HISTORY_CAP);
      try {
        localStorage.setItem(MERGE_HISTORY_KEY, JSON.stringify(this.history));
      } catch {
        /* ignore */
      }
    },
    /** 把本次运行写入合并历史 */
    recordCurrentRun(
      repo: string,
      sourceBranches: string[],
      summary: MergeRunSummary,
    ) {
      this.recordRun({
        ts: Date.now(),
        repo,
        source: sourceBranches.join("、"),
        targets: [...this.selectedTargets],
        ok: summary.ok,
        merged: summary.merged.length,
        conflicts: summary.conflicts.length,
        failures: summary.failures.length,
        noop: summary.noop.length,
        ...(summary.message ? { message: summary.message } : {}),
      });
    },
    /**
     * 同步合并运行状态到主进程（合并中的退出保护）。
     * 非 Electron 环境 / E2E 下静默跳过。
     */
    async syncMergeRunning(running: boolean) {
      if (isE2E) return;
      try {
        await setMergeRunning(running);
      } catch {
        /* 非 Electron 环境忽略 */
      }
    },
    /**
     * 合并完成系统通知（长批量时用户常切走，完成后提醒；点击通知唤起主窗口）。
     * 主窗口聚焦时主进程会跳过（用户正在看结果弹窗）；E2E 与通知失败静默跳过。
     */
    async notifyFinished(summary: MergeRunSummary) {
      if (isE2E) return;
      try {
        const parts = [
          `成功 ${summary.merged.length}`,
          `冲突 ${summary.conflicts.length}`,
          `失败 ${summary.failures.length}`,
          `无变更 ${summary.noop.length}`,
        ];
        let body = parts.join(" · ");
        if (!summary.ok && summary.message) {
          body = `${body}（${summary.message.slice(0, 120)}）`;
        }
        const repo = useProjectsStore().selectedProjectName || "";
        await notify({
          title: `批量合并完成${repo ? `：${repo}` : ""}`,
          body,
        });
      } catch {
        /* 通知失败不影响主流程 */
      }
    },
    async run(
      repo: string,
      sourceBranches: string[]
    ): Promise<MergeRunSummary | null> {
      if (!repo || !sourceBranches.length || !this.selectedTargets.length)
        return null;
      const totalOps = sourceBranches.length * this.selectedTargets.length;
      this.running = true;
      this.cancelling = false;
      this.logLines = [];
      const initProgress: Record<string, MergeTargetStatus> = {};
      for (const t of this.selectedTargets) initProgress[t] = "pending";
      this.targetProgress = initProgress;
      const runId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      this.activeRunId = runId;
      this.log("=== 开始批量合并 ===");

      if (isE2E) {
        try {
          const steps = Math.min(200, Math.max(30, totalOps * 2));
          const targetsSnap = [...this.selectedTargets];
          let cancelled = false;
          await new Promise<void>((resolve) => {
            let i = 0;
            const timer = window.setInterval(() => {
              if (this.cancelling) {
                cancelled = true;
                window.clearInterval(timer);
                resolve();
                return;
              }
              i += 1;
              this.log(`E2E step ${i}/${steps}`);
              const ratio = i / steps;
              const doneCount = Math.floor(ratio * targetsSnap.length);
              const nextProg: Record<string, MergeTargetStatus> = {};
              targetsSnap.forEach((t, idx) => {
                if (idx < doneCount) nextProg[t] = "merged";
                else if (idx === doneCount && ratio < 1) nextProg[t] = "running";
                else nextProg[t] = "pending";
              });
              this.targetProgress = nextProg;
              if (i >= steps) {
                window.clearInterval(timer);
                resolve();
              }
            }, 20);
          });
          if (cancelled) {
            this.log("已手动停止后续未执行分支");
            return {
              ok: true,
              merged: [],
              conflicts: [],
              noop: this.selectedTargets.map((t) => ({
                source: sourceBranches[0] || "",
                target: t,
                reason: "用户手动停止，未执行",
              })),
              failures: [],
              cancelled: true,
            };
          }
          const doneProg: Record<string, MergeTargetStatus> = {};
          for (const t of targetsSnap) doneProg[t] = "merged";
          this.targetProgress = doneProg;
          this.log(`全部已合并，成功 PR 数量：${totalOps}`);
          return {
            ok: true,
            merged: this.selectedTargets.map((t) => ({
              source: sourceBranches[0] || "",
              target: t,
            })),
            conflicts: [],
            noop: [],
            failures: [],
          };
        } finally {
          this.running = false;
          this.cancelling = false;
          this.activeRunId = "";
        }
      }

      const payload = {
        repo,
        pairs: sourceBranches.flatMap((s) =>
          this.selectedTargets.map((t) => ({
            source: s,
            target: t,
          }))
        ),
        runId,
        mergeStyle: this.mergeStyle,
      };

      void this.syncMergeRunning(true);
      let stopListen: (() => void) | null = null;
      let stopProgressListen: (() => void) | null = null;
      try {
        stopListen = onBatchMergeLog((e) => {
          if (e?.runId && e.runId !== this.activeRunId) return;
          if (!e?.text) return;
          this.log(e.text, !!e.error);
        });
        stopProgressListen = onBatchMergeProgress((e) => {
          if (e?.runId && e.runId !== this.activeRunId) return;
          if (!e?.target || !e?.status) return;
          this.targetProgress = {
            ...this.targetProgress,
            [e.target]: e.status,
          };
        });
        const res = await batchMerge(payload);
        const summary: MergeRunSummary = {
          ok: res.ok,
          merged: res.merged || [],
          conflicts: res.conflicts || [],
          noop: res.noop || [],
          failures: res.failures || [],
          ...(res.cancelled ? { cancelled: true } : {}),
        };
        if (summary.cancelled) {
          this.log("已手动停止后续未执行分支");
        }
        if (summary.ok) {
          if (summary.merged.length === 0 && summary.noop.length > 0) {
            this.log(`本次无变更，已跳过：${summary.noop.length} 项`);
          } else {
            this.log(
              `全部已合并，成功分支：${summary.merged
                .map((m) => m.target)
                .join("、")}`
            );
          }
        } else {
          if (summary.merged.length)
            this.log(
              `成功合并的分支：${summary.merged
                .map((m) => `${m.source} -> ${m.target}`)
                .join("、")}`
            );
          if (summary.conflicts.length)
            this.log(
              `存在冲突已跳过的分支：${summary.conflicts
                .map((m) => `${m.source} -> ${m.target}`)
                .join("、")}`,
              true
            );
          if (summary.failures.length)
            this.log(
              `失败的分支：${summary.failures
                .map((m) => `${m.source} -> ${m.target}`)
                .join("、")}`,
              true
            );
          if (summary.noop.length)
            this.log(`已跳过无变更：${summary.noop.length} 项`);
        }
        void this.notifyFinished(summary);
        this.recordCurrentRun(repo, sourceBranches, summary);
        return summary;
      } catch (e) {
        const msg = String(e);
        this.log(msg, true);
        const summary: MergeRunSummary = {
          ok: false,
          merged: [],
          conflicts: [],
          noop: [],
          failures: [],
          message: msg,
        };
        void this.notifyFinished(summary);
        this.recordCurrentRun(repo, sourceBranches, summary);
        return summary;
      } finally {
        stopListen?.();
        stopProgressListen?.();
        this.running = false;
        this.cancelling = false;
        this.activeRunId = "";
        void this.syncMergeRunning(false);
      }
    },
  },
});

// 注册源分支选择钩子：当源分支与已选目标同名时自动剔除，防止右列目标被禁用锁死
registerSourceBranchSelectedHook((branch) => {
  const store = useMergeStore();
  if (store.selectedTargets.includes(branch)) {
    store.removeSelectedTargets([branch]);
    return true;
  }
  return false;
});

// 开发模式下支持 store 热更新（否则 HMR 后仍复用旧 store 实例）
if (import.meta.hot) {
  acceptHMRUpdate(useMergeStore, import.meta.hot);
}
