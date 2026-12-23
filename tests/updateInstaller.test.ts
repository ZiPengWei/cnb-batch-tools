/**
 * 应用内更新安装器测试：
 * 覆盖资产匹配、digest 解析、Windows 脚本生成、挂载点解析、下载（含 sha256 校验）、
 * Windows/macOS 安装流程（mock 子进程与平台标识）。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import path from "path";

const spawnMock = vi.fn(() => ({ unref: vi.fn() }));
const execFileSyncMock = vi.fn(() => "");

vi.mock("child_process", () => {
  const fns = {
    spawn: (...args: unknown[]) => spawnMock(...(args as [string, string[], any])),
    execFileSync: (...args: unknown[]) =>
      execFileSyncMock(...(args as [string, string[], any])),
  };
  return { ...fns, default: fns };
});

import type { FetchLike } from "../src/main/services/updateChecker";
import {
  buildWinInstallScript,
  cleanupMacOldBundle,
  downloadAsset,
  fetchLatestAsset,
  findAppInVolume,
  installUpdate,
  MAC_APP_NAME,
  MAC_ASSET_NAME,
  MAC_OLD_NAME,
  parseAssetDigest,
  parseMountPoint,
  pickAssetForPlatform,
  replaceMacApp,
  resolveMacInstallDir,
  sha256File,
  WIN_ASSET_NAME,
} from "../src/main/services/updateInstaller";

const originalPlatform = process.platform;
const originalExecPath = process.execPath;

function setPlatform(p: string) {
  Object.defineProperty(process, "platform", { value: p });
}
function setExecPath(p: string) {
  Object.defineProperty(process, "execPath", { value: p });
}

function tmpDir(): string {
  const base = path.join(process.cwd(), "e2e", "tmp-installer");
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, "u-"));
}

const ASSETS = [
  {
    name: WIN_ASSET_NAME,
    browser_download_url: `https://github.com/x/${WIN_ASSET_NAME}`,
    size: 10,
    digest: "sha256:" + "a".repeat(64),
  },
  {
    name: MAC_ASSET_NAME,
    browser_download_url: `https://github.com/x/${MAC_ASSET_NAME}`,
    size: 20,
    digest: "sha256:" + "b".repeat(64),
  },
];

describe("parseAssetDigest", () => {
  it("解析合法 sha256 digest", () => {
    expect(parseAssetDigest("sha256:" + "ab".repeat(32))).toBe("ab".repeat(32));
  });
  it("非法/缺失 digest 返回空串", () => {
    expect(parseAssetDigest("md5:abc")).toBe("");
    expect(parseAssetDigest("sha256:xyz")).toBe("");
    expect(parseAssetDigest(undefined)).toBe("");
  });
});

describe("pickAssetForPlatform", () => {
  it("macOS 匹配 dmg", () => {
    const a = pickAssetForPlatform(ASSETS, "darwin");
    expect(a.name).toBe(MAC_ASSET_NAME);
    expect(a.sha256).toBe("b".repeat(64));
  });
  it("Windows 匹配 exe", () => {
    const a = pickAssetForPlatform(ASSETS, "win32");
    expect(a.name).toBe(WIN_ASSET_NAME);
    expect(a.sha256).toBe("a".repeat(64));
  });
  it("缺少对应资产时抛错", () => {
    expect(() => pickAssetForPlatform([], "win32")).toThrow(WIN_ASSET_NAME);
  });
});

describe("buildWinInstallScript", () => {
  it("纯 ASCII、含 %~dp0 引用、重试循环与 move/start/del", () => {
    const s = buildWinInstallScript();
    expect([...s].every((c) => c.charCodeAt(0) < 128)).toBe(true);
    expect(s).toContain("%~dp0CNB-Tools-update.exe");
    expect(s).toContain('%~dp0"'.slice(0, 0) + "move /y \"%~dp0CNB-Tools-update.exe\" \"%~dp0CNB-Tools.exe\"");
    expect(s).toContain(":WAIT_LOOP");
    expect(s).toContain(":LAUNCH");
    expect(s).toContain('start "" "%~dp0CNB-Tools.exe"');
    expect(s).toContain('del "%~f0"');
    expect(s).toContain("\r\n");
  });
});

describe("parseMountPoint", () => {
  it("解析标准 hdiutil 输出", () => {
    const out = "/dev/disk4s1\tApple_HFS\t/Volumes/CNB-Tools\n/dev/disk4\tApple_HFS\t/Volumes/CNB-Tools\n";
    expect(parseMountPoint(out)).toBe("/Volumes/CNB-Tools");
  });
  it("挂载点含空格且带 (read-only) 后缀", () => {
    const out = "/dev/disk4s1\tApple_HFS\t/Volumes/My Tools 1 (Apple_HFS: read-only)\n";
    expect(parseMountPoint(out)).toBe("/Volumes/My Tools 1");
  });
  it("无挂载点返回空串", () => {
    expect(parseMountPoint("no volumes here")).toBe("");
  });
});

describe("findAppInVolume", () => {
  it("卷根直接命中", () => {
    const vol = tmpDir();
    fs.mkdirSync(path.join(vol, MAC_APP_NAME));
    expect(findAppInVolume(vol)).toBe(path.join(vol, MAC_APP_NAME));
  });
  it("一级子目录内命中", () => {
    const vol = tmpDir();
    fs.mkdirSync(path.join(vol, "nested", MAC_APP_NAME), { recursive: true });
    expect(findAppInVolume(vol)).toBe(path.join(vol, "nested", MAC_APP_NAME));
  });
  it("卷内无应用返回空串", () => {
    const vol = tmpDir();
    expect(findAppInVolume(vol)).toBe("");
  });
});

describe("sha256File", () => {
  it("已知内容 hash", () => {
    const f = path.join(tmpDir(), "f.txt");
    fs.writeFileSync(f, "hello");
    expect(sha256File(f)).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
  });
});

function makeByteStream(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

function makeHeaders(map: Record<string, string>) {
  const lower = Object.fromEntries(
    Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    get: (name: string) => lower[name.toLowerCase()] ?? null,
  };
}

describe("fetchLatestAsset", () => {
  it("按平台匹配 Release 资产", async () => {
    const fetchMock = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ assets: ASSETS }),
    });
    const asset = await fetchLatestAsset({ fetchImpl: fetchMock });
    expect(asset.name).toBe(process.platform === "darwin" ? MAC_ASSET_NAME : WIN_ASSET_NAME);
  });

  it("HTTP 非 2xx 时抛错", async () => {
    const fetchMock = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>().mockResolvedValueOnce({
      ok: false,
      status: 502,
      statusText: "Bad Gateway",
      json: async () => ({}),
    });
    await expect(fetchLatestAsset({ fetchImpl: fetchMock })).rejects.toThrow("HTTP 502");
  });
});

describe("downloadAsset", () => {
  it("流式写入 + 进度回调到 100% + sha256 一致通过", async () => {
    const dir = tmpDir();
    const target = path.join(dir, "pkg.bin");
    const fetchMock = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: makeHeaders({ "content-length": "2" }),
      body: makeByteStream(["a", "b"]),
      json: async () => ({}),
    });
    // sha256("ab")
    const sha256 = "fb8e20fc2e4c3f248c60c39bd652f3c1347298bb977b8b4d5903b85055620603";
    const asset = { name: "x", downloadUrl: "http://x/1", size: 2, sha256 };
    const seen: number[] = [];
    const r = await downloadAsset(asset, target, (p) => seen.push(p.percent), {
      fetchImpl: fetchMock,
    });
    expect(fs.readFileSync(target, "utf8")).toBe("ab");
    expect(r.size).toBe(2);
    expect(seen[seen.length - 1]).toBe(100);
  });
  it("sha256 不匹配时抛错并删除文件", async () => {
    const dir = tmpDir();
    const target = path.join(dir, "pkg.bin");
    const fetchMock = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: makeHeaders({ "content-length": "1" }),
      body: makeByteStream(["z"]),
      json: async () => ({}),
    });
    const asset = { name: "x", downloadUrl: "http://x/1", size: 1, sha256: "0".repeat(64) };
    await expect(
      downloadAsset(asset, target, undefined, { fetchImpl: fetchMock }),
    ).rejects.toThrow("sha256");
    expect(fs.existsSync(target)).toBe(false);
  });
  it("HTTP 非 2xx 时抛错并清理残缺文件", async () => {
    const dir = tmpDir();
    const target = path.join(dir, "pkg.bin");
    const fetchMock = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>().mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: "Not Found",
      headers: makeHeaders({}),
      body: null,
      json: async () => ({}),
    });
    const asset = { name: "x", downloadUrl: "http://x/1", size: 1, sha256: "" };
    await expect(
      downloadAsset(asset, target, undefined, { fetchImpl: fetchMock }),
    ).rejects.toThrow("HTTP 404");
    expect(fs.existsSync(target)).toBe(false);
  });
  it("流读取报错时清理残缺文件并抛错", async () => {
    const dir = tmpDir();
    const target = path.join(dir, "pkg.bin");
    const failingStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("part"));
        controller.error(new Error("stream broke"));
      },
    });
    const fetchMock = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: makeHeaders({ "content-length": "10" }),
      body: failingStream,
      json: async () => ({}),
    });
    const asset = { name: "x", downloadUrl: "http://x/1", size: 10, sha256: "" };
    await expect(
      downloadAsset(asset, target, undefined, { fetchImpl: fetchMock }),
    ).rejects.toThrow("stream broke");
    expect(fs.existsSync(target)).toBe(false);
  });
  it("空闲超时时中断读取、清理残缺文件并抛错", async () => {
    const dir = tmpDir();
    const target = path.join(dir, "pkg.bin");
    const stalledStream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => {
          /* 模拟长连接卡死无数据 */
        });
      },
    });
    const fetchMock = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: makeHeaders({ "content-length": "10" }),
      body: stalledStream,
      json: async () => ({}),
    });
    const asset = { name: "x", downloadUrl: "http://x/1", size: 10, sha256: "" };
    await expect(
      downloadAsset(asset, target, undefined, { fetchImpl: fetchMock, idleTimeoutMs: 30 }),
    ).rejects.toThrow("超时");
    expect(fs.existsSync(target)).toBe(false);
  });
});

