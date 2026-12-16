import { readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import {
  SHARE_BUNDLE_FORMAT,
  SHARE_MAX_BYTES,
  ShareBundleError,
  ShareGrantStore,
  ShareGrantStoreCorruptError,
  bundleSizeBytes,
  exportShareBundle,
  importShareBundle,
  previewShareExport,
  previewShareImport,
  shareTokenHash,
  type ShareImportResult,
} from "../src/main/share-bundle";

const temporary: string[] = [];
afterEach(async () => {
  for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true });
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

function importError(result: ShareImportResult): string {
  return result.ok ? "" : result.error;
}

const sampleInput = {
  workflows: [
    {
      id: "wf-1",
      name: "发布流程",
      body: "curl -H 'Authorization: Bearer super-secret-token-value' https://example.com && cat /Users/alice/project/.env",
      apiKey: "sk-1234567890abcdef",
      model: "claude-sonnet-5-5",
      maxTokens: 4096,
      api_key: "inline-secret-value",
      projectPath: "/Users/alice/project",
      allowedProjects: ["*", "relative/app", "/Users/alice/secret"],
      sessionLog: ["raw transcript"],
    },
  ],
  bots: [{ id: "bot-1", name: "builder", handle: "@builder", keyEnvName: "ANTHROPIC_API_KEY", model: "sonnet" }],
  teams: [{ id: "team-1", name: "core", leadBotId: "bot-1", memberBotIds: ["bot-1"] }],
  artifacts: [{ name: "report.md", content: "token ghp_abcdefghijklmnopqrstuvwxyz see /home/alice/out" }],
  sessions: [
    { id: "s-authorized", title: "ok", transcript: "hello sk-abcdefghijk /private/var/tmp/x", apiKey: "secret" },
    { id: "s-unauthorized", title: "no", transcript: "should never ship" },
  ],
};

describe("分享导出脱敏与范围预览", () => {
  it("剔除密钥字段/内联密钥与本地路径，保留 maxTokens 等计数与相对路径", () => {
    const { bundle, preview } = exportShareBundle(sampleInput, {
      scopes: ["workflows", "bots", "artifacts"],
      exportedAt: "2026-12-16T00:00:00.000Z",
    });
    const json = JSON.stringify(bundle);
    expect(json).not.toContain("sk-1234567890abcdef");
    expect(json).not.toContain("inline-secret-value");
    expect(json).not.toContain("super-secret-token-value");
    expect(json).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz");
    expect(json).not.toContain("/Users/alice");
    expect(json).not.toContain("/home/alice");
    expect(json).not.toContain("ANTHROPIC_API_KEY");
    expect(json).not.toContain("sessionLog");
    const wf = bundle.workflows[0]!;
    expect(wf.maxTokens).toBe(4096);
    expect(wf.model).toBe("claude-sonnet-5-5");
    expect(wf.allowedProjects).toEqual(["*", "relative/app"]);
    expect(wf.projectPath).toBeUndefined();
    expect(wf.apiKey).toBeUndefined();
    expect(wf.sessionLog).toBeUndefined();
    expect(wf.body).toContain("[REDACTED]");
    expect(wf.body).toContain("[LOCAL_PATH]");
    expect(bundle.bots[0]!.keyEnvName).toBeUndefined();
    expect(bundle.sessions).toBeUndefined();
    expect(bundle.scopes).toEqual(["workflows", "bots", "artifacts"]);
    expect(preview.totals.secretsStripped).toBeGreaterThan(0);
    expect(preview.totals.pathsStripped).toBeGreaterThan(0);
    expect(preview.warnings.join(" ")).toContain("API key/密钥");
    expect(preview.warnings.join(" ")).toContain("本地绝对路径");
    expect(bundleSizeBytes(bundle)).toBeGreaterThan(0);
  });

  it("会话日志需显式授权：未授权与嵌套 sessionLog 一律剔除，授权后仍逐字段脱敏", () => {
    const previewOnly = previewShareExport(sampleInput, {
      scopes: ["workflows", "sessions"],
      authorizedSessionIds: ["s-authorized"],
    });
    expect(previewOnly.totals.sessionLogsBlocked).toBe(1);
    expect(previewOnly.scopes.find((s) => s.scope === "sessions")).toMatchObject({
      included: true, count: 1, available: 2, blockedSessionLogs: 1,
    });
    expect(previewOnly.scopes.find((s) => s.scope === "bots")!.included).toBe(false);

    const { bundle } = exportShareBundle(sampleInput, {
      scopes: ["workflows", "sessions"],
      authorizedSessionIds: ["s-authorized"],
    });
    expect(bundle.sessions).toHaveLength(1);
    expect(bundle.sessions![0]!.id).toBe("s-authorized");
    expect(bundle.sessions![0]!.apiKey).toBeUndefined();
    const sessionJson = JSON.stringify(bundle);
    expect(sessionJson).not.toContain("should never ship");
    expect(sessionJson).not.toContain("sk-abcdefghijk");
    expect(sessionJson).not.toContain("/private/var/tmp/x");
    expect(bundle.scopes).toContain("sessions");
  });

  it("拒绝未知范围；未授权会话时 sessions 不计入 scopes 并告警", () => {
    expect(() => previewShareExport(sampleInput, { scopes: ["nope" as never] })).toThrow(ShareBundleError);
    const { bundle, preview } = exportShareBundle(sampleInput, { scopes: ["sessions"] });
    expect(bundle.sessions).toBeUndefined();
    expect(bundle.scopes).toEqual([]);
    expect(preview.warnings.some((w) => w.includes("未授权会话日志"))).toBe(true);
    expect(preview.warnings.some((w) => w.includes("未包含任何已授权会话日志"))).toBe(true);
  });

  it("超出大小上限时拒绝导出", () => {
    const huge = { workflows: [{ id: "big", name: "big", body: "x".repeat(SHARE_MAX_BYTES + 10) }] };
    expect(() => exportShareBundle(huge, { scopes: ["workflows"] })).toThrow(/超过上限/);
  });
});

describe("分享包导入预览与再脱敏", () => {
  it("合法包可预览并导入，导入时再次脱敏且支持范围筛选", () => {
    const { json } = exportShareBundle(sampleInput, {
      scopes: ["workflows", "bots", "artifacts"],
      exportedAt: "2026-12-16T00:00:00.000Z",
    });
    const imported = importShareBundle(json, { scopes: ["workflows"] });
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.bundle.workflows).toHaveLength(1);
    expect(imported.bundle.bots).toEqual([]);
    expect(imported.bundle.teams).toEqual([]);
    expect(imported.bundle.artifacts).toEqual([]);
    expect(imported.bundle.exportedAt).toBe("2026-12-16T00:00:00.000Z");
    expect(imported.preview.inventory).toEqual({ workflows: 1, bots: 0, teams: 0, artifacts: 0, sessions: 0 });

    // 手工构造未脱敏包：导入预览仍应报告并剥离密钥/路径
    const raw = {
      format: SHARE_BUNDLE_FORMAT,
      exportedAt: "2026-12-16T00:00:00.000Z",
      scopes: ["workflows"],
      workflows: [{ name: "dirty", secret: "top-secret", note: "key sk-dirty12345678 at /Users/bob/x" }],
      bots: [], teams: [], artifacts: [],
    };
    const preview = previewShareImport(raw);
    expect(preview.ok).toBe(true);
    expect(preview.totals.secretsStripped).toBeGreaterThan(0);
    expect(preview.totals.pathsStripped).toBeGreaterThan(0);
    const result = importShareBundle(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(JSON.stringify(result.bundle)).not.toContain("top-secret");
      expect(JSON.stringify(result.bundle)).not.toContain("sk-dirty12345678");
      expect(JSON.stringify(result.bundle)).not.toContain("/Users/bob/x");
    }
  });

  it("非法输入失败即关闭并给出错误预览", () => {
    const badJson = previewShareImport("{not json");
    expect(badJson.ok).toBe(false);
    expect(badJson.error).toContain("JSON");
    const wrongFormat = previewShareImport({ format: "other", scopes: ["workflows"] });
    expect(wrongFormat.ok).toBe(false);
    expect(wrongFormat.error).toContain("format 不匹配");
    const unknownScope = previewShareImport({ format: SHARE_BUNDLE_FORMAT, scopes: ["weird"] });
    expect(unknownScope.ok).toBe(false);
    expect(unknownScope.error).toContain("未知分享范围");
    const tooBig = importShareBundle("x".repeat(SHARE_MAX_BYTES + 1));
    expect(tooBig.ok).toBe(false);
    expect(importError(tooBig)).toContain("超过上限");
    const notObject = importShareBundle("[]");
    expect(notObject.ok).toBe(false);
    expect(importError(notObject)).toContain("JSON 对象");
    const badGrant = previewShareImport({ format: SHARE_BUNDLE_FORMAT, scopes: ["workflows"], grantId: "abc" });
    expect(badGrant.ok).toBe(false);
    expect(badGrant.error).toContain("grantId");
  });
});

