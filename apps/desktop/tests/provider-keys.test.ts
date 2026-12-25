// 真实加密往返、失败时拒绝保存，以及启动与首次使用的调用边界。
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROVIDER_KEY_NO_BACKEND_ERROR,
  deleteProviderKey,
  installLocalFileKeyBackend,
  installProviderKeyBackend,
  providerKeyStatus,
  putProviderKey,
  setProviderKeyBackend,
  type SafeStorageIo,
} from "../../../src/main/provider-keys";
import { ensureProviderKey, hasExternalProviderKey, injectStoredProviderKey } from "../../../src/main/provider-key-inject";

/** AES-256-GCM 模拟 safeStorage（与 core tests/provider-keys.test.ts 同式：加解密真实不可逆）。 */
function makeFakeSafeStorage(): SafeStorageIo {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(plain: string): Buffer {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      return Buffer.concat([iv, cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(payload: Buffer): string {
      const iv = payload.subarray(0, 12);
      const tag = payload.subarray(payload.length - 16);
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(payload.subarray(12, payload.length - 16)), decipher.final()]).toString("utf8");
    },
  };
}

// 演练假 key（非 sk- 形态，零扫描命中）；走 openai 家＝独立 env 名，避开 dev 壳里可能已设的 CAIRN_API_KEY。
const FAKE_KEY = "desktop-byok-probe-openai-0123456789";
const ENV_NAME = "OPENAI_API_KEY";

let dir: string;
let storePath: string;
let savedEnv: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "m4-desktop-provider-keys-"));
  storePath = join(dir, "provider-keys.json");
  savedEnv = process.env[ENV_NAME];
  delete process.env[ENV_NAME];
});
afterEach(async () => {
  setProviderKeyBackend(null); // 后端单例复位：不把 fake 后端漏给同 worker 的其他用例
  if (savedEnv === undefined) delete process.env[ENV_NAME];
  else process.env[ENV_NAME] = savedEnv;
  await rm(dir, { recursive: true, force: true });
});

