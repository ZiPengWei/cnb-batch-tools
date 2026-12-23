import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  GitPushWatchService,
  inspectLocalGitRepo,
  parseCnbRepoFromRemoteUrl,
  parseLastReflogPush,
  readLastReflogPushFromFile,
  resolveGitDirs,
  shouldTriggerAutoMergeForBranch,
  type WatchNotifyPayload,
} from "../src/main/services/gitPushWatcher";
import type { MergeResult } from "../src/main/services/mergeTypes";
import type { AutoMergeEventPayload } from "../src/shared/cnb/types";

const TMP_ROOT = path.resolve(process.cwd(), "e2e/tmp-watcher");
let caseCounter = 0;
const activeServices: GitPushWatchService[] = [];

function createCaseDir(prefix: string): string {
  caseCounter += 1;
  const dir = path.join(TMP_ROOT, `${prefix}-${Date.now()}-${caseCounter}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function createFakeGitRepo(
  baseDir: string,
  opts?: {
    remoteUrl?: string;
    remoteName?: string;
    headBranch?: string;
  }
): string {
  const repoDir = path.join(baseDir, "repo");
  const gitDir = path.join(repoDir, ".git");
  fs.mkdirSync(path.join(gitDir, "logs", "refs", "remotes", opts?.remoteName || "origin"), {
    recursive: true,
  });
  const remoteName = opts?.remoteName || "origin";
  const remoteUrl = opts?.remoteUrl ?? "https://cnb.cool/team/sub/demo-app.git";
  fs.writeFileSync(
    path.join(gitDir, "config"),
    `[core]\n\trepositoryformatversion = 0\n[remote "${remoteName}"]\n\turl = ${remoteUrl}\n`,
    "utf-8"
  );
  fs.writeFileSync(
    path.join(gitDir, "HEAD"),
    `ref: refs/heads/${opts?.headBranch || "feat/login"}\n`,
    "utf-8"
  );
  return repoDir;
}

function writeRemoteReflog(
  repoDir: string,
  branch: string,
  line: string,
  remoteName = "origin"
) {
  const filePath = path.join(
    repoDir,
    ".git",
    "logs",
    "refs",
    "remotes",
    remoteName,
    ...branch.split("/")
  );
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${line}\n`, "utf-8");
}

