// 全局搜索表单（2026-12-09 业主裁「不需要我批准，并且做出全局的」）：
// 非敏感配置（服务商/服务地址/允许本机端点）只存全局 settings.json 的 `search` 字段；
// API Key 复用已装配的 safeStorage 后端，按「服务商+端点」的全局作用域存一份。
// 不再绑工作区：没打开项目也能配、所有项目共用。历史按项目存的密钥只读不写——
// 读取序是 env → 全局 → 历史按项目，保存一次全局配置后就迁到全局作用域。
// 项目里 `.agent/config.json` 的旧 `search` 只在全局未配时作回退（见 agent-runner）。
import { getPluginSecret, pluginSecretBackend, putPluginSecret } from "../agent/plugins/secrets";
import {
  globalSearchSecretId, makeWebSearch, parseSearchConfig, searchApiKey, searchKeyEnv, searchSecretId,
  type SearchConfig, type SearchProvider, type WebSearchDeps,
} from "../tools/web-search";
import { isBlankWorkspace } from "../app-data";
import type { SearchSettingsInput, SearchSettingsSaveResult, SearchSettingsSnapshot, SearchSettingsTestResult } from "./ipc-protocol";
import { assertSettingsWritableForSearch, globalSearchConfig, store } from "./settings-handlers";
import { isRecord } from "../is-record";

const SECRET_OWNER = "web-search";
const isProvider = (v: unknown): v is SearchProvider => ["searxng", "brave", "tavily", "custom", "html"].includes(String(v));
const message = (error: unknown): string => error instanceof SettingsError ? error.message : "搜索设置操作失败，请检查文件权限或系统安全存储后重试";
class SettingsError extends Error {}

/** 只校验结构和 URL，不解析 DNS、不请求端点。网络边界由实际检索的既有闸执行。 */
function normalize(input: SearchSettingsInput): SearchConfig {
  if (!isRecord(input) || typeof input.enabled !== "boolean" || !isProvider(input.provider) ||
    typeof input.endpoint !== "string" || typeof input.allowLocalEndpoint !== "boolean" ||
    (input.clearApiKey !== undefined && typeof input.clearApiKey !== "boolean") ||
    (input.apiKey !== undefined && (typeof input.apiKey !== "string" || input.apiKey.length > 4096 || /[\r\n]/u.test(input.apiKey)))) {
    throw new SettingsError("搜索设置格式无效，请重新选择服务并填写地址");
  }
  const cfg = parseSearchConfig({ ...input, enabled: true });
  if (cfg === null) {
    if (!input.enabled && input.endpoint.trim() === "" && !input.apiKey?.trim()) return { provider: input.provider, endpoint: "", ...(input.allowLocalEndpoint ? { allowLocalEndpoint: true } : {}) };
    throw new SettingsError("请填写搜索服务的 HTTP(S) 地址");
  }
  if (cfg.endpoint.length > 4096) throw new SettingsError("搜索服务地址过长");
  let url: URL;
  try { url = new URL(cfg.endpoint); } catch { throw new SettingsError("搜索服务地址无效，请填写完整的 HTTP(S) 地址"); }
  if (!["http:", "https:"].includes(url.protocol)) throw new SettingsError("搜索服务地址仅支持 HTTP(S)");
  if (url.username || url.password) throw new SettingsError("服务地址不能含用户名或密码；请使用 API Key 输入框");
  for (const name of url.searchParams.keys()) {
    if (/^(?:api[-_]?key|key|(?:access[-_]?)?token|authorization|password|secret)$/iu.test(name)) {
      throw new SettingsError("服务地址不能含密钥参数；请将密钥填入 API Key 输入框");
    }
  }
  url.hash = "";
  return { ...cfg, endpoint: url.href.replaceAll("%7Bquery%7D", "{query}") };
}

/** 某个端点当前有没有可用密钥：env → 全局 → 历史按项目（只读）。`workspace` 可空（没打开项目）。 */
async function keyStatus(workspace: string | null, cfg: SearchConfig): Promise<{ hasKey: boolean; keySource: SearchSettingsSnapshot["keySource"] }> {
  const env = process.env[searchKeyEnv(cfg.provider)]?.trim();
  if (env) return { hasKey: true, keySource: "environment" };
  if (cfg.endpoint !== "") {
    const stored = (await getPluginSecret(SECRET_OWNER, globalSearchSecretId(cfg)))?.trim();
    if (stored) return { hasKey: true, keySource: "stored" };
    if (workspace !== null) {
      const legacy = (await getPluginSecret(SECRET_OWNER, searchSecretId(workspace, cfg)))?.trim();
      if (legacy) return { hasKey: true, keySource: "stored" };
    }
  }
  return { hasKey: false, keySource: "none" };
}

export async function getSearchSettings(workspace?: string | null): Promise<SearchSettingsSnapshot> {
  const base: SearchSettingsSnapshot = {
    workspace: workspace ?? "", enabled: false, provider: "searxng", endpoint: "", allowLocalEndpoint: false,
    hasKey: false, keySource: "none", secureStorageAvailable: pluginSecretBackend()?.isAvailable() === true,
  };
  try {
    const settings = await store().get();
    const raw = settings.search;
    const configured = globalSearchConfig(settings) !== null;
    const cfg: SearchConfig = {
      provider: raw.provider, endpoint: raw.endpoint,
      ...(raw.allowLocalEndpoint ? { allowLocalEndpoint: true } : {}),
    };
    const { hasKey, keySource } = await keyStatus(isBlankWorkspace(workspace) ? null : workspace!, cfg);
    return {
      ...base, enabled: raw.enabled && configured, provider: raw.provider, endpoint: raw.endpoint,
      allowLocalEndpoint: raw.allowLocalEndpoint, hasKey, keySource,
    };
  } catch (error) { return { ...base, error: message(error) }; }
}

