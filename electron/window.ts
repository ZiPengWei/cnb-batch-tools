import {
  app,
  BrowserWindow,
  nativeTheme,
  screen,
  session,
  shell,
} from "electron";
import type { WebContents } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { CnbClient } from "../src/main/services/cnbClient";
import { isSafeExternalUrl } from "../src/main/services/updateChecker";

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function computeInitialWindowBounds() {
  const display = screen.getPrimaryDisplay();
  const wa = display.workAreaSize;
  const waW = Math.max(0, Number(wa.width || 0));
  const waH = Math.max(0, Number(wa.height || 0));

  const phi = 1.618;
  const hardMaxW = Math.round(1000 * phi);

  const baseMinW = 980;
  const baseMinH = 640;
  const minWidth = Math.min(baseMinW, waW || baseMinW);
  const minHeight = Math.min(baseMinH, waH || baseMinH);

  const maxWidth = Math.max(minWidth, waW || minWidth);
  const maxHeight = Math.max(minHeight, waH || minHeight);

  let width = Math.min(Math.round(maxWidth * 0.92), hardMaxW);
  let height = Math.round(width / phi);

  const capH = Math.round(maxHeight * 0.92);
  if (height > capH) {
    height = capH;
    width = Math.round(height * phi);
  }

  width = clamp(width, minWidth, maxWidth);
  height = clamp(height, minHeight, maxHeight);

  return { width, height, minWidth, minHeight };
}

/**
 * 受控页面缩放：
 * - 禁用触控板捏合缩放（setVisualZoomLevelLimits）防止误触
 * - 支持 ⌘/Ctrl + +/- 在 85%~135% 间阶梯调节、⌘/Ctrl + 0 一键重置回 100%
 * - Ctrl+滚轮缩放同样钳制在 85%~135% 安全区间内
 */
function pinZoomLevel(wc: WebContents) {
  wc.setVisualZoomLevelLimits(1, 1).catch(() => {
    /* 旧版本 API 可能不存在，忽略 */
  });
  wc.on("zoom-changed", () => {
    wc.setZoomFactor(clamp(wc.getZoomFactor(), 0.85, 1.35));
  });
  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || !(input.control || input.meta) || input.alt) {
      return;
    }
    if (input.key === "0") {
      event.preventDefault();
      wc.setZoomFactor(1);
    } else if (input.key === "=" || input.key === "+") {
      event.preventDefault();
      const next = Math.round((wc.getZoomFactor() + 0.1) * 100) / 100;
      wc.setZoomFactor(clamp(next, 0.85, 1.35));
    } else if (input.key === "-") {
      event.preventDefault();
      const next = Math.round((wc.getZoomFactor() - 0.1) * 100) / 100;
      wc.setZoomFactor(clamp(next, 0.85, 1.35));
    }
  });
}

interface SavedBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function windowBoundsFile() {
  return path.join(app.getPath("userData"), "window-bounds.json");
}

function loadSavedBounds(): SavedBounds | null {
  try {
    const data = JSON.parse(
      fs.readFileSync(windowBoundsFile(), "utf8")
    ) as Partial<SavedBounds>;
    if (
      !Number.isFinite(data.x) ||
      !Number.isFinite(data.y) ||
      !Number.isFinite(data.width) ||
      !Number.isFinite(data.height) ||
      (data.width as number) < 400 ||
      (data.height as number) < 300
    ) {
      return null;
    }
    return {
      x: Math.round(data.x as number),
      y: Math.round(data.y as number),
      width: Math.round(data.width as number),
      height: Math.round(data.height as number),
    };
  } catch {
    return null;
  }
}

export function saveWindowBounds(win: BrowserWindow | null) {
  try {
    if (!win || win.isDestroyed() || win.isMinimized()) return;
    // getNormalBounds 取非最大化/非全屏时的尺寸，最大化时恢复的是还原后的尺寸
    const b = win.getNormalBounds();
    fs.mkdirSync(path.dirname(windowBoundsFile()), { recursive: true });
    fs.writeFileSync(windowBoundsFile(), JSON.stringify(b));
  } catch {
    /* 保存失败不影响关闭流程 */
  }
}

