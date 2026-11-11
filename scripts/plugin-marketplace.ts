// 官方插件目录发布工具：可复现打包 → 能力扫描 → Ed25519 签名 → 随包目录校验。
// 纪律：私钥不入库；目录条目里的每个数字都来自真实插件包，不手写能力或哈希。
import {
  createHash,
  createPrivateKey,
  createPublicKey,
} from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { create as createArchive } from "tar";
import { inspectPluginDirectory } from "../src/agent/plugins/discover";
import { detectJsEntry, parsePluginManifest } from "../src/agent/plugins/manifest";
import {
  MAX_MARKETPLACE_PACKAGE_BYTES,
  MAX_MARKETPLACE_PAYLOAD_BYTES,
  parseMarketplaceCatalog,
  signedMarketplaceEnvelope,
  verifyMarketplaceCatalogEnvelope,
  type MarketplaceCatalog,
  type MarketplaceCatalogEnvelope,
  type MarketplacePublicKey,
} from "../src/agent/plugins/marketplace";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ASSETS = join(ROOT, "assets", "plugin-marketplace");
const SOURCE_FILE = join(ASSETS, "catalog-source.json");
const CATALOG_FILE = join(ASSETS, "catalog.json");
const PUBLIC_KEY_FILE = join(ASSETS, "public-key.json");
const BUNDLE_FILE = join(ASSETS, "bundle.json");
const PACKAGES_DIR = join(ASSETS, "packages");
const FIXED_MTIME = new Date("2020-01-01T00:00:00.000Z");

export const BUNDLE_SCHEMA_VERSION = 1;
export const PUBLIC_KEY_SCHEMA_VERSION = 1;

interface CatalogSourceEntry {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly author: string;
  readonly license: string;
  readonly directory: string;
  readonly publishedAt: string;
  readonly permissions: readonly string[];
  readonly minAppVersion: string;
}

interface CatalogSource {
  readonly schemaVersion: 1;
  readonly keyId: string;
  readonly revision: string;
  readonly generatedAt: string;
  readonly expiresAt: string;
  readonly packageHosts: readonly string[];
  readonly repositoryBaseUrl: string;
  readonly packageBaseUrl: string;
  readonly shelves: readonly { id: string; title: string; entryIds: readonly string[] }[];
  readonly plugins: readonly CatalogSourceEntry[];
}

export interface BundleManifest {
  readonly schemaVersion: 1;
  readonly revision: string;
  readonly fetchedAt: string;
  readonly packages: Readonly<Record<string, string>>;
}

interface PublicKeyFile {
  readonly schemaVersion: 1;
  readonly key: MarketplacePublicKey;
}

export interface BuiltPackage {
  readonly id: string;
  readonly version: string;
  readonly fileName: string;
  readonly relativePath: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly capabilities: MarketplaceCatalog["entries"][number]["capabilities"];
}

export interface BuiltCatalog {
  readonly source: CatalogSource;
  readonly catalog: MarketplaceCatalog;
  readonly envelope: MarketplaceCatalogEnvelope;
  readonly publicKey: PublicKeyFile;
  readonly bundle: BundleManifest;
  readonly packages: readonly BuiltPackage[];
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} must be a non-empty string`);
  return value;
}

function asStringArray(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${label} must be an array of strings`);
  }
  return [...value];
}

