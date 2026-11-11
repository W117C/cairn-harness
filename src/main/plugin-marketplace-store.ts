import {
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseBundleManifest, parseBoundedJson, parsePublicKeyFileStrict, BUNDLE_FILE_CAPS } from "./plugin-bundle-manifest";
import { readBodyCapped } from "../net";
import type { MarketplaceCatalogReadout as PublicMarketplaceCatalogReadout } from "./ipc-protocol";
import {
  MAX_MARKETPLACE_PAYLOAD_BYTES,
  verifyMarketplaceCatalogEnvelope,
  type MarketplaceCatalog,
  type MarketplacePublicKey,
} from "../agent/plugins/marketplace";

const REFRESH_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = Math.ceil((MAX_MARKETPLACE_PAYLOAD_BYTES * 4) / 3) + 16 * 1024;
const MAX_CACHE_BYTES = 768 * 1024;
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CACHE_FILE = "catalog.json";

export interface MarketplaceSourceConfig {
  readonly catalogUrl: string | null;
  readonly publicKeys: readonly MarketplacePublicKey[];
  readonly configProblem?: string;
}

export interface MarketplaceCacheOptions {
  readonly dir: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly bundleDir?: string | null;
  readonly env?: NodeJS.ProcessEnv;
}

export interface MarketplaceCatalogReadout {
  readonly status: "ready" | "unavailable";
  readonly origin: "live" | "cache" | "bundle" | "none";
  readonly catalog: MarketplaceCatalog | null;
  /** 仅 origin=bundle 时有值：当前签名目录 revision，用于绑定离线包来源。 */
  readonly bundleRevision?: string;
  /** 仅 origin=bundle 时有值：entryId → 资源根内的相对包路径（不经过 renderer）。 */
  readonly bundlePackages?: Readonly<Record<string, string>>;
  readonly fetchedAt: string | null;
  readonly expiresAt: string | null;
  readonly stale: boolean;
  readonly note?: string;
}

export interface MarketplaceBundleOptions {
  /** assets/plugin-marketplace 的绝对路径；null = 没有随包目录。 */
  readonly dir: string | null;
  readonly now?: () => number;
}

export interface MarketplaceBundleReadout {
  readonly status: "ready" | "unavailable";
  readonly catalog: MarketplaceCatalog | null;
  readonly revision: string | null;
  readonly packagePaths: Readonly<Record<string, string>>;
  readonly fetchedAt: string | null;
  readonly expiresAt: string | null;
  readonly stale: boolean;
  /** 内部绑定信息，不会经 IPC 暴露到 renderer。 */
  readonly bundleRevision?: string;
  readonly bundlePackages?: Readonly<Record<string, string>>;
  readonly note?: string;
}

interface CacheRecord {
  readonly schemaVersion: 1;
  readonly fetchedAt: string;
  readonly envelope: unknown;
}

interface VerifiedCache {
  readonly catalog: MarketplaceCatalog;
  readonly fetchedAt: string;
  readonly fetchedAtMillis: number;
}

interface ReadCacheResult {
  readonly cache: VerifiedCache | null;
  readonly problem: string | null;
}

function option(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function validHttpsUrl(value: string, label: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
      return `${label} 必须是 HTTPS 地址且不能包含凭据`;
    }
    return null;
  } catch {
    return `${label} 不是合法 URL`;
  }
}