describe("installUpdate Windows", () => {
  beforeEach(() => {
    spawnMock.mockClear();
    setPlatform("win32");
    setExecPath(path.join("C:", "fake", "CNB-Tools.exe"));
    process.env.PORTABLE_EXECUTABLE_DIR = "";
  });
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
    Object.defineProperty(process, "execPath", { value: originalExecPath });
  });

  it("新 exe 复制到 exe 同目录，写脚本并 detached 启动 cmd", () => {
    const exeDir = tmpDir();
    process.env.PORTABLE_EXECUTABLE_DIR = exeDir;
    const downloaded = path.join(tmpDir(), "elsewhere.exe");
    fs.writeFileSync(downloaded, "new-exe");

    const r = installUpdate(downloaded);
    expect(r.ok).toBe(true);
    // 新 exe 已复制到位
    expect(fs.readFileSync(path.join(exeDir, "CNB-Tools-update.exe"), "utf8")).toBe("new-exe");
    // 启动脚本内容正确
    const bat = path.join(exeDir, "CNB-Tools-update.bat");
    expect(fs.readFileSync(bat, "utf8")).toContain("move /y");
    // detached 启动 cmd.exe /c <script>
    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [cmd, args, opts] = spawnMock.mock.calls[0] as [string, string[], any];
    expect(cmd).toBe("cmd.exe");
    expect(args[0]).toBe("/c");
    expect(args[1]).toBe(bat);
    expect(opts.detached).toBe(true);
  });

  it("exe 目录不可写时抛错", () => {
    process.env.PORTABLE_EXECUTABLE_DIR = path.join(tmpDir(), "not-exists-dir");
    expect(() => installUpdate("whatever")).toThrow("不可写");
  });
});