export function parseCatalogSource(value: unknown): CatalogSource {
  const raw = asRecord(value, "catalog source");
  if (raw.schemaVersion !== 1) throw new Error("unsupported catalog source schemaVersion");
  if (!Array.isArray(raw.plugins) || raw.plugins.length === 0) {
    throw new Error("catalog source must contain at least one plugin");
  }
  const shelfEntries = (raw.shelves as unknown[]).map((item) => {
    const shelf = asRecord(item, "shelf");
    return {
      id: asString(shelf.id, "shelf.id"),
      title: asString(shelf.title, "shelf.title"),
      entryIds: asStringArray(shelf.entryIds, "shelf.entryIds"),
    };
  });
  const plugins = raw.plugins.map((item) => {
    const plugin = asRecord(item, "plugin");
    return {
      id: asString(plugin.id, "plugin.id"),
      name: asString(plugin.name, "plugin.name"),
      summary: asString(plugin.summary, "plugin.summary"),
      author: asString(plugin.author, "plugin.author"),
      license: asString(plugin.license, "plugin.license"),
      directory: asString(plugin.directory, "plugin.directory"),
      publishedAt: asString(plugin.publishedAt, "plugin.publishedAt"),
      permissions: asStringArray(plugin.permissions, "plugin.permissions"),
      minAppVersion: asString(plugin.minAppVersion, "plugin.minAppVersion"),
    };
  });
  return {
    schemaVersion: 1,
    keyId: asString(raw.keyId, "keyId"),
    revision: asString(raw.revision, "revision"),
    generatedAt: asString(raw.generatedAt, "generatedAt"),
    expiresAt: asString(raw.expiresAt, "expiresAt"),
    packageHosts: asStringArray(raw.packageHosts, "packageHosts"),
    repositoryBaseUrl: asString(raw.repositoryBaseUrl, "repositoryBaseUrl"),
    packageBaseUrl: asString(raw.packageBaseUrl, "packageBaseUrl"),
    shelves: shelfEntries,
    plugins,
  };
}

/** 拒绝软链、设备、绝对路径与越界；归档文件列表按 POSIX 相对路径排序。 */
export async function listPluginFiles(pluginRoot: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      const info = await lstat(path);
      if (info.isSymbolicLink() || !info.isFile() && !info.isDirectory()) {
        throw new Error(`plugin package contains an unsupported entry: ${relative(pluginRoot, path)}`);
      }
      if (info.isDirectory()) {
        await walk(path);
      } else {
        if (info.size > 8 * 1024 * 1024) throw new Error(`plugin file is too large: ${relative(pluginRoot, path)}`);
        out.push(relative(pluginRoot, path).split("\\").join("/"));
      }
    }
  };
  await walk(pluginRoot);
  if (out.length === 0) throw new Error("plugin package is empty");
  return out.sort((a, b) => a.localeCompare(b));
}

