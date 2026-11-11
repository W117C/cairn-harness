// 随包签名目录的离线包解析器：只把 bundle.json 映射且签名条目校验过的 .tgz
// 交给既有安装作业。renderer 不提供路径；远程目录始终走 HTTPS 下载器。
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, open, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
  inspectPluginArchive,
  extractPluginArchive,
  MAX_PLUGIN_ARCHIVE_BYTES,
} from "../agent/plugins/package-archive";
import type { MarketplaceEntry } from "../agent/plugins/marketplace";
import type { MarketplaceCatalogReadout } from "./plugin-marketplace-store";
import { safeBundlePackagePath } from "./plugin-bundle-manifest";
import type {
  DownloadedPluginPackage,
  PluginPackageDownloadOptions,
} from "./plugin-package-download";

export interface BundlePackageResolverOptions {
  /** assets/plugin-marketplace 的绝对路径。 */
  readonly assetsDir: string;
  readonly readout: MarketplaceCatalogReadout;
}

export class BundlePackageResolver {
  private readonly assetsDir: string;
  private readonly readout: MarketplaceCatalogReadout;

  constructor(opts: BundlePackageResolverOptions) {
    this.assetsDir = resolve(opts.assetsDir);
    this.readout = opts.readout;
  }

  /** origin 与 revision 绑定：远程/缓存目录的条目永远不走本地包。 */
  canResolve(entry: MarketplaceEntry): boolean {
    return this.readout.status === "ready"
      && this.readout.origin === "bundle"
      && this.readout.catalog !== null
      && this.readout.bundleRevision === this.readout.catalog.revision
      && this.readout.bundlePackages?.[entry.id] !== undefined
      && !this.readout.stale;
  }

  async resolve(
    entry: MarketplaceEntry,
    destination: string,
    opts: PluginPackageDownloadOptions = {},
  ): Promise<DownloadedPluginPackage> {
    opts.signal?.throwIfAborted();
    const paths = this.readout.bundlePackages;
    if (!this.canResolve(entry) || paths === undefined) {
      throw new Error("plugin package is not available in the verified bundled catalog");
    }
    const relativePath = safeBundlePackagePath(paths[entry.id], "bundled plugin package path");
    const source = resolve(this.assetsDir, relativePath);
    const escaped = relative(this.assetsDir, source);
    if (escaped.startsWith("..") || isAbsolute(escaped)) {
      throw new Error("bundled plugin package path escapes the assets directory");
    }
    const info = await lstat(source);
    if (!info.isFile() || info.size !== entry.sizeBytes || info.size > MAX_PLUGIN_ARCHIVE_BYTES) {
      throw new Error("bundled plugin package size does not match the signed catalog");
    }
    let destinationExists = false;
    try {
      destinationExists = (await lstat(destination)).isFile() || true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (destinationExists) throw new Error("bundled plugin package destination already exists");
    const handle = await open(source, "r", 0o400);
    const hash = createHash("sha256");
    let bytes = 0;
    try {
      for await (const chunk of handle.createReadStream()) {
        opts.signal?.throwIfAborted();
        bytes += chunk.length;
        hash.update(chunk);
      }
    } finally {
      await handle.close();
    }
    if (bytes !== entry.sizeBytes) throw new Error("bundled plugin package size changed while reading");
    const sha256 = hash.digest("hex");
    if (sha256 !== entry.sha256) {
      throw new Error(`bundled plugin package SHA-256 mismatch: expected ${entry.sha256}, received ${sha256}`);
    }
    await mkdir(join(destination, ".."), { recursive: true, mode: 0o700 });
    await copyFile(source, destination);
    const listing = await inspectPluginArchive(destination, info.size);
    if (listing.rootName !== entry.id) {
      throw new Error(`bundled plugin package root does not match its catalog entry: ${listing.rootName}`);
    }
    return { path: destination, bytes, sha256 };
  }
}

/** 注入 PluginInstallJobManager.download；仅在 bundle 条目上接管，其余沿用公网下载器。 */
export function bundleAwareDownload(
  getReadout: () => Promise<MarketplaceCatalogReadout>,
  assetsDir: string,
  remoteDownload: typeof import("./plugin-package-download").downloadPluginPackage,
): typeof import("./plugin-package-download").downloadPluginPackage {
  return async (entry, destination, opts = {}) => {
    const readout = await getReadout();
    const resolver = new BundlePackageResolver({ assetsDir, readout });
    if (resolver.canResolve(entry)) return await resolver.resolve(entry, destination, opts);
    return await remoteDownload(entry, destination, opts);
  };
}

export { extractPluginArchive };
