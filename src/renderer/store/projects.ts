import { acceptHMRUpdate, defineStore } from "pinia";
import { listBranches, listProjects, setRepoPinned } from "../ipc/bridge";
import type { ListProjectsItem } from "../ipc/types";
import { scoreRepoMatch } from "../utils/branchMatch";

/** 由 merge store 注册的同步回调，用于源分支变化时剔除同名目标分支，避免循环依赖 */
let onSourceBranchSelectedHook: ((branch: string) => boolean) | null = null;

export function registerSourceBranchSelectedHook(
  hook: ((branch: string) => boolean) | null
) {
  onSourceBranchSelectedHook = hook;
}

const isE2E =
  (import.meta as any).env?.VITE_E2E === "1" ||
  String((import.meta as any).env?.MODE || "").toLowerCase() === "e2e";

const PINNED_REPOS_KEY = "cnb-pinned-repos";
/** 应用内手动置顶的仓库（与服务端置顶区分来源） */
const LOCAL_PINS_KEY = "cnb-local-pinned-repos";
/** 服务端置顶、但用户在应用内手动取消的仓库（刷新后不恢复置顶） */
const UNPINNED_SERVER_PINS_KEY = "cnb-unpinned-server-pins";
/** 上次会话的仓库选择与源分支（重开窗口/重启后自动恢复） */
const LAST_PROJECT_KEY = "cnb-last-project";
/** 仓库列表排序模式持久化 key（recent=最近活跃 / name=名称 A-Z） */
const REPO_SORT_MODE_KEY = "cnb-repo-sort-mode";

export type RepoSortMode = "recent" | "name";

function readRepoSortMode(): RepoSortMode {
  try {
    const v = localStorage.getItem(REPO_SORT_MODE_KEY);
    if (v === "recent" || v === "name") return v;
  } catch {
    /* ignore */
  }
  return "recent";
}

function compareByName(a: ListProjectsItem, b: ListProjectsItem): number {
  const sa = a.search || a.display.toLowerCase();
  const sb = b.search || b.display.toLowerCase();
  return sa.localeCompare(sb);
}

export interface LastProject {
  repo: string;
  name: string;
  sourceBranch: string;
}