describe("分享授权（share-grants.json）与撤销", () => {
  it("签发只落 token 哈希；列表/校验/范围/过期/撤销均生效", async () => {
    const dir = await tempDir("cairn-share-grants-");
    const file = join(dir, "share-grants.json");
    const store = new ShareGrantStore(file);
    const issuedAt = "2026-12-16T00:00:00.000Z";
    const { grant, token } = await store.issue({
      scopes: ["workflows", "bots"],
      expiresAt: "2026-12-17T00:00:00.000Z",
      note: "team share",
      now: issuedAt,
    });
    expect(token.startsWith("cairn_share_")).toBe(true);
    expect(grant.id).toBe(shareTokenHash(token));
    expect(token.startsWith("cairn_share_")).toBe(true);
    expect(file.endsWith("share-grants.json")).toBe(true);
    const text = await readFile(file, "utf8");
    expect(text).not.toContain(token);
    expect(text).toContain(grant.id);
    const mode = (await stat(file)).mode & 0o777;
    expect(mode).toBe(0o600);

    const store2 = new ShareGrantStore(file);
    expect(await store2.list()).toHaveLength(1);
    expect(await store2.verify(token, { scope: "workflows", now: "2026-12-16T12:00:00.000Z" })).toMatchObject({ ok: true });
    expect(await store2.verify(token, { scope: "artifacts", now: "2026-12-16T12:00:00.000Z" })).toEqual({ ok: false, reason: "scope" });
    expect(await store2.verify(token, { bundleGrantId: "f".repeat(64), now: "2026-12-16T12:00:00.000Z" })).toEqual({ ok: false, reason: "mismatch" });
    expect(await store2.verify(token, { now: "2026-12-17T00:00:00.000Z" })).toEqual({ ok: false, reason: "expired" });
    expect(await store2.verify("cairn_share_unknown", { now: issuedAt })).toEqual({ ok: false, reason: "unknown" });

    const revoked = await store2.revoke(token, { now: "2026-12-16T01:00:00.000Z" });
    expect(revoked?.revokedAt).toBe("2026-12-16T01:00:00.000Z");
    // 幂等撤销：再次撤销返回同一条记录且不改时间
    const again = await store2.revoke(grant.id, { now: "2026-12-16T02:00:00.000Z" });
    expect(again?.revokedAt).toBe("2026-12-16T01:00:00.000Z");
    expect(await store2.verify(token, { now: "2026-12-16T12:00:00.000Z" })).toEqual({ ok: false, reason: "revoked" });
    expect(await store2.revoke("missing-id")).toBeNull();
  });

  it("过期时间/空范围在校验期拒绝，损坏账本失败即关闭", async () => {
    const dir = await tempDir("cairn-share-corrupt-");
    const store = new ShareGrantStore(join(dir, "share-grants.json"));
    await expect(store.issue({ scopes: [], now: "2026-12-16T00:00:00.000Z" })).rejects.toThrow(ShareBundleError);
    await expect(store.issue({ expiresAt: "not-a-time", now: "2026-12-16T00:00:00.000Z" })).rejects.toThrow(ShareBundleError);
    await expect(store.issue({ expiresAt: "2026-12-15T00:00:00.000Z", now: "2026-12-16T00:00:00.000Z" })).rejects.toThrow(ShareBundleError);

    for (const bad of ["{not json", JSON.stringify({ schemaVersion: 2, grants: [] }), JSON.stringify({
      schemaVersion: 1,
      grants: [{ id: "short", scopes: ["workflows"], createdAt: "2026-12-16T00:00:00.000Z", expiresAt: null, revokedAt: null }],
    })]) {
      const badFile = join(await tempDir("cairn-share-bad-"), "share-grants.json");
      await import("node:fs/promises").then((fs) => fs.writeFile(badFile, bad, "utf8"));
      const badStore = new ShareGrantStore(badFile);
      await expect(badStore.list()).rejects.toBeInstanceOf(ShareGrantStoreCorruptError);
      await expect(badStore.verify("cairn_share_x", { now: "2026-12-16T00:00:00.000Z" })).rejects.toBeInstanceOf(ShareGrantStoreCorruptError);
    }
  });

  it("绑定授权的分享包需匹配令牌、未撤销、未过期且在授权范围内", async () => {
    const dir = await tempDir("cairn-share-bind-");
    const store = new ShareGrantStore(join(dir, "share-grants.json"));
    const now = "2026-12-16T00:00:00.000Z";
    const { grant, token } = await store.issue({ scopes: ["workflows"], now });
    const { json } = exportShareBundle(sampleInput, {
      scopes: ["workflows"],
      grant: { token, scopes: grant.scopes, expiresAt: grant.expiresAt },
      exportedAt: now,
    });
    expect(json).not.toContain(token);
    expect(JSON.parse(json)).toMatchObject({ grantId: grant.id });
    expect(JSON.parse(json).grantProof).toBeDefined();
    const grants = await store.loadState();

    expect(importError(importShareBundle(json, { now }))).toContain("需要访问令牌");
    expect(importError(importShareBundle(json, { accessToken: "wrong", now }))).toContain("不匹配");
    expect(previewShareImport(json, { accessToken: token, grants, now }).ok).toBe(true);
    expect(importShareBundle(json, { accessToken: token, grants, now }).ok).toBe(true);
    // 请求超出授权范围（包只有 workflows，强行选 bots）被拒
    expect(importError(importShareBundle(json, { accessToken: token, grants, now, scopes: ["workflows", "bots"] }))).toContain("范围");

    await store.revoke(token, { now: "2026-12-16T01:00:00.000Z" });
    const revokedState = await store.loadState();
    expect(importError(importShareBundle(json, { accessToken: token, grants: revokedState, now: "2026-12-16T02:00:00.000Z" }))).toContain("已撤销");
    expect(importShareBundle(json, { accessToken: token, grants, now: "2026-12-16T01:30:00.000Z" }).ok).toBe(true);
  });
});

