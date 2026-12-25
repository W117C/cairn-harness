// 保存后只激活本次提交的服务商，失败时保持密文保护。
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROVIDER_KEY_NO_BACKEND_ERROR,
  installLocalFileKeyBackend,
  installProviderKeyBackend,
  putProviderKey,
  setProviderKeyBackend,
  type SafeStorageIo,
} from "../../../src/main/provider-keys";
import { handleProviderKeySet } from "../../../src/main/settings-handlers";
import { envKeyOf } from "../../../src/providers/env-keys";

/** AES-256-GCM 模拟 safeStorage（与 T1 两面同式：加解密真实不可逆）。 */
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

// 演练假 key（非 sk- 形态，零扫描命中）；走 gemini 家＝第三家独立 env 名——core T1 用 glm/anthropic、
// 桌面 T1 用 openai，三面各占一家，同 worker 内互不踩（也避开 dev 壳可能已设的 CAIRN_API_KEY）。
const PROVIDER = "gemini";
const FAKE_KEY = "desktop-byok-e2e-gemini-0123456789";
const envName = envKeyOf(PROVIDER);
if (envName === null) throw new Error("gemini 未登记 env 名映射（env-keys.ts 唯一事实源被改坏）");
const ENV_NAME: string = envName;

let dir: string;
let storePath: string;
let savedEnv: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "m4-byok-e2e-")); // fake userData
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

describe("BYOK fail-closed 全链路（handleProviderKeySet 层，headless fake safeStorage）", () => {
  it("fail-closed：safeStorage 不可用装配拒绝 ⇒ handler set 拒绝显式错误；fake userData 全目录递归 grep 零明文", async () => {
    // 预置无关文件（electron userData 恒有 Preferences 之类杂物）：让「全目录 grep」非空转——
    // 哪怕 fail-closed 失守、半成品明文写进目录任何角落，都逃不过这条扫描。
    await writeFile(join(dir, "Preferences"), JSON.stringify({ benign: true }));
    // safeStorage 不可用（部分 Linux/headless）：装配返回 false，后端不注入——electron 壳 ready 回调里的形态
    expect(
      installProviderKeyBackend(
        { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" },
        storePath,
      ),
    ).toBe(false);
    // IPC 通道 agent:provider-key-set 绑定的真函数：拒存 + 显式错误，不抛、不静默退回明文
    expect(await handleProviderKeySet(PROVIDER, FAKE_KEY)).toEqual({ ok: false, error: PROVIDER_KEY_NO_BACKEND_ERROR });
    // headless 完全未装配（electron 壳之外）：同一 fail-closed 面
    setProviderKeyBackend(null);
    expect(await handleProviderKeySet(PROVIDER, FAKE_KEY)).toEqual({ ok: false, error: PROVIDER_KEY_NO_BACKEND_ERROR });
    // 全目录递归 grep：fake userData 里任何文件（含预置杂物）都不得出现 key 串；密文 store 也不该存在
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    expect(entries.filter((e) => e.isFile()).length).toBeGreaterThanOrEqual(1); // grep 面非空（预置文件在场）
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      expect((await readFile(join(ent.parentPath, ent.name), "utf8")).includes(FAKE_KEY)).toBe(false);
      expect(ent.name).not.toBe("provider-keys.json");
    }
    expect(process.env[ENV_NAME]).toBeUndefined(); // 拒存路径零注入
  });

  it("存入即注入（handler 层链）：set 成功 → 密文落盘零明文 → injectStoredProviderKey → 对应 provider env 在场", async () => {
    const io = makeFakeSafeStorage();
    const decrypt = vi.spyOn(io, "decryptString");
    expect(installProviderKeyBackend(io, storePath)).toBe(true);
    expect(await putProviderKey("openai", "unrelated")).toEqual({ ok: true });
    // renderer 设置页 / 首启向导走的同一入口（wired providerKeySet → handleProviderKeySet）
    expect(await handleProviderKeySet(PROVIDER, FAKE_KEY)).toEqual({ ok: true });
    // 落盘只含密文 base64：明文零落盘（handler 层全链的第一段纪律）
    expect((await readFile(storePath, "utf8")).includes(FAKE_KEY)).toBe(false);
    expect(decrypt).toHaveBeenCalledTimes(1);
    expect(process.env[ENV_NAME]).toBe(FAKE_KEY); // provider 层读得到
  });

  it("用户显式选择 local-file (0600) 模式：handleProviderKeySet 不依赖 safeStorage 即可保存并注入", async () => {
    const localPath = join(dir, "provider-keys.local.json");
    expect(installLocalFileKeyBackend(localPath)).toBe(true);
    expect(await handleProviderKeySet(PROVIDER, FAKE_KEY)).toEqual({ ok: true });
    if (process.platform !== "win32") {
      expect((await stat(localPath)).mode & 0o777).toBe(0o600);
    }
    expect(JSON.parse(await readFile(localPath, "utf8")).keys[PROVIDER].key).toBe(FAKE_KEY);
    expect(process.env[ENV_NAME]).toBe(FAKE_KEY);
  });
});

describe("BYOK 保存后重注接线守卫（index.ts 源文——T1 装配守卫同手法）", () => {
  const indexTs = readFileSync(fileURLToPath(new URL("../src/main/index.ts", import.meta.url)), "utf8");

  it("IPC 直接等待保存和激活，避免额外的异步全量重注", () => {
    expect(indexTs).toContain("providerKeySet: (provider, key) => handleProviderKeySet(provider as string, key as string)");
    expect(indexTs).not.toContain("reinjectSavedProviderKey");
  });

  it("激活异常返回可见错误且不回显密钥", async () => {
    setProviderKeyBackend({
      name: "offline", isAvailable: () => true, set: async () => {},
      get: async () => { throw new Error(FAKE_KEY); },
      delete: async () => false, storedProviders: async () => [],
    });
    expect(await handleProviderKeySet(PROVIDER, FAKE_KEY)).toEqual({ ok: false, error: "密钥已保存，激活失败，请检查系统安全存储" });
    expect(process.env[ENV_NAME]).toBeUndefined();
  });
});
