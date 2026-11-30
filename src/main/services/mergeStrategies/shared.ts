import type { CnbClient } from "../cnbClient";
import type { CnbPull } from "../../../shared/cnb/types";

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

export type LogFn = (msg: string, error?: boolean) => void;

export type MergeableCheck =
  | { ok: true; details: CnbPull }
  | {
      ok: false;
      kind:
        | "conflict"
        | "noop"
        | "merged"
        | "closed"
        | "blocked"
        | "cancelled"
        | "timeout";
      details?: CnbPull;
      reason: string;
    };

const MERGEABLE_BACKOFF_MS = [350, 700, 1100];
const MERGED_BACKOFF_MS = [500, 1000];

/**
 * 轮询等待 PR 进入可判定状态（基于 CNB 的 mergeable_state / blocked_on）：
 * - mergeable → 可合并
 * - conflict / blocked_on=code_conflict → 代码冲突
 * - state=merged → 已被合并（如手动在网页合并）
 * - state=closed → 已被关闭
 * - waiting_review / internal_error / 其他稳定门禁 → 快速返回 blocked
 * - checking / merging / status_check → 继续等待（渐进退避）
 * - 超时 → timeout（保留最后一次 blocked_on 诊断信息）
 */
export async function waitUntilMergeable(
  client: CnbClient,
  repo: string,
  pullNumber: string | number,
  opts?: {
    maxRetries?: number;
    pollIntervalMs?: number;
    onProgress?: (msg: string) => void;
    shouldCancel?: () => boolean;
  }
): Promise<MergeableCheck> {
  const maxRetries = opts?.maxRetries ?? 30;
  const fixedIntervalMs = opts?.pollIntervalMs;

  let lastDetails: CnbPull | undefined;
  let lastBlockedOn = "";
  let blockedStreak = 0;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (opts?.shouldCancel?.()) {
      return {
        ok: false,
        kind: "cancelled",
        details: lastDetails,
        reason: "用户手动停止合并",
      };
    }
    const delayMs = fixedIntervalMs ?? (MERGEABLE_BACKOFF_MS[attempt] ?? 1500);
    await sleep(delayMs);
    if (opts?.shouldCancel?.()) {
      return {
        ok: false,
        kind: "cancelled",
        details: lastDetails,
        reason: "用户手动停止合并",
      };
    }
    const details = await client.getPull(repo, pullNumber);
    lastDetails = details;

    const state = String(details.state || "");
    const mergeableState = String(details.mergeable_state || "");
    const blockedOn = String(details.blocked_on || "");

    opts?.onProgress?.(
      `  [PR #${pullNumber}] 检测 ${attempt + 1}/${maxRetries}: state=${state}, mergeable_state=${mergeableState}${
        blockedOn ? `, blocked_on=${blockedOn}` : ""
      }`
    );

    if (state === "merged")
      return { ok: false, kind: "merged", details, reason: "PR 已处于 merged 状态" };
    if (state === "closed")
      return { ok: false, kind: "closed", details, reason: "PR 已被关闭" };

    if (mergeableState === "conflict" || blockedOn === "code_conflict") {
      return {
        ok: false,
        kind: "conflict",
        details,
        reason: "检测到代码冲突（不可合并）",
      };
    }
    if (mergeableState === "no-merge-base" || blockedOn === "no_merge_base") {
      return {
        ok: false,
        kind: "conflict",
        details,
        reason: "两个分支没有共同祖先（no merge base）",
      };
    }

    if (blockedOn) {
      if (blockedOn === lastBlockedOn) {
        blockedStreak += 1;
      } else {
        lastBlockedOn = blockedOn;
        blockedStreak = 1;
      }
    } else {
      lastBlockedOn = "";
      blockedStreak = 0;
    }

    if (blockedOn === "internal_error") {
      return {
        ok: false,
        kind: "blocked",
        details,
        reason: "服务端合并检查异常（internal_error）",
      };
    }
    if (
      (blockedOn === "waiting_review" || blockedOn === "review_required") &&
      (mergeableState !== "checking" || blockedStreak >= 2)
    ) {
      return {
        ok: false,
        kind: "blocked",
        details,
        reason: "受分支保护限制：需要代码评审通过（waiting_review）",
      };
    }
    if (
      blockedOn &&
      blockedOn !== "status_check" &&
      mergeableState !== "checking" &&
      mergeableState !== "merging" &&
      mergeableState !== "mergeable" &&
      blockedStreak >= 2
    ) {
      return {
        ok: false,
        kind: "blocked",
        details,
        reason: `受分支保护或门禁限制（blocked_on=${blockedOn}）`,
      };
    }

    if (mergeableState === "mergeable") return { ok: true, details };
    // checking / merging / status_check / 其他 → 继续轮询
  }
  const lastBlocked = String(lastDetails?.blocked_on || "");
  return {
    ok: false,
    kind: "timeout",
    details: lastDetails,
    reason: lastBlocked
      ? `超时：门禁检查未通过或未完成（blocked_on=${lastBlocked}）`
      : "超时：无法确认是否可合并（服务器可能需要更多时间）",
  };
}

/**
 * 合并后轮询确认 PR 进入 merged 状态
 */
export async function waitUntilMerged(
  client: CnbClient,
  repo: string,
  pullNumber: string | number,
  opts?: {
    maxRetries?: number;
    pollIntervalMs?: number;
    onProgress?: (msg: string) => void;
  }
): Promise<
  | { ok: true; details: CnbPull }
  | { ok: false; details?: CnbPull; reason: string }
> {
  const maxRetries = opts?.maxRetries ?? 15;
  const fixedIntervalMs = opts?.pollIntervalMs;

  let lastDetails: CnbPull | undefined;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const delayMs = fixedIntervalMs ?? (MERGED_BACKOFF_MS[attempt] ?? 2000);
    await sleep(delayMs);
    const details = await client.getPull(repo, pullNumber);
    lastDetails = details;
    const state = String(details.state || "");
    if (state === "merged") return { ok: true, details };
    if (state === "closed")
      return { ok: false, details, reason: "PR 已被关闭（未合并）" };
    opts?.onProgress?.(
      `  [PR #${pullNumber}] 等待合并 ${attempt + 1}/${maxRetries}: state=${state}`
    );
  }
  return {
    ok: false,
    details: lastDetails,
    reason: "超时：合并未完成",
  };
}
