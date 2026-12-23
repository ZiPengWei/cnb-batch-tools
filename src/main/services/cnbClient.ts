import axios, { AxiosError, AxiosInstance } from "axios";
import fs from "node:fs";
import path from "node:path";
import type {
  CnbApiError,
  CnbBranch,
  CnbPull,
  CnbRepo,
  CnbUser,
  CreatePullResult,
} from "../../shared/cnb/types";

type RetryConfig = {
  total: number;
  backoffMs: number;
  statusForcelist: number[];
};

const defaultRetry: RetryConfig = {
  total: 3,
  backoffMs: 600,
  statusForcelist: [429, 500, 502, 503, 504],
};

/** 分支提交时间内存缓存上限（按 repo + commit.sha LRU 淘汰） */
const MAX_COMMIT_TIME_CACHE = 5000;
/** 单次后台排序最多发起的未缓存提交时间查询数（防止巨型老仓库触发 429 风暴） */
const DEFAULT_MAX_UNCACHED_COMMIT_LOOKUPS = 120;
/** 分支比较结果短期缓存 TTL 与上限（消除确认弹窗预检 → 执行合并的重复请求） */
const COMPARE_CACHE_TTL_MS = 15_000;
const MAX_COMPARE_CACHE = 200;
/** 提交时间缓存持久化防抖时间（毫秒） */
const COMMIT_CACHE_SAVE_DEBOUNCE_MS = 1500;
/** 大仓库采样排序时优先探测的核心/主干分支判断 */
const PRIORITY_BRANCH_NAMES = new Set([
  "main",
  "master",
  "dev",
  "develop",
  "test",
  "testing",
  "gray",
  "pre",
  "prod",
  "production",
  "uat",
  "sit",
  "staging",
]);

function isPriorityBranchName(name: string): boolean {
  const lower = (name || "").trim().toLowerCase();
  if (!lower) return false;
  if (PRIORITY_BRANCH_NAMES.has(lower)) return true;
  return (
    lower.startsWith("release/") ||
    lower.startsWith("rel/") ||
    lower.startsWith("hotfix/")
  );
}

/** 解析 Retry-After 响应头（支持秒数或 HTTP 日期），返回毫秒数并钳制在 200ms~15s */
function parseRetryAfterMs(axiosErr: AxiosError): number | null {
  const headers = axiosErr.response?.headers as Record<string, unknown> | undefined;
  if (!headers) return null;
  const raw =
    headers["retry-after"] ?? headers["Retry-After"];
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const seconds = Number(s);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(15_000, Math.max(200, Math.round(seconds * 1000)));
  }
  const dateMs = Date.parse(s);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) return Math.min(15_000, Math.max(200, diff));
  }
  return null;
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(baseUrl: string) {
  return (baseUrl || "").replace(/\/+$/, "");
}

/** 仓库路径 org/repo -> URL 路径（逐段编码，兼容多级组织 a/b/c） */
function encodeRepoPath(repo: string) {
  return String(repo || "")
    .split("/")
    .filter((s) => s.length > 0)
    .map((s) => encodeURIComponent(s))
    .join("/");
}

function isRetriableStatus(status: number | undefined, retry: RetryConfig) {
  return status != null && retry.statusForcelist.includes(status);
}

export function extractErrorMessage(err: unknown): CnbApiError {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status ?? 0;
    const data = err.response?.data;
    const message = (() => {
      const d = data as any;
      if (d && typeof d === "object") {
        const msg = d.errmsg ?? d.message;
        if (typeof msg === "string" && msg.trim()) return msg.trim();
        const e = d.error;
        if (typeof e === "string" && e.trim()) return e.trim();
      }
      if (typeof data === "string" && data.trim()) return data.trim().slice(0, 300);
      const text = (err.response?.statusText || "").trim();
      return text || `HTTP ${status || "Error"}`;
    })();
    return { status, message, data };
  }
  return { status: 0, message: String(err ?? "Unknown error") };
}

