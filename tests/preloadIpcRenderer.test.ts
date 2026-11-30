import { describe, expect, it, vi } from "vitest";

let exposed: any = null;

const on = vi.fn();
const off = vi.fn();
const removeAllListeners = vi.fn();
const send = vi.fn();
const invoke = vi.fn();

vi.mock("electron", () => {
  return {
    ipcRenderer: { on, off, removeAllListeners, send, invoke },
    contextBridge: {
      exposeInMainWorld: (_key: string, api: any) => {
        (globalThis as any).ipcRenderer = api;
        exposed = api;
      },
    },
  };
});

describe("preload ipcRenderer wrapper", () => {
  it("off 会注销 on 注册的同一 listener", async () => {
    vi.resetModules();
    on.mockClear();
    off.mockClear();
    removeAllListeners.mockClear();
    exposed = null;

    await import("../electron/preload");

    const handler = vi.fn();
    exposed.on("cnb:test", handler);
    expect(on).toHaveBeenCalledTimes(1);
    const wrapped = on.mock.calls[0][1];

    exposed.off("cnb:test", handler);
    expect(off).toHaveBeenCalledTimes(1);
    expect(off.mock.calls[0][0]).toBe("cnb:test");
    expect(off.mock.calls[0][1]).toBe(wrapped);
  });

  it("重复 on 同一 listener 时，off 可逐次注销", async () => {
    vi.resetModules();
    on.mockClear();
    off.mockClear();
    removeAllListeners.mockClear();
    exposed = null;

    await import("../electron/preload");

    const handler = vi.fn();
    exposed.on("cnb:test", handler);
    exposed.on("cnb:test", handler);
    expect(on).toHaveBeenCalledTimes(2);
    const wrapped = on.mock.calls[0][1];
    expect(on.mock.calls[1][1]).toBe(wrapped);

    exposed.off("cnb:test", handler);
    exposed.off("cnb:test", handler);
    expect(off).toHaveBeenCalledTimes(2);
    expect(off.mock.calls[0][1]).toBe(wrapped);
    expect(off.mock.calls[1][1]).toBe(wrapped);
  });

  it("off 未找到映射时会按原始 listener 调用", async () => {
    vi.resetModules();
    on.mockClear();
    off.mockClear();
    removeAllListeners.mockClear();
    exposed = null;

    await import("../electron/preload");

    const handler = vi.fn();
    exposed.off("cnb:test-2", handler);
    expect(off).toHaveBeenCalledTimes(1);
    expect(off.mock.calls[0][0]).toBe("cnb:test-2");
    expect(off.mock.calls[0][1]).toBe(handler);
  });

  it("安全白名单拦截未知 IPC 通道，放行 cnb:*/app:*/shell:open-external", async () => {
    vi.resetModules();
    on.mockClear();
    send.mockClear();
    invoke.mockClear();
    exposed = null;

    await import("../electron/preload");

    expect(() => exposed.invoke("evil:exec")).toThrow("Blocked IPC channel");
    expect(() => exposed.send("internal:quit")).toThrow("Blocked IPC channel");
    expect(() => exposed.on("", vi.fn())).toThrow("Blocked IPC channel");
    expect(invoke).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(on).not.toHaveBeenCalled();

    exposed.invoke("app:notify", { title: "t", body: "b" });
    exposed.invoke("shell:open-external", "https://cnb.cool");
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});
