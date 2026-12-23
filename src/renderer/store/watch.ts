import { acceptHMRUpdate, defineStore } from "pinia";
import type {
  AutoMergeEventPayload,
  GitWatchRule,
  GitWatchRuleInput,
} from "../../shared/cnb/types";
import {
  deleteWatchRule,
  listWatchRules,
  saveWatchRule,
  updateWatchGroup,
} from "../ipc/bridge";
import { useMergeStore } from "./merge";

const isE2E =
  (import.meta as any).env?.VITE_E2E === "1" ||
  String((import.meta as any).env?.MODE || "").toLowerCase() === "e2e";

const RECENT_EVENTS_CAP = 15;
const WATCH_EVENTS_STORAGE_KEY = "cnb-watch-events";

function readRecentWatchEvents(): AutoMergeEventPayload[] {
  try {
    const raw = localStorage.getItem(WATCH_EVENTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed
          .filter(
            (e): e is AutoMergeEventPayload =>
              Boolean(e && typeof e === "object" && typeof e.ruleId === "string" && typeof e.runId === "string")
          )
          .slice(0, RECENT_EVENTS_CAP)
      : [];
  } catch {
    return [];
  }
}

function persistRecentWatchEvents(events: AutoMergeEventPayload[]) {
  try {
    localStorage.setItem(
      WATCH_EVENTS_STORAGE_KEY,
      JSON.stringify(events.slice(0, RECENT_EVENTS_CAP))
    );
  } catch {
    /* ignore */
  }
}

export type WatchRuleGroupBucket = {
  group: string;
  label: string;
  rules: GitWatchRule[];
  enabledCount: number;
};

export const useWatchStore = defineStore("watch", {
  state: () => ({
    rules: [] as GitWatchRule[],
    loading: false,
    runningRuleIds: [] as string[],
    hasUnreadFailure: false,
    recentEvents: readRecentWatchEvents(),
  }),
  getters: {
    enabledCount(state): number {
      return state.rules.filter((r) => r.enabled).length;
    },
    runningCount(state): number {
      return state.runningRuleIds.length;
    },
    /** 已有非空分组名列表（去重排序，供表单快速选择） */
    existingGroups(state): string[] {
      const set = new Set<string>();
      for (const r of state.rules) {
        const g = (r.group || "").trim();
        if (g) set.add(g);
      }
      return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
    },
    /** 按分组聚合规则：命名分组在前，未分组项目在后 */
    groupedRules(state): WatchRuleGroupBucket[] {
      const buckets = new Map<string, GitWatchRule[]>();
      for (const rule of state.rules) {
        const key = (rule.group || "").trim();
        const list = buckets.get(key);
        if (list) list.push(rule);
        else buckets.set(key, [rule]);
      }

      const namedKeys = Array.from(buckets.keys())
        .filter((k) => k !== "")
        .sort((a, b) => a.localeCompare(b, "zh-CN"));

      const orderedKeys = buckets.has("") ? [...namedKeys, ""] : namedKeys;
      return orderedKeys.map((key) => {
        const rules = buckets.get(key) || [];
        return {
          group: key,
          label: key || "未分组项目",
          rules,
          enabledCount: rules.filter((r) => r.enabled).length,
        };
      });
    },
    latestEventForRule(state) {
      return (ruleId: string): AutoMergeEventPayload | null =>
        state.recentEvents.find((e) => e.ruleId === ruleId) || null;
    },
  },
  actions: {
    async loadRules() {
      if (isE2E) return;
      this.loading = true;
      try {
        const list = await listWatchRules();
        if (Array.isArray(list)) {
          this.rules = list;
        }
      } catch {
        /* 非 Electron 环境或尚未初始化时保持空列表 */
      } finally {
        this.loading = false;
      }
    },

    applyRules(rules: GitWatchRule[]) {
      if (!Array.isArray(rules)) return;
      this.rules = rules;
    },

    async saveRule(input: GitWatchRuleInput): Promise<{ ok: boolean; error?: string }> {
      if (isE2E) {
        const id = input.id || `e2e-${Date.now()}`;
        const next: GitWatchRule = { ...input, id };
        const idx = this.rules.findIndex((r) => r.id === id);
        if (idx >= 0) this.rules.splice(idx, 1, next);
        else this.rules.unshift(next);
        return { ok: true };
      }
      try {
        const res = await saveWatchRule(input);
        if (res.ok) {
          this.rules = res.rules;
          return { ok: true };
        }
        return { ok: false, error: res.error || "保存监听规则失败" };
      } catch (e) {
        return {
          ok: false,
          error: e instanceof Error ? e.message : String(e || "保存监听规则失败"),
        };
      }
    },

    async removeRule(id: string): Promise<boolean> {
      if (isE2E) {
        this.rules = this.rules.filter((r) => r.id !== id);
        return true;
      }
      try {
        const res = await deleteWatchRule({ id });
        if (Array.isArray(res.rules)) this.rules = res.rules;
        return Boolean(res.ok);
      } catch {
        return false;
      }
    },

    async toggleRule(rule: GitWatchRule, enabled: boolean) {
      await this.saveRule({
        id: rule.id,
        localPath: rule.localPath,
        repo: rule.repo,
        name: rule.name,
        group: rule.group,
        enabled,
        remoteName: rule.remoteName,
        targets: [...rule.targets],
        sourceBranchPrefixes: rule.sourceBranchPrefixes
          ? [...rule.sourceBranchPrefixes]
          : undefined,
        mergeStyle: rule.mergeStyle,
        notifyOnSuccess: rule.notifyOnSuccess,
      });
    },

    async toggleGroup(group: string, enabled: boolean) {
      if (isE2E) {
        this.rules = this.rules.map((r) =>
          (r.group || "").trim() === group ? { ...r, enabled } : r
        );
        return;
      }
      try {
        const res = await updateWatchGroup({ group, enabled });
        if (Array.isArray(res.rules)) this.rules = res.rules;
      } catch {
        /* ignore */
      }
    },

    async applyGroupTargets(group: string, targets: string[]) {
      const cleaned = Array.from(
        new Set(targets.map((t) => String(t || "").trim()).filter(Boolean))
      );
      if (isE2E) {
        this.rules = this.rules.map((r) =>
          (r.group || "").trim() === group ? { ...r, targets: [...cleaned] } : r
        );
        return;
      }
      try {
        const res = await updateWatchGroup({ group, targets: cleaned });
        if (Array.isArray(res.rules)) this.rules = res.rules;
      } catch {
        /* ignore */
      }
    },

    clearUnreadFailure() {
      this.hasUnreadFailure = false;
    },

    /** 补录关窗驻留期间主进程缓冲的自动合并事件 */
    replayPendingEvents(events: AutoMergeEventPayload[]) {
      if (!Array.isArray(events) || !events.length) return;
      for (const ev of events) {
        this.handleAutoMergeEvent(ev);
      }
    },

    handleAutoMergeEvent(ev: AutoMergeEventPayload) {
      if (!ev || !ev.ruleId) return;
      if (ev.phase === "started") {
        if (!this.runningRuleIds.includes(ev.ruleId)) {
          this.runningRuleIds = [...this.runningRuleIds, ev.ruleId];
        }
        return;
      }

      this.runningRuleIds = this.runningRuleIds.filter((id) => id !== ev.ruleId);
      this.recentEvents = [
        ev,
        ...this.recentEvents.filter((item) => item.runId !== ev.runId),
      ].slice(0, RECENT_EVENTS_CAP);
      persistRecentWatchEvents(this.recentEvents);

      if (ev.summary) {
        const mergeStore = useMergeStore();
        mergeStore.recordRun({
          ts: ev.timestamp || Date.now(),
          repo: ev.repo,
          source: ev.sourceBranch,
          targets: [...ev.targets],
          ok: ev.summary.ok,
          merged: ev.summary.merged.length,
          conflicts: ev.summary.conflicts.length,
          failures: ev.summary.failures.length,
          noop: ev.summary.noop.length,
          auto: true,
          ...(ev.error ? { message: ev.error } : {}),
        });
        if (!ev.summary.ok) {
          this.hasUnreadFailure = true;
        }
      }
    },
  },
});

if (import.meta.hot) {
  acceptHMRUpdate(useWatchStore, import.meta.hot);
}
