import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  clearSavedAuth,
  loadSavedAuth,
  saveSavedAuth,
  type SafeStorageLike,
} from "../electron/authStorage";

const TMP_DIR = path.resolve(process.cwd(), "e2e/tmp-auth-storage");

function fakeSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) =>
      Buffer.from(`ENC:${Buffer.from(plain, "utf8").toString("base64")}`, "utf8"),
    decryptString: (buf) => {
      const s = buf.toString("utf8");
      if (!s.startsWith("ENC:")) throw new Error("invalid ciphertext");
      return Buffer.from(s.slice(4), "base64").toString("utf8");
    },
  };
}

afterAll(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

describe("electron/authStorage 凭证安全存储", () => {
  it("safeStorage 可用时以密文形式落盘且不泄露明文令牌", () => {
    const file = path.join(TMP_DIR, "enc.json");
    const ss = fakeSafeStorage(true);
    const saved = saveSavedAuth(
      file,
      {
        baseUrl: "https://api.cnb.cool",
        token: "secret-token-xyz",
        webCookie: "",
        mode: "token",
        rememberToken: true,
      },
      ss
    );
    expect(saved).toEqual({ ok: true, encrypted: true });

    const raw = fs.readFileSync(file, "utf8");
    expect(raw).not.toContain("secret-token-xyz");

    const loaded = loadSavedAuth(file, ss);
    expect(loaded).toEqual({
      baseUrl: "https://api.cnb.cool",
      token: "secret-token-xyz",
      webCookie: "",
      mode: "token",
      rememberToken: true,
    });

    clearSavedAuth(file);
    expect(loadSavedAuth(file, ss)).toBeNull();
  });

  it("safeStorage 不可用时降级保存并正常读取", () => {
    const file = path.join(TMP_DIR, "plain.json");
    const ss = fakeSafeStorage(false);
    const saved = saveSavedAuth(
      file,
      {
        baseUrl: "https://cnb.cool",
        token: "",
        webCookie: "sid=abc",
        mode: "cookie",
        rememberToken: false,
      },
      ss
    );
    expect(saved).toEqual({ ok: true, encrypted: false });
    expect(loadSavedAuth(file, ss)).toEqual({
      baseUrl: "https://cnb.cool",
      token: "",
      webCookie: "sid=abc",
      mode: "cookie",
      rememberToken: false,
    });
  });

  it("密文文件在钥匙串不可用时返回 null 而非抛错", () => {
    const file = path.join(TMP_DIR, "enc-unavail.json");
    saveSavedAuth(
      file,
      {
        baseUrl: "https://api.cnb.cool",
        token: "tk",
        webCookie: "",
        mode: "token",
        rememberToken: true,
      },
      fakeSafeStorage(true)
    );
    expect(loadSavedAuth(file, fakeSafeStorage(false))).toBeNull();
  });
});