/** 恢复的位置是否至少部分落在某个显示器的可视区域内（防止拔掉外接屏后窗口跑丢） */
function boundsVisibleOnScreen(b: SavedBounds): boolean {
  return screen.getAllDisplays().some((d) => {
    const wa = d.workArea;
    const mx = 80;
    const my = 40;
    return (
      b.x + b.width > wa.x + mx &&
      b.x < wa.x + wa.width - mx &&
      b.y + b.height > wa.y + my &&
      b.y < wa.y + wa.height - my
    );
  });
}

function restoreWindowBounds(initial: {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
}): SavedBounds | null {
  const saved = loadSavedBounds();
  if (!saved) return null;
  if (!boundsVisibleOnScreen(saved)) return null;
  if (saved.width < initial.minWidth || saved.height < initial.minHeight)
    return null;
  return saved;
}

export function syncWindowBackground(win: BrowserWindow | null) {
  if (!win || win.isDestroyed()) return;
  win.setBackgroundColor(
    nativeTheme.shouldUseDarkColors ? "#0C0E12" : "#F4F6F9"
  );
}

/** 校验导航目标是否属于本应用自身（本地 file: 或 Vite 开发服务源） */
function isAllowedAppUrl(targetUrl: string, devServerUrl?: string): boolean {
  if (targetUrl.startsWith("file://")) return true;
  if (devServerUrl) {
    try {
      return new URL(targetUrl).origin === new URL(devServerUrl).origin;
    } catch {
      return false;
    }
  }
  return false;
}

/** 校验登录窗口允许跳转的域名（CNB 主站与微信扫码登录域名） */
function isAllowedLoginHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === "cnb.cool" ||
    h.endsWith(".cnb.cool") ||
    h.endsWith(".weixin.qq.com") ||
    h === "weixin.qq.com" ||
    h.endsWith(".qq.com") ||
    h === "qq.com"
  );
}

export function createMainWindow(opts: {
  preloadPath: string;
  devServerUrl?: string;
  rendererDist: string;
  publicDir: string;
  onCloseRequest: (e: Electron.Event, win: BrowserWindow) => void;
  onClosed: () => void;
  onDidFinishLoad: (win: BrowserWindow) => void;
}): BrowserWindow {
  const initial = computeInitialWindowBounds();
  const restored = restoreWindowBounds(initial);

  const win = new BrowserWindow({
    icon: path.join(opts.publicDir, "icon.png"),
    width: restored ? restored.width : initial.width,
    height: restored ? restored.height : initial.height,
    ...(restored ? { x: restored.x, y: restored.y } : {}),
    minWidth: initial.minWidth,
    minHeight: initial.minHeight,
    // 先隐藏窗口，页面首次渲染完成后再显示，避免启动白屏
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0C0E12" : "#F4F6F9",
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 16, y: 15 },
        }
      : {}),
    webPreferences: {
      preload: opts.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once("ready-to-show", () => {
    win.show();
  });
  setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) win.show();
  }, 3000);

  if (!restored) {
    win.center();
  }

  // 安全边界：禁止主窗口弹出不受控新窗口，合法外部链接交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (isAllowedAppUrl(url, opts.devServerUrl)) return;
    event.preventDefault();
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });

  win.on("close", (e) => {
    opts.onCloseRequest(e, win);
  });
  win.on("closed", () => {
    opts.onClosed();
  });

  pinZoomLevel(win.webContents);

  win.webContents.on("did-finish-load", () => {
    opts.onDidFinishLoad(win);
  });

  if (opts.devServerUrl) {
    void win.loadURL(opts.devServerUrl);
  } else {
    void win.loadFile(path.join(opts.rendererDist, "index.html"));
  }

  return win;
}

