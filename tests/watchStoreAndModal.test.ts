import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { mount } from "@vue/test-utils";
import { defineComponent, h } from "vue";
import type {
  AutoMergeEventPayload,
  GitWatchRule,
} from "../src/shared/cnb/types";

const bridgeMocks = vi.hoisted(() => ({
  pickDirectory: vi.fn(),
  inspectLocalGitDir: vi.fn(),
  listWatchRules: vi.fn(),
  saveWatchRule: vi.fn(),
  deleteWatchRule: vi.fn(),
  updateWatchGroup: vi.fn(),
  listBranches: vi.fn(),
  batchMerge: vi.fn(),
  cancelBatchMerge: vi.fn(),
  notify: vi.fn(),
  onBatchMergeLog: vi.fn(() => () => {}),
  setMergeRunning: vi.fn(),
  setAuth: vi.fn(),
  clearAuth: vi.fn(),
  webLogin: vi.fn(),
  setRepoPinned: vi.fn(),
  listProjects: vi.fn(),
}));

vi.mock("../src/renderer/ipc/bridge", () => bridgeMocks);

import { NMessageProvider } from "../src/renderer/ui/naive";
import { useMergeStore } from "../src/renderer/store/merge";
import { useWatchStore } from "../src/renderer/store/watch";
import GitWatchModal from "../src/renderer/components/GitWatchModal.vue";

function makeRule(partial: Partial<GitWatchRule>): GitWatchRule {
  return {
    id: partial.id || "r1",
    localPath: partial.localPath || "/work/app-a",
    repo: partial.repo || "org/app-a",
    name: partial.name || "app-a",
    group: partial.group ?? "",
    enabled: partial.enabled ?? true,
    remoteName: partial.remoteName || "origin",
    targets: partial.targets || ["dev", "test"],
    mergeStyle: partial.mergeStyle || "merge",
    notifyOnSuccess: partial.notifyOnSuccess ?? false,
    ...partial,
  };
}

describe("useWatchStore", () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it("按分组聚合规则（命名分组在前、未分组在后）并统计启用数", () => {
    const watchStore = useWatchStore();
    watchStore.applyRules([
      makeRule({ id: "u1", name: "solo", group: "", enabled: true }),
      makeRule({ id: "g1", name: "web", group: "前端组", enabled: true }),
      makeRule({ id: "g2", name: "admin", group: "前端组", enabled: false }),
      makeRule({ id: "g3", name: "pay", group: "后端组", enabled: true }),
    ]);

    expect(watchStore.enabledCount).toBe(3);
    expect(watchStore.existingGroups).toEqual(["后端组", "前端组"]);
    expect(watchStore.groupedRules.map((b) => b.label)).toEqual([
      "后端组",
      "前端组",
      "未分组项目",
    ]);
    const feGroup = watchStore.groupedRules.find((b) => b.group === "前端组");
    expect(feGroup?.enabledCount).toBe(1);
    expect(feGroup?.rules).toHaveLength(2);
  });

  it("收到自动合并事件时更新运行态、写入带 auto 标记的历史并点亮失败提醒", () => {
    const watchStore = useWatchStore();
    const mergeStore = useMergeStore();

    const startEv: AutoMergeEventPayload = {
      runId: "auto-1",
      ruleId: "r1",
      ruleName: "app-a",
      group: "核心组",
      repo: "org/app-a",
      sourceBranch: "feat/pay",
      targets: ["dev", "test"],
      sha: "abcdef1234567",
      phase: "started",
      timestamp: 1700000000000,
    };
    watchStore.handleAutoMergeEvent(startEv);
    expect(watchStore.runningCount).toBe(1);

    const finishEv: AutoMergeEventPayload = {
      ...startEv,
      phase: "finished",
      timestamp: 1700000005000,
      summary: {
        ok: false,
        merged: [{ type: "merged", source: "feat/pay", target: "dev" }],
        conflicts: [
          {
            type: "conflict",
            source: "feat/pay",
            target: "test",
            reason: "代码冲突",
          },
        ],
        noop: [],
        failures: [],
      },
      logLines: ["检测到本地 Push"],
    };
    watchStore.handleAutoMergeEvent(finishEv);

    expect(watchStore.runningCount).toBe(0);
    expect(watchStore.hasUnreadFailure).toBe(true);
    expect(watchStore.latestEventForRule("r1")?.runId).toBe("auto-1");
    expect(mergeStore.history).toHaveLength(1);
    expect(mergeStore.history[0].auto).toBe(true);
    expect(mergeStore.history[0].conflicts).toBe(1);

    watchStore.clearUnreadFailure();
    expect(watchStore.hasUnreadFailure).toBe(false);
  });
});