/** 确定性 .tgz：排序输入、固定 mtime、剥离主机元数据；gzip 时间戳由 tar 的 portable 置零。 */
export async function buildPluginArchive(options: {
  readonly pluginRoot: string;
  readonly packageId: string;
  readonly destination: string;
}): Promise<void> {
  const files = await listPluginFiles(options.pluginRoot);
  await mkdir(dirname(options.destination), { recursive: true });
  const temp = `${options.destination}.${String(process.pid)}.tmp`;
  try {
    await createArchive({
      cwd: options.pluginRoot,
      file: temp,
      gzip: { portable: true },
      portable: true,
      prefix: options.packageId,
      mtime: FIXED_MTIME,
      noPax: true,
      strict: true,
      follow: false,
    }, files);
    await rename(temp, options.destination);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

function packageUrlOf(source: CatalogSource, id: string, version: string): string {
  const base = source.packageBaseUrl.endsWith("/") ? source.packageBaseUrl : `${source.packageBaseUrl}/`;
  return new URL(`${encodeURIComponent(`plugin-${id}-v${version}`)}/${encodeURIComponent(`${id}-${version}.tgz`)}`, base).href;
}

function sourceUrlOf(source: CatalogSource, entry: CatalogSourceEntry): string {
  const base = source.repositoryBaseUrl.endsWith("/") ? source.repositoryBaseUrl : `${source.repositoryBaseUrl}/`;
  return new URL(`tree/main/${entry.directory}`, base).href;
}

/** 从磁盘上的真实插件构建目录与包摘要；不写盘，也不接触私钥。 */
export async function buildCatalogFromSource(input: {
  readonly source: CatalogSource;
  readonly root?: string;
  readonly readPackage?: (fileName: string) => Promise<Buffer>;
}): Promise<{ catalog: MarketplaceCatalog; bundle: BundleManifest; packages: readonly BuiltPackage[] }> {
  const source = input.source;
  const root = input.root ?? ROOT;
  const readPackage = input.readPackage ?? ((fileName: string) => readFile(join(PACKAGES_DIR, fileName)));
  const packages: BuiltPackage[] = [];
  for (const entry of source.plugins) {
    const pluginRoot = resolve(root, entry.directory);
    const rel = relative(root, pluginRoot);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`plugin directory is outside the repository: ${entry.directory}`);
    const jsEntry = await detectJsEntry(pluginRoot);
    if (jsEntry !== null) throw new Error(`${entry.id} contains a JavaScript entry: ${jsEntry}`);
    const manifest = await parsePluginManifest(pluginRoot);
    if (manifest.name !== entry.id) throw new Error(`${entry.id} manifest name mismatch: ${manifest.name}`);
    if (manifest.version === null) throw new Error(`${entry.id} manifest version is missing`);
    if (manifest.warnings.length > 0) throw new Error(`${entry.id} manifest has warnings: ${manifest.warnings.join("; ")}`);
    const inspected = await inspectPluginDirectory(pluginRoot);
    if (inspected.errors.length > 0) throw new Error(`${entry.id} could not be inspected: ${inspected.errors.join("; ")}`);
    const fileName = `${entry.id}-${manifest.version}.tgz`;
    const buffer = await readPackage(fileName);
    if (buffer.length > MAX_MARKETPLACE_PACKAGE_BYTES) throw new Error(`${entry.id} package exceeds the byte cap`);
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    packages.push({
      id: entry.id,
      version: manifest.version,
      fileName,
      relativePath: `packages/${fileName}`,
      bytes: buffer.length,
      sha256,
      capabilities: {
        skills: inspected.skills.length,
        commands: inspected.commands.length,
        agents: inspected.agents.length,
        hooks: inspected.hooks.length,
        mcp: inspected.mcp.length,
        lsp: Object.keys(inspected.lsp).length,
      },
    });
  }
  const entries = source.plugins.map((plugin, index) => {
    const built = packages[index]!;
    return {
      id: plugin.id,
      name: plugin.name,
      summary: plugin.summary,
      author: plugin.author,
      sourceUrl: sourceUrlOf(source, plugin),
      license: plugin.license,
      version: built.version,
      publishedAt: plugin.publishedAt,
      packageUrl: packageUrlOf(source, plugin.id, built.version),
      sha256: built.sha256,
      sizeBytes: built.bytes,
      capabilities: built.capabilities,
      permissions: plugin.permissions,
      minAppVersion: plugin.minAppVersion,
    };
  });
  const catalog = parseMarketplaceCatalog({
    schemaVersion: 1,
    revision: source.revision,
    generatedAt: source.generatedAt,
    expiresAt: source.expiresAt,
    packageHosts: source.packageHosts,
    entries,
    shelves: source.shelves,
  });
  const bundle: BundleManifest = {
    schemaVersion: BUNDLE_SCHEMA_VERSION,
    revision: catalog.revision,
    fetchedAt: source.generatedAt,
    packages: Object.fromEntries(packages.map((item) => [item.id, item.relativePath])),
  };
  return { catalog, bundle, packages };
}

export async function loadPrivateKey(options: { key?: string; keyFile?: string }): Promise<string> {
  const key = options.key ?? process.env.CAIRN_PLUGIN_MARKETPLACE_PRIVATE_KEY;
  if (key !== undefined && key.trim() !== "") return key;
  if (options.keyFile === undefined) {
    throw new Error("build requires CAIRN_PLUGIN_MARKETPLACE_PRIVATE_KEY or --key-file");
  }
  return await readFile(options.keyFile, "utf8");
}

export function privateKeyToPublicKey(privateKeyPem: string, keyId: string): PublicKeyFile {
  const parsed = createPrivateKey(privateKeyPem);
  if (parsed.asymmetricKeyType !== "ed25519") throw new Error("signing key must be Ed25519");
  const pem = createPublicKey(parsed).export({ type: "spki", format: "pem" }).toString();
  return { schemaVersion: PUBLIC_KEY_SCHEMA_VERSION, key: { id: keyId, pem } };
}

export async function signCatalog(input: {
  readonly source: CatalogSource;
  readonly privateKey: string;
  readonly root?: string;
  readonly readPackage?: (fileName: string) => Promise<Buffer>;
}): Promise<BuiltCatalog> {
  const { catalog, bundle, packages } = await buildCatalogFromSource(input);
  const publicKey = privateKeyToPublicKey(input.privateKey, input.source.keyId);
  return {
    source: input.source,
    catalog,
    envelope: signedMarketplaceEnvelope(catalog, input.privateKey, input.source.keyId),
    publicKey,
    bundle,
    packages,
  };
}

function parsePublicKeyFile(value: unknown): PublicKeyFile {
  const raw = asRecord(value, "public-key.json");
  if (raw.schemaVersion !== PUBLIC_KEY_SCHEMA_VERSION) throw new Error("unsupported public key schemaVersion");
  const key = asRecord(raw.key, "public key");
  return {
    schemaVersion: 1,
    key: {
      id: asString(key.id, "public key id"),
      pem: asString(key.pem, "public key pem"),
    },
  };
}

export function parseBundleManifest(value: unknown): BundleManifest {
  const raw = asRecord(value, "bundle.json");
  if (raw.schemaVersion !== BUNDLE_SCHEMA_VERSION) throw new Error("unsupported bundle schemaVersion");
  const packages = asRecord(raw.packages, "bundle packages");
  const out: Record<string, string> = {};
  for (const [id, path] of Object.entries(packages)) {
    if (isAbsolute(path as string) || typeof path !== "string" || path.includes("\\") || path.includes("\0")
      || path.split("/").some((part) => part === "" || part === "." || part === "..")) {
      throw new Error(`bundle packages.${id} must be a non-traversing relative POSIX path`);
    }
    if (!path.startsWith("packages/") || !path.endsWith(".tgz")) {
      throw new Error(`bundle packages.${id} must point to packages/*.tgz`);
    }
    out[id] = path;
  }
  return {
    schemaVersion: 1,
    revision: asString(raw.revision, "bundle revision"),
    fetchedAt: asString(raw.fetchedAt, "bundle fetchedAt"),
    packages: out,
  };
}

/** 校验提交的产物：签名、目录内容、每个包的大小/哈希、bundle 映射与源定义一致。 */
export async function verifyPublishedCatalog(input: {
  readonly root?: string;
  readonly sourceText?: string;
  readonly catalogText?: string;
  readonly publicKeyText?: string;
  readonly bundleText?: string;
  readonly packages?: Readonly<Record<string, Buffer>>;
} = {}): Promise<{ catalog: MarketplaceCatalog; bundle: BundleManifest; packages: readonly BuiltPackage[] }> {
  const root = input.root ?? ROOT;
  const source = parseCatalogSource(JSON.parse(input.sourceText ?? await readFile(SOURCE_FILE, "utf8")) as unknown);
  const envelope = JSON.parse(input.catalogText ?? await readFile(CATALOG_FILE, "utf8")) as unknown;
  const publicKey = parsePublicKeyFile(JSON.parse(input.publicKeyText ?? await readFile(PUBLIC_KEY_FILE, "utf8")) as unknown);
  const bundle = parseBundleManifest(JSON.parse(input.bundleText ?? await readFile(BUNDLE_FILE, "utf8")) as unknown);
  const signed = verifyMarketplaceCatalogEnvelope(envelope, [publicKey.key]);
  const readPackage = async (fileName: string): Promise<Buffer> => {
    const provided = input.packages?.[fileName];
    if (provided !== undefined) return provided;
    return await readFile(join(root, "assets", "plugin-marketplace", "packages", fileName));
  };
  const built = await buildCatalogFromSource({ source, root, readPackage });
  if (JSON.stringify(signed) !== JSON.stringify(built.catalog)) {
    throw new Error("signed catalog payload does not match the source definition and packages");
  }
  if (bundle.revision !== signed.revision) throw new Error("bundle revision does not match the signed catalog");
  if (bundle.fetchedAt !== source.generatedAt) throw new Error("bundle fetchedAt does not match generatedAt");
  for (const pkg of built.packages) {
    const mapped = bundle.packages[pkg.id];
    if (mapped === undefined || mapped !== pkg.relativePath) {
      throw new Error(`bundle package path for ${pkg.id} is missing or wrong`);
    }
    const rel = resolve(root, "assets", "plugin-marketplace", mapped);
    const assets = resolve(root, "assets", "plugin-marketplace");
    if (relative(assets, rel).startsWith("..") || isAbsolute(relative(assets, rel))) {
      throw new Error(`bundle package path escapes the assets directory: ${mapped}`);
    }
    const info = await stat(rel);
    if (!info.isFile() || info.size !== pkg.bytes) throw new Error(`bundle package has the wrong size: ${mapped}`);
  }
  if (Object.keys(bundle.packages).length !== built.packages.length) {
    throw new Error("bundle maps packages that are not in the catalog");
  }
  return { catalog: signed, bundle, packages: built.packages };
}


async function writeOutputs(built: BuiltCatalog, root: string): Promise<void> {
  const assets = join(root, "assets", "plugin-marketplace");
  await mkdir(join(assets, "packages"), { recursive: true });
  await writeFile(join(assets, "catalog.json"), JSON.stringify(built.envelope, null, 2) + "\n", "utf8");
  await writeFile(join(assets, "public-key.json"), JSON.stringify(built.publicKey, null, 2) + "\n", "utf8");
  await writeFile(join(assets, "bundle.json"), JSON.stringify(built.bundle, null, 2) + "\n", "utf8");
}

function optionsOf(argv: readonly string[]): { mode: "check" | "build"; keyFile?: string } {
  const out: { mode: "check" | "build"; keyFile?: string } = { mode: "check" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--build") out.mode = "build";
    else if (arg === "--check") out.mode = "check";
    else if (arg === "--key-file" && argv[index + 1] !== undefined) out.keyFile = argv[++index];
    else throw new Error(`unknown or incomplete option: ${arg}`);
  }
  return out;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const options = optionsOf(argv);
  const sourceText = await readFile(SOURCE_FILE, "utf8");
  const source = parseCatalogSource(JSON.parse(sourceText) as unknown);
  if (options.mode === "check") {
    await verifyPublishedCatalog({ sourceText });
    console.log("[plugin-marketplace] PASS: signed catalog, packages, and bundle match the source");
    return;
  }
  for (const plugin of source.plugins) {
    const pluginRoot = resolve(ROOT, plugin.directory);
    const manifest = await parsePluginManifest(pluginRoot);
    if (manifest.version === null) throw new Error(`${plugin.id} has no version`);
    await buildPluginArchive({
      pluginRoot,
      packageId: plugin.id,
      destination: join(PACKAGES_DIR, `${plugin.id}-${manifest.version}.tgz`),
    });
  }
  const privateKey = await loadPrivateKey({ keyFile: options.keyFile });
  if (privateKey.trim() === "") throw new Error("signing key is empty");
  const built = await signCatalog({ source, privateKey });
  if (Buffer.byteLength(JSON.stringify(built.catalog), "utf8") > MAX_MARKETPLACE_PAYLOAD_BYTES) {
    throw new Error("signed catalog payload exceeds the runtime cap");
  }
  await writeOutputs(built, ROOT);
  await verifyPublishedCatalog({ sourceText });
  console.log(`[plugin-marketplace] PASS: wrote ${String(built.packages.length)} signed catalog package(s)`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(`[plugin-marketplace] FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}

export type { CatalogSource, PublicKeyFile };
