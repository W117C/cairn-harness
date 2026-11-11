import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectPluginArchive } from "../src/agent/plugins/package-archive";
import { BundlePackageResolver, bundleAwareDownload } from "../src/main/plugin-bundle-packages";
import {
  loadMarketplaceBundle,
  loadPluginMarketplaceCatalog,
  type MarketplaceCatalogReadout,
} from "../src/main/plugin-marketplace-store";
import { signedMarketplaceEnvelope, parseMarketplaceCatalog } from "../src/agent/plugins/marketplace";

const ROOT = process.cwd();
const ASSETS = join(ROOT, "assets", "plugin-marketplace");
const ENTRY = {
  id: "cairn-starter",
  name: "Cairn 入门",
  summary: "声明式入门技能。",
  author: "Cairn",
  sourceUrl: "https://github.com/W117C/cairn-harness/tree/main/plugins/cairn-starter",
  license: "AGPL-3.0-only",
  version: "1.0.0",
  publishedAt: "2026-11-11T00:00:00.000Z",
  packageUrl: "https://github.com/W117C/cairn-harness/releases/download/plugin-cairn-starter-v1.0.0/cairn-starter-1.0.0.tgz",
  sha256: "a".repeat(64),
  sizeBytes: 1,
  capabilities: { skills: 1, commands: 0, agents: 0, hooks: 0, mcp: 0, lsp: 0 },
  permissions: [],
  minAppVersion: "0.2.0",
};
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-bundle-test-"));
  dirs.push(dir);
  return dir;
}

function realCatalog() {
  const envelope = JSON.parse(readFileSync(join(ASSETS, "catalog.json"), "utf8")) as unknown;
  const keyFile = JSON.parse(readFileSync(join(ASSETS, "public-key.json"), "utf8")) as { key: { id: string; pem: string } };
  const catalog = parseMarketplaceCatalog(JSON.parse(Buffer.from((envelope as { payload: string }).payload, "base64").toString("utf8")) as unknown);
  return { envelope, key: keyFile.key, catalog };
}

function bundleAssets(dir = ASSETS) {
  return {
    catalogText: readFileSync(join(dir, "catalog.json"), "utf8"),
    publicKeyText: readFileSync(join(dir, "public-key.json"), "utf8"),
    bundleText: readFileSync(join(dir, "bundle.json"), "utf8"),
  };
}

function readout(overrides: Partial<MarketplaceCatalogReadout> = {}): MarketplaceCatalogReadout {
  const { catalog } = realCatalog();
  const bundle = JSON.parse(readFileSync(join(ASSETS, "bundle.json"), "utf8")) as { packages: Record<string, string> };
  return {
    status: "ready",
    origin: "bundle",
    catalog,
    bundleRevision: catalog.revision,
    bundlePackages: bundle.packages,
    fetchedAt: catalog.generatedAt,
    expiresAt: catalog.expiresAt,
    stale: false,
    note: "随包目录",
    ...overrides,
  };
}

describe("bundled marketplace catalog", () => {
  it("verifies the committed signature and returns a fresh offline readout", () => {
    const result = loadMarketplaceBundle({ dir: ASSETS, now: () => Date.parse("2026-11-11T12:00:00Z") });
    expect(result.status).toBe("ready");
    expect(result.catalog?.entries[0]?.id).toBe("cairn-starter");
    expect(result.stale).toBe(false);
    expect(result.packagePaths["cairn-starter"]).toBe("packages/cairn-starter-1.0.0.tgz");
  });

  it("rejects a tampered signature instead of showing an empty marketplace", () => {
    const dir = scratch();
    const { envelope, key, catalog } = realCatalog();
    mkdirSync(join(dir, "packages"), { recursive: true });
    writeFileSync(join(dir, "catalog.json"), JSON.stringify({ ...(envelope as object), signature: Buffer.alloc(64).toString("base64") }));
    writeFileSync(join(dir, "public-key.json"), JSON.stringify({ schemaVersion: 1, key }));
    writeFileSync(join(dir, "bundle.json"), JSON.stringify({ schemaVersion: 1, revision: catalog.revision, fetchedAt: catalog.generatedAt, packages: { "cairn-starter": "packages/cairn-starter-1.0.0.tgz" } }));
    expect(loadMarketplaceBundle({ dir }).note).toMatch(/损坏|signature/i);
  });

  it("falls back only when no explicit marketplace environment is configured", async () => {
    const dir = scratch();
    const noFetch = async () => { throw new Error("network must not be used"); };
    const options = { dir: join(dir, "cache"), bundleDir: ASSETS, fetchImpl: noFetch, now: () => Date.parse("2026-11-11T12:00:00Z") };
    const bundled = await loadPluginMarketplaceCatalog(
      { refresh: "auto" },
      { catalogUrl: null, publicKeys: [] },
      { ...options, env: {} },
    );
    expect(bundled).toMatchObject({ status: "ready", origin: "bundle", stale: false });
    expect(bundled.note).toContain("随包目录");
    const explicit = await loadPluginMarketplaceCatalog(
      { refresh: "auto" },
      { catalogUrl: null, publicKeys: [], configProblem: "坏密钥配置" },
      { ...options, env: { CAIRN_PLUGIN_MARKETPLACE_KEYS_JSON: "{bad" } },
    );
    expect(explicit).toMatchObject({ status: "unavailable", origin: "none" });
    expect(explicit.note).toBe("坏密钥配置");
  });
});