describe("GitWatchModal.vue", () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    vi.clearAllMocks();
    bridgeMocks.listWatchRules.mockResolvedValue([]);
    bridgeMocks.listBranches.mockResolvedValue({
      branches: ["dev", "test", "gray", "main"],
    });
  });

  it("渲染分组规则列表、支持整组暂停以及选择目录后自动识别保存", async () => {
    const initialRules = [
      makeRule({
        id: "r-group-1",
        name: "portal",
        repo: "org/portal",
        group: "业务组",
        targets: ["dev", "test"],
        enabled: true,
      }),
    ];
    bridgeMocks.listWatchRules.mockResolvedValue(initialRules);
    bridgeMocks.updateWatchGroup.mockResolvedValue({
      ok: true,
      rules: [{ ...initialRules[0], enabled: false }],
    });
    bridgeMocks.pickDirectory.mockResolvedValue({
      canceled: false,
      path: "/work/mobile",
    });
    bridgeMocks.inspectLocalGitDir.mockResolvedValue({
      ok: true,
      localPath: "/work/mobile",
      name: "mobile",
      repo: "org/mobile",
      remoteName: "origin",
      currentBranch: "feat/home",
    });
    bridgeMocks.saveWatchRule.mockImplementation(async (input: any) => {
      const saved = makeRule({ ...input, id: "r-new" });
      return { ok: true, rule: saved, rules: [saved, ...initialRules] };
    });

    const Host = defineComponent({
      setup() {
        return () =>
          h(NMessageProvider, null, {
            default: () => h(GitWatchModal, { show: true }),
          });
      },
    });

    const watchStore = useWatchStore();
    watchStore.applyRules(initialRules);

    const wrapper = mount(Host, {
      attachTo: document.body,
      global: {
        stubs: {
          transition: false,
        },
      },
    });

    // 验证分组名与目标分支渲染在 DOM（n-modal 会 teleport 到 document.body）
    expect(document.body.textContent).toContain("业务组");
    expect(document.body.textContent).toContain("org/portal");

    // 点击「全部暂停」触发 updateWatchGroup
    const pauseBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "全部暂停"
    );
    expect(pauseBtn).toBeTruthy();
    pauseBtn?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(bridgeMocks.updateWatchGroup).toHaveBeenCalledWith({
      group: "业务组",
      enabled: false,
    });

    // 点击「添加监听项目」→「选择目录」→「保存并启用监听」
    const addBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "添加监听项目"
    );
    expect(addBtn).toBeTruthy();
    addBtn?.click();
    await new Promise((r) => setTimeout(r, 20));

    const pickBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "选择目录"
    );
    expect(pickBtn).toBeTruthy();
    pickBtn?.click();
    await new Promise((r) => setTimeout(r, 30));
    expect(bridgeMocks.inspectLocalGitDir).toHaveBeenCalledWith({
      localPath: "/work/mobile",
    });

    const saveBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "保存并启用监听"
    );
    expect(saveBtn).toBeTruthy();
    saveBtn?.click();
    await new Promise((r) => setTimeout(r, 30));
    expect(bridgeMocks.saveWatchRule).toHaveBeenCalledWith(
      expect.objectContaining({
        localPath: "/work/mobile",
        repo: "org/mobile",
        targets: ["dev", "test"],
        enabled: true,
      })
    );

    // 删除规则需两步确认：定位新建规则 r-new（未分组排在命名分组后），首次点击仅进入确认态
    const ruleRows = Array.from(document.body.querySelectorAll(".watch-rule-row"));
    const mobileRow = ruleRows.find((el) =>
      (el.textContent || "").includes("org/mobile")
    );
    expect(mobileRow).toBeTruthy();
    const delBtn = mobileRow!.querySelector(
      'button[aria-label="删除规则"]'
    ) as HTMLButtonElement | null;
    expect(delBtn).toBeTruthy();
    delBtn!.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(bridgeMocks.deleteWatchRule).not.toHaveBeenCalled();

    const confirmDelBtn = mobileRow!.querySelector(
      'button[aria-label="确认删除规则"]'
    ) as HTMLButtonElement | null;
    expect(confirmDelBtn).toBeTruthy();
    bridgeMocks.deleteWatchRule.mockResolvedValueOnce({ ok: true, rules: [] });
    confirmDelBtn!.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(bridgeMocks.deleteWatchRule).toHaveBeenCalledWith({
      id: "r-new",
    });

    wrapper.unmount();
  });
});