describe("replaceMacApp（macOS 替换流程，纯 fs）", () => {
  let bundleDir: string;
  let volume: string;
  let dmgPath: string;

  beforeEach(() => {
    spawnMock.mockClear();
    bundleDir = tmpDir();
    volume = tmpDir();
    dmgPath = path.join(tmpDir(), "pkg.dmg");
    fs.writeFileSync(dmgPath, "dmg-bytes");
    // 旧版应用内容
    fs.mkdirSync(path.join(bundleDir, MAC_APP_NAME, "Contents"), { recursive: true });
    fs.writeFileSync(path.join(bundleDir, MAC_APP_NAME, "Contents", "old.txt"), "old");
    // dmg 卷内新版应用内容
    fs.mkdirSync(path.join(volume, MAC_APP_NAME, "Contents"), { recursive: true });
    fs.writeFileSync(path.join(volume, MAC_APP_NAME, "Contents", "new.txt"), "new");
  });

  it("双 rename 替换：新版就位、旧版保留 .old、dmg 清理、延迟 open", () => {
    replaceMacApp(volume, bundleDir, dmgPath);
    // 新版应用内容已就位
    expect(
      fs.readFileSync(path.join(bundleDir, MAC_APP_NAME, "Contents", "new.txt"), "utf8"),
    ).toBe("new");
    expect(fs.existsSync(path.join(bundleDir, MAC_APP_NAME, "Contents", "old.txt"))).toBe(false);
    // 旧版保留为 .old
    expect(
      fs.readFileSync(path.join(bundleDir, ".CNB-Tools.app.old", "Contents", "old.txt"), "utf8"),
    ).toBe("old");
    // dmg 已删除
    expect(fs.existsSync(dmgPath)).toBe(false);
    // 无临时副本残留
    expect(fs.readdirSync(bundleDir).filter((n) => n.startsWith(".CNB-Tools.app.tmp-"))).toEqual([]);
    // 延迟启动新版本
    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [cmd, args] = spawnMock.mock.calls[0] as [string, string[]];
    expect(cmd).toBe("/bin/sh");
    expect(args).toEqual([
      "-c",
      'sleep 1; /usr/bin/open "$1"',
      "_",
      path.join(bundleDir, MAC_APP_NAME),
    ]);
  });

  it("卷内未找到应用时抛错，旧版不受影响", () => {
    const emptyVolume = tmpDir();
    expect(() => replaceMacApp(emptyVolume, bundleDir, dmgPath)).toThrow("未找到应用");
    expect(
      fs.readFileSync(path.join(bundleDir, MAC_APP_NAME, "Contents", "old.txt"), "utf8"),
    ).toBe("old");
    expect(fs.existsSync(dmgPath)).toBe(true);
    expect(fs.readdirSync(bundleDir).filter((n) => n.startsWith(".CNB-Tools.app.tmp-"))).toEqual([]);
  });
});

