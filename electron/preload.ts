import { ipcRenderer, contextBridge } from "electron";

// --------- Expose some API to the Renderer process ---------
type AnyListener = (...args: any[]) => any;
type ListenerEntry = { wrapped: AnyListener; count: number };

const listenerMap = new Map<string, Map<AnyListener, ListenerEntry>>();

/** IPC 通道白名单：仅放行本应用定义的前缀与外部链接通道 */
export function isAllowedIpcChannel(channel: string): boolean {
  return (
    channel === "shell:open-external" ||
    channel.startsWith("cnb:") ||
    channel.startsWith("app:")
  );
}

function assertAllowedChannel(channel: unknown): string {
  const ch = String(channel || "");
  if (!isAllowedIpcChannel(ch)) {
    throw new Error(`Blocked IPC channel: ${ch}`);
  }
  return ch;
}

function getChannelMap(channel: string) {
  let m = listenerMap.get(channel);
  if (!m) {
    m = new Map();
    listenerMap.set(channel, m);
  }
  return m;
}

contextBridge.exposeInMainWorld("ipcRenderer", {
  // 只读平台标识（win32/darwin/...），供渲染层按平台显示设置项
  platform: process.platform,
  on(...args: Parameters<typeof ipcRenderer.on>) {
    const [channel, listener] = args;
    const ch = assertAllowedChannel(channel);
    const map = getChannelMap(ch);
    const origin = listener as any as AnyListener;
    const existing = map.get(origin);
    if (existing) {
      existing.count += 1;
      return ipcRenderer.on(ch, existing.wrapped as any);
    }
    const wrapped: AnyListener = (event: any, ...rest: any[]) =>
      origin(event, ...rest);
    map.set(origin, { wrapped, count: 1 });
    return ipcRenderer.on(ch, wrapped as any);
  },
  off(...args: Parameters<typeof ipcRenderer.off>) {
    const [channel, listener] = args as any;
    const ch = assertAllowedChannel(channel);
    if (!listener) return ipcRenderer.off(ch, listener as any);
    const map = getChannelMap(ch);
    const entry = map.get(listener as AnyListener);
    if (entry) {
      const res = ipcRenderer.off(ch, entry.wrapped as any);
      entry.count -= 1;
      if (entry.count <= 0) map.delete(listener as AnyListener);
      if (map.size === 0) listenerMap.delete(ch);
      return res;
    }
    return ipcRenderer.off(ch, listener as any);
  },
  removeAllListeners(channel: string) {
    const ch = assertAllowedChannel(channel);
    listenerMap.delete(ch);
    return (ipcRenderer as any).removeAllListeners?.(ch);
  },
  send(...args: Parameters<typeof ipcRenderer.send>) {
    const [channel, ...omit] = args;
    const ch = assertAllowedChannel(channel);
    return ipcRenderer.send(ch, ...omit);
  },
  invoke(...args: Parameters<typeof ipcRenderer.invoke>) {
    const [channel, ...omit] = args;
    const ch = assertAllowedChannel(channel);
    return ipcRenderer.invoke(ch, ...omit);
  },

  // You can expose other APTs you need here.
  // ...
});