describe("bundled plugin package resolver", () => {
  it("resolves the signed package without HTTP and validates bytes, digest, root, and archive bounds", async () => {
    const { catalog } = realCatalog();
    const entry = catalog.entries[0]!;
    const resolver = new BundlePackageResolver({ assetsDir: ASSETS, readout: readout() });
    expect(resolver.canResolve(entry)).toBe(true);
    const dir = scratch();
    const destination = join(dir, "download.tgz");
    const result = await resolver.resolve(entry, destination);
    expect(result.sha256).toBe(entry.sha256);
    expect(result.bytes).toBe(entry.sizeBytes);
    const listing = await inspectPluginArchive(destination, result.bytes);
    expect(listing.rootName).toBe(entry.id);
    expect(listing.files).toContain(".claude-plugin/plugin.json");
  });

  it("rejects stale, foreign, and mismatched entries instead of falling back to a local file", async () => {
    const resolver = new BundlePackageResolver({
      assetsDir: ASSETS,
      readout: readout({ stale: true }),
    });
    expect(resolver.canResolve({ ...ENTRY, sha256: "a".repeat(64) })).toBe(false);
    await expect(resolver.resolve(ENTRY, join(scratch(), "x.tgz"))).rejects.toThrow(/verified bundled catalog/);
    const altered = new BundlePackageResolver({ assetsDir: ASSETS, readout: readout() });
    await expect(altered.resolve({ ...ENTRY, sha256: "f".repeat(64), sizeBytes: 1045 }, join(scratch(), "y.tgz"))).rejects.toThrow(/SHA-256/);
  });

  it("sends live catalog entries through the remote downloader", async () => {
    const remote = async () => ({ path: "remote", bytes: 1, sha256: "a".repeat(64) });
    let calls = 0;
    const download = bundleAwareDownload(
      async () => readout({ origin: "live", bundleRevision: undefined, bundlePackages: undefined }),
      ASSETS,
      async () => { calls += 1; return await remote(); },
    );
    const result = await download(ENTRY, "dest", {});
    expect(result.path).toBe("remote");
    expect(calls).toBe(1);
  });
});

describe("signed bundle generation", () => {
  it("rejects a signed payload whose package digest differs from the published package", async () => {
    const dir = scratch();
    const { catalog } = realCatalog();
    const pair = generateKeyPairSync("ed25519");
    const privateKey = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const publicKey = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    const tampered = parseMarketplaceCatalog({
      ...catalog,
      entries: [{ ...catalog.entries[0]!, sha256: "f".repeat(64) }],
    });
    const envelope = signedMarketplaceEnvelope(tampered, privateKey, "test-key");
    writeFileSync(join(dir, "catalog.json"), JSON.stringify(envelope));
    writeFileSync(join(dir, "public-key.json"), JSON.stringify({ schemaVersion: 1, key: { id: "test-key", pem: publicKey } }));
    writeFileSync(join(dir, "bundle.json"), JSON.stringify({ schemaVersion: 1, revision: tampered.revision, fetchedAt: tampered.generatedAt, packages: { "cairn-starter": "packages/cairn-starter-1.0.0.tgz" } }));
    expect(loadMarketplaceBundle({ dir, now: () => Date.parse("2026-11-11T12:00:00Z") }).status).toBe("ready");
    const files = bundleAssets(dir);
    const { verifyPublishedCatalog } = await import("../scripts/plugin-marketplace");
    await expect(verifyPublishedCatalog({ ...files, root: ROOT })).rejects.toThrow(/does not match/);
  });
});