describe("installUpdate macOS 集成（attach 输出经 parseMountPoint）", () => {
  let bundleDir: string;
  let volume: string;
  let dmgPath: string;

  beforeEach(() => {
    spawnMock.mockClear();
    execFileSyncMock.mockClear();
    setPlatform("darwin");
    bundleDir = tmpDir();
    volume = tmpDir();
    dmgPath = path.join(tmpDir(), "pkg.dmg");
    fs.writeFileSync(dmgPath, "dmg-bytes");
    setExecPath(path.join(bundleDir, MAC_APP_NAME, "Contents", "MacOS", "CNB-Tools"));
    fs.mkdirSync(path.join(bundleDir, MAC_APP_NAME, "Contents"), { recursive: true });
    fs.writeFileSync(path.join(bundleDir, MAC_APP_NAME, "Contents", "old.txt"), "old");
    fs.mkdirSync(path.join(volume, MAC_APP_NAME, "Contents"), { recursive: true });
    fs.writeFileSync(path.join(volume, MAC_APP_NAME, "Contents", "new.txt"), "new");
    // attach 输出真实 volume（tmpDir 路径不带 /Volumes/ 前缀，
    // 但 hdiutil 实际输出里挂载点必然是 /Volumes/... —— parseMountPoint 按行匹配，
    // 这里用真实 volume 路径直接作为挂载点行传入即可被解析到）
    execFileSyncMock.mockImplementation((cmd: string, args?: string[]) => {
      if (cmd === "hdiutil" && args?.[0] === "attach") {
        return `/dev/disk4s1\tApple_HFS\t${volume}\n`;
      }
      return "";
    });
  });
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
    Object.defineProperty(process, "execPath", { value: originalExecPath });
  });

  it("parseMountPoint 匹配不到 /Volumes/ 时抛错且不对解析卷 detach", () => {
    expect(() => installUpdate(dmgPath)).toThrow("挂载点");
    expect(fs.existsSync(dmgPath)).toBe(true);
    const calls = execFileSyncMock.mock.calls.map(
      (c) => `${c[0]}:${(c[1] as string[])?.[0]}:${(c[1] as string[])?.[1] || ""}`,
    );
    // attach 被调用；预清理 detach 目标是固定同名卷，不是（不存在的）解析卷
    expect(calls.some((c) => c.startsWith("hdiutil:attach"))).toBe(true);
    expect(calls.filter((c) => c.startsWith("hdiutil:detach")).every((c) => c.includes("/Volumes/CNB-Tools"))).toBe(true);
  });
});