function isNoChangeError(message: string | undefined) {
  const s = (message || "").toLowerCase();
  const keys = [
    "no commits",
    "no changes",
    "nothing to merge",
    "nothing to commit",
    "already up to date",
    "already up-to-date",
    "无变更",
    "没有变更",
    "没有差异",
    "无需合并",
    "没有可合并",
    "无差异",
  ];
  return keys.some((k) => s.includes(k));
}

async function requestWithRetry<T>(
  fn: () => Promise<T>,
  retry: RetryConfig = defaultRetry
): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i <= retry.total; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      const axiosErr = e as AxiosError;
      const status = axios.isAxiosError(axiosErr)
        ? axiosErr.response?.status
        : undefined;
      const retriable = isRetriableStatus(status, retry);
      if (!retriable || i === retry.total) break;
      const retryAfter =
        status === 429 && axios.isAxiosError(axiosErr)
          ? parseRetryAfterMs(axiosErr)
          : null;
      const baseBackoff = retry.backoffMs * Math.max(1, i + 1);
      const jitter = 0.75 + Math.random() * 0.5;
      const backoff = retryAfter ?? Math.round(baseBackoff * jitter);
      await sleep(backoff);
    }
  }
  throw lastErr;
}

/**
 * CNB (cnb.cool) Open API 客户端
 * 文档：https://api.cnb.cool/
 *
 * 认证方式：Authorization: Bearer <访问令牌>
 * 仓库标识：完整仓库路径字符串（如 "org/repo"），而非数字 ID
 */
export class CnbClient {
  private baseUrl: string;
  private http: AxiosInstance;
  /** cnb.cool 网页会话 Cookie（可选，用于同步置顶到网页 dashboard） */
  private webCookie = "";

  /**
   * 登录过期回调：凭证失效确认后触发（由 electron/main.ts 转发渲染层，
   * 弹窗询问用户是否重新登录）。一次过期只触发一次，重新登录成功后重置。
   */
  onAuthExpired: ((info: { mode: "cookie" | "token"; message: string }) => void) | null =
    null;
  /** 已触发过一次过期通知（resetAuthExpiredFlag 重置），避免重复弹窗 */
  private authExpiredFired = false;
  /** 凭证复核进行中标志（防止并发复核） */
  private authCheckPending = false;
  /** 分支提交时间内存缓存：key = `${repo}\0${commitSha}` -> 毫秒时间戳（仅缓存有效时间 > 0） */
  private commitTimeCache = new Map<string, number>();
  /** 可选的提交时间缓存持久化文件路径 */
  private commitTimeCacheFile: string | null = null;
  private commitTimeCacheSaveTimer: ReturnType<typeof setTimeout> | null = null;
  /** 分支比较结果短期缓存：key = `${repo}\0${base}\0${head}` -> { ts, value } */
  private compareCache = new Map<
    string,
    { ts: number; value: { totalCommits: number } }
  >();