export function marketplaceSourceConfigFromEnv(env: NodeJS.ProcessEnv): MarketplaceSourceConfig {
  const catalogUrl = option(env.CAIRN_PLUGIN_MARKETPLACE_URL);
  const keysRaw = option(env.CAIRN_PLUGIN_MARKETPLACE_KEYS_JSON);
  if (keysRaw === null) return { catalogUrl, publicKeys: [] };

  try {
    const parsed = JSON.parse(keysRaw) as unknown;
    if (!Array.isArray(parsed)) {
      return { catalogUrl, publicKeys: [], configProblem: "CAIRN_PLUGIN_MARKETPLACE_KEYS_JSON 必须是数组" };
    }
    const keys: MarketplacePublicKey[] = [];
    for (const [index, value] of parsed.entries()) {
      if (
        typeof value !== "object" || value === null || Array.isArray(value)
        || typeof (value as Record<string, unknown>).id !== "string"
        || typeof (value as Record<string, unknown>).pem !== "string"
      ) {
        return {
          catalogUrl,
          publicKeys: [],
          configProblem: `CAIRN_PLUGIN_MARKETPLACE_KEYS_JSON[${String(index)}] 必须包含字符串 id 与 pem`,
        };
      }
      keys.push({
        id: ((value as Record<string, unknown>).id as string).trim(),
        pem: (value as Record<string, unknown>).pem as string,
      });
    }
    return { catalogUrl, publicKeys: keys };
  } catch (err) {
    return {
      catalogUrl,
      publicKeys: [],
      configProblem: `CAIRN_PLUGIN_MARKETPLACE_KEYS_JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function configurationProblem(config: MarketplaceSourceConfig): string | null {
  if (config.configProblem !== undefined) return config.configProblem;
  if (config.catalogUrl === null) return "插件市场目录未配置（缺少 CAIRN_PLUGIN_MARKETPLACE_URL）";
  const urlProblem = validHttpsUrl(config.catalogUrl, "插件市场目录地址");
  if (urlProblem !== null) return urlProblem;
  if (config.publicKeys.length === 0) {
    return "插件市场目录未配置签名公钥（缺少 CAIRN_PLUGIN_MARKETPLACE_KEYS_JSON）";
  }
  if (new Set(config.publicKeys.map((key) => key.id)).size !== config.publicKeys.length) {
    return "插件市场签名公钥 id 重复";
  }
  for (const key of config.publicKeys) {
    if (key.id.trim() === "" || key.pem.trim() === "") return "插件市场签名公钥 id 与 PEM 不能为空";
  }
  return null;
}

function unavailable(note: string): MarketplaceCatalogReadout {
  return {
    status: "unavailable",
    origin: "none",
    catalog: null,
    fetchedAt: null,
    expiresAt: null,
    stale: false,
    note,
  };
}

function unavailableBundle(note: string): MarketplaceBundleReadout {
  return {
    status: "unavailable",
    catalog: null,
    revision: null,
    packagePaths: {},
    fetchedAt: null,
    expiresAt: null,
    stale: false,
    note,
  };
}

function readBounded(path: string, cap: number, label: string): { text: string } | { problem: string } {
  try {
    const buf = readFileSync(path);
    if (buf.length > cap) return { problem: `${label}超过 ${String(cap)} 字节上限` };
    return { text: buf.toString("utf8") };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { problem: `${label}缺失` };
    return { problem: `${label}读取失败：${error instanceof Error ? error.message : String(error)}` };
  }
}

/** 随包目录必须经同一套 Ed25519 验签与 parseMarketplaceCatalog；坏文件不折叠成空目录。 */
export function loadMarketplaceBundle(opts: MarketplaceBundleOptions): MarketplaceBundleReadout {
  if (opts.dir === null) return unavailableBundle("随包插件目录未提供");
  const now = opts.now?.() ?? Date.now();
  const files = {
    catalog: readBounded(join(opts.dir, "catalog.json"), BUNDLE_FILE_CAPS.catalog, "随包签名目录"),
    key: readBounded(join(opts.dir, "public-key.json"), BUNDLE_FILE_CAPS.key, "随包公钥"),
    bundle: readBounded(join(opts.dir, "bundle.json"), BUNDLE_FILE_CAPS.bundle, "随包目录清单"),
  };
  const problems = Object.values(files).filter((file): file is { problem: string } => "problem" in file);
  if (problems.length > 0) return unavailableBundle(`随包插件目录损坏：${problems.map((p) => p.problem).join("；")}`);
  try {
    const envelope = parseBoundedJson((files.catalog as { text: string }).text, BUNDLE_FILE_CAPS.catalog, "随包签名目录");
    const key = parsePublicKeyFileStrict(parseBoundedJson((files.key as { text: string }).text, BUNDLE_FILE_CAPS.key, "随包公钥"));
    const bundle = parseBundleManifest(parseBoundedJson((files.bundle as { text: string }).text, BUNDLE_FILE_CAPS.bundle, "随包目录清单"));
    const catalog = verifyMarketplaceCatalogEnvelope(envelope, [key]);
    if (catalog.revision !== bundle.revision) throw new Error("目录清单 revision 与已签名目录不一致");
    const ids = new Set(catalog.entries.map((entry) => entry.id));
    for (const id of Object.keys(bundle.packages)) {
      if (!ids.has(id)) throw new Error(`目录清单包含未签名插件包：${id}`);
    }
    for (const entry of catalog.entries) {
      if (bundle.packages[entry.id] === undefined) throw new Error(`目录清单缺少插件包：${entry.id}`);
    }
    const stale = Date.parse(catalog.expiresAt) <= now;
    const notes = ["随包目录"];
    if (stale) notes.unshift("随包目录已过期");
    return {
      status: "ready",
      catalog,
      revision: catalog.revision,
      packagePaths: bundle.packages,
      fetchedAt: bundle.fetchedAt,
      expiresAt: catalog.expiresAt,
      stale,
      note: notes.join("；"),
    };
  } catch (error) {
    return unavailableBundle(`随包插件目录损坏：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 跨 IPC 前剥掉主进程私有的离线包来源绑定字段；结构复制，不靠 JSON 往返。 */
export function publicMarketplaceReadout(
  readout: MarketplaceCatalogReadout,
): PublicMarketplaceCatalogReadout {
  const publicReadout: PublicMarketplaceCatalogReadout = {
    status: readout.status,
    origin: readout.origin,
    catalog: readout.catalog,
    fetchedAt: readout.fetchedAt,
    expiresAt: readout.expiresAt,
    stale: readout.stale,
    ...(readout.note === undefined ? {} : { note: readout.note }),
  };
  return publicReadout;
}

function explicitEnvironmentConfigured(env: NodeJS.ProcessEnv): boolean {
  return option(env.CAIRN_PLUGIN_MARKETPLACE_URL) !== null
    || option(env.CAIRN_PLUGIN_MARKETPLACE_KEYS_JSON) !== null;
}

export function shouldUseMarketplaceBundle(env: NodeJS.ProcessEnv = {}): boolean {
  return !explicitEnvironmentConfigured(env);
}

function readCache(dir: string, keys: readonly MarketplacePublicKey[]): ReadCacheResult {
  const path = join(dir, CACHE_FILE);
  let raw: string;
  try {
    const buf = readFileSync(path);
    if (buf.length > MAX_CACHE_BYTES) {
      return { cache: null, problem: `本地缓存超过 ${String(MAX_CACHE_BYTES)} 字节上限` };
    }
    raw = buf.toString("utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { cache: null, problem: null };
    return { cache: null, problem: `本地缓存读取失败：${err instanceof Error ? err.message : String(err)}` };
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("缓存必须是对象");
    }
    const record = parsed as Record<string, unknown>;
    if (record.schemaVersion !== 1) throw new Error("不支持当前缓存结构版本");
    if (typeof record.fetchedAt !== "string") throw new Error("缓存缺少 fetchedAt");
    const fetchedAtMillis = Date.parse(record.fetchedAt);
    if (!Number.isFinite(fetchedAtMillis)) throw new Error("缓存 fetchedAt 非法");
    const catalog = verifyMarketplaceCatalogEnvelope(record.envelope, keys);
    return {
      cache: { catalog, fetchedAt: record.fetchedAt, fetchedAtMillis },
      problem: null,
    };
  } catch (err) {
    return { cache: null, problem: `本地缓存损坏：${err instanceof Error ? err.message : String(err)}` };
  }
}

function cacheRecord(fetchedAt: string, envelope: unknown): CacheRecord {
  return { schemaVersion: 1, fetchedAt, envelope };
}

function catalogExpiredAt(catalog: MarketplaceCatalog, at: number): boolean {
  return Date.parse(catalog.expiresAt) <= at;
}

function cacheStaleAt(cache: VerifiedCache, at: number, maxAgeMs: number): boolean {
  const age = at - cache.fetchedAtMillis;
  return age < 0 || age > maxAgeMs || catalogExpiredAt(cache.catalog, at);
}

function writeCache(dir: string, fetchedAt: string, envelope: unknown): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, CACHE_FILE);
  const temp = `${path}.${String(process.pid)}.${String(Date.now())}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(cacheRecord(fetchedAt, envelope)), { encoding: "utf8", mode: 0o600 });
    renameSync(temp, path);
  } catch (err) {
    try { unlinkSync(temp); } catch { /* best-effort cleanup */ }
    throw err;
  }
}

async function refresh(
  config: MarketplaceSourceConfig,
  fetchImpl: typeof fetch,
): Promise<{ envelope: unknown; catalog: MarketplaceCatalog } | { error: string }> {
  try {
    const response = await fetchImpl(config.catalogUrl as string, {
      redirect: "manual",
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
    if (response.status >= 300 && response.status < 400) {
      return { error: `插件市场目录返回重定向 ${String(response.status)}（不跟随）` };
    }
    if (!response.ok) return { error: `插件市场目录 HTTP ${String(response.status)}` };
    const body = await readBodyCapped(response, MAX_RESPONSE_BYTES);
    if (body.capped) {
      return { error: `插件市场目录超过 ${String(MAX_RESPONSE_BYTES)} 字节上限` };
    }
    let envelope: unknown;
    try {
      envelope = JSON.parse(body.text);
    } catch {
      return { error: "插件市场目录不是合法 JSON" };
    }
    const catalog = verifyMarketplaceCatalogEnvelope(envelope, config.publicKeys);
    return { envelope, catalog };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export async function loadPluginMarketplaceCatalog(
  input: { refresh?: "never" | "auto" | "force"; maxAgeMs?: number },
  config: MarketplaceSourceConfig,
  opts: MarketplaceCacheOptions,
): Promise<MarketplaceCatalogReadout> {
  const now = opts.now?.() ?? Date.now();
  const maxAgeMs = input.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const refreshMode = input.refresh ?? "never";
  const configProblem = configurationProblem(config);
  if (configProblem === null) {
    return await loadRemoteMarketplaceCatalog(input, config, opts, now, maxAgeMs, refreshMode);
  }
  if (!shouldUseMarketplaceBundle(opts.env)) return unavailable(configProblem);
  const bundled = loadMarketplaceBundle({ dir: opts.bundleDir ?? null, now: opts.now });
  if (bundled.status !== "ready" || bundled.catalog === null) {
    return unavailable(`${configProblem}；${bundled.note ?? "随包目录不可用"}`);
  }
  const notes = [bundled.note].filter((note): note is string => note !== undefined);
  return {
    status: "ready",
    origin: "bundle",
    catalog: bundled.catalog,
    bundleRevision: bundled.revision ?? undefined,
    bundlePackages: bundled.packagePaths,
    fetchedAt: bundled.fetchedAt,
    expiresAt: bundled.expiresAt,
    stale: bundled.stale,
    ...(notes.length > 0 ? { note: notes.join("；") } : {}),
  };
}

async function loadRemoteMarketplaceCatalog(
  input: { refresh?: "never" | "auto" | "force"; maxAgeMs?: number },
  config: MarketplaceSourceConfig,
  opts: MarketplaceCacheOptions,
  now: number,
  maxAgeMs: number,
  refreshMode: "never" | "auto" | "force",
): Promise<MarketplaceCatalogReadout> {
  const cachedResult = readCache(opts.dir, config.publicKeys);
  const cached = cachedResult.cache;
  const notes: string[] = [];
  if (cachedResult.problem !== null) notes.push(cachedResult.problem);

  const shouldRefresh = refreshMode === "force"
    || (refreshMode === "auto" && (cached === null || cacheStaleAt(cached, now, maxAgeMs)));
  let readAt = now;
  if (shouldRefresh) {
    const got = await refresh(config, opts.fetchImpl ?? fetch);
    readAt = opts.now?.() ?? Date.now();
    if ("catalog" in got) {
      const stale = catalogExpiredAt(got.catalog, readAt);
      if (stale && cached !== null && !cacheStaleAt(cached, readAt, maxAgeMs)) {
        notes.push("刷新返回的目录已过期，保留较新的已验证缓存");
      } else {
        const fetchedAt = new Date(readAt).toISOString();
        try {
          writeCache(opts.dir, fetchedAt, got.envelope);
        } catch (err) {
          notes.push(`缓存写入失败（不影响本次使用）：${err instanceof Error ? err.message : String(err)}`);
        }
        if (stale) notes.push("刷新返回的目录已过期");
        return {
          status: "ready",
          origin: "live",
          catalog: got.catalog,
          fetchedAt,
          expiresAt: got.catalog.expiresAt,
          stale,
          ...(notes.length > 0 ? { note: notes.join("；") } : {}),
        };
      }
    } else {
      notes.push(`刷新失败：${got.error}`);
    }
  } else if (refreshMode === "auto" && cached !== null) {
    notes.push("缓存仍新鲜，未刷新");
  }

  if (cached !== null) {
    const stale = cacheStaleAt(cached, readAt, maxAgeMs);
    if (stale) notes.unshift("使用已过期的已验证缓存");
    return {
      status: "ready",
      origin: "cache",
      catalog: cached.catalog,
      fetchedAt: cached.fetchedAt,
      expiresAt: cached.catalog.expiresAt,
      stale,
      ...(notes.length > 0 ? { note: notes.join("；") } : {}),
    };
  }

  notes.push("没有已验证的插件市场目录缓存");
  return unavailable(notes.join("；"));
}