describe("cleanupMacOldBundle", () => {
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
    Object.defineProperty(process, "execPath", { value: originalExecPath });
  });

  it("macOS 下删除上次替换保留的 .old 备份", () => {
    const bundleDir = tmpDir();
    setPlatform("darwin");
    setExecPath(path.join(bundleDir, MAC_APP_NAME, "Contents", "MacOS", "CNB-Tools"));
    fs.mkdirSync(path.join(bundleDir, ".CNB-Tools.app.old"), { recursive: true });
    cleanupMacOldBundle();
    expect(fs.existsSync(path.join(bundleDir, ".CNB-Tools.app.old"))).toBe(false);
  });

  it("非 macOS 平台直接跳过", () => {
    setPlatform("win32");
    setExecPath(path.join("C:", "fake", "CNB-Tools.exe"));
    // 不抛错即可
    expect(() => cleanupMacOldBundle()).not.toThrow();
  });
});

describe("安装加固（错误上下文与回滚）", () => {
  it("cpSync 失败时错误包含源与目标路径", () => {
    // bundleDir 被一个文件占用 → 复制目标 tmpPath 必然 ENOTDIR 失败，
    // 验证错误信息带完整源/目标路径上下文
    const base = path.join(process.cwd(), "e2e", "tmp-installer");
    fs.mkdirSync(base, { recursive: true });
    const root = fs.mkdtempSync(path.join(base, "hard-"));
    const volume = path.join(root, "volume");
    fs.mkdirSync(volume);
    // 卷内正常结构的新版应用
    const appSrc = path.join(volume, MAC_APP_NAME);
    fs.mkdirSync(path.join(appSrc, "Contents"), { recursive: true });
    fs.writeFileSync(path.join(appSrc, "Contents", "new.txt"), "new");
    // bundleDir 是文件 → cpSync 目标不可创建
    const bundleDir = path.join(root, "occupied");
    fs.writeFileSync(bundleDir, "occupied");
    const dmgPath = path.join(root, "x.dmg");
    fs.writeFileSync(dmgPath, "dmg");

    expect(() => replaceMacApp(volume, bundleDir, dmgPath)).toThrow(
      /复制安装文件失败（源：.*；目标：.*）/,
    );
    // 旧版概念不适用（目标即坏路径），dmg 未被消费
    expect(fs.existsSync(dmgPath)).toBe(true);
  });

  it("第二次 rename 失败时回滚旧版原位（应用不消失）", () => {
    // 注：本用例的回滚逻辑另由 e2e/tmp-real-verify.cjs 在真实环境验证；
    // 这里固定路径 + 预清理，规避沙盒 broker 对 mkdtempSync 的双重执行竞态
    const root = path.join(process.cwd(), "e2e", "tmp-installer", "roll-fixed");
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    const volume = root;
    const bundleDir = path.join(root, "Applications");
    fs.mkdirSync(volume, { recursive: true });
    fs.mkdirSync(bundleDir, { recursive: true });
    // 卷内新版
    const newApp = path.join(volume, MAC_APP_NAME);
    fs.mkdirSync(path.join(newApp, "Contents"), { recursive: true });
    fs.writeFileSync(path.join(newApp, "Contents", "new.txt"), "new");
    // 当前旧版
    const oldApp = path.join(bundleDir, MAC_APP_NAME);
    fs.mkdirSync(path.join(oldApp, "Contents"), { recursive: true });
    fs.writeFileSync(path.join(oldApp, "Contents", "old.txt"), "old");

    // renameImpl 注入：第二次调用（tmp 换入正式名）抛错
    const renameOrig = fs.renameSync.bind(fs);
    let calls = 0;
    const failingRename = (from: string, to: string) => {
      calls += 1;
      if (calls === 2) throw new Error("simulated failure");
      return renameOrig(from, to);
    };
    expect(() =>
      replaceMacApp(volume, bundleDir, path.join(root, "dmg.bin"), failingRename),
    ).toThrow(/simulated failure/);
    // 回滚后：正式名恢复为旧版内容，.old 不存在
    expect(fs.readFileSync(path.join(oldApp, "Contents", "old.txt"), "utf8")).toBe("old");
    expect(fs.existsSync(path.join(bundleDir, MAC_OLD_NAME))).toBe(false);
    expect(fs.readdirSync(bundleDir).filter((n) => n.startsWith(".CNB-Tools.app.tmp-"))).toEqual([]);
  });

  it("回滚也失败时错误信息提示 .old 备份位置", () => {
    const root = path.join(process.cwd(), "e2e", "tmp-installer", "roll2-fixed");
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    const volume = root;
    const bundleDir = path.join(root, "Applications");
    fs.mkdirSync(volume, { recursive: true });
    fs.mkdirSync(bundleDir, { recursive: true });
    const newApp = path.join(volume, MAC_APP_NAME);
    fs.mkdirSync(path.join(newApp, "Contents"), { recursive: true });
    const oldApp = path.join(bundleDir, MAC_APP_NAME);
    fs.mkdirSync(path.join(oldApp, "Contents"), { recursive: true });
    fs.writeFileSync(path.join(oldApp, "Contents", "old.txt"), "old");

    // renameImpl 注入：第 2 次及之后（换入失败 + 回滚失败）都抛错
    const renameOrig = fs.renameSync.bind(fs);
    let calls = 0;
    const failingRename = (from: string, to: string) => {
      calls += 1;
      if (calls >= 2) throw new Error("simulated failure-2");
      return renameOrig(from, to);
    };
    expect(() =>
      replaceMacApp(volume, bundleDir, path.join(root, "dmg.bin"), failingRename),
    ).toThrow(/原应用已备份在/);
    // .old 保留（手动恢复路径存在）
    expect(fs.readFileSync(path.join(bundleDir, MAC_OLD_NAME, "Contents", "old.txt"), "utf8")).toBe("old");
  });
});

