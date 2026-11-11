import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { MarketplaceEntry } from "../src/agent/plugins/marketplace";
import { InstalledPluginRegistry } from "../src/main/plugin-install-registry";
import { PluginInstallJobManager } from "../src/main/plugin-install-jobs";
import { BundlePackageResolver } from "../src/main/plugin-bundle-packages";
import { loadMarketplaceBundle } from "../src/main/plugin-marketplace-store";
import type { downloadPluginPackage } from "../src/main/plugin-package-download";

const ROOT = process.cwd();
const ASSETS = join(ROOT, "assets", "plugin-marketplace");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-bundle-install-"));
  dirs.push(dir);
  return dir;
}

describe("offline bundled plugin installation", () => {
  it("runs the full review and commit pipeline without an HTTP download", async () => {
    const bundle = loadMarketplaceBundle({ dir: ASSETS, now: () => Date.parse("2026-11-11T12:00:00Z") });
    expect(bundle.status).toBe("ready");
    const entry = bundle.catalog!.entries[0]!;
    const resolver = new BundlePackageResolver({
      assetsDir: ASSETS,
      readout: {
        status: "ready",
        origin: "bundle",
        catalog: bundle.catalog,
        bundleRevision: bundle.revision ?? undefined,
        bundlePackages: bundle.packagePaths,
        fetchedAt: bundle.fetchedAt,
        expiresAt: bundle.expiresAt,
        stale: false,
      },
    });
    const download: typeof downloadPluginPackage = async (request, destination, opts) => {
      expect(request.id).toBe("cairn-starter");
      return await resolver.resolve(request, destination, opts);
    };
    const pluginDataRoot = scratch();
    const registry = new InstalledPluginRegistry(join(pluginDataRoot, "installed.json"));
    const jobs = new PluginInstallJobManager({
      pluginDataRoot,
      registry,
      download,
      currentAppVersion: "0.2.0",
    });
    const started = await jobs.start(entry, "user", null);
    const reviewed = await jobs.wait(started.id);
    expect(reviewed.state).toBe("review");
    expect(reviewed.review?.source.kind).toBe("catalog");
    expect(reviewed.review?.source.kind === "catalog" && reviewed.review.source.catalogId).toBe("cairn");
    expect(reviewed.review?.packageSha256).toBe(entry.sha256);
    expect(reviewed.review?.capabilities.skills).toBe(1);
    expect(reviewed.review?.targetRoot).toContain("cairn-starter");
    const committed = await jobs.commit(started.id);
    expect(committed.state).toBe("succeeded");
    const record = await registry.get(entry.id, "user", null);
    expect(record?.enabled).toBe(false);
    expect(record?.sha256).toBe(entry.sha256);
    expect(readFileSync(join(join(pluginDataRoot, "marketplace", "disabled", "user"), entry.id, ".claude-plugin", "plugin.json"), "utf8"))
      .toContain("cairn-starter");
    await jobs.shutdown();
  });

  it("refuses to use an offline package for a live catalog entry", async () => {
    const bundle = loadMarketplaceBundle({ dir: ASSETS, now: () => Date.parse("2026-11-11T12:00:00Z") });
    const entry: MarketplaceEntry = bundle.catalog!.entries[0]!;
    const resolver = new BundlePackageResolver({
      assetsDir: ASSETS,
      readout: {
        status: "ready",
        origin: "live",
        catalog: bundle.catalog,
        fetchedAt: bundle.fetchedAt,
        expiresAt: bundle.expiresAt,
        stale: false,
      },
    });
    expect(resolver.canResolve(entry)).toBe(false);
    await expect(resolver.resolve(entry, join(scratch(), "x.tgz"))).rejects.toThrow(/verified bundled catalog/);
  });
});
