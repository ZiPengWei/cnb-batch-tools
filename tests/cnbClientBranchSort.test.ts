import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * CnbClient.getBranchesSortedByCommitTime 测试：
 * 分支列表接口不含提交时间，需要对每个分支请求提交列表（sha=<分支名>）
 * 取最新提交的 committer.date，按时间倒序返回。
 */

const httpMock = {
  defaults: { headers: { common: {} as Record<string, string> } },
  get: vi.fn(),
  interceptors: { response: { use: vi.fn() } },
};

vi.mock("axios", async (importOriginal) => {
  const actual = await importOriginal<typeof import("axios")>();
  return {
    ...actual,
    default: {
      ...actual.default,
      create: () => httpMock,
    },
  };
});

import { CnbClient } from "../src/main/services/cnbClient";

function branch(name: string) {
  return { name, commit: { sha: `sha-${name}` } };
}

function commitOf(date: string) {
  return { commit: { committer: { date }, author: { date } } };
}

beforeEach(() => {
  vi.clearAllMocks();
  httpMock.get.mockReset();
});

describe("getBranchesSortedByCommitTime", () => {
  it("按最新提交时间倒序返回分支（最近提交在前）", async () => {
    httpMock.get.mockImplementation(async (_url: string, config?: any) => {
      const url = String(_url);
      if (url.endsWith("/-/git/branches")) {
        return { data: [branch("old"), branch("newest"), branch("mid")] };
      }
      const sha = config?.params?.sha;
      const dates: Record<string, string> = {
        newest: "2026-10-22T10:00:00Z",
        mid: "2026-10-15T10:00:00Z",
        old: "2026-09-01T10:00:00Z",
      };
      return { data: [commitOf(dates[sha])] };
    });

    const client = new CnbClient();
    const result = await client.getBranchesSortedByCommitTime("org/repo");
    expect(result.map((b) => b.name)).toEqual(["newest", "mid", "old"]);
  });

  it("提交时间查询失败的分支排在末尾，不影响其他分支", async () => {
    httpMock.get.mockImplementation(async (_url: string, config?: any) => {
      const url = String(_url);
      if (url.endsWith("/-/git/branches")) {
        return { data: [branch("broken"), branch("a"), branch("b")] };
      }
      const sha = config?.params?.sha;
      if (sha === "broken") throw new Error("network error");
      const dates: Record<string, string> = {
        a: "2026-10-01T00:00:00Z",
        b: "2026-10-20T00:00:00Z",
      };
      return { data: [commitOf(dates[sha])] };
    });

    const client = new CnbClient();
    const result = await client.getBranchesSortedByCommitTime("org/repo");
    expect(result.map((b) => b.name)).toEqual(["b", "a", "broken"]);
  });

  it("时间字段缺失的分支按 0 处理排末尾", async () => {
    httpMock.get.mockImplementation(async (_url: string, config?: any) => {
      const url = String(_url);
      if (url.endsWith("/-/git/branches")) {
        return { data: [branch("no-date"), branch("with-date")] };
      }
      if (config?.params?.sha === "no-date") {
        return { data: [{}] }; // 无时间字段
      }
      return { data: [commitOf("2026-10-21T00:00:00Z")] };
    });

    const client = new CnbClient();
    const result = await client.getBranchesSortedByCommitTime("org/repo");
    expect(result.map((b) => b.name)).toEqual(["with-date", "no-date"]);
  });

  it("单分支时不发起提交时间请求", async () => {
    httpMock.get.mockResolvedValue({ data: [branch("only")] });

    const client = new CnbClient();
    const result = await client.getBranchesSortedByCommitTime("org/repo");
    expect(result.map((b) => b.name)).toEqual(["only"]);
    const commitCalls = httpMock.get.mock.calls.filter(
      ([u]) => String(u).includes("/-/git/commits")
    );
    expect(commitCalls).toHaveLength(0);
  });

  it("传入预拉取的 opts.branches 时不再重复请求分支列表接口", async () => {
    httpMock.get.mockImplementation(async (_url: string, config?: any) => {
      const dates: Record<string, string> = {
        a: "2026-10-01T00:00:00Z",
        b: "2026-10-20T00:00:00Z",
      };
      return { data: [commitOf(dates[config?.params?.sha])] };
    });

    const client = new CnbClient();
    const result = await client.getBranchesSortedByCommitTime("org/repo", {
      branches: [branch("a"), branch("b")],
    });
    expect(result.map((b) => b.name)).toEqual(["b", "a"]);
    const branchCalls = httpMock.get.mock.calls.filter(
      ([u]) => String(u).includes("/-/git/branches")
    );
    expect(branchCalls).toHaveLength(0);
  });

  it("相同 (repo, commit.sha) 二次排序命中缓存零提交请求；sha 变更仅查变更分支", async () => {
    const dates: Record<string, string> = {
      a: "2026-10-01T00:00:00Z",
      b: "2026-10-20T00:00:00Z",
    };
    httpMock.get.mockImplementation(async (_url: string, config?: any) => {
      return { data: [commitOf(dates[config?.params?.sha])] };
    });

    const client = new CnbClient();
    await client.getBranchesSortedByCommitTime("org/repo", {
      branches: [branch("a"), branch("b")],
    });
    expect(httpMock.get).toHaveBeenCalledTimes(2);

    // 再次调用，commit.sha 未变 → 全部命中缓存
    httpMock.get.mockClear();
    const second = await client.getBranchesSortedByCommitTime("org/repo", {
      branches: [branch("a"), branch("b")],
    });
    expect(second.map((b) => b.name)).toEqual(["b", "a"]);
    expect(httpMock.get).not.toHaveBeenCalled();

    // 仅分支 a 有新提交（sha 变化且时间更新）→ 只请求分支 a
    dates.a = "2026-11-01T00:00:00Z";
    const third = await client.getBranchesSortedByCommitTime("org/repo", {
      branches: [
        { name: "a", commit: { sha: "sha-a-v2" } },
        branch("b"),
      ],
    });
    expect(third.map((b) => b.name)).toEqual(["a", "b"]);
    expect(httpMock.get).toHaveBeenCalledTimes(1);
    expect(httpMock.get.mock.calls[0][1]?.params?.sha).toBe("a");
  });

  it("同批次多个分支指向相同 commit.sha 时合并查询只发 1 次提交请求", async () => {
    httpMock.get.mockImplementation(async (_url: string, config?: any) => {
      const sha = config?.params?.sha;
      if (sha === "older") return { data: [commitOf("2026-09-01T00:00:00Z")] };
      return { data: [commitOf("2026-10-25T00:00:00Z")] };
    });

    const client = new CnbClient();
    const res = await client.getBranchesSortedByCommitTime("org/repo", {
      branches: [
        { name: "older", commit: { sha: "sha-old" } },
        { name: "main", commit: { sha: "sha-same" } },
        { name: "release/1.0", commit: { sha: "sha-same" } },
        { name: "gray", commit: { sha: "sha-same" } },
      ],
    });

    expect(res.map((b) => b.name)).toEqual(["main", "release/1.0", "gray", "older"]);
    expect(httpMock.get).toHaveBeenCalledTimes(2);
  });

  it("查询失败返回 0 的分支不写缓存，下次刷新可重试恢复", async () => {
    let failA = true;
    httpMock.get.mockImplementation(async (_url: string, config?: any) => {
      const sha = config?.params?.sha;
      if (sha === "a") {
        if (failA) throw new Error("transient error");
        return { data: [commitOf("2026-11-10T00:00:00Z")] };
      }
      return { data: [commitOf("2026-10-01T00:00:00Z")] };
    });

    const client = new CnbClient();
    const first = await client.getBranchesSortedByCommitTime("org/repo", {
      branches: [branch("a"), branch("b")],
    });
    expect(first.map((b) => b.name)).toEqual(["b", "a"]);

    failA = false;
    httpMock.get.mockClear();
    const second = await client.getBranchesSortedByCommitTime("org/repo", {
      branches: [branch("a"), branch("b")],
    });
    expect(second.map((b) => b.name)).toEqual(["a", "b"]);
    // b 命中缓存，仅重试失败的 a
    expect(httpMock.get).toHaveBeenCalledTimes(1);
    expect(httpMock.get.mock.calls[0][1]?.params?.sha).toBe("a");
  });

  it("未缓存分支超过 maxUncachedLookups 时触发探测上限保护", async () => {
    httpMock.get.mockImplementation(async (_url: string, config?: any) => {
      const sha = config?.params?.sha;
      const dates: Record<string, string> = {
        b1: "2026-10-01T00:00:00Z",
        b2: "2026-10-05T00:00:00Z",
        b3: "2026-10-10T00:00:00Z",
        b4: "2026-10-20T00:00:00Z",
      };
      return { data: [commitOf(dates[sha])] };
    });

    const client = new CnbClient();
    const res = await client.getBranchesSortedByCommitTime("org/repo", {
      branches: [branch("b1"), branch("b2"), branch("b3"), branch("b4")],
      maxUncachedLookups: 2,
    });

    expect(httpMock.get).toHaveBeenCalledTimes(2);
    expect(res.map((b) => b.name)).toEqual(["b2", "b1", "b3", "b4"]);
  });
});
