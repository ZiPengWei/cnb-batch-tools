import { extractErrorMessage } from "../cnbClient";
import type { CnbClient } from "../cnbClient";
import type {
  MergeConflict,
  MergeFailure,
  MergeMerged,
  MergeNoop,
  MergePair,
  MergeProgressEvent,
  MergeResult,
  MergeStyle,
} from "../mergeTypes";
import { waitUntilMergeable, waitUntilMerged, type LogFn } from "./shared";

type PairOutcome =
  | { kind: "merged"; item: MergeMerged }
  | { kind: "conflict"; item: MergeConflict }
  | { kind: "noop"; item: MergeNoop; cancelled?: boolean }
  | { kind: "failure"; item: MergeFailure };

/**
 * 批量合并策略（每个目标分支独立处理）：
 *
 * 1. 逐个（或按指定低并发度）处理 (source, target) 分支对，互不影响：
 *    - 无变更 → 跳过（noop）
 *    - 检测到冲突 → 跳过该分支并取消（关闭）对应 PR
 *    - 无冲突 → 直接合并
 * 2. 复用已存在的同源同目标 open PR
 * 3. 通过 onProgress 输出结构化目标分支状态（供 UI 直接点亮胶囊，不依赖文案正则）
 * 4. 按原始 pairs 顺序归集结果并汇总日志
 */