describe("跨机器可验证的分享授权证明（grantProof）", () => {
  const now = "2026-12-16T00:00:00.000Z";

  async function emptyLedgerState() {
    const store = new ShareGrantStore(join(await tempDir("cairn-share-recipient-"), "share-grants.json"));
    return await store.loadState();
  }

  async function issueAndExport(options: { scopes?: ("workflows" | "bots" | "artifacts" | "sessions")[]; expiresAt?: string | null; exportScopes?: ("workflows" | "bots" | "artifacts" | "sessions")[] } = {}) {
    const store = new ShareGrantStore(join(await tempDir("cairn-share-issuer-"), "share-grants.json"));
    const { grant, token } = await store.issue({
      scopes: options.scopes ?? ["workflows"],
      ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
      now,
    });
    const exported = exportShareBundle(sampleInput, {
      scopes: options.exportScopes ?? options.scopes ?? ["workflows"],
      grant: { token, scopes: grant.scopes, expiresAt: grant.expiresAt },
      exportedAt: now,
    });
    return { store, grant, token, ...exported };
  }

  it("收件机空账本可凭包内证明预览并导入；旧的无证明包在异地 fail-closed", async () => {
    const { store, grant, token, json } = await issueAndExport();
    const foreign = await emptyLedgerState();
    expect(foreign.grants).toEqual([]);

    expect(previewShareImport(json, { accessToken: token, grants: foreign, now }).ok).toBe(true);
    const imported = importShareBundle(json, { accessToken: token, grants: foreign, now });
    expect(imported.ok).toBe(true);
    if (imported.ok) expect(imported.bundle.workflows).toHaveLength(1);
    // 不传本地账本同样只能靠证明通过
    expect(importShareBundle(json, { accessToken: token, now }).ok).toBe(true);
    expect(importError(importShareBundle(json, { now }))).toContain("需要访问令牌");
    expect(importError(importShareBundle(json, { accessToken: "wrong", now }))).toContain("不匹配");

    const legacy = exportShareBundle(sampleInput, {
      scopes: ["workflows"],
      grantId: grant.id,
      exportedAt: now,
    }).json;
    const foreignLegacy = importShareBundle(legacy, { accessToken: token, grants: foreign, now });
    expect(foreignLegacy.ok).toBe(false);
    expect(importError(foreignLegacy)).toContain("缺少可验证");
    expect(importShareBundle(legacy, { accessToken: token, now }).ok).toBe(false);
    // 旧包在本机账本存在匹配授权时仍可用
    expect(importShareBundle(legacy, { accessToken: token, grants: await store.loadState(), now }).ok).toBe(true);
  });

  it("异地按证明校验过期与范围；本机账本仍保留撤销权威", async () => {
    const expiresAt = "2026-12-17T00:00:00.000Z";
    const { store, token, json } = await issueAndExport({ expiresAt });
    const foreign = await emptyLedgerState();
    expect(previewShareImport(json, { accessToken: token, grants: foreign, now: "2026-12-16T12:00:00.000Z" }).ok).toBe(true);
    expect(importError(importShareBundle(json, { accessToken: token, grants: foreign, now: expiresAt }))).toContain("过期");
    expect(importError(importShareBundle(json, {
      accessToken: token,
      grants: foreign,
      now: "2026-12-16T12:00:00.000Z",
      scopes: ["workflows", "bots"],
    }))).toContain("范围");

    const local = await store.loadState();
    expect(importShareBundle(json, { accessToken: token, grants: local, now: "2026-12-16T12:00:00.000Z" }).ok).toBe(true);
    expect(importError(importShareBundle(json, { accessToken: token, grants: local, now: expiresAt }))).toContain("过期");
    expect(importError(importShareBundle(json, {
      accessToken: token,
      grants: local,
      now: "2026-12-16T12:00:00.000Z",
      scopes: ["workflows", "bots"],
    }))).toContain("范围");

    await store.revoke(token, { now: "2026-12-16T01:00:00.000Z" });
    const revoked = await store.loadState();
    expect(importError(importShareBundle(json, {
      accessToken: token,
      grants: revoked,
      now: "2026-12-16T12:00:00.000Z",
    }))).toContain("已撤销");
    // 离线撤销限制：收件机无发行方账本时仍按证明有效期接受
    expect(importShareBundle(json, { accessToken: token, grants: foreign, now: "2026-12-16T12:00:00.000Z" }).ok).toBe(true);
  });

  it("篡改证明字段、包内容、grantId 或结构异常一律 fail-closed", async () => {
    const { token, json } = await issueAndExport();
    const foreign = await emptyLedgerState();
    type MutableBundle = {
      grantId?: string;
      grantProof: {
        version: number;
        id: string;
        scopes: string[];
        expiresAt: string | null;
        bundleDigest: string;
        mac: string;
        [key: string]: unknown;
      } | null;
      workflows: Record<string, unknown>[];
    };
    const original = JSON.parse(json) as MutableBundle;
    const attempts: [string, (doc: MutableBundle) => void][] = [
      ["widen scopes", (doc) => { doc.grantProof!.scopes.push("bots"); }],
      ["extend expiry", (doc) => { doc.grantProof!.expiresAt = "2099-01-01T00:00:00.000Z"; }],
      ["bad mac", (doc) => { doc.grantProof!.mac = "0".repeat(64); }],
      ["short mac", (doc) => { doc.grantProof!.mac = "abc"; }],
      ["bad digest", (doc) => { doc.grantProof!.bundleDigest = "0".repeat(64); }],
      ["tamper workflows", (doc) => { doc.workflows[0]!.name = "tampered"; }],
      ["tamper grantId", (doc) => { doc.grantId = "f".repeat(64); }],
      ["proof id mismatch", (doc) => { doc.grantProof!.id = "f".repeat(64); }],
      ["unknown version", (doc) => { doc.grantProof!.version = 2; }],
      ["extra field", (doc) => { doc.grantProof!.extra = "x"; }],
      ["empty scopes", (doc) => { doc.grantProof!.scopes = []; }],
      ["unknown scope", (doc) => { doc.grantProof!.scopes = ["weird"]; }],
      ["bad expiry", (doc) => { doc.grantProof!.expiresAt = "not-a-time"; }],
      ["null proof", (doc) => { doc.grantProof = null; }],
      ["missing grantId", (doc) => { delete doc.grantId; }],
      ["missing proof", (doc) => { delete (doc as { grantProof?: unknown }).grantProof; }],
    ];
    for (const [label, mutate] of attempts) {
      const doc = JSON.parse(JSON.stringify(original)) as MutableBundle;
      mutate(doc);
      const result = importShareBundle(JSON.stringify(doc), { accessToken: token, grants: foreign, now });
      expect(result.ok, label).toBe(false);
      expect(previewShareImport(doc, { accessToken: token, grants: foreign, now }).ok, label).toBe(false);
    }
  });

  it("对象键顺序变化不影响摘要；导出拒绝越权范围并确保令牌不落盘", async () => {
    const { token, grant, json, bundle } = await issueAndExport();
    expect(json).not.toContain(token);
    expect(JSON.stringify(bundle)).not.toContain(token);
    expect(bundle.grantProof?.id).toBe(grant.id);
    const foreign = await emptyLedgerState();

    const original = JSON.parse(json) as Record<string, unknown>;
    const reordered = Object.fromEntries(Object.entries(original).reverse());
    reordered.workflows = (original.workflows as Record<string, unknown>[])
      .map((item) => Object.fromEntries(Object.entries(item).reverse()));
    expect(importShareBundle(JSON.stringify(reordered), { accessToken: token, grants: foreign, now }).ok).toBe(true);
    expect(previewShareImport(reordered, { accessToken: token, grants: foreign, now }).ok).toBe(true);

    expect(() => exportShareBundle(sampleInput, {
      scopes: ["workflows", "bots"],
      grant: { token, scopes: ["workflows"], expiresAt: null },
      exportedAt: now,
    })).toThrow(/授权范围/);
    expect(() => exportShareBundle(sampleInput, {
      scopes: ["workflows"],
      grant: { token: "", scopes: ["workflows"], expiresAt: null },
      exportedAt: now,
    })).toThrow(/令牌/);
    expect(() => exportShareBundle(sampleInput, {
      scopes: ["workflows"],
      grant: { token, scopes: ["workflows"], expiresAt: "not-a-time" },
      exportedAt: now,
    })).toThrow(/过期时间/);
  });
});
