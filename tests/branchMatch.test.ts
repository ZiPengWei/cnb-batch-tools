import { describe, expect, it } from "vitest";
import {
  buildHighlightSegments,
  getBranchTone,
  parseMergeProgress,
  scoreBranchMatch,
  scoreRepoMatch,
  splitRepoPath,
} from "../src/renderer/utils/branchMatch";

describe("branchMatch 工具", () => {
  it("splitRepoPath 正确拆分命名空间与主仓库名", () => {
    expect(splitRepoPath("org/team/pay-service")).toEqual({
      namespace: "org/team",
      name: "pay-service",
    });
    expect(splitRepoPath("single-repo")).toEqual({
      namespace: "",
      name: "single-repo",
    });
  });

  it("getBranchTone 识别常见分支前缀语义", () => {
    expect(getBranchTone("main")).toBe("main");
    expect(getBranchTone("dev")).toBe("env");
    expect(getBranchTone("feat/login")).toBe("feat");
    expect(getBranchTone("hotfix/crash")).toBe("fix");
    expect(getBranchTone("release/2.1")).toBe("release");
    expect(getBranchTone("custom-branch")).toBe("default");
  });

  it("buildHighlightSegments 支持连续子串与子序列高亮", () => {
    expect(buildHighlightSegments("feat/order-pay", "order")).toEqual([
      { text: "feat/", hit: false },
      { text: "order", hit: true },
      { text: "-pay", hit: false },
    ]);
    expect(buildHighlightSegments("release/10", "r10")).toEqual([
      { text: "r", hit: true },
      { text: "elease/", hit: false },
      { text: "10", hit: true },
    ]);
  });

  it("parseMergeProgress 按真实日志流精准更新目标状态与进度", () => {
    const res = parseMergeProgress(
      ["dev", "test", "gray", "main"],
      [
        "正在处理: feat -> dev",
        "✓ 合并成功: feat -> dev (PR #11)",
        "正在处理: feat -> test",
        "✗ 检测到冲突，已跳过并取消 PR: feat -> test (PR #12)",
        "正在处理: feat -> gray",
        "无变更，跳过: feat -> gray",
        "正在处理: feat -> main",
      ],
    );
    expect(res.statuses).toEqual({
      dev: "merged",
      test: "conflict",
      gray: "noop",
      main: "running",
    });
    expect(res.completed).toBe(3);
    expect(res.total).toBe(4);
    expect(res.percent).toBe(86);
  });

  it("parseMergeProgress 对前缀包含关系的分支名（如 dev 与 dev-hotfix）按长度优先匹配不串台", () => {
    const res = parseMergeProgress(
      ["dev", "dev-hotfix"],
      [
        "正在处理: feat -> dev-hotfix",
        "✓ 合并成功: feat -> dev-hotfix (PR #20)",
        "正在处理: feat -> dev",
        "✗ 检测到冲突，已跳过（复用已有 PR，未关闭）: feat -> dev (PR #21)",
      ],
    );
    expect(res.statuses).toEqual({
      dev: "conflict",
      "dev-hotfix": "merged",
    });
    expect(res.completed).toBe(2);
    expect(res.percent).toBe(100);
  });

  it("scoreBranchMatch 按 精确 > 前缀 > 分隔段前缀 > 子串 > 子序列 排序打分", () => {
    const exact = scoreBranchMatch("dev", "dev");
    const prefix = scoreBranchMatch("dev", "dev-1.0");
    const seg = scoreBranchMatch("dev", "feat/dev-tool");
    const substr = scoreBranchMatch("dev", "mydevtool");
    const subseq = scoreBranchMatch("dev", "data-export-view");
    const miss = scoreBranchMatch("dev", "main");

    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(seg);
    expect(seg).toBeGreaterThan(substr);
    expect(substr).toBeGreaterThan(subseq);
    expect(subseq).toBeGreaterThan(0);
    expect(miss).toBe(0);
  });

  it("scoreRepoMatch 优先主仓库名命中，高于命名空间或子序列命中", () => {
    const exactName = scoreRepoMatch("pay", "org/pay");
    const prefixName = scoreRepoMatch("pay", "org/pay-service");
    const nsOnly = scoreRepoMatch("pay", "pay-org/order-api");
    const subseq = scoreRepoMatch("pay", "org/portal-api-yaml");

    expect(exactName).toBeGreaterThan(prefixName);
    expect(prefixName).toBeGreaterThan(nsOnly);
    expect(nsOnly).toBeGreaterThan(subseq);
    expect(subseq).toBeGreaterThan(0);
  });

  it("parseMergeProgress 将手动停止跳过的日志识别为 noop 状态", () => {
    const res = parseMergeProgress(
      ["dev", "test"],
      [
        "正在处理: feat -> dev",
        "✓ 合并成功: feat -> dev (PR #1)",
        "已停止，跳过未执行分支: feat -> test",
      ],
    );
    expect(res.statuses).toEqual({
      dev: "merged",
      test: "noop",
    });
    expect(res.completed).toBe(2);
    expect(res.percent).toBe(100);
  });
});