export async function saveSearchSettings(workspace: string | null | undefined, input: SearchSettingsInput): Promise<SearchSettingsSaveResult> {
  const ws = workspace ?? "";
  try {
    const cfg = normalize(input);
    // 先确认全局设置文件本身可写（坏 JSON / 未来版本 / 不可读 ⇒ fail-closed）。必须在这一步
    // 之前拒绝：store().set() 会拿默认值覆盖坏文件、且密钥已先写进钥匙串——顺序反了就会
    // 既洗掉用户原文、又留下找不到配置的孤儿密钥。
    try { await assertSettingsWritableForSearch(); } catch (error) {
      throw new SettingsError(error instanceof Error ? `全局设置文件不可用，未保存搜索配置：${error.message}` : "全局设置文件不可用，未保存搜索配置");
    }
    const id = globalSearchSecretId(cfg);
    const changeKey = input.clearApiKey === true || Boolean(input.apiKey?.trim());
    let previous: string | null = null;
    if (changeKey) {
      if (pluginSecretBackend()?.isAvailable() !== true) throw new SettingsError("系统安全存储不可用，无法保存或清除 API Key；不会保存明文密钥");
      previous = await getPluginSecret(SECRET_OWNER, id);
      try {
        const r = await putPluginSecret(SECRET_OWNER, id, input.clearApiKey === true ? "" : input.apiKey!.trim());
        if (!r.ok) throw new Error("secure key save rejected");
      } catch { throw new SettingsError("API Key 安全保存失败，请解锁系统钥匙串后重试；配置未更改"); }
    }
    try {
      await store().set({
        search: {
          enabled: input.enabled, provider: cfg.provider ?? input.provider, endpoint: cfg.endpoint,
          allowLocalEndpoint: input.allowLocalEndpoint,
        },
      });
    } catch (error) {
      if (changeKey) await putPluginSecret(SECRET_OWNER, id, previous ?? "").catch(() => undefined);
      throw new SettingsError(error instanceof Error ? `搜索设置保存失败：${error.message}` : "搜索设置保存失败");
    }
    return { ok: true, settings: await getSearchSettings(ws) };
  } catch (error) { return { ok: false, error: message(error) }; }
}

function isLocalOrPrivateEndpoint(endpoint: string): boolean {
  try {
    const h = new URL(endpoint).hostname.replace(/^\[|\]$/gu, "").toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".local")
      || h.startsWith("127.") || h.startsWith("10.") || h.startsWith("192.168.")
      || /^172\.(?:1[6-9]|2\d|3[01])\./u.test(h);
  } catch {
    return false;
  }
}

/** 保留基础错误文本（含「有效的检索结果 JSON」等判据锚点），追加本机/SearXNG 分类排查提示。 */
export function formatSearchTestError(cfg: SearchConfig, rawError: string): string {
  const hints: string[] = [];
  if (cfg.allowLocalEndpoint !== true && (isLocalOrPrivateEndpoint(cfg.endpoint) || /回环|私网|保留|loopback|private/iu.test(rawError))) {
    hints.push("（自托管本机/局域网服务请开启「允许本机或局域网服务」allowLocalEndpoint）");
  }
  if (cfg.provider === "searxng" && (rawError.includes("403") || rawError.includes("有效的检索结果 JSON"))) {
    hints.push("（SearXNG 请确认 settings.yml 的 search.formats 同时包含 html 与 json，且本机调试未触发 limiter 拦截）");
  }
  return hints.length > 0 ? rawError + hints.join("") : rawError;
}

/** 显式调用才有一次真实 query；不会为了验证先请求 /health 或 /models。 */
export async function testSearchSettings(workspace: string | null | undefined, input?: SearchSettingsInput, deps: WebSearchDeps = {}): Promise<SearchSettingsTestResult> {
  const started = performance.now();
  const result = (ok: boolean, resultCount: number, error?: string): SearchSettingsTestResult => ({ ok, elapsedMs: Math.round(performance.now() - started), resultCount, ...(error ? { error } : {}) });
  try {
    let cfg: SearchConfig | null;
    if (input !== undefined) {
      cfg = normalize(input);
      if (!input.enabled) throw new SettingsError("请先启用联网搜索，再测试连接");
    } else {
      cfg = globalSearchConfig(await store().get());
    }
    if (cfg === null) throw new SettingsError("请先选择搜索服务并填写服务地址");
    const ws = workspace ?? "";
    const key = input?.clearApiKey === true ? null : input?.apiKey?.trim() || await searchApiKey(ws, cfg);
    const storedFakeIp = await store().get().then((s) => s.allowProxyFakeIp === true).catch(() => false);
    let count = 0;
    const tool = makeWebSearch({
      ...deps,
      config: cfg,
      apiKey: key,
      requireResults: true,
      allowProxyFakeIp: deps.allowProxyFakeIp ?? (() => storedFakeIp),
      onResults: (n) => { count = n; },
    });
    const response = await tool.run({ query: "Cairn search connection test" }, { workspace: ws });
    if (response.ok) return result(true, count);
    const redacted = key ? response.output.replaceAll(key, "[redacted]") : response.output;
    return result(false, 0, formatSearchTestError(cfg, redacted));
  } catch (error) { return result(false, 0, message(error)); }
}