function makeReflogLine(
  oldSha: string,
  newSha: string,
  action: string,
  tsSec = Math.floor(Date.now() / 1000)
): string {
  return `${oldSha} ${newSha} Tester <test@example.com> ${tsSec} +0800\t${action}`;
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 1500
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

afterEach(() => {
  while (activeServices.length > 0) {
    activeServices.pop()?.dispose();
  }
});

afterAll(() => {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

describe("gitPushWatcher 纯函数工具", () => {
  it("parseCnbRepoFromRemoteUrl 兼容 HTTPS、SSH SCP、ssh:// 及多级组织路径", () => {
    expect(parseCnbRepoFromRemoteUrl("https://cnb.cool/org/repo.git")).toBe(
      "org/repo"
    );
    expect(parseCnbRepoFromRemoteUrl("https://cnb.cool/org/sub/repo")).toBe(
      "org/sub/repo"
    );
    expect(parseCnbRepoFromRemoteUrl("git@cnb.cool:org/sub/repo.git")).toBe(
      "org/sub/repo"
    );
    expect(
      parseCnbRepoFromRemoteUrl("ssh://git@cnb.cool:22/org/demo-app.git")
    ).toBe("org/demo-app");
    expect(parseCnbRepoFromRemoteUrl("not-a-valid-url")).toBe("");
    expect(parseCnbRepoFromRemoteUrl("https://cnb.cool/only-one-segment")).toBe(
      ""
    );
  });

  it("resolveGitDirs 与 inspectLocalGitRepo 同时支持标准仓库与 Git worktree", () => {
    const dir = createCaseDir("inspect");
    const repoDir = createFakeGitRepo(dir, {
      remoteUrl: "git@cnb.cool:my-org/web/admin.git",
      headBranch: "feat/dashboard",
    });

    const info = inspectLocalGitRepo(repoDir);
    expect(info.ok).toBe(true);
    expect(info.repo).toBe("my-org/web/admin");
    expect(info.name).toBe("admin");
    expect(info.remoteName).toBe("origin");
    expect(info.currentBranch).toBe("feat/dashboard");

    // 模拟 Git worktree 目录
    const wtMetaDir = path.join(repoDir, ".git", "worktrees", "wt1");
    fs.mkdirSync(wtMetaDir, { recursive: true });
    fs.writeFileSync(path.join(wtMetaDir, "commondir"), "../..\n", "utf-8");
    fs.writeFileSync(
      path.join(wtMetaDir, "HEAD"),
      "ref: refs/heads/fix/hot\n",
      "utf-8"
    );
    const wtDir = path.join(dir, "wt1");
    fs.mkdirSync(wtDir, { recursive: true });
    fs.writeFileSync(
      path.join(wtDir, ".git"),
      `gitdir: ${wtMetaDir}\n`,
      "utf-8"
    );

    const wtDirs = resolveGitDirs(wtDir);
    expect(wtDirs?.gitDir).toBe(wtMetaDir);
    expect(wtDirs?.commonDir).toBe(path.join(repoDir, ".git"));

    const wtInfo = inspectLocalGitRepo(wtDir);
    expect(wtInfo.ok).toBe(true);
    expect(wtInfo.repo).toBe("my-org/web/admin");
    expect(wtInfo.currentBranch).toBe("fix/hot");
  });

  it("parseLastReflogPush 仅识别非删分支的 update by push", () => {
    const shaA = "1111111111111111111111111111111111111111";
    const shaB = "2222222222222222222222222222222222222222";
    const zero = "0000000000000000000000000000000000000000";

    const pushRes = parseLastReflogPush(
      `${makeReflogLine(zero, shaA, "fetch: fast-forward", 1700000000)}\n${makeReflogLine(
        shaA,
        shaB,
        "update by push",
        1700000100
      )}\n`
    );
    expect(pushRes?.isPush).toBe(true);
    expect(pushRes?.newSha).toBe(shaB);
    expect(pushRes?.tsMs).toBe(1700000100 * 1000);

    const fetchRes = parseLastReflogPush(
      makeReflogLine(shaA, shaB, "fetch origin: fast-forward", 1700000200)
    );
    expect(fetchRes?.isPush).toBe(false);

    const deleteRes = parseLastReflogPush(
      makeReflogLine(shaB, zero, "update by push", 1700000300)
    );
    expect(deleteRes?.isPush).toBe(false);
  });

  it("readLastReflogPushFromFile 支持大于 64KB reflog 的 O(1) 尾部读取", () => {
    const dir = createCaseDir("tail-read");
    const logFile = path.join(dir, "huge.log");
    const fillerLine = `${makeReflogLine("a".repeat(40), "b".repeat(40), "fetch origin: fast-forward", 1700000000)}\n`;
    const bigContent = fillerLine.repeat(1200); // > 100KB
    const finalSha = "f".repeat(40);
    const lastLine = `${makeReflogLine("b".repeat(40), finalSha, "update by push", 1700000500)}\n`;
    fs.writeFileSync(logFile, bigContent + lastLine, "utf-8");

    const parsed = readLastReflogPushFromFile(logFile);
    expect(parsed?.isPush).toBe(true);
    expect(parsed?.newSha).toBe(finalSha);
  });

  it("shouldTriggerAutoMergeForBranch 自动排除保护分支、目标分支自身并支持前缀过滤", () => {
    expect(
      shouldTriggerAutoMergeForBranch("main", { targets: ["dev", "test"] })
    ).toBe(false);
    expect(
      shouldTriggerAutoMergeForBranch("master", { targets: ["dev", "test"] })
    ).toBe(false);
    expect(
      shouldTriggerAutoMergeForBranch("dev", { targets: ["dev", "test"] })
    ).toBe(false);
    expect(
      shouldTriggerAutoMergeForBranch("feat/order", { targets: ["dev", "test"] })
    ).toBe(true);

    expect(
      shouldTriggerAutoMergeForBranch("feat/order", {
        targets: ["dev", "test"],
        sourceBranchPrefixes: ["feat/", "fix/"],
      })
    ).toBe(true);
    expect(
      shouldTriggerAutoMergeForBranch("chore/deps", {
        targets: ["dev", "test"],
        sourceBranchPrefixes: ["feat/", "fix/"],
      })
    ).toBe(false);
  });
});

describe("GitPushWatchService 集成行为", () => {
  it("基线历史 push 不误触发；新 push 防抖触发合并且同 SHA 幂等去重", async () => {
    const dir = createCaseDir("basic");
    const repoDir = createFakeGitRepo(dir);
    const storageFile = path.join(dir, "rules.json");

    const oldSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const newSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    // 启动前就存在的历史 push
    writeRemoteReflog(
      repoDir,
      "feat/existing",
      makeReflogLine("0".repeat(40), oldSha, "update by push")
    );

    const runMerge = vi.fn(
      async (): Promise<MergeResult> => ({
        ok: true,
        merged: [
          { type: "merged", source: "feat/cart", target: "dev", prNumber: "10" },
          { type: "merged", source: "feat/cart", target: "test", prNumber: "11" },
        ],
        conflicts: [],
        noop: [],
        failures: [],
      })
    );
    const notifies: WatchNotifyPayload[] = [];
    const events: AutoMergeEventPayload[] = [];

    const svc = new GitPushWatchService({
      storageFile,
      hasCredentials: () => true,
      runMerge,
      onNotify: (n) => notifies.push(n),
      onAutoMergeEvent: (e) => events.push(e),
      debounceMs: 30,
      pollIntervalMs: 0,
    });
    activeServices.push(svc);

    const rule = svc.upsertRule({
      localPath: repoDir,
      repo: "team/sub/demo-app",
      name: "demo-app",
      group: "电商核心组",
      enabled: true,
      remoteName: "origin",
      targets: ["dev", "test"],
      mergeStyle: "merge",
      notifyOnSuccess: false,
    });

    // 扫描基线：历史 push 绝不误触发
    svc.scanRuleNow(rule.id);
    await new Promise((r) => setTimeout(r, 80));
    expect(runMerge).not.toHaveBeenCalled();

    // 写入新的含斜杠分支 push 记录
    writeRemoteReflog(
      repoDir,
      "feat/cart",
      makeReflogLine(oldSha, newSha, "update by push")
    );
    svc.scanRuleNow(rule.id);
    // 再次扫描同一个 SHA 应幂等去重
    svc.scanRuleNow(rule.id);

    await waitUntil(() => events.some((e) => e.phase === "finished"));

    expect(runMerge).toHaveBeenCalledTimes(1);
    expect(runMerge).toHaveBeenCalledWith(
      "team/sub/demo-app",
      [
        { source: "feat/cart", target: "dev" },
        { source: "feat/cart", target: "test" },
      ],
      expect.objectContaining({ mergeStyle: "merge" })
    );
    // 成功且未开启 notifyOnSuccess 时默认不弹系统通知
    expect(notifies).toHaveLength(0);

    // 规则状态已写回并落盘
    const updated = svc.listRules().find((r) => r.id === rule.id);
    expect(updated?.lastStatus).toBe("success");
    expect(updated?.lastSourceBranch).toBe("feat/cart");
    expect(fs.existsSync(storageFile)).toBe(true);
  });

  it("合并发生冲突或失败时始终弹出系统通知；开启 notifyOnSuccess 时成功也通知", async () => {
    const dir = createCaseDir("notify");
    const repoDir = createFakeGitRepo(dir);
    const storageFile = path.join(dir, "rules.json");

    let mode: "conflict" | "success" = "conflict";
    const runMerge = vi.fn(async (): Promise<MergeResult> => {
      if (mode === "conflict") {
        return {
          ok: false,
          merged: [{ type: "merged", source: "feat/pay", target: "dev" }],
          conflicts: [
            {
              type: "conflict",
              source: "feat/pay",
              target: "test",
              reason: "检测到代码冲突",
              prNumber: "21",
            },
          ],
          noop: [],
          failures: [],
        };
      }
      return {
        ok: true,
        merged: [{ type: "merged", source: "feat/pay", target: "dev" }],
        conflicts: [],
        noop: [],
        failures: [],
      };
    });

    const notifies: WatchNotifyPayload[] = [];
    const svc = new GitPushWatchService({
      storageFile,
      hasCredentials: () => true,
      runMerge,
      onNotify: (n) => notifies.push(n),
      debounceMs: 20,
      pollIntervalMs: 0,
    });
    activeServices.push(svc);

    const rule = svc.upsertRule({
      localPath: repoDir,
      repo: "team/pay",
      name: "pay",
      group: "",
      enabled: true,
      remoteName: "origin",
      targets: ["dev", "test"],
      mergeStyle: "squash",
      notifyOnSuccess: false,
    });

    writeRemoteReflog(
      repoDir,
      "feat/pay",
      makeReflogLine("1".repeat(40), "2".repeat(40), "update by push")
    );
    svc.scanRuleNow(rule.id);

    await waitUntil(() => notifies.length === 1);
    expect(notifies[0].urgent).toBe(true);
    expect(notifies[0].title).toContain("自动合并冲突");
    expect(notifies[0].body).toContain("test");
    expect(notifies[0].event.summary?.conflicts).toHaveLength(1);

    // 切换为成功并开启 notifyOnSuccess
    mode = "success";
    svc.upsertRule({
      ...rule,
      targets: ["dev"],
      notifyOnSuccess: true,
    });
    writeRemoteReflog(
      repoDir,
      "feat/pay",
      makeReflogLine("2".repeat(40), "3".repeat(40), "update by push")
    );
    svc.scanRuleNow(rule.id);

    await waitUntil(() => notifies.length === 2);
    expect(notifies[1].urgent).toBe(false);
    expect(notifies[1].title).toContain("自动合并成功");
  });

  it("未登录 CNB 时触发失败通知且不调用 runMerge；分组操作可一键暂停与同步目标分支", async () => {
    const dir = createCaseDir("group-unauth");
    const repoDirA = createFakeGitRepo(path.join(dir, "a"));
    const repoDirB = createFakeGitRepo(path.join(dir, "b"));
    const storageFile = path.join(dir, "rules.json");

    const runMerge = vi.fn();
    const notifies: WatchNotifyPayload[] = [];

    const svc = new GitPushWatchService({
      storageFile,
      hasCredentials: () => false,
      runMerge,
      onNotify: (n) => notifies.push(n),
      debounceMs: 20,
      pollIntervalMs: 0,
    });
    activeServices.push(svc);

    const r1 = svc.upsertRule({
      localPath: repoDirA,
      repo: "team/a",
      name: "a",
      group: "核心组",
      enabled: true,
      remoteName: "origin",
      targets: ["dev"],
      mergeStyle: "merge",
    });
    const r2 = svc.upsertRule({
      localPath: repoDirB,
      repo: "team/b",
      name: "b",
      group: "核心组",
      enabled: true,
      remoteName: "origin",
      targets: ["dev"],
      mergeStyle: "merge",
    });

    // 分组同步目标分支
    svc.updateGroup("核心组", { targets: ["dev", "test", "gray"] });
    const afterSync = svc.listRules();
    expect(afterSync.find((r) => r.id === r1.id)?.targets).toEqual([
      "dev",
      "test",
      "gray",
    ]);
    expect(afterSync.find((r) => r.id === r2.id)?.targets).toEqual([
      "dev",
      "test",
      "gray",
    ]);

    // 未登录状态下 push，必须弹失败通知
    writeRemoteReflog(
      repoDirA,
      "feat/x",
      makeReflogLine("0".repeat(40), "4".repeat(40), "update by push")
    );
    svc.scanRuleNow(r1.id);
    await waitUntil(() => notifies.length === 1);
    expect(runMerge).not.toHaveBeenCalled();
    expect(notifies[0].urgent).toBe(true);
    expect(notifies[0].body).toContain("尚未登录 CNB");

    // 整组暂停后新 push 不再触发
    svc.updateGroup("核心组", { enabled: false });
    writeRemoteReflog(
      repoDirB,
      "feat/y",
      makeReflogLine("0".repeat(40), "5".repeat(40), "update by push")
    );
    svc.scanRuleNow(r2.id);
    await new Promise((r) => setTimeout(r, 80));
    expect(notifies).toHaveLength(1);
  });
});