describe("resolveMacInstallDir（静默搬家决策）", () => {
  afterEach(() => {
    Object.defineProperty(process, "execPath", { value: originalExecPath });
  });

  function fixedRoot(name: string): string {
    const root = path.join(process.cwd(), "e2e", "tmp-installer", name);
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    return root;
  }

  it("bundle 可写且正常路径 → 原地替换", () => {
    const root = fixedRoot("rd-inplace");
    const bundleDir = path.join(root, "Applications");
    fs.mkdirSync(path.join(bundleDir, MAC_APP_NAME, "Contents", "MacOS"), { recursive: true });
    setExecPath(path.join(bundleDir, MAC_APP_NAME, "Contents", "MacOS", "CNB-Tools"));

    const r = resolveMacInstallDir({ appsDir: path.join(root, "Apps1"), homeAppsDir: path.join(root, "Apps2") });
    expect(r.migrated).toBe(false);
    expect(r.dir).toBe(bundleDir);
  });

  it("execPath 在挂载镜像内（/Volumes/）→ 搬家到 appsDir", () => {
    const root = fixedRoot("rd-volumes");
    const appsDir = path.join(root, "Applications");
    // 造一个路径含 /Volumes/ 的假 bundle 位置（目录本身可写，但检测到镜像路径强制搬家）
    const fakeBundleRoot = path.join(root, "Volumes", "CNB-Tools 1");
    fs.mkdirSync(path.join(fakeBundleRoot, MAC_APP_NAME, "Contents", "MacOS"), { recursive: true });
    setExecPath(path.join(fakeBundleRoot, MAC_APP_NAME, "Contents", "MacOS", "CNB-Tools"));

    const r = resolveMacInstallDir({ appsDir, homeAppsDir: path.join(root, "HomeApps") });
    expect(r.migrated).toBe(true);
    expect(r.dir).toBe(appsDir);
    expect(fs.existsSync(appsDir)).toBe(true);
  });

  it("AppTranslocation 路径 → 搬家", () => {
    const root = fixedRoot("rd-translocation");
    const appsDir = path.join(root, "Applications");
    const fake = path.join(root, "AppTranslocation", "d", "CNB-Tools.app", "Contents", "MacOS");
    fs.mkdirSync(fake, { recursive: true });
    setExecPath(path.join(fake, "CNB-Tools"));

    const r = resolveMacInstallDir({ appsDir, homeAppsDir: path.join(root, "HomeApps") });
    expect(r.migrated).toBe(true);
    expect(r.dir).toBe(appsDir);
  });

  it("bundle 位置不可写（被文件占用）→ 搬家", () => {
    const root = fixedRoot("rd-unwritable");
    const appsDir = path.join(root, "Applications");
    // blocker 是文件 → 以它为父目录写探针必然 ENOTDIR → 判定不可写
    fs.writeFileSync(path.join(root, "blocker"), "occupied");
    setExecPath(path.join(root, "blocker", MAC_APP_NAME, "Contents", "MacOS", "CNB-Tools"));

    const r = resolveMacInstallDir({ appsDir, homeAppsDir: path.join(root, "HomeApps") });
    expect(r.migrated).toBe(true);
    expect(r.dir).toBe(appsDir);
  });

  it("appsDir 不可用时退 homeAppsDir", () => {
    const root = fixedRoot("rd-fallback");
    // appsDir 被一个文件占用 → ensureDirWritable 失败 → 降级 homeAppsDir
    const appsDir = path.join(root, "AppsDeny");
    const homeAppsDir = path.join(root, "HomeApps");
    fs.writeFileSync(appsDir, "occupied");
    fs.mkdirSync(homeAppsDir, { recursive: true });

    const r = resolveMacInstallDir({
      appsDir,
      homeAppsDir,
      execPath: path.join(root, "Volumes", "x", MAC_APP_NAME, "Contents", "MacOS", "CNB-Tools"),
    });
    expect(r.migrated).toBe(true);
    expect(r.dir).toBe(homeAppsDir);
  });

  it("全部候选不可用时抛错并带指引", () => {
    const root = fixedRoot("rd-all-deny");
    const appsDir = path.join(root, "AppsDeny");
    const homeAppsDir = path.join(root, "HomeDeny");
    // 两个候选都被文件占用 → mkdirSync EEXIST → 全部失败
    fs.writeFileSync(appsDir, "occupied");
    fs.writeFileSync(homeAppsDir, "occupied");

    expect(() =>
      resolveMacInstallDir({
        appsDir,
        homeAppsDir,
        execPath: path.join(root, "Volumes", "x", MAC_APP_NAME, "Contents", "MacOS", "CNB-Tools"),
      }),
    ).toThrow(/拖入「应用程序」/);
  });
});

// 注：installMac 的搬家安装全链路（真实 hdiutil 挂载 + 从 /Volumes/ 卷内运行 →
// 搬装到标准位置）由 e2e/tmp-silent-migrate.cjs Node 直跑脚本覆盖——
// 单测环境无法模拟 /Volumes/ 真实挂载点（parseMountPoint 硬性要求该前缀）。

afterAll(() => {
  try {
    fs.rmSync(path.join(process.cwd(), "e2e", "tmp-installer"), {
      recursive: true,
      force: true,
    });
  } catch {
    /* 清理失败忽略 */
  }
});
