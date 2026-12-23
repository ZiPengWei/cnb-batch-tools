import {
  app,
  dialog,
  Menu,
  nativeImage,
  Tray,
} from "electron";
import type { BrowserWindow } from "electron";
import fs from "node:fs";
import path from "node:path";

export type CloseAction = "ask" | "tray" | "exit";

let closeAction: CloseAction = "ask";
let tray: Tray | null = null;
/** 真正退出（托盘菜单/Cmd+Q/app.quit）时置 true，close 拦截据此放行 */
let isQuitting = false;

export function getCloseAction(): CloseAction {
  return closeAction;
}

export function getIsQuitting(): boolean {
  return isQuitting;
}

export function setIsQuitting(val: boolean): void {
  isQuitting = val;
}

function prefsFile() {
  return path.join(app.getPath("userData"), "preferences.json");
}

function readPrefs(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(prefsFile(), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function loadCloseAction(): CloseAction {
  const v = readPrefs().closeAction;
  closeAction = v === "tray" || v === "exit" || v === "ask" ? v : "ask";
  return closeAction;
}

export function saveCloseAction(action: CloseAction): CloseAction {
  if (action === "ask" || action === "tray" || action === "exit") {
    closeAction = action;
    try {
      const prefs = readPrefs();
      prefs.closeAction = action;
      fs.mkdirSync(path.dirname(prefsFile()), { recursive: true });
      fs.writeFileSync(prefsFile(), JSON.stringify(prefs, null, 2));
    } catch {
      /* 保存失败不阻塞关闭流程 */
    }
  }
  return closeAction;
}

/** Windows：创建系统托盘图标（首次最小化到托盘时才创建） */
export function ensureTray(showMainWindow: () => void) {
  if (tray || process.platform !== "win32") return;
  const publicDir = process.env.VITE_PUBLIC || "";
  const icon = nativeImage
    .createFromPath(path.join(publicDir, "icon.png"))
    .resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip("CNB 批量合并工具");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "打开主界面", click: () => showMainWindow() },
      { type: "separator" },
      {
        label: "退出",
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ])
  );
  tray.on("click", () => showMainWindow());
}

/**
 * Windows：窗口关闭请求处理（close 已被 preventDefault 拦截后进入这里）。
 * ask → 弹窗询问（可勾选记住选择）；tray → 隐藏到托盘；exit → 真正退出。
 */
export async function handleCloseRequest(opts: {
  win: BrowserWindow | null;
  isMergeBusy: () => boolean;
  showMainWindow: () => void;
  onForceQuit: () => void;
}) {
  const { win, isMergeBusy, showMainWindow, onForceQuit } = opts;
  // 合并进行中（含后台 Push 自动合并）：先提醒，避免误关中断批量合并
  if (isMergeBusy()) {
    if (!win || win.isDestroyed()) return;
    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      title: "批量合并进行中",
      message: "批量合并或后台自动合并正在进行，退出会中断未完成的合并。",
      detail: "可最小化到托盘等待完成；已开始的 PR 会保留。",
      buttons: ["最小化到托盘", "强制退出"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response !== 1) {
      ensureTray(showMainWindow);
      win.hide();
      return;
    }
    onForceQuit();
    isQuitting = true;
    app.quit();
    return;
  }
  let action = closeAction;
  if (action === "ask") {
    if (!win || win.isDestroyed()) return;
    const { response, checkboxChecked } = await dialog.showMessageBox(win, {
      type: "question",
      title: "关闭窗口",
      message: "要最小化到系统托盘，还是直接退出？",
      detail:
        "最小化到托盘后程序在后台运行，可从右下角托盘图标重新打开主界面。",
      buttons: ["最小化到托盘", "直接退出"],
      defaultId: 0,
      cancelId: 0,
      checkboxLabel: "记住我的选择，不再询问",
      noLink: true,
    });
    action = response === 1 ? "exit" : "tray";
    if (checkboxChecked) {
      saveCloseAction(action);
    }
  }
  if (action === "exit") {
    isQuitting = true;
    app.quit();
    return;
  }
  ensureTray(showMainWindow);
  if (win && !win.isDestroyed()) win.hide();
}