export async function runBatchMerge(
  client: CnbClient,
  repo: string,
  pairs: MergePair[],
  opts?: {
    onLog?: LogFn;
    onProgress?: (ev: MergeProgressEvent) => void;
    mergeStyle?: MergeStyle;
    shouldCancel?: () => boolean;
    /** 并发度上限（默认 1 保持严格串行；同一 target 始终串行防踩踏） */
    concurrency?: number;
  }
): Promise<MergeResult> {
  const outcomes: Array<PairOutcome | undefined> = new Array(pairs.length);
  let cancelled = false;

  const log = (m: string, e?: boolean) => opts?.onLog?.(m, e);
  const progress = (ev: MergeProgressEvent) => {
    try {
      opts?.onProgress?.(ev);
    } catch {
      /* 进度回调异常不影响合并主流程 */
    }
  };

  const processPair = async (
    pair: MergePair,
    index: number
  ): Promise<void> => {
    const { source, target } = pair;
    if (source === target) {
      outcomes[index] = {
        kind: "noop",
        item: { type: "noop", source, target, reason: "source == target" },
      };
      progress({ source, target, status: "noop", reason: "source == target" });
      return;
    }

    if (opts?.shouldCancel?.()) {
      cancelled = true;
      outcomes[index] = {
        kind: "noop",
        item: { type: "noop", source, target, reason: "用户手动停止，未执行" },
        cancelled: true,
      };
      progress({ source, target, status: "noop", reason: "用户手动停止，未执行" });
      log(`已停止，跳过未执行分支: ${source} -> ${target}`);
      return;
    }

    progress({ source, target, status: "running" });
    log(`正在处理: ${source} -> ${target}`);

    // 无变更预检：比较 target...source，无新提交则跳过
    const cmp = await client.compareBranches(repo, target, source);
    if (cmp && cmp.totalCommits === 0) {
      outcomes[index] = {
        kind: "noop",
        item: { type: "noop", source, target, reason: "无变更" },
      };
      progress({ source, target, status: "noop", reason: "无变更" });
      log(`无变更，跳过: ${source} -> ${target}`);
      return;
    }

    if (opts?.shouldCancel?.()) {
      cancelled = true;
      outcomes[index] = {
        kind: "noop",
        item: { type: "noop", source, target, reason: "用户手动停止，未执行" },
        cancelled: true,
      };
      progress({ source, target, status: "noop", reason: "用户手动停止，未执行" });
      log(`已停止，跳过未执行分支: ${source} -> ${target}`);
      return;
    }

    // 创建 PR（或复用已存在的 open PR）
    log(`正在创建 PR: ${source} -> ${target} ...`);
    const created = await client.createPull(
      repo,
      source,
      target,
      `Merge ${source} into ${target} [Batch Tool]`
    );

    let pr: { number?: string | number; [key: string]: unknown } | null = null;
    let reusedExisting = false;

    if ((created as any).status === "noop") {
      const reason = (created as any).message || "无变更";
      outcomes[index] = {
        kind: "noop",
        item: { type: "noop", source, target, reason },
      };
      progress({ source, target, status: "noop", reason });
      log(`无需合并（无变更）: ${source} -> ${target}`);
      return;
    } else if ((created as any).status === "error") {
      const errCode = Number((created as any).code || 0);
      const shouldSkipLookup =
        errCode === 401 || errCode === 403 || errCode >= 500;
      const existing = shouldSkipLookup
        ? null
        : await client.findOpenPull(repo, source, target);
      if (existing) {
        log(`检测到已存在的 PR #${existing.number}，将使用该 PR 继续处理`);
        pr = existing;
        reusedExisting = true;
      } else {
        const reason = (created as any).message || "创建 PR 失败";
        outcomes[index] = {
          kind: "failure",
          item: { type: "failure", source, target, reason },
        };
        progress({ source, target, status: "failed", reason });
        log(`创建 PR 失败: ${source} -> ${target} - ${reason}`, true);
        return;
      }
    } else {
      pr = created;
    }

    const prNumber = String((pr as any)?.number ?? "");
    if (!prNumber) {
      const reason = "创建 PR 失败：未返回 PR 编号";
      outcomes[index] = {
        kind: "failure",
        item: { type: "failure", source, target, reason },
      };
      progress({ source, target, status: "failed", reason });
      log(`创建 PR 失败: ${source} -> ${target} - 未返回 PR 编号`, true);
      return;
    }
    progress({ source, target, status: "running", prNumber });
    log(`PR Ready: #${prNumber}`);

    const closeIfCreatedByTool = async (num: string): Promise<boolean> => {
      if (reusedExisting) return false;
      return await client.closePull(repo, num).catch(() => false);
    };

    // 等待可合并状态判定
    const check = await waitUntilMergeable(client, repo, prNumber, {
      onProgress: (m) => log(m),
      shouldCancel: opts?.shouldCancel,
    });

    if (check.ok) {
      // 无冲突 → 直接合并
      log(`无冲突，执行合并: ${source} -> ${target} (PR #${prNumber})`);
      try {
        // CNB 合并接口要求 commit_title 必填，缺失返回 400
        const commitTitle = `Merge ${source} into ${target} [Batch Tool]`;
        const mergeOpts =
          opts?.mergeStyle && opts.mergeStyle !== "merge"
            ? { commitTitle, mergeStyle: opts.mergeStyle }
            : { commitTitle };
        const res = await client.mergePull(repo, prNumber, mergeOpts);
        if (res.merged) {
          outcomes[index] = {
            kind: "merged",
            item: { type: "merged", source, target, prNumber },
          };
          progress({ source, target, status: "merged", prNumber });
          log(`✓ 合并成功: ${source} -> ${target} (PR #${prNumber})`);
          return;
        }
        // 接口未直接确认，轮询核实最终状态
        const wait = await waitUntilMerged(client, repo, prNumber, {
          onProgress: (m) => log(m),
        });
        if (wait.ok) {
          outcomes[index] = {
            kind: "merged",
            item: { type: "merged", source, target, prNumber },
          };
          progress({ source, target, status: "merged", prNumber });
          log(`✓ 合并成功: ${source} -> ${target} (PR #${prNumber})`);
        } else {
          await closeIfCreatedByTool(prNumber);
          const fullReason = reusedExisting
            ? `${wait.reason}（复用已有 PR，未自动关闭）`
            : wait.reason;
          outcomes[index] = {
            kind: "failure",
            item: {
              type: "failure",
              source,
              target,
              reason: fullReason,
              prNumber,
              ...(reusedExisting ? { reused: true } : {}),
            },
          };
          progress({ source, target, status: "failed", prNumber, reason: fullReason });
          log(
            `合并未完成: ${source} -> ${target} (PR #${prNumber}) - ${fullReason}`,
            true
          );
        }
      } catch (e) {
        // 提取 CNB 返回的具体错误（如 errmsg），避免只显示笼统的 "status code 400"
        const reason = extractErrorMessage(e).message || String(e);
        await closeIfCreatedByTool(prNumber);
        const fullReason = reusedExisting
          ? `${reason}（复用已有 PR，未自动关闭）`
          : reason;
        outcomes[index] = {
          kind: "failure",
          item: {
            type: "failure",
            source,
            target,
            reason: fullReason,
            prNumber,
            ...(reusedExisting ? { reused: true } : {}),
          },
        };
        progress({ source, target, status: "failed", prNumber, reason: fullReason });
        log(
          `合并调用失败: ${source} -> ${target} (PR #${prNumber}) - ${fullReason}`,
          true
        );
      }
      return;
    }

    // 不可合并的场景
    if (check.kind === "cancelled") {
      cancelled = true;
      await closeIfCreatedByTool(prNumber);
      const cancelReason = reusedExisting
        ? "用户手动停止（保留已有 PR）"
        : "用户手动停止（已取消未合并 PR）";
      outcomes[index] = {
        kind: "noop",
        item: { type: "noop", source, target, reason: cancelReason },
        cancelled: true,
      };
      progress({ source, target, status: "noop", prNumber, reason: cancelReason });
      log(`已停止，跳过: ${source} -> ${target} (PR #${prNumber})`);
      return;
    }

    if (check.kind === "merged") {
      // PR 已处于 merged 状态（可能在网页上被手动合并）
      outcomes[index] = {
        kind: "merged",
        item: { type: "merged", source, target, prNumber },
      };
      progress({ source, target, status: "merged", prNumber });
      log(`✓ PR 已被合并: ${source} -> ${target} (PR #${prNumber})`);
      return;
    }

    if (check.kind === "conflict") {
      // 冲突 → 跳过该分支；仅取消本工具当次新建的 PR，复用的已有 PR 保留不动
      if (reusedExisting) {
        const reason = `${check.reason}（复用已有 PR，未自动关闭）`;
        outcomes[index] = {
          kind: "conflict",
          item: {
            type: "conflict",
            source,
            target,
            reason,
            prNumber,
            reused: true,
          },
        };
        progress({ source, target, status: "conflict", prNumber, reason });
        log(
          `✗ 检测到冲突，已跳过（复用已有 PR，未关闭）: ${source} -> ${target} (PR #${prNumber})`,
          true
        );
      } else {
        const closed = await closeIfCreatedByTool(prNumber);
        outcomes[index] = {
          kind: "conflict",
          item: {
            type: "conflict",
            source,
            target,
            reason: check.reason,
            prNumber,
          },
        };
        progress({
          source,
          target,
          status: "conflict",
          prNumber,
          reason: check.reason,
        });
        log(
          `✗ 检测到冲突，已跳过并${closed ? "取消 PR" : "尝试取消 PR（失败）"}: ${source} -> ${target} (PR #${prNumber})`,
          true
        );
      }
      return;
    }

    // closed / blocked / timeout 等 → 视为失败；仅取消本工具当次新建的 PR
    if (check.kind !== "closed") {
      await closeIfCreatedByTool(prNumber);
    }
    const keptExisting = reusedExisting && check.kind !== "closed";
    const fullReason = keptExisting
      ? `${check.reason}（复用已有 PR，未自动关闭）`
      : check.reason;
    outcomes[index] = {
      kind: "failure",
      item: {
        type: "failure",
        source,
        target,
        reason: fullReason,
        prNumber,
        ...(keptExisting ? { reused: true } : {}),
      },
    };
    progress({ source, target, status: "failed", prNumber, reason: fullReason });
    log(
      `处理失败: ${source} -> ${target} (PR #${prNumber}) - ${fullReason}`,
      true
    );
  };

  const maxConcurrency = Math.max(
    1,
    Math.min(Math.floor(opts?.concurrency ?? 1), pairs.length || 1)
  );
  // 同一 target 分支存在多条 pair 时退回串行，避免并发互踩 PR
  const hasDuplicateTargets =
    new Set(pairs.map((p) => p.target)).size < pairs.length;
  const effectiveConcurrency = hasDuplicateTargets ? 1 : maxConcurrency;

  if (effectiveConcurrency <= 1) {
    for (let i = 0; i < pairs.length; i++) {
      await processPair(pairs[i], i);
    }
  } else {
    let cursor = 0;
    const worker = async () => {
      for (;;) {
        const idx = cursor++;
        if (idx >= pairs.length) return;
        await processPair(pairs[idx], idx);
      }
    };
    await Promise.all(
      Array.from({ length: effectiveConcurrency }, worker)
    );
  }

  const merged: MergeMerged[] = [];
  const conflicts: MergeConflict[] = [];
  const noop: MergeNoop[] = [];
  const failures: MergeFailure[] = [];

  for (const outcome of outcomes) {
    if (!outcome) continue;
    if (outcome.kind === "merged") merged.push(outcome.item);
    else if (outcome.kind === "conflict") conflicts.push(outcome.item);
    else if (outcome.kind === "noop") {
      if (outcome.cancelled) cancelled = true;
      noop.push(outcome.item);
    } else if (outcome.kind === "failure") failures.push(outcome.item);
  }

  // 汇总
  log("=== 批量合并结束 ===");
  if (merged.length)
    log(
      `成功合并的分支: ${merged
        .map((m) => `${m.source} -> ${m.target}`)
        .join("、")}`
    );
  if (conflicts.length)
    log(
      `存在冲突已跳过的分支: ${conflicts
        .map((m) => `${m.source} -> ${m.target}`)
        .join("、")}`,
      true
    );
  if (failures.length)
    log(
      `失败的分支: ${failures
        .map((m) => `${m.source} -> ${m.target}`)
        .join("、")}`,
      true
    );
  if (noop.length) log(`无变更跳过: ${noop.length} 项`);

  return {
    ok: conflicts.length === 0 && failures.length === 0,
    merged,
    conflicts,
    noop,
    failures,
    ...(cancelled ? { cancelled: true } : {}),
  };
}
