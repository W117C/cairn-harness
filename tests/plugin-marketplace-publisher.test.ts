import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildPluginArchive,
  listPluginFiles,
  parseBundleManifest,
  parseCatalogSource,
  signCatalog,
  verifyPublishedCatalog,
} from "../scripts/plugin-marketplace";
import { inspectPluginArchive } from "../src/agent/plugins/package-archive";
import { verifyMarketplaceCatalogEnvelope } from "../src/agent/plugins/marketplace";

const ROOT = process.cwd();
const ASSETS = join(ROOT, "assets", "plugin-marketplace");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-publish-test-"));
  dirs.push(dir);
  return dir;
}

function texts(dir = ASSETS) {
  return {
    sourceText: readFileSync(join(dir, "catalog-source.json"), "utf8"),
    catalogText: readFileSync(join(dir, "catalog.json"), "utf8"),
    publicKeyText: readFileSync(join(dir, "public-key.json"), "utf8"),
    bundleText: readFileSync(join(dir, "bundle.json"), "utf8"),
  };
}

describe("official plugin marketplace publisher", () => {
  it("builds a deterministic archive keyed by the signed catalog entry", async () => {
    const pluginRoot = join(ROOT, "plugins", "cairn-starter");
    const files = await listPluginFiles(pluginRoot);
    expect(files).toContain(".claude-plugin/plugin.json");
    expect(files).toContain("skills/cairn-starter/SKILL.md");
    const dir = scratch();
    const first = join(dir, "a.tgz");
    const second = join(dir, "b.tgz");
    await buildPluginArchive({ pluginRoot, packageId: "cairn-starter", destination: first });
    await buildPluginArchive({ pluginRoot, packageId: "cairn-starter", destination: second });
    expect(readFileSync(first).equals(readFileSync(second))).toBe(true);
    const listing = await inspectPluginArchive(first, readFileSync(first).length);
    expect(listing.rootName).toBe("cairn-starter");
    expect(listing.files).toContain(".claude-plugin/plugin.json");
  });

  it("signs a catalog whose capabilities and digests come from the real package", async () => {
    const source = parseCatalogSource(JSON.parse(texts().sourceText));
    const pair = generateKeyPairSync("ed25519");
    const privateKey = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const built = await signCatalog({ source, privateKey });
    const key = { id: source.keyId, pem: built.publicKey.key.pem };
    expect(verifyMarketplaceCatalogEnvelope(built.envelope, [key]).revision).toBe(source.revision);
    expect(built.catalog.entries[0]?.capabilities.skills).toBe(1);
    expect(built.catalog.entries[0]?.capabilities.mcp).toBe(0);
    expect(built.catalog.entries[0]?.sha256).toBe(built.packages[0]?.sha256);
    expect(parseBundleManifest(JSON.parse(JSON.stringify(built.bundle))).packages["cairn-starter"])
      .toBe("packages/cairn-starter-1.0.0.tgz");
  });

  it("verifies committed outputs and rejects a tampered catalog or a bad bundle path", async () => {
    await expect(verifyPublishedCatalog(texts())).resolves.toMatchObject({
      bundle: { schemaVersion: 1 },
    });
    const original = texts();
    const tampered = JSON.parse(original.catalogText) as { payload: string };
    tampered.payload = Buffer.from(JSON.stringify({ hello: "tampered" })).toString("base64");
    await expect(verifyPublishedCatalog({ ...original, catalogText: JSON.stringify(tampered) }))
      .rejects.toThrow(/signature/i);
    const badBundle = JSON.parse(original.bundleText) as { packages: Record<string, string> };
    badBundle.packages["cairn-starter"] = "../../etc/passwd.tgz";
    await expect(verifyPublishedCatalog({ ...original, bundleText: JSON.stringify(badBundle) }))
      .rejects.toThrow(/non-traversing|relative POSIX path|packages\/\*\.tgz|escapes/iu);
  });

  it("requires an explicit Ed25519 private key and never writes it into outputs", async () => {
    const source = parseCatalogSource(JSON.parse(texts().sourceText));
    const pair = generateKeyPairSync("ed25519");
    const privateKey = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const built = await signCatalog({ source, privateKey });
    const serialized = JSON.stringify([built.envelope, built.publicKey, built.bundle]);
    expect(serialized).not.toContain("BEGIN PRIVATE KEY");
    expect(built.publicKey.key.pem).toContain("BEGIN PUBLIC KEY");
    const dir = scratch();
    writeFileSync(join(dir, "key.pem"), privateKey, { mode: 0o600 });
    const { loadPrivateKey } = await import("../scripts/plugin-marketplace");
    expect(await loadPrivateKey({ keyFile: join(dir, "key.pem") })).toBe(privateKey);
  });
});
