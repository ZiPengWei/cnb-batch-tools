/**
 * 应用更新检查（基于 GitHub Release）：
 * 主进程启动后自动 + 定时检查，结果推送给渲染层做角标/弹层提示；
 * 仅提示、不强制更新，用户可选择在应用内下载安装或前往 Release 页手动下载。
 */

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  statusText?: string;
  headers?: { get(name: string): string | null } | null;
  json(): Promise<any>;
  body?: ReadableStream<Uint8Array> | null;
}

export type FetchLike = (
  input: string,
  init?: {
    headers?: Record<string, string>;
    signal?: AbortSignal;
    redirect?: "follow" | "error" | "manual";
  },
) => Promise<FetchResponseLike>;

export const GITHUB_REPO = "ZiPengWei/cnb-batch-tools";

export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases/latest`;

const RELEASE_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

export interface LatestRelease {
  tagName: string;
  /** 去掉 v 前缀的纯版本号，如 1.0.1 */
  version: string;
  name: string;
  htmlUrl: string;
  body: string;
}

/** 校验外部打开的 URL 仅允许 http: / https: 协议，拦截 file:/javascript: 等危险协议 */
export function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    const u = new URL(String(rawUrl || "").trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/** "v1.2.3" / "1.2.3" -> [1, 2, 3]；非法段按 0 处理 */
export function normalizeVersion(v: string): number[] {
  return String(v || "")
    .trim()
    .replace(/^v/i, "")
    .split(".")
    .map((part) => {
      const n = parseInt(part, 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    });
}

/** latest 是否比 current 更新（语义化比较，段数不足补 0） */
export function isNewerVersion(current: string, latest: string): boolean {
  const a = normalizeVersion(current);
  const b = normalizeVersion(latest);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (y !== x) return y > x;
  }
  return false;
}

/**
 * 拉取 GitHub 最新 Release。
 * 主进程注入 Electron `net.fetch` 后会自动遵循系统代理与标准 HTTPS CONNECT 隧道，
 * 未开启系统代理时自动直连；纯 Node 测试环境默认回退至 `globalThis.fetch`。
 */
export async function fetchLatestRelease(opts?: {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<LatestRelease> {
  const fetchFn = opts?.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  if (typeof fetchFn !== "function") {
    throw new Error("当前运行环境缺少可用的 fetch 实现");
  }
  const timeoutMs = opts?.timeoutMs ?? 10_000;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "CNB-Tools-UpdateChecker",
  };
  let data: any;
  try {
    const res = await fetchFn(RELEASE_API_URL, {
      headers,
      signal: controller.signal,
      redirect: "follow",
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`);
    }
    data = await res.json();
  } catch (err) {
    if (timedOut) {
      throw new Error(`请求超时（${timeoutMs}ms）`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
  const tagName = String(data?.tag_name || "").trim();
  if (!tagName) throw new Error("Release 响应缺少 tag_name");
  return {
    tagName,
    version: tagName.replace(/^v/i, ""),
    name: String(data?.name || ""),
    htmlUrl: String(data?.html_url || RELEASES_PAGE_URL),
    body: String(data?.body || ""),
  };
}