function readLastProject(): LastProject | null {
  try {
    const raw = localStorage.getItem(LAST_PROJECT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.repo === "string" &&
      parsed.repo
    ) {
      return {
        repo: parsed.repo,
        name: typeof parsed.name === "string" ? parsed.name : parsed.repo,
        sourceBranch:
          typeof parsed.sourceBranch === "string" ? parsed.sourceBranch : "",
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

function readStringList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function readPinnedRepos(): string[] {
  return readStringList(PINNED_REPOS_KEY);
}

function readLocalPins(): string[] {
  try {
    const raw = localStorage.getItem(LOCAL_PINS_KEY);
    if (raw !== null) {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [];
    }
  } catch {
    return [];
  }
  // 迁移：旧版本仅持久化 cnb-pinned-repos，全部视为应用内手动置顶
  return readPinnedRepos();
}

/** 分支加载请求序号（防止快速切换仓库时旧仓库慢请求覆盖新仓库分支） */
let branchLoadSeq = 0;

export const useProjectsStore = defineStore("projects", {
  state: () => ({
    items: [] as ListProjectsItem[],
    loading: false,
    error: "",

    filter: "",

    /** 仓库列表排序模式：recent=最近活跃（服务端原序） / name=名称字母序 */
    sortMode: readRepoSortMode() as RepoSortMode,

    /** 置顶仓库 id 列表（含服务端同步 + 应用内手动置顶，持久化 key: cnb-pinned-repos） */
    pinnedRepos: readPinnedRepos(),

    /** 应用内手动置顶的仓库 id（持久化 key: cnb-local-pinned-repos，刷新后保留） */
    localPins: readLocalPins(),

    /**
     * 服务端置顶、但被用户在应用内手动取消的仓库 id 列表
     * （持久化 key: cnb-unpinned-server-pins，避免每次刷新被重新置顶）
     */
    localUnpinnedServerPins: readStringList(UNPINNED_SERVER_PINS_KEY),

    /** 置顶同步到 CNB 的最近一次错误提示（空=无错误） */
    pinError: "",

    /** 正在执行置顶写回的仓库 id（防重复点击，空=空闲） */
    pinningId: "",

    /** 当前选中的仓库完整路径（org/repo） */
    selectedRepo: "",
    selectedProjectName: "",

    sourceBranches: [] as string[],
    sourceBranchesLoading: false,
    sourceBranchesError: "",
    targetBranches: [] as string[],
    targetBranchesLoading: false,
    targetBranchesError: "",
    selectedSourceBranch: "",
    /** 主进程后台按提交时间排序是否进行中 */
    branchesSorting: false,
    /** 用户正在交互时暂存待应用的排序结果，防误点跳动 */
    pendingSortedBranches: null as { repo: string; branches: string[] } | null,
    /** 用户是否正在分支列表中悬停/过滤/操作 */
    userInteractingWithBranches: false,
    /** 递增信号：自动恢复上次仓库/源分支后通知列表滚入视口 */
    restoredScrollSeq: 0,
  }),
  getters: {
    filteredItems(state) {
      const q = (state.filter || "").trim();
      const base =
        state.sortMode === "name"
          ? state.items.slice().sort(compareByName)
          : state.items;
      if (!q) return base;
      const scored: Array<{ item: ListProjectsItem; score: number; idx: number }> = [];
      for (let idx = 0; idx < base.length; idx++) {
        const item = base[idx];
        const score = scoreRepoMatch(q, item.display, item.search);
        if (score > 0) scored.push({ item, score, idx });
      }
      scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
      return scored.map((entry) => entry.item);
    },
    /** 置顶仓库排在最前，各组内保持 filteredItems 顺序 */
    sortedItems(state) {
      const pinned = state.pinnedRepos;
      const list: ListProjectsItem[] = this.filteredItems;
      const on = list.filter((p) => pinned.includes(p.id));
      const off = list.filter((p) => !pinned.includes(p.id));
      return [...on, ...off];
    },
  },
  actions: {
    reset() {
      branchLoadSeq += 1;
      this.items = [];
      this.loading = false;
      this.error = "";
      this.filter = "";
      this.selectedRepo = "";
      this.selectedProjectName = "";
      this.sourceBranches = [];
      this.sourceBranchesLoading = false;
      this.sourceBranchesError = "";
      this.targetBranches = [];
      this.targetBranchesLoading = false;
      this.targetBranchesError = "";
      this.selectedSourceBranch = "";
      this.branchesSorting = false;
      this.pendingSortedBranches = null;
      this.userInteractingWithBranches = false;
    },
    setFilter(text: string) {
      this.filter = text;
    },
    setSortMode(mode: RepoSortMode) {
      if (mode !== "recent" && mode !== "name") return;
      this.sortMode = mode;
      try {
        localStorage.setItem(REPO_SORT_MODE_KEY, mode);
      } catch {
        /* ignore */
      }
    },
    toggleSortMode() {
      this.setSortMode(this.sortMode === "recent" ? "name" : "recent");
    },
    /**
     * 切换仓库置顶状态：先本地乐观更新 UI，再写回 CNB 网页 dashboard
     * （需要已配置网页 Cookie），失败时回滚并记录 pinError。
     */
    async togglePin(id: string) {
      if (this.pinningId) return;
      const willPin = !this.pinnedRepos.includes(id);
      this.applyPinLocal(id, willPin);
      if (isE2E) return;
      this.pinningId = id;
      try {
        const res = await setRepoPinned({ repo: id, pinned: willPin });
        if (res?.ok) {
          this.pinError = "";
          // 同步内存中的服务端标记，保持后续判定一致
          const item = this.items.find((i) => i.id === id);
          if (item) item.pinned = willPin;
          // 写回成功后服务端即权威：清除本地来源记录，
          // 之后用户在 CNB 网页上的反向操作（重新置顶/取消置顶）刷新时可跟随
          this.clearLocalPinRecords(id);
        } else {
          this.applyPinLocal(id, !willPin);
          const msg = res?.error?.message || "未知错误";
          this.pinError = `置顶同步失败：${msg}`;
        }
      } catch (e) {
        this.applyPinLocal(id, !willPin);
        this.pinError = `置顶同步失败：${String(e)}`;
      } finally {
        this.pinningId = "";
      }
    },

    /** 清空置顶同步错误提示（App 侧定时自动调用，也供手动关闭） */
    clearPinError() {
      this.pinError = "";
    },

    /** 本地置顶簿记（pin=true 添加，false 移除），含持久化 */
    applyPinLocal(id: string, pin: boolean) {
      const serverPinned = this.items.some((i) => i.id === id && i.pinned);
      if (!pin) {
        const idx = this.pinnedRepos.indexOf(id);
        if (idx >= 0) this.pinnedRepos.splice(idx, 1);
        const lIdx = this.localPins.indexOf(id);
        if (lIdx >= 0) this.localPins.splice(lIdx, 1);
        // 取消的是服务端置顶仓库时记录覆盖，刷新后不再恢复
        if (
          serverPinned &&
          !this.localUnpinnedServerPins.includes(id)
        ) {
          this.localUnpinnedServerPins.push(id);
        }
      } else {
        if (!this.pinnedRepos.includes(id)) this.pinnedRepos.push(id);
        if (!this.localPins.includes(id)) this.localPins.push(id);
        // 应用内重新置顶后撤销本地取消记录
        const oIdx = this.localUnpinnedServerPins.indexOf(id);
        if (oIdx >= 0) this.localUnpinnedServerPins.splice(oIdx, 1);
      }
      this.persistPins();
    },

    /**
     * 写回成功后清除该仓库的本地来源记录（localPins / localUnpinnedServerPins）。
     * 此时服务端状态即权威：之后用户在 CNB 网页上的反向操作（重新置顶/取消置顶）
     * 在应用刷新列表时可以正确跟随，不会被本地覆盖记录挡住。
     */
    clearLocalPinRecords(id: string) {
      const lIdx = this.localPins.indexOf(id);
      if (lIdx >= 0) this.localPins.splice(lIdx, 1);
      const oIdx = this.localUnpinnedServerPins.indexOf(id);
      if (oIdx >= 0) this.localUnpinnedServerPins.splice(oIdx, 1);
      this.persistPins();
    },
    persistPins() {
      try {
        localStorage.setItem(
          PINNED_REPOS_KEY,
          JSON.stringify(this.pinnedRepos)
        );
        localStorage.setItem(
          LOCAL_PINS_KEY,
          JSON.stringify(this.localPins)
        );
        localStorage.setItem(
          UNPINNED_SERVER_PINS_KEY,
          JSON.stringify(this.localUnpinnedServerPins)
        );
      } catch {
        /* ignore */
      }
    },
    async loadProjects() {
      this.loading = true;
      this.error = "";
      try {
        if (isE2E) {
          const items = Array.from({ length: 1200 }, (_, i) => {
            const id = i + 1;
            return {
              id: `demo/p${id}`,
              display: `demo/p${id}`,
              search: `demo/p${id}`,
            } satisfies ListProjectsItem;
          });
          this.items = items;
          if (!this.selectedRepo) {
            await this.selectProject({ id: items[0].id, display: items[0].display });
          }
          return;
        }
        const res = await listProjects();
        this.items = res.items || [];
        // 同步服务端置顶状态。置顶 = 服务端置顶（排除应用内手动取消过的）
        // ∪ 应用内手动置顶（localPins），且只保留仍存在于列表中的仓库
        const serverPinned = this.items
          .filter((i) => i.pinned)
          .map((i) => i.id);
        const serverPinnedSet = new Set(serverPinned);
        const merged = [
          ...serverPinned.filter(
            (id) => !this.localUnpinnedServerPins.includes(id)
          ),
          ...this.localPins.filter((id) => !serverPinnedSet.has(id)),
        ];
        const ids = new Set(this.items.map((i) => i.id));
        this.pinnedRepos = Array.from(new Set(merged)).filter((id) =>
          ids.has(id)
        );
        // 覆盖表只保留仍处于服务端置顶状态的仓库；手动置顶表清理失效仓库
        this.localUnpinnedServerPins = this.localUnpinnedServerPins.filter(
          (id) => serverPinnedSet.has(id)
        );
        this.localPins = this.localPins.filter((id) => ids.has(id));
        this.persistPins();
        // 切换账号或权限变化后，原选中的仓库若已不在新列表内则清理旧现场
        if (this.selectedRepo && !ids.has(this.selectedRepo)) {
          branchLoadSeq += 1;
          this.selectedRepo = "";
          this.selectedProjectName = "";
          this.selectedSourceBranch = "";
          this.sourceBranches = [];
          this.targetBranches = [];
          this.sourceBranchesLoading = false;
          this.targetBranchesLoading = false;
          this.sourceBranchesError = "";
          this.targetBranchesError = "";
        }
        // 自动恢复上次会话的仓库选择（重开窗口/重启后回到上次工作现场；
        // 仓库已不在列表中——被删除/无权限——则不恢复）。目标分支与源分支
        // 的记忆由 selectProject → loadAllBranches → merge.setTargets 链路接力恢复。
        if (!this.selectedRepo) {
          const last = readLastProject();
          if (last && ids.has(last.repo)) {
            const item = this.items.find((i) => i.id === last.repo);
            await this.selectProject({
              id: last.repo,
              display: item?.display || last.name || last.repo,
            });
            this.restoredScrollSeq += 1;
          }
        }
      } catch (e) {
        const msg = String(e);
        this.error = msg ? `仓库列表刷新失败：${msg}` : "仓库列表刷新失败";
      } finally {
        this.loading = false;
      }
    },
    async selectProject(p: { id: string; display: string }) {
      branchLoadSeq += 1;
      this.selectedRepo = p.id;
      this.selectedProjectName = p.display;
      this.selectedSourceBranch = "";
      this.sourceBranches = [];
      this.targetBranches = [];
      this.branchesSorting = false;
      this.pendingSortedBranches = null;
      // 持久化本次选择（同仓库重选保留源分支记忆，换仓库清空）
      const prev = readLastProject();
      this.persistLastProject({
        repo: p.id,
        name: p.display,
        sourceBranch: prev && prev.repo === p.id ? prev.sourceBranch : "",
      });
      await this.loadAllBranches();
    },
    /**
     * 记录源分支选择并持久化，同时自动剔除已选目标分支中的同名分支，
     * 防止出现 `dev → dev` 且右侧目标行被禁用锁死的 Bug。
     * 返回 true 表示本次确实自动排除了同名目标分支。
     */
    chooseSourceBranch(name: string): boolean {
      this.selectedSourceBranch = name;
      let removedConflictTarget = false;
      if (name && onSourceBranchSelectedHook) {
        try {
          removedConflictTarget = onSourceBranchSelectedHook(name);
        } catch {
          removedConflictTarget = false;
        }
      }
      const last = readLastProject();
      if (last && last.repo === this.selectedRepo) {
        this.persistLastProject({ ...last, sourceBranch: name });
      } else if (this.selectedRepo) {
        this.persistLastProject({
          repo: this.selectedRepo,
          name: this.selectedProjectName || this.selectedRepo,
          sourceBranch: name,
        });
      }
      return removedConflictTarget;
    },
    /** 持久化上次会话选择（失败静默，不影响主流程） */
    persistLastProject(last: LastProject) {
      try {
        localStorage.setItem(LAST_PROJECT_KEY, JSON.stringify(last));
      } catch {
        /* ignore */
      }
    },
    async loadAllBranches() {
      if (!this.selectedRepo) return;
      const repo = this.selectedRepo;
      const seq = ++branchLoadSeq;
      const isCurrent = () => seq === branchLoadSeq && this.selectedRepo === repo;
      this.sourceBranchesLoading = true;
      this.sourceBranchesError = "";
      this.targetBranchesLoading = true;
      this.targetBranchesError = "";
      this.sourceBranches = [];
      this.targetBranches = [];
      this.branchesSorting = false;
      this.pendingSortedBranches = null;
      try {
        if (isE2E) {
          if (!isCurrent()) return;
          const core = ["dev", "test", "gray", "main"];
          const extra = Array.from({ length: 900 }, (_, i) => `release/${i}`);
          const list = [...core, ...extra];
          this.sourceBranches = list.slice();
          this.targetBranches = list.slice();
          if (!this.selectedSourceBranch) this.selectedSourceBranch = list[0] || "";
          return;
        }
        const res = await listBranches({ repo });
        if (!isCurrent()) return;
        // 结构化错误（主进程已做会话/可达性诊断的友好提示），直接展示
        if (res?.error) {
          const friendly = `分支刷新失败：${res.error}`;
          this.sourceBranchesError = friendly;
          this.targetBranchesError = friendly;
          return;
        }
        const list = res.branches || [];
        this.sourceBranches = list;
        this.targetBranches = list;
        // 恢复上次源分支：仅在未手动选择、且保存的分支仍在当前仓库列表中时
        if (!this.selectedSourceBranch) {
          const last = readLastProject();
          if (
            last &&
            last.repo === repo &&
            last.sourceBranch &&
            list.includes(last.sourceBranch)
          ) {
            this.selectedSourceBranch = last.sourceBranch;
            if (onSourceBranchSelectedHook) {
              try {
                onSourceBranchSelectedHook(last.sourceBranch);
              } catch {
                /* ignore */
              }
            }
            this.restoredScrollSeq += 1;
          }
        }
      } catch (e) {
        if (!isCurrent()) return;
        const msg = String(e);
        const friendly = msg ? `分支刷新失败：${msg}` : "分支刷新失败";
        this.sourceBranchesError = friendly;
        this.targetBranchesError = friendly;
      } finally {
        if (isCurrent()) {
          this.sourceBranchesLoading = false;
          this.targetBranchesLoading = false;
        }
      }
    },
    /** 更新后台提交时间排序状态 */
    setBranchesSorting(repo: string, sorting: boolean) {
      if (repo !== this.selectedRepo) return;
      this.branchesSorting = Boolean(sorting);
    },
    /** 标记用户是否正在交互分支列表（悬停/过滤/操作），防排序完成瞬间跳动误点 */
    setUserInteractingWithBranches(interacting: boolean) {
      this.userInteractingWithBranches = interacting;
    },
    /** 用户手动确认应用暂存的排序结果 */
    applyPendingSortedBranches() {
      const pending = this.pendingSortedBranches;
      this.pendingSortedBranches = null;
      if (!pending || pending.repo !== this.selectedRepo || !pending.branches.length) {
        return;
      }
      this.sourceBranches = pending.branches.slice();
      this.targetBranches = pending.branches.slice();
    },
    /**
     * 应用主进程后台计算完成的"按最新提交时间排序"分支列表。
     * 若用户正在列表中交互（如悬停准备点击），暂存结果并提示一键应用，避免原地重排造成误点。
     */
    applySortedBranches(repo: string, branches: string[]) {
      if (isE2E) return;
      if (!branches.length || repo !== this.selectedRepo) return;
      if (this.sourceBranchesLoading || this.targetBranchesLoading) return;
      const prev = this.sourceBranches;
      if (
        prev.length === branches.length &&
        branches.every((b, i) => prev[i] === b)
      ) {
        this.pendingSortedBranches = null;
        return; // 顺序未变化，无需刷新
      }
      if (this.userInteractingWithBranches) {
        this.pendingSortedBranches = { repo, branches: branches.slice() };
        return;
      }
      this.pendingSortedBranches = null;
      this.sourceBranches = branches.slice();
      this.targetBranches = branches.slice();
    },
  },
});

// 开发模式下支持 store 热更新（否则 HMR 后仍复用旧 store 实例）
if (import.meta.hot) {
  acceptHMRUpdate(useProjectsStore, import.meta.hot);
}