  constructor(baseUrl = "https://api.cnb.cool", token: string | null = null) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.http = axios.create({
      baseURL: this.baseUrl,
      timeout: 20_000,
      // 禁用环境代理（HTTP(S)_PROXY）：axios 经 HTTP 代理转发 HTTPS 请求时不走
      // CONNECT 隧道而是明文转发，会被网关拒绝（400 The plain HTTP request was
      // sent to HTTPS port）。本客户端面向固定国内 API（api.cnb.cool），直连即可。
      proxy: false,
    });
    // CNB 的 git/PR 相关接口对 Accept 头做精确校验（仅接受 application/json 或
    // application/vnd.cnb.api+json），axios 默认的 "application/json, text/plain, */*"
    // 会触发 406，这里显式覆盖。
    this.http.defaults.headers.common.Accept = "application/json";
    // 401 统一探测：任何业务请求返回 401 时延迟复核凭证，确认失效则触发
    // onAuthExpired（登录窗口期间的临时 401 由 main.ts 侧抑制推送）。
    // 带 _authVerify 标记的凭证校验请求本身不触发探测：手动连接输错令牌、
    // 启动静默重连失败属于正常业务错误，由对应表单/流程自行展示。
    this.http.interceptors.response.use(undefined, (error) => {
      try {
        const status = axios.isAxiosError(error)
          ? error.response?.status
          : undefined;
        const cfg = (error as AxiosError)?.config as any;
        if (status === 401 && !cfg?._authVerify) this.scheduleAuthExpiredCheck();
      } catch {
        /* ignore */
      }
      return Promise.reject(error);
    });
    if (token) this.setToken(token);
  }

  /** 重新登录成功后调用，重新武装登录过期检测（允许下一次过期再次通知） */
  resetAuthExpiredFlag() {
    this.authExpiredFired = false;
  }

  /** 当前是否配置了任一凭证（令牌或网页 Cookie） */
  private hasAnyCredential(): boolean {
    const common = this.httpDefaultsCommon();
    return Boolean(common.Authorization || common.Cookie);
  }

  /** 供后台服务判断当前客户端是否已有可用 CNB 凭证 */
  hasCredentials(): boolean {
    return this.hasAnyCredential();
  }

  /** 401 后延迟复核凭证（去抖 + 避免与登录窗口内的探测互相干扰） */
  private scheduleAuthExpiredCheck() {
    if (this.authExpiredFired || this.authCheckPending) return;
    if (!this.hasAnyCredential()) return;
    this.authCheckPending = true;
    setTimeout(() => {
      void this.confirmAuthExpired();
    }, 200);
  }

  /** 复核当前凭证是否真的失效（带 _authVerify 标记，避免拦截器递归探测） */
  private async confirmAuthExpired() {
    let invalid = true;
    try {
      await this.http.get("/user", { _authVerify: true, timeout: 10_000 } as any);
      invalid = false; // 会话仍有效（可能刚刚已重新登录）
    } catch {
      /* 凭证失效 */
    }
    this.authCheckPending = false;
    if (!invalid || this.authExpiredFired) return;
    this.authExpiredFired = true;
    this.fireAuthExpired();
  }

  private fireAuthExpired() {
    const mode = this.authMode;
    const message =
      mode === "cookie" ? "网页登录会话已过期" : "访问令牌已失效";
    try {
      this.onAuthExpired?.({ mode, message });
    } catch {
      /* 回调异常不影响主流程 */
    }
  }

  setBaseUrl(url: string) {
    this.baseUrl = normalizeBaseUrl(url);
    this.http.defaults.baseURL = this.baseUrl;
  }

  setToken(token: string) {
    const common = this.httpDefaultsCommon();
    common.Authorization = `Bearer ${token}`;
    // 令牌模式下清理网页 Cookie，避免两套凭证互相干扰
    delete common.Cookie;
    delete common["X-XSRF-TOKEN"];
    this.webCookie = "";
  }

  clearToken() {
    delete this.httpDefaultsCommon().Authorization;
  }

  /** 设置网页会话 Cookie（仅注入 Cookie 头，不影响令牌模式） */
  setWebCookie(cookie: string) {
    const clean = (cookie || "").trim();
    this.webCookie = clean;
    const common = this.httpDefaultsCommon();
    if (!clean) {
      delete common.Cookie;
      delete common["X-XSRF-TOKEN"];
      return;
    }
    common.Cookie = clean;
    const xsrf = clean.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/);
    if (xsrf) common["X-XSRF-TOKEN"] = decodeURIComponent(xsrf[1].trim());
    else delete common["X-XSRF-TOKEN"];
  }

  /**
   * 设置 cnb.cool 网页会话 Cookie（来自应用内网页登录）。
   * Cookie 模式下走 https://cnb.cool 的同源 API（与 api.cnb.cool 路由一致），
   * 无需访问令牌；同时自动携带 XSRF-TOKEN 供 POST/DELETE 的 CSRF 校验。
   */
  setCookieAuth(cookie: string) {
    this.setWebCookie(cookie);
    // Cookie 模式下清理令牌头，避免混淆
    delete this.httpDefaultsCommon().Authorization;
  }

  private httpDefaultsCommon(): Record<string, any> {
    const anyHttp = this.http as any;
    if (!anyHttp.defaults) anyHttp.defaults = {};
    if (!anyHttp.defaults.headers) anyHttp.defaults.headers = {};
    if (!anyHttp.defaults.headers.common) anyHttp.defaults.headers.common = {};
    return anyHttp.defaults.headers.common;
  }

  /** 当前认证模式：有网页会话 Cookie 即 cookie 模式，否则为访问令牌模式 */
  get authMode(): "cookie" | "token" {
    return this.webCookie ? "cookie" : "token";
  }

  /** 校验网页 Cookie 是否有效（GET https://cnb.cool/user） */
  async testWebCookie(
    cookie: string
  ): Promise<
    { ok: true; user: CnbUser } | { ok: false; error: CnbApiError }
  > {
    try {
      const res = await requestWithRetry(() =>
        this.http.get<CnbUser>("https://cnb.cool/user", {
          headers: { Cookie: cookie },
          _authVerify: true,
        } as any)
      );
      return { ok: true, user: res.data };
    } catch (e) {
      return { ok: false, error: extractErrorMessage(e) };
    }
  }

  /**
   * 置顶/取消置顶仓库（写回 CNB 网页 dashboard，实现双向同步）。
   * 需要已通过网页登录获得会话 Cookie（setCookieAuth）。
   */
  async setRepoPinned(
    repo: string,
    pinned: boolean
  ): Promise<{ ok: true } | { ok: false; error: CnbApiError }> {
    if (!this.webCookie) {
      return {
        ok: false,
        error: {
          status: 0,
          message: "尚未登录 CNB 网页账号，无法同步置顶（仅本地生效）",
        },
      };
    }
    const repoPath = encodeRepoPath(repo);
    const url = `https://cnb.cool/user/dashboard/pinned-stars/${repoPath}`;
    try {
      await requestWithRetry(() =>
        pinned
          ? this.http.post(url, null, {
              headers: { Origin: "https://cnb.cool", Referer: "https://cnb.cool/" },
            })
          : this.http.delete(url, {
              headers: { Origin: "https://cnb.cool", Referer: "https://cnb.cool/" },
            })
      );
      return { ok: true };
    } catch (e) {
      const err = extractErrorMessage(e);
      if (err.status === 401 || err.status === 403) {
        err.message = `网页登录已失效（HTTP ${err.status}），请重新登录：${err.message}`;
      }
      return { ok: false, error: err };
    }
  }

  /** 获取当前用户信息（用于验证令牌有效性），需 account-profile:r 权限 */
  async verifyToken(): Promise<
    { ok: true; user: CnbUser } | { ok: false; error: CnbApiError }
  > {
    try {
      // _authVerify：凭证校验请求自身的 401 不触发登录过期探测
      const res = await requestWithRetry(() =>
        this.http.get<CnbUser>("/user", { _authVerify: true } as any)
      );
      return { ok: true, user: res.data };
    } catch (e) {
      return { ok: false, error: extractErrorMessage(e) };
    }
  }

  /**
   * 获取当前用户拥有指定权限及以上的仓库列表（含个人与组织仓库）
   * 需 account-engage:r 权限。分页遍历全部页。
   */
  async getAllRepos(minRole = "Developer"): Promise<CnbRepo[]> {
    const repos: CnbRepo[] = [];
    let page = 1;
    const pageSize = 100;

    for (;;) {
      const params = {
        role: minRole,
        page,
        page_size: pageSize,
        order_by: "last_updated_at",
        desc: true,
      };
      try {
        const res = await requestWithRetry(() =>
          this.http.get<CnbRepo[]>("/user/repos", { params })
        );
        const data = res.data || [];
        if (!data.length) break;
        repos.push(...data);
        if (data.length < pageSize) break;
        page += 1;
        if (page > 100) break;
      } catch (e) {
        if (repos.length) break;
        throw e;
      }
    }

    const uniqueByPath = new Map<string, CnbRepo>();
    for (const r of repos) {
      const path = r?.path || String(r?.id || "");
      if (!path) continue;
      if (!uniqueByPath.has(path)) uniqueByPath.set(path, r);
    }
    return Array.from(uniqueByPath.values());
  }

  /** 分页获取仓库全部分支名列表 */
  async getBranches(repo: string): Promise<CnbBranch[]> {
    const branches: CnbBranch[] = [];
    let page = 1;
    const pageSize = 100;
    const repoPath = encodeRepoPath(repo);

    for (;;) {
      const params = { page, page_size: pageSize };
      try {
        const res = await requestWithRetry(() =>
          this.http.get<CnbBranch[]>(`/${repoPath}/-/git/branches`, { params })
        );
        const data = res.data || [];
        if (!data.length) break;
        branches.push(...data);
        if (data.length < pageSize) break;
        page += 1;
        if (page > 100) break;
      } catch (e) {
        if (branches.length) break;
        throw e;
      }
    }

    const uniqueByName = new Map<string, CnbBranch>();
    for (const b of branches) {
      const name = b?.name;
      if (!name) continue;
      if (!uniqueByName.has(name)) uniqueByName.set(name, b);
    }
    return Array.from(uniqueByName.values());
  }

  /**
   * 获取分支（快速路径）：仅拉取分支列表（服务器顺序），不做提交时间排序，
   * 保证选仓库后分支立即可选；401/404 做可达性诊断后抛出友好错误。
   *
   * 背景：CNB 对“未登录/无权限的私有仓库”统一返回 404（不泄露存在性），
   * 网页 Cookie 过期后分支请求会变成匿名请求 → 表现为 404 而非 401，
   * 仓库列表（启动时加载的缓存）却看起来正常，用户难以定位。
   * 诊断方式：用当前凭证再请求一次 GET /user —— 失败即凭证失效（提示重新登录）；
   * 成功则说明会话有效，是该仓库不可达（改名/移动/删除/权限回收）。
   *
   * 提交时间排序由 electron/main.ts 后台调用 getBranchesSortedByCommitTime
   * 计算并经 cnb:branches-sorted 事件推回渲染层平滑更新。
   */
  async getBranchesFriendly(repo: string): Promise<CnbBranch[]> {
    try {
      return await this.getBranches(repo);
    } catch (e) {
      const err = extractErrorMessage(e);
      if (err.status !== 401 && err.status !== 404) throw e;
      const check = await this.verifyToken();
      if (!check.ok) {
        // 权威诊断（/user 复核失败）：确认凭证失效，触发登录过期通知
        if (!this.authExpiredFired) {
          this.authExpiredFired = true;
          this.fireAuthExpired();
        }
        throw new Error(
          this.authMode === "cookie"
            ? "网页登录已过期，请点击「网页登录」重新登录"
            : "访问令牌已失效，请重新配置认证"
        );
      }
      if (err.status === 404) {
        throw new Error(
          "仓库不存在或无权限访问（可能已被改名/移动/删除），请刷新仓库列表后重试"
        );
      }
      // 401 但会话仍有效：权限语义，保留原始错误
      throw e;
    }
  }

  /** 从提交对象中提取提交时间（毫秒）；字段缺失或解析失败返回 0 */
  private parseCommitTime(payload: any): number {
    const raw =
      payload?.commit?.committer?.date || payload?.commit?.author?.date || "";
    const t = Date.parse(String(raw));
    return Number.isFinite(t) ? t : 0;
  }

  private getCachedCommitTime(repo: string, sha: string): number | undefined {
    if (!sha) return undefined;
    const key = `${repo}\0${sha}`;
    const cached = this.commitTimeCache.get(key);
    if (cached === undefined) return undefined;
    // 命中后移至末尾以维持 LRU 顺序
    this.commitTimeCache.delete(key);
    this.commitTimeCache.set(key, cached);
    return cached;
  }

  /** 绑定提交时间缓存持久化文件（加载历史缓存，后续写入防抖原子落盘） */
  attachCommitTimeCacheFile(filePath: string): void {
    const clean = String(filePath || "").trim();
    if (!clean) return;
    this.commitTimeCacheFile = clean;
    try {
      if (!fs.existsSync(clean)) return;
      const parsed = JSON.parse(fs.readFileSync(clean, "utf8")) as Record<
        string,
        unknown
      >;
      if (!parsed || typeof parsed !== "object") return;
      for (const [k, v] of Object.entries(parsed)) {
        const ts = Number(v);
        if (k.includes("\0") && Number.isFinite(ts) && ts > 0) {
          this.commitTimeCache.set(k, ts);
        }
      }
      // 超出上限按最旧条目裁剪
      while (this.commitTimeCache.size > MAX_COMMIT_TIME_CACHE) {
        const oldest = this.commitTimeCache.keys().next().value;
        if (oldest === undefined) break;
        this.commitTimeCache.delete(oldest);
      }
    } catch {
      /* 缓存文件损坏时静默忽略 */
    }
  }

  /** 立即冲刷待落盘的提交时间缓存（退出前可选调用） */
  flushCommitTimeCache(): void {
    if (this.commitTimeCacheSaveTimer) {
      clearTimeout(this.commitTimeCacheSaveTimer);
      this.commitTimeCacheSaveTimer = null;
    }
    if (!this.commitTimeCacheFile) return;
    try {
      const obj: Record<string, number> = {};
      for (const [k, v] of this.commitTimeCache.entries()) {
        obj[k] = v;
      }
      const dir = path.dirname(this.commitTimeCacheFile);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.commitTimeCacheFile}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(obj), "utf8");
      fs.renameSync(tmp, this.commitTimeCacheFile);
    } catch {
      /* 落盘失败不影响运行 */
    }
  }

  private scheduleSaveCommitTimeCache(): void {
    if (!this.commitTimeCacheFile || this.commitTimeCacheSaveTimer) return;
    this.commitTimeCacheSaveTimer = setTimeout(() => {
      this.commitTimeCacheSaveTimer = null;
      this.flushCommitTimeCache();
    }, COMMIT_CACHE_SAVE_DEBOUNCE_MS);
    if (typeof this.commitTimeCacheSaveTimer.unref === "function") {
      this.commitTimeCacheSaveTimer.unref();
    }
  }

  /** 清理分支比较短期缓存（不传 repo 时清空全部） */
  invalidateCompareCache(repo?: string): void {
    if (!repo) {
      this.compareCache.clear();
      return;
    }
    const prefix = `${repo}\0`;
    for (const key of Array.from(this.compareCache.keys())) {
      if (key.startsWith(prefix)) this.compareCache.delete(key);
    }
  }

  private setCachedCommitTime(repo: string, sha: string, ts: number): void {
    if (!sha || ts <= 0) return;
    const key = `${repo}\0${sha}`;
    if (this.commitTimeCache.has(key)) {
      this.commitTimeCache.delete(key);
    } else if (this.commitTimeCache.size >= MAX_COMMIT_TIME_CACHE) {
      const oldest = this.commitTimeCache.keys().next().value;
      if (oldest !== undefined) this.commitTimeCache.delete(oldest);
    }
    this.commitTimeCache.set(key, ts);
    this.scheduleSaveCommitTimeCache();
  }

  /**
   * 获取全部分支，并按最新提交时间倒序排序（最近提交的分支在前）。
   * - 支持传入快速路径已拉取的 `opts.branches`，避免重复分页请求 `/-/git/branches`；
   * - 按 `(repo, commit.sha)` 缓存有效提交时间，并对同批次相同 `commit.sha` 合并查询；
   * - 单次未缓存网络探测受 `opts.maxUncachedLookups`（默认 120）保护，避免巨型仓库触发限流；
   * - 单个分支的时间查询失败不阻塞整体且不写缓存，该分支按 0 时间排到末尾（组内保持原序）。
   */
  async getBranchesSortedByCommitTime(
    repo: string,
    opts?: {
      branches?: CnbBranch[];
      maxUncachedLookups?: number;
    }
  ): Promise<CnbBranch[]> {
    const branches = opts?.branches ?? (await this.getBranches(repo));
    if (branches.length <= 1) return branches;

    const repoPath = encodeRepoPath(repo);
    const times = new Map<string, number>();
    const uncached: CnbBranch[] = [];

    for (const b of branches) {
      const name = b.name!;
      const sha = String(b.commit?.sha || "").trim();
      const cached = this.getCachedCommitTime(repo, sha);
      if (cached !== undefined) {
        times.set(name, cached);
      } else {
        uncached.push(b);
      }
    }

    if (uncached.length > 0) {
      const CONCURRENCY = 6;
      const maxLookups =
        opts?.maxUncachedLookups ?? DEFAULT_MAX_UNCACHED_COMMIT_LOOKUPS;
      // 分支数超出单次探测上限时，优先探测主干/核心环境/release/hotfix 分支，其余保持原序
      if (uncached.length > maxLookups) {
        const prioritized: CnbBranch[] = [];
        const rest: CnbBranch[] = [];
        for (const b of uncached) {
          if (isPriorityBranchName(b.name || "")) prioritized.push(b);
          else rest.push(b);
        }
        uncached.length = 0;
        uncached.push(...prioritized, ...rest);
      }
      const inFlightBySha = new Map<string, Promise<number>>();
      let cursor = 0;
      let networkCount = 0;

      const worker = async () => {
        for (;;) {
          const index = cursor++;
          if (index >= uncached.length) return;
          const b = uncached[index];
          const name = b.name!;
          const sha = String(b.commit?.sha || "").trim();

          if (sha) {
            const cachedNow = this.getCachedCommitTime(repo, sha);
            if (cachedNow !== undefined) {
              times.set(name, cachedNow);
              continue;
            }
            const inflight = inFlightBySha.get(sha);
            if (inflight) {
              times.set(name, await inflight);
              continue;
            }
          }

          if (networkCount >= maxLookups) {
            times.set(name, 0);
            continue;
          }
          networkCount += 1;

          const fetchPromise = (async () => {
            try {
              const res = await requestWithRetry(() =>
                this.http.get<any[]>(`/${repoPath}/-/git/commits`, {
                  params: { sha: name, page: 1, page_size: 1 },
                })
              );
              const ts = this.parseCommitTime(res.data?.[0]);
              if (ts > 0 && sha) this.setCachedCommitTime(repo, sha, ts);
              return ts;
            } catch {
              return 0;
            }
          })();

          if (sha) inFlightBySha.set(sha, fetchPromise);
          times.set(name, await fetchPromise);
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, uncached.length) }, worker)
      );
    }

    // 稳定排序：时间相同的分支保持接口原序
    return [...branches].sort((a, b) => {
      const ta = times.get(a.name!) ?? 0;
      const tb = times.get(b.name!) ?? 0;
      return tb - ta;
    });
  }

  /**
   * 比较两个分支的差异，用于预检“无变更”（noop）。
   * 内置 15s 短期缓存，消除确认弹窗预检 → 执行合并的重复网络请求。
   * 返回 { totalCommits }；接口失败时返回 null（不阻塞主流程）。
   */
  async compareBranches(
    repo: string,
    base: string,
    head: string
  ): Promise<{ totalCommits: number } | null> {
    const cacheKey = `${repo}\0${base}\0${head}`;
    const now = Date.now();
    const cached = this.compareCache.get(cacheKey);
    if (cached) {
      if (now - cached.ts <= COMPARE_CACHE_TTL_MS) {
        return cached.value;
      }
      this.compareCache.delete(cacheKey);
    }

    const repoPath = encodeRepoPath(repo);
    const baseHead = `${encodeURIComponent(base)}...${encodeURIComponent(head)}`;
    try {
      const res = await requestWithRetry(() =>
        this.http.get<any>(`/${repoPath}/-/git/compare/${baseHead}`)
      );
      const data = res.data as any;
      const total = Number(data?.total_commits ?? data?.commits?.length ?? 0);
      const value = { totalCommits: Number.isFinite(total) ? total : 0 };
      if (this.compareCache.size >= MAX_COMPARE_CACHE) {
        const oldest = this.compareCache.keys().next().value;
        if (oldest !== undefined) this.compareCache.delete(oldest);
      }
      this.compareCache.set(cacheKey, { ts: now, value });
      return value;
    } catch {
      return null;
    }
  }

  /** 创建合并请求（PR）。需 repo-pr:rw 权限 */
  async createPull(
    repo: string,
    sourceBranch: string,
    targetBranch: string,
    title: string
  ): Promise<CreatePullResult> {
    const repoPath = encodeRepoPath(repo);
    const data = {
      head: sourceBranch,
      base: targetBranch,
      title,
    };
    try {
      const res = await requestWithRetry(() =>
        this.http.post<CnbPull>(`/${repoPath}/-/pulls`, data)
      );
      return res.data;
    } catch (e) {
      const apiErr = extractErrorMessage(e);
      if (isNoChangeError(apiErr.message))
        return { status: "noop", message: apiErr.message };
      return {
        status: "error",
        message: apiErr.message,
        ...(apiErr.status ? { code: apiErr.status } : {}),
      };
    }
  }

  /**
   * 查找源/目标分支相同的 open 状态 PR（用于复用已存在的 PR）
   * CNB 支持按 base_ref 过滤，源分支在客户端按 head.ref 过滤；最多翻 5 页防止超多 PR 漏查。
   */
  async findOpenPull(
    repo: string,
    sourceBranch: string,
    targetBranch: string
  ): Promise<CnbPull | null> {
    const repoPath = encodeRepoPath(repo);
    const pageSize = 100;
    const maxPages = 5;
    try {
      for (let page = 1; page <= maxPages; page++) {
        const params = {
          state: "open",
          base_ref: targetBranch,
          page,
          page_size: pageSize,
        };
        const res = await requestWithRetry(() =>
          this.http.get<CnbPull[]>(`/${repoPath}/-/pulls`, { params })
        );
        const list = res.data || [];
        const matched = list.find((p) => {
          const headRef = String(p?.head?.ref || "").replace(
            /^refs\/heads\//,
            ""
          );
          return headRef === sourceBranch;
        });
        if (matched) return matched;
        if (list.length < pageSize) break;
      }
      return null;
    } catch {
      return null;
    }
  }

  /** 获取 PR 详情（含 mergeable_state / state / blocked_on） */
  async getPull(repo: string, pullNumber: string | number): Promise<CnbPull> {
    const repoPath = encodeRepoPath(repo);
    const res = await requestWithRetry(() =>
      this.http.get<CnbPull>(`/${repoPath}/-/pulls/${encodeURIComponent(
        String(pullNumber)
      )}`)
    );
    return res.data;
  }

  /** 合并 PR。需 repo-pr:rw 权限。返回 { merged, message, sha } */
  async mergePull(
    repo: string,
    pullNumber: string | number,
    opts?: {
      mergeStyle?: "merge" | "squash" | "rebase";
      commitTitle?: string;
      commitMessage?: string;
    }
  ): Promise<{ merged: boolean; message: string; sha?: string }> {
    const repoPath = encodeRepoPath(repo);
    const data = {
      // CNB 要求 commit_title 必填，缺失会返回 400 "commit_title is required"
      commit_title: opts?.commitTitle || "Merge pull request",
      commit_message: opts?.commitMessage,
      // 合法值仅 merge / squash / rebase（不含 fast_forward）
      merge_style: opts?.mergeStyle ?? "merge",
    };
    const res = await requestWithRetry(() =>
      this.http.put<{ merged?: boolean; message?: string; sha?: string }>(
        `/${repoPath}/-/pulls/${encodeURIComponent(String(pullNumber))}/merge`,
        data,
        { timeout: 30_000 }
      )
    );
    const merged = Boolean(res.data?.merged);
    if (merged) this.invalidateCompareCache(repo);
    return {
      merged,
      message: res.data?.message || "",
      sha: res.data?.sha,
    };
  }

  /** 关闭（取消）PR：PATCH state=closed */
  async closePull(repo: string, pullNumber: string | number): Promise<boolean> {
    const repoPath = encodeRepoPath(repo);
    try {
      await requestWithRetry(() =>
        this.http.patch(
          `/${repoPath}/-/pulls/${encodeURIComponent(String(pullNumber))}`,
          { state: "closed" }
        )
      );
      return true;
    } catch {
      return false;
    }
  }
}
