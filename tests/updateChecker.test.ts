import { describe, expect, it, vi } from "vitest";

import {
  RELEASES_PAGE_URL,
  fetchLatestRelease,
  isNewerVersion,
  isSafeExternalUrl,
  normalizeVersion,
  type FetchLike,
} from "../src/main/services/updateChecker";

/** 更新检查：版本号规范化、语义化比较、GitHub Release 拉取 */

describe("normalizeVersion", () => {
  it("去掉 v 前缀并拆为数字段", () => {
    expect(normalizeVersion("v1.2.3")).toEqual([1, 2, 3]);
    expect(normalizeVersion("1.2.3")).toEqual([1, 2, 3]);
    expect(normalizeVersion("V2.0.0")).toEqual([2, 0, 0]);
  });

  it("非法输入按 0 处理", () => {
    expect(normalizeVersion("")).toEqual([0]);
    expect(normalizeVersion("1.x.3")).toEqual([1, 0, 3]);
    expect(normalizeVersion("abc")).toEqual([0]);
  });
});

describe("isNewerVersion", () => {
  it("patch/minor/major 更高时返回 true", () => {
    expect(isNewerVersion("1.0.0", "1.0.1")).toBe(true);
    expect(isNewerVersion("1.0.0", "1.1.0")).toBe(true);
    expect(isNewerVersion("1.0.0", "2.0.0")).toBe(true);
  });

  it("相同或更低版本返回 false", () => {
    expect(isNewerVersion("1.0.0", "1.0.0")).toBe(false);
    expect(isNewerVersion("1.0.1", "1.0.0")).toBe(false);
    expect(isNewerVersion("2.0.0", "1.9.9")).toBe(false);
  });

  it("段数不足时补 0 比较", () => {
    expect(isNewerVersion("1.0", "1.0.1")).toBe(true);
    expect(isNewerVersion("1.0.0", "1.0")).toBe(false);
  });

  it("数字逐段比较（不是字符串比较）", () => {
    // 字符串比较会得出 1.10 < 1.9 的错误结论
    expect(isNewerVersion("1.9.0", "1.10.0")).toBe(true);
    expect(isNewerVersion("1.10.0", "1.9.0")).toBe(false);
  });

  it("latest 带 v 前缀也能正确比较", () => {
    expect(isNewerVersion("1.0.0", "v1.0.1")).toBe(true);
    expect(isNewerVersion("v1.0.1", "v1.0.1")).toBe(false);
  });
});

describe("fetchLatestRelease", () => {
  it("正常解析 tag_name/html_url 并透传 redirect 与 AbortSignal", async () => {
    const fetchMock = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: "v1.2.0",
        name: "v1.2.0",
        html_url: "https://github.com/ZiPengWei/batch-tools/releases/tag/v1.2.0",
        body: "release notes",
      }),
    });

    const rel = await fetchLatestRelease({ fetchImpl: fetchMock });
    expect(rel.tagName).toBe("v1.2.0");
    expect(rel.version).toBe("1.2.0");
    expect(rel.htmlUrl).toContain("/releases/tag/v1.2.0");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.redirect).toBe("follow");
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("HTTP 非 2xx 时抛出带状态码的错误", async () => {
    const fetchMock = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>().mockResolvedValueOnce({
      ok: false,
      status: 503,
      statusText: "Service Unavailable",
      json: async () => ({}),
    });
    await expect(fetchLatestRelease({ fetchImpl: fetchMock })).rejects.toThrow("HTTP 503");
  });

  it("网络异常时直接抛出错误", async () => {
    const fetchMock = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>().mockRejectedValueOnce(
      new Error("offline"),
    );
    await expect(fetchLatestRelease({ fetchImpl: fetchMock })).rejects.toThrow("offline");
  });

  it("响应缺少 tag_name 时抛出错误", async () => {
    const fetchMock = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    });
    await expect(fetchLatestRelease({ fetchImpl: fetchMock })).rejects.toThrow("tag_name");
  });

  it("超时触发 AbortSignal 并抛出超时错误", async () => {
    const fetchMock = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    await expect(fetchLatestRelease({ fetchImpl: fetchMock, timeoutMs: 25 })).rejects.toThrow("超时");
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it("Release 页地址指向 latest", () => {
    expect(RELEASES_PAGE_URL).toBe(
      "https://github.com/ZiPengWei/cnb-batch-tools/releases/latest"
    );
  });
});

describe("isSafeExternalUrl", () => {
  it("仅放行 http 与 https 协议，拦截危险或非法链接", () => {
    expect(isSafeExternalUrl("https://cnb.cool/org/repo")).toBe(true);
    expect(isSafeExternalUrl("http://localhost:8080/test")).toBe(true);
    expect(isSafeExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeExternalUrl(["javascript", "alert(1)"].join(":"))).toBe(false);
    expect(isSafeExternalUrl("cnb://open/x")).toBe(false);
    expect(isSafeExternalUrl("")).toBe(false);
    expect(isSafeExternalUrl("not-a-url")).toBe(false);
  });
});
