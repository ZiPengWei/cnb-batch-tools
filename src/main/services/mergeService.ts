import type { CnbClient } from "./cnbClient";
import type {
  MergePair,
  MergeProgressEvent,
  MergeResult,
  MergeStyle,
} from "./mergeTypes";
import { runBatchMerge } from "./mergeStrategies/merge";

export class MergeService {
  /** 按仓库维度的异步互斥队列，防止同一仓库手动合并与后台自动合并并发互踩 */
  private repoLocks = new Map<string, Promise<void>>();

  constructor(private client: CnbClient) {}

  /**
   * 批量合并：每个目标分支独立处理。
   * 同一仓库自动排队串行执行不同批次；不同仓库可并行互不阻塞。
   * 冲突 → 跳过并取消 PR；无冲突 → 直接合并。
   */
  async runBatchMerge(
    repo: string,
    pairs: MergePair[],
    opts?: {
      onLog?: (msg: string, error?: boolean) => void;
      onProgress?: (ev: MergeProgressEvent) => void;
      mergeStyle?: MergeStyle;
      shouldCancel?: () => boolean;
      concurrency?: number;
    }
  ): Promise<MergeResult> {
    const key = String(repo || "");
    const previous = this.repoLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = previous.then(() => current);
    this.repoLocks.set(key, chain);

    await previous;
    try {
      return await runBatchMerge(this.client, repo, pairs, {
        onLog: opts?.onLog,
        onProgress: opts?.onProgress,
        mergeStyle: opts?.mergeStyle,
        shouldCancel: opts?.shouldCancel,
        concurrency: opts?.concurrency,
      });
    } finally {
      release();
      if (this.repoLocks.get(key) === chain) {
        this.repoLocks.delete(key);
      }
    }
  }
}

export type {
  MergePair,
  MergeProgressEvent,
  MergeResult,
  MergeStyle,
  MergeTargetStatus,
} from "./mergeTypes";
