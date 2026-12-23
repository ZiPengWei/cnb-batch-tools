import fs from "node:fs";
import path from "node:path";

export type SavedAuthPayload = {
  baseUrl: string;
  token: string;
  webCookie: string;
  mode: "token" | "cookie";
  rememberToken: boolean;
};

type StoredAuthEnvelope = {
  version: 1;
  encrypted: boolean;
  data: string;
};

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * 读取已保存的 CNB 认证凭证：
 * - 若密文标记 encrypted=true 且系统钥匙串可用，则通过 safeStorage 解密；
 * - 若 encrypted=false（无钥匙串环境降级），则直接读取 JSON 明文（权限 0o600）。
 */
export function loadSavedAuth(
  filePath: string,
  safeStorage?: SafeStorageLike | null
): SavedAuthPayload | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const env = JSON.parse(raw) as Partial<StoredAuthEnvelope>;
    if (!env || typeof env.data !== "string" || !env.data) return null;

    let jsonText = "";
    if (env.encrypted) {
      if (!safeStorage?.isEncryptionAvailable()) return null;
      jsonText = safeStorage.decryptString(Buffer.from(env.data, "base64"));
    } else {
      jsonText = env.data;
    }

    const parsed = JSON.parse(jsonText) as Partial<SavedAuthPayload>;
    if (!parsed || typeof parsed !== "object") return null;
    const mode = parsed.mode === "cookie" ? "cookie" : "token";
    return {
      baseUrl:
        typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()
          ? parsed.baseUrl.trim()
          : mode === "cookie"
            ? "https://cnb.cool"
            : "https://api.cnb.cool",
      token: typeof parsed.token === "string" ? parsed.token : "",
      webCookie: typeof parsed.webCookie === "string" ? parsed.webCookie : "",
      mode,
      rememberToken: Boolean(parsed.rememberToken),
    };
  } catch {
    return null;
  }
}

/**
 * 加密保存 CNB 认证凭证（优先使用 Electron safeStorage，不可用时 0o600 原子写入）。
 */
export function saveSavedAuth(
  filePath: string,
  payload: SavedAuthPayload,
  safeStorage?: SafeStorageLike | null
): { ok: boolean; encrypted: boolean } {
  try {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const jsonText = JSON.stringify({
      baseUrl: payload.baseUrl,
      token: payload.mode === "cookie" ? "" : payload.token,
      webCookie: payload.webCookie,
      mode: payload.mode,
      rememberToken: payload.rememberToken,
    } satisfies SavedAuthPayload);

    const canEncrypt = Boolean(safeStorage?.isEncryptionAvailable());
    const envelope: StoredAuthEnvelope = canEncrypt
      ? {
          version: 1,
          encrypted: true,
          data: safeStorage!.encryptString(jsonText).toString("base64"),
        }
      : {
          version: 1,
          encrypted: false,
          data: jsonText,
        };

    const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(envelope), {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmpFile, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      /* Windows 等不支持 POSIX 权限位的平台忽略 */
    }
    return { ok: true, encrypted: canEncrypt };
  } catch {
    return { ok: false, encrypted: false };
  }
}

/** 删除本地保存的认证凭证文件 */
export function clearSavedAuth(filePath: string): void {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    /* ignore */
  }
}