describe("BYOK 按需注入（desktop 全链，headless fake safeStorage）", () => {
  it("存 key → 密文落盘 → injectStoredProviderKey → provider env 生效；落盘零明文", async () => {
    expect(installProviderKeyBackend(makeFakeSafeStorage(), storePath)).toBe(true);
    expect(await putProviderKey("openai", FAKE_KEY)).toEqual({ ok: true });
    const raw = await readFile(storePath, "utf8");
    expect(raw.includes(FAKE_KEY)).toBe(false); // 落盘只含密文 base64，明文零落盘
    expect(await injectStoredProviderKey()).toBe(true);
    expect(hasExternalProviderKey(ENV_NAME)).toBe(false);
    expect(process.env[ENV_NAME]).toBe(FAKE_KEY); // 进程内 env 生效：provider 层读得到
  });

  it("env 优先：该家 env 已在 ⇒ 注入零行为（不覆盖 env，返回 false）", async () => {
    installProviderKeyBackend(makeFakeSafeStorage(), storePath);
    await putProviderKey("openai", FAKE_KEY);
    process.env[ENV_NAME] = "env-path-key";
    expect(await injectStoredProviderKey()).toBe(false);
    expect(hasExternalProviderKey(ENV_NAME)).toBe(true);
    expect(process.env[ENV_NAME]).toBe("env-path-key"); // 用户自设 env 不被存储 key 覆盖
  });

  it("fail-closed：safeStorage 不可用 ⇒ 装配拒绝 + set 拒绝不落明文（目录零文件）；未装配后端同判", async () => {
    // safeStorage 不可用（部分 Linux/headless）：installProviderKeyBackend 返回 false，后端不注入
    expect(
      installProviderKeyBackend(
        { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" },
        storePath,
      ),
    ).toBe(false);
    expect(await putProviderKey("openai", FAKE_KEY)).toEqual({ ok: false, error: PROVIDER_KEY_NO_BACKEND_ERROR });
    expect(await injectStoredProviderKey()).toBe(false); // 无后端 = 无 key 可读 = 注入空转，不炸不落
    expect(await readdir(dir)).toEqual([]); // 拒存路径零落盘（不存在半成品明文）
    // headless 完全未装配（electron 壳之外）：同一 fail-closed 面
    setProviderKeyBackend(null);
    expect(await putProviderKey("openai", FAKE_KEY).then((r) => r.ok)).toBe(false);
    expect(process.env[ENV_NAME]).toBeUndefined();
  });
});

describe("BYOK 装配接线守卫（index.ts 源文——wired 覆盖守卫同手法）", () => {
  const indexTs = readFileSync(fileURLToPath(new URL("../src/main/index.ts", import.meta.url)), "utf8");

  it("ready 后只装 local-file 密钥后端，设置写入也不能切回钥匙串；首窗前不探测也不批量读凭据", () => {
    expect(indexTs).toMatch(/installLocalFileKeyBackend\(/);
    expect(indexTs).toMatch(/"provider-keys\.local\.json"/);
    expect(indexTs).not.toMatch(/installProviderKeyBackend\(/);
    expect(indexTs).not.toMatch(/"provider-keys\.json"/);
    expect(indexTs).not.toMatch(/keyStorageForLaunch\(/);
    expect(indexTs).not.toContain('setSettings({ keyStorage: "keychain" })');
    expect(indexTs).not.toMatch(/mode === "local-file"/);
    const ready = indexTs.indexOf("app.whenReady()");
    const install = indexTs.indexOf("installLocalFileKeyBackend(");
    expect(ready).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(ready);
    expect(indexTs.indexOf("createWindow();", ready)).toBeGreaterThan(install);
    // 插件密钥也走本机 0600 文件；启动不得装配 safeStorage，也不得探测 macOS 钥匙串。
    expect(indexTs).toMatch(/installLocalFilePluginSecretBackend\(/);
    expect(indexTs).toMatch(/"plugin-secrets\.local\.json"/);
    expect(indexTs).not.toMatch(/installSafeStorageBackend\(/);
    expect(indexTs).not.toMatch(/\bsafeStorage\b/);
    expect(indexTs).not.toMatch(/(?:injectStoredProviderKey|reinjectSavedProviderKey|getProviderKey|ensureProviderKey)\s*\(/);
    expect(indexTs).not.toMatch(/console\.\w+\([^\n]*(?:getProviderKey|decryptString|process\.env\.[A-Z_]*API_KEY)/);
  });

  it("重启读取状态不解密，首次使用只解密选中服务一次，拒绝访问也不输出密钥", async () => {
    const io = makeFakeSafeStorage();
    expect(installProviderKeyBackend(io, storePath)).toBe(true);
    expect(await putProviderKey("openai", FAKE_KEY)).toEqual({ ok: true });
    expect(await putProviderKey("gemini", "unrelated")).toEqual({ ok: true });
    const decrypt = vi.spyOn(io, "decryptString");
    expect(installProviderKeyBackend(io, storePath)).toBe(true);
    expect(await providerKeyStatus()).toEqual({ available: true, stored: ["gemini", "openai"] });
    await ensureProviderKey("demo");
    expect(decrypt).not.toHaveBeenCalled();
    decrypt.mockImplementationOnce(() => { throw new Error(FAKE_KEY); });
    await ensureProviderKey("openai");
    expect(process.env[ENV_NAME]).toBeUndefined();
    await ensureProviderKey("openai");
    await ensureProviderKey("openai");
    expect(decrypt).toHaveBeenCalledTimes(2);
    expect(process.env[ENV_NAME]).toBe(FAKE_KEY);
  });

  it("显式选择 local-file：以 0600 权限写入 provider-keys.local.json，全程不碰 safeStorage", async () => {
    const localPath = join(dir, "provider-keys.local.json");
    expect(installLocalFileKeyBackend(localPath)).toBe(true);
    expect(await putProviderKey("openai", FAKE_KEY)).toEqual({ ok: true });
    expect(await putProviderKey("openai", "   ")).toEqual({ ok: false, error: "key 为空（拒存）" });
    if (process.platform !== "win32") {
      expect((await stat(localPath)).mode & 0o777).toBe(0o600);
    }
    expect(JSON.parse(await readFile(localPath, "utf8")).keys.openai.key).toBe(FAKE_KEY);
    expect(await providerKeyStatus()).toEqual({ available: true, stored: ["openai"] });
    await ensureProviderKey("openai");
    expect(process.env[ENV_NAME]).toBe(FAKE_KEY);
    expect(await deleteProviderKey("openai")).toEqual({ ok: true });
    expect(await providerKeyStatus()).toEqual({ available: true, stored: [] });
  });
});