let loginWin: BrowserWindow | null = null;

export function isLoginWindowOpen(): boolean {
  return Boolean(loginWin && !loginWin.isDestroyed());
}

/**
 * 打开内嵌网页登录窗口：用户在窗口内正常登录 CNB（密码/扫码/passkey），
 * 登录成功后自动抓取会话 Cookie 返回给渲染层持久化。
 */
export async function openWebLoginWindow(
  cnb: CnbClient,
  payload?: { forceFresh?: boolean }
): Promise<any> {
  if (loginWin && !loginWin.isDestroyed()) {
    loginWin.focus();
    return { ok: false, error: "登录窗口已打开，请完成登录" };
  }
  const ses = session.fromPartition("persist:cnb-web-login");
  if (payload?.forceFresh) {
    try {
      await ses.clearStorageData({
        storages: [
          "cookies",
          "localstorage",
          "indexdb",
          "serviceworkers",
          "cachestorage",
        ],
      });
    } catch {
      /* ignore */
    }
  }
  return await new Promise<any>((resolve) => {
    let settled = false;
    const win = new BrowserWindow({
      width: 1024,
      height: 760,
      title: "登录 CNB",
      autoHideMenuBar: true,
      show: false,
      backgroundColor: "#ffffff",
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.once("ready-to-show", () => win.show());
    setTimeout(() => {
      if (!win.isDestroyed() && !win.isVisible()) win.show();
    }, 5000);
    loginWin = win;

    // 拦截不受控弹窗：允许的登录域名在当前窗内加载，其余拒绝
    win.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const u = new URL(url);
        if (
          (u.protocol === "https:" || u.protocol === "http:") &&
          isAllowedLoginHost(u.hostname)
        ) {
          void win.loadURL(url);
        }
      } catch {
        /* ignore invalid url */
      }
      return { action: "deny" };
    });

    const settle = (result: any) => {
      if (settled) return;
      settled = true;
      resolve(result);
      try {
        win.close();
      } catch {
        /* ignore */
      }
    };

    const checkLogin = async () => {
      try {
        const cookies = await ses.cookies.get({ domain: "cnb.cool" });
        const cookieStr = cookies
          .map((c) => `${c.name}=${c.value}`)
          .join("; ");
        if (!cookieStr) return;
        const test = await cnb.testWebCookie(cookieStr);
        if (test.ok) {
          settle({ ok: true, cookie: cookieStr, user: test.user });
        }
      } catch {
        /* ignore, 等下一次导航再检查 */
      }
    };

    win.webContents.on("did-navigate", () => void checkLogin());
    win.webContents.on("did-navigate-in-page", () => void checkLogin());
    win.on("closed", () => {
      loginWin = null;
      if (!settled) settle({ ok: false, error: "登录窗口已关闭" });
    });

    const autoOpenWechatLogin = async () => {
      for (let i = 0; i < 20; i++) {
        try {
          if (win.isDestroyed()) return;
          const clicked = await win.webContents.executeJavaScript(
            `(() => {
              const keys = ['微信登录', '微信登陆', 'wechat login'];
              const els = Array.from(document.querySelectorAll('a, button, [role="button"]'));
              const btn = els.find((el) => {
                const t = (el.textContent || '').trim().toLowerCase();
                if (!t || t.length > 30) return false;
                return keys.some((k) => t === k || t.includes(k));
              });
              if (btn) { btn.click(); return true; }
              return false;
            })()`,
            true
          );
          if (clicked) return;
        } catch {
          /* ignore, 等待下一轮 */
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    };
    win.webContents.on("did-finish-load", () => {
      const url = win.webContents.getURL();
      try {
        const u = new URL(url);
        if (
          u.hostname === "cnb.cool" &&
          (u.pathname === "/" || u.pathname === "")
        ) {
          void autoOpenWechatLogin();
        }
      } catch {
        /* ignore */
      }
    });

    void win.loadURL("https://cnb.cool/?lang=zh-CN");
  });
}
