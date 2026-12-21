// LSP 框架（M2a 任务 5/6）：读 .agent/lsp.json（"lsp": false 或缺省 = 全局关闭）。
// 客户端用 vscode-languageserver-protocol 的 JSON-RPC 层（不手搓帧）；
// 懒启动、按 (root, serverID) 复用、in-flight 去重、失败进 broken 集合不再重试；
// read_file 命中源码时后台预热（prefetchLsp，尽力而为零阻塞）。
// 对外一律 1-based 行列，内部转 LSP 的 0-based。
import { mkdir, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { statSync as stat } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { projectAgentPath } from "../app-data";
import { processLiveness, type ProcessLiveness } from "../process-liveness";
import { writeFileAtomic } from "../atomic-write";
import { fileURLToPath, pathToFileURL } from "node:url";
import { killGroup, sanitizedEnv } from "./process.js";
import { TrustStore, type TrustState } from "../agent/plugins/trust";
import type {
  AbstractCancellationTokenSource,
  CancellationToken,
  ClientCapabilities,
  Diagnostic,
  DocumentSymbol,
  Location,
  ProtocolConnection,
  PublishDiagnosticsParams,
  ServerCapabilities,
  StreamMessageWriter,
  SymbolInformation,
  SymbolKind,
} from "vscode-languageserver-protocol/node";

type LspProtocolModule = typeof import("vscode-languageserver-protocol/node");
let lspProtocolPromise: Promise<LspProtocolModule> | null = null;
function loadLspProtocol(): Promise<LspProtocolModule> {
  if (lspProtocolPromise === null) {
    lspProtocolPromise = import("vscode-languageserver-protocol/node");
  }
  return lspProtocolPromise;
}

const LSP_DIAGNOSTIC_ERROR = 1; // DiagnosticSeverity.Error
const LSP_METHOD_PUBLISH_DIAGNOSTICS = "textDocument/publishDiagnostics";
const LSP_METHOD_DID_OPEN = "textDocument/didOpen";
const LSP_METHOD_DID_CLOSE = "textDocument/didClose";
const LSP_METHOD_DID_CHANGE = "textDocument/didChange";
const LSP_METHOD_SHUTDOWN = "shutdown";
const LSP_METHOD_EXIT = "exit";
const LSP_METHOD_WORKSPACE_SYMBOL = "workspace/symbol";
const LSP_METHOD_DEFINITION = "textDocument/definition";
const LSP_METHOD_IMPLEMENTATION = "textDocument/implementation";
const LSP_METHOD_REFERENCES = "textDocument/references";
const LSP_METHOD_HOVER = "textDocument/hover";
const LSP_METHOD_DOCUMENT_SYMBOL = "textDocument/documentSymbol";

/** 仅在单测直接 new LspClient(child, mockConn, ...) 未经 startClient 注入协议模块时使用。 */
function localCancellationTokenSource(): AbstractCancellationTokenSource {
  let cancelled = false;
  const listeners = new Set<(e: unknown) => unknown>();
  const token: CancellationToken = {
    get isCancellationRequested() { return cancelled; },
    onCancellationRequested(listener) {
      if (cancelled) {
        listener(undefined);
        return { dispose() {} };
      }
      listeners.add(listener);
      return { dispose() { listeners.delete(listener); } };
    },
  };
  return {
    token,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      for (const listener of [...listeners]) listener(undefined);
      listeners.clear();
    },
    dispose() {
      listeners.clear();
    },
  };
}
import { assertRealContainment, resolveInWorkspace, ToolError, type Tool, type ToolContext, type ToolResult } from "./base.js";
import { byteCapNotice } from "./cap-notice.js";
import { headWithinBytes } from "./output-ring.js";

export interface LspServerConfig {
  command: string;
  args?: string[];
  extensions: string[];
  /** 扩展名 → LSP `languageId` 的显式映射（CC 的 `extensionToLanguage`，字段名向 CC 对齐 §9.8）。
   *  **为什么必须有这一格**：`didOpen` 的 `languageId` 是服务器判断「这是什么语言」的唯一线索。
   *  此前它被硬编码成「`.ts/.tsx/.js/.jsx/.mjs/.cjs` ⇒ `typescript`，其余一律 `plaintext`」——
   *  于是配一个 Python/Go/Rust 的 server（pyright / gopls / rust-analyzer）时，文件以 `plaintext`
   *  送进去：真服务器要么拒绝、要么返回空。**六操作全静默失效，且没有任何一处出声。**
   *  缺省 undefined = 走 `defaultLanguageId`（旧的 TS 启发式，存量配置行为不变）。 */
  extensionToLanguage?: Record<string, string>;
  /** CC 的 initializationOptions：原样进 InitializeParams（§9.8 的字段映射，不是收下即丢的装饰）。 */
  initializationOptions?: Record<string, unknown>;
  /** §9.8 `diagnostics.enabled`：显式 false ⇒ 该 server 不参与写后诊断回流（六操作照旧可用）。
   *  缺省 undefined = 开（与 §9.8「diagnostics 默认 true」一致）。 */
  diagnosticsEnabled?: boolean;
  /** 原始 `.agent/lsp.json` / 插件里的嵌套 `diagnostics`（装载时会摊平到 `diagnosticsEnabled` /
   *  `diagnosticsMaxPerFile`；这里保留只为读取，运行时只用摊平字段）。 */
  diagnostics?: { enabled?: boolean; maxPerFile?: number };
  /** initialize 超时（毫秒）。缺省 8000；小于 100 的值按缺省（防 5ms 这类把服务器一律判死）。 */
  startupTimeout?: number;
  /** 崩溃后是否允许惰性重启（下一次调用时重起，最多 LSP_MAX_RESTARTS 次）；缺省 false。 */
  restartOnCrash?: boolean;
  /** 每文件最多回流的 ERROR 条数（1..200）；缺省 20。 */
  diagnosticsMaxPerFile?: number;
}

export interface LspConfig {
  enabled: boolean;
  servers: Record<string, LspServerConfig>;
}

/**
 * 插件贡献的 LSP server（§9.8 承诺的三个激活面里此前缺的那第三条：`.lsp.json` 装载、面板计数，
 * 但运行时从不读它 ⇒ 面板报的数字在撒谎）。作用域按 workspace 分键，与 clients/broken 同一套模块级键。
 *
 * 两条不越权的口径：
 * ① **总开关仍是宿主的**——`.agent/lsp.json` 缺省或 `{"lsp": false}` 时这里登记了也不生效；
 *    插件只能往已经打开的面上加服务器，不能替用户把 LSP 打开（server.command = 任意可执行文件）。
 * ② **同扩展先注册者胜出**（CC first-registered-wins，防同一扩展起两个 server），
 *    且宿主文件里的同名 id 永远压过插件的。
 */
const pluginServers = new Map<string, Record<string, LspServerConfig>>();
// 配置对象保留来源，防止撤回后仍从旧快照启动插件进程。
const pluginConfigs = new WeakSet<LspServerConfig>();

const wsKey = (workspace: string): string => resolve(workspace);

/* ---- #58 第二半（2026-10-05）：`.agent/lsp.json` 的 command 进**内容指纹信任门** ----
 * 上一笔（`fb76517e`）把 lsp 抬成 high 风险并包了 gatedTool，堵的是「模型自己动手改那份配置」与
 * 「每一次 lsp 调用都出卡」。**克隆即携带那条路它堵不住**：模型根本不用动手，配置跟着 clone 一起到，
 * 而任何一次 lsp 调用就按它起进程（现读 `startClient` 里 `spawn(server.command, …)` 之前零信任判定）。
 * 这与 S3 的 verify 信任闸**同源**（见 `src/agent/verify.ts` 的 `createVerifyHook` 信任闸那段），口径刻意一致。
 *
 * 为什么是「指纹信任门」而不是「再抬一次风险等级」：
 * · 风险等级管的是「这次调用要不要问人」，而 lsp 在只读档就要用（`tests/write-face.test.ts`
 *   钉着「lsp 不算改盘」那条裁决，`fb76517e` 特意没有推翻它）——把只读档的 LSP 削掉不是修法。
 * · `server.command` 的真实危险是**仓库内容决定宿主执行什么**，而内容指纹绑的正是这个内容面。
 *   复用插件那只门（`TrustStore`）＝不为 lsp 造第二套信任语义。
 *
 * 口径四条：
 * ① 键＝`<lsp.json 绝对路径>@<内容指纹>`——**按文件内容**而不是按 workspace 目录：
 *    同一份 lsp.json 改了 command 就是新内容 ⇒ 重新出卡（这正是要拦的那件事）。
 * ② 未记录 ⇒ pending ⇒ 拒绝起进程并点名（fail-closed；未授权不在自动面里执行）。
 * ③ 指纹取不到（文件读不到／超单文件帽）⇒ 按 pending 处理，**不静默放行**。
 * ④ **调用方断言**：自己拥有该仓库的调用方（判卷／gym／基准，跑的都是仓内 fixture）经
 *    `setLspTrustedRepos` 显式声明——那是**调用方的断言，不是缺省**，与 `trustedRepo` 同一口径。
 *    它不是例外分支（那等于开后门），而是与 ①② 同一层级的第三个信任来源。
 */

/** lsp 信任条目的键。与插件门同一套 `<abs>@<fp>` 形状，但**存在各自的文件里**——
 * lsp 的信任不该顺带授予插件，反之亦然（两面是两个执行面）。导出供判卷核对条目形状。 */
export const lspTrustKey = (absConfig: string, fp: string): string => absConfig + "@" + fp;

/** 宿主可注入的信任存储（缺省＝工作区内的 `.agent/lsp-trust.json`，与插件那份同目录、不同文件）。 */
let lspTrustFile: string | null = null;

/** 调用方断言的「这个工作区我拥有」集合（按解析后的 workspace 键）。 */
const lspTrustedRepos = new Set<string>();

/** 宿主装配时指定 lsp 信任文件；不调就用缺省。 */
export function setLspTrustFile(file: string | null): void {
  lspTrustFile = file;
}

/** 调用方断言：这个工作区由我拥有，其 `.agent/lsp.json` 的 command 可直接执行（与 `trustedRepo` 同一口径）。
 * 判卷与基准用它；**产品路径不调它**——产品路径要么经用户授权（`decideLspConfigTrust`），要么被拦。 */
export function setLspTrustedRepos(paths: Iterable<string>): void {
  lspTrustedRepos.clear();
  for (const p of paths) lspTrustedRepos.add(resolve(p));
}

const defaultLspTrustFile = (root: string): string => projectAgentPath(root, "lsp-trust.json");

/** 单文件内容指纹（截到 32 位，与插件门同形）。读不到或超单文件帽 ⇒ 空串（＝取不到，调用方按 fail-closed 处理）。 */
const lspContentFingerprint = (absConfig: string): string => {
  let raw: string;
  try {
    if (stat(absConfig).size > 512 * 1024) return ""; // 与插件门 FP_MAX_FILE_BYTES 同帽：撑过帽的内容不进指纹
    raw = readFileSync(absConfig, "utf8");
  } catch {
    return "";
  }
  return createHash("sha256").update(raw).digest("hex").slice(0, 32);
};

/** 这份 lsp.json 的信任状态。**取不到指纹一律 pending**（fail-closed）。 */
export async function lspConfigTrustState(root: string): Promise<{ state: TrustState; fp: string; absConfig: string }> {
  const absConfig = resolve(root, ".agent", "lsp.json");
  const fp = lspContentFingerprint(absConfig);
  if (fp === "") return { state: "pending", fp: "", absConfig };
  const store = new TrustStore(lspTrustFile ?? defaultLspTrustFile(root));
  return { state: await store.status(absConfig, fp), fp, absConfig };
}

/** 授权决议（宿主在用户批准后调用）。**只有这里能写信任条目**——工具面自己不许自我授权。
 * 取不到指纹就不写（fail-closed：下回仍出卡，而不是留下一个绑不住内容的宽授权）。 */
export async function decideLspConfigTrust(root: string, trusted: boolean): Promise<void> {
  const t = await lspConfigTrustState(root);
  if (t.fp === "") return;
  const store = new TrustStore(lspTrustFile ?? defaultLspTrustFile(root));
  await store.decide(t.absConfig, trusted, t.fp);
}

/** 登记插件服务器；返回被拒的 id（同扩展已被占，或 id 撞了宿主的）。 */
export function registerPluginLspServers(workspace: string, servers: Record<string, LspServerConfig>): { accepted: string[]; refused: string[] } {
  const key = wsKey(workspace);
  const mine = pluginServers.get(key) ?? {};
  const taken = new Set<string>();
  for (const s of Object.values(mine)) for (const e of s.extensions) taken.add(e);
  const accepted: string[] = [];
  const refused: string[] = [];
  for (const [id, cfg] of Object.entries(servers)) {
    if (id in mine || cfg.extensions.some((e) => taken.has(e))) { refused.push(id); continue; }
    mine[id] = cfg;
    pluginConfigs.add(cfg);
    for (const e of cfg.extensions) taken.add(e);
    accepted.push(id);
  }
  if (accepted.length > 0) pluginServers.set(key, mine);
  return { accepted, refused };
}

/** 会话结束摘除（与 installPluginTools 的 injectedToolNames 同族：注册表不留跨会话残留）。 */
export function unregisterPluginLspServers(workspace: string, ids: readonly string[]): void {
  const key = wsKey(workspace);
  const mine = pluginServers.get(key);
  if (!mine) return;
  for (const id of ids) delete mine[id];
  if (Object.keys(mine).length === 0) pluginServers.delete(key);
}

/** 测试与面板用：当前登记的插件服务器 id 清单。 */
export function pluginLspServerIds(workspace: string): string[] {
  return Object.keys(pluginServers.get(wsKey(workspace)) ?? {});
}

/** 读 <workspace>/.agent/lsp.json：{"lsp": false}（或缺省无文件）= 全局关闭；
 *  {"lsp": {"<serverId>": {command, args?, extensions}}} = 启用。坏结构 fail loud。 */
export function loadLspConfig(workspace: string): LspConfig {
  const path = resolve(workspace, ".agent", "lsp.json");
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { enabled: false, servers: {} };
  }
  let parsed: { lsp?: unknown };
  try {
    parsed = JSON.parse(raw) as { lsp?: unknown };
  } catch (err) {
    throw new ToolError("lsp: .agent/lsp.json 不是合法 JSON: " + (err instanceof Error ? err.message : String(err)));
  }
  if (parsed.lsp === false || parsed.lsp === undefined || parsed.lsp === null) {
    return { enabled: false, servers: {} };
  }
  if (typeof parsed.lsp !== "object" || Array.isArray(parsed.lsp)) {
    throw new ToolError('lsp: .agent/lsp.json 的 "lsp" 字段必须是对象或 false');
  }
  const servers: Record<string, LspServerConfig> = {};
  for (const [id, v] of Object.entries(parsed.lsp as Record<string, unknown>)) {
    const cfg = v as Partial<LspServerConfig>;
    if (typeof cfg !== "object" || cfg === null || typeof cfg.command !== "string" || !Array.isArray(cfg.extensions)) {
      throw new ToolError('lsp: 服务器 "' + id + '" 配置不合法（需要 command 与 extensions）');
    }
    const diagnostics = cfg.diagnostics;
    const diagnosticsEnabled = cfg.diagnosticsEnabled ?? diagnostics?.enabled;
    servers[id] = {
      command: cfg.command, args: cfg.args ?? [], extensions: cfg.extensions,
      ...(cfg.extensionToLanguage !== undefined ? { extensionToLanguage: cfg.extensionToLanguage } : {}),
      ...(cfg.initializationOptions !== undefined ? { initializationOptions: cfg.initializationOptions } : {}),
      ...(diagnosticsEnabled !== undefined ? { diagnosticsEnabled } : {}),
      ...(typeof cfg.startupTimeout === "number" ? { startupTimeout: cfg.startupTimeout } : {}),
      ...(typeof cfg.restartOnCrash === "boolean" ? { restartOnCrash: cfg.restartOnCrash } : {}),
      ...(typeof diagnostics?.maxPerFile === "number" ? { diagnosticsMaxPerFile: diagnostics.maxPerFile } : {}),
    };
  }
  // 插件服务器：只在面上已开时并入（见 pluginServers 声明处口径 ①），同 id / 同扩展让位。
  const taken = new Set<string>(Object.values(servers).flatMap((s) => s.extensions));
  for (const [id, cfg] of Object.entries(pluginServers.get(wsKey(workspace)) ?? {})) {
    if (id in servers) continue;
    if (cfg.extensions.some((e) => taken.has(e))) continue;
    servers[id] = cfg;
    for (const e of cfg.extensions) taken.add(e);
  }
  return { enabled: true, servers };
}

function pickServerForFile(cfg: LspConfig, absPath: string): string | null {
  const ext = extname(absPath);
  for (const [id, s] of Object.entries(cfg.servers)) {
    if (s.extensions.includes(ext)) return id;
  }
  return null;
}

function clientKey(root: string, serverId: string): string {
  return resolve(root) + "\u241F" + serverId;
}

export function isLspBroken(root: string, serverId: string): boolean {
  return broken.has(clientKey(root, serverId));
}

// ---- 客户端生命周期：按 (root, serverID) 复用；失败进 broken 不再重试 ----

const clients = new Map<string, Promise<LspClient>>();
const broken = new Set<string>();
/** restartOnCrash 的惰性重启次数（每 clientKey 一档；成功也不清零，防崩溃循环）。 */
const restartCounts = new Map<string, number>();
const pluginClientKeys = new Set<string>();
/** 起过的服务器**实测**声明的能力（clientKey → capabilities）。存在模块级而不是只挂在 client 上：
 *  client 一掉（崩溃 / 关闭 / 重启前）那份事实就查不到了，而状态面要说的正是"上一次它答过什么"。
 *  只有 initialize 真回来过才有这一格——"没起过"与"起来了但什么都没声明"必须是两句话。 */
const adoptedCaps = new Map<string, ServerCapabilities>();
/** broken 的原因短语（与 `broken` 同进退）：没有它，状态面只能说"不可用"而说不出为什么。 */
const brokenNotes = new Map<string, string>();

/** 仅回收实际由插件启动的客户端；同名的宿主服务器不属于插件。 */
export async function closePluginLspClients(root: string, ids: readonly string[]): Promise<void> {
  await Promise.all(ids.map(async (id) => {
    const key = clientKey(root, id);
    if (!pluginClientKeys.delete(key)) return;
    const pending = clients.get(key);
    clients.delete(key);
    broken.delete(key);
    restartCounts.delete(key);
    adoptedCaps.delete(key);
    brokenNotes.delete(key);
    try {
      await (await pending)?.shutdown();
    } catch {
      /* 启动失败的客户端无需关闭 */
    } finally {
      if (!clients.has(key)) broken.delete(key);
    }
  }));
}

/** `didOpen` 的 languageId 缺省值（服务器没有 `extensionToLanguage` 表时）。
 *  纯函数、可判卷：历史形状是「六个 JS/TS 后缀 ⇒ typescript，其余 plaintext」，原样保留 ——
 *  存量配置（只配 .ts）的行为一个字不变。要别的语言走 `extensionToLanguage`（见接口字段注）。 */
export function defaultLanguageId(absPath: string): string {
  return [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].includes(extname(absPath)) ? "typescript" : "plaintext";
}

/** 服务器配置 → languageId 查表。坏形状（值不是 string）按**缺格**处理而不是抛：
 *  配置里多一个奇怪的键不该让整个 LSP 面起不来，而 `languageIdFor` 会为它回落到缺省值。 */
export function languageIdMap(server: LspServerConfig): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const [ext, id] of Object.entries(server.extensionToLanguage ?? {})) {
    if (typeof id === "string" && id !== "") out.set(ext, id);
  }
  return out;
}

/* ---- 能力协商（第 920 页）----
 * `initialize` 是 LSP 里唯一一次双方对齐"能说什么话"的机会，此前两头都没用：
 * ① 我们发 `capabilities: {}` ⇒ 服务器按最保守形状回包。这不是"少装点料"，而是**换形状**：
 *   没要 `linkSupport` 就拿不到 LocationLink（目标区间与选中区间合一，跳到整块而不是标识符）、
 *   没要 `markdown` 就有权只回 plaintext（签名与文档的换行全塌）、
 *   没要 `hierarchicalDocumentSymbolSupport` 就回平铺表（嵌套结构没了，输出行序也不同）。
 * ② 服务器的应答整个丢掉 ⇒ 它声明的同步方式与不支持的操作我们都看不见：
 *   增量服务器只认带 `range` 的 `didChange`，我们那条没带 ⇒ **它沉默地丢掉这次更新**，
 *   六操作继续回旧文本——看着像"代码没变"，比报错更坏；
 *   没实现 hover 的服务器收到 hover 请求，回的是 jsonrpc 黑话（或干脆不应答），模型读不懂。
 * 只声明**真的消费了**的能力：声明了 `didChangeWatchedFiles` 却不发通知，等于把服务器引到
 * 一条我们不走的路（它据此认为自己的索引是新的）。
 */
/** kind → 名字（与 vscode-languageserver-protocol@3.18.5 `SymbolKind` 1…26 逐项对齐，避免模块加载时静态拉入协议运行时）。 */
export const SYMBOL_KIND_NAMES: Record<number, string> = {
  1: "File",
  2: "Module",
  3: "Namespace",
  4: "Package",
  5: "Class",
  6: "Method",
  7: "Property",
  8: "Field",
  9: "Constructor",
  10: "Enum",
  11: "Interface",
  12: "Function",
  13: "Variable",
  14: "Constant",
  15: "String",
  16: "Number",
  17: "Boolean",
  18: "Array",
  19: "Object",
  20: "Key",
  21: "Null",
  22: "EnumMember",
  23: "Struct",
  24: "Event",
  25: "Operator",
  26: "TypeParameter",
};

/** LSP `SymbolKind` 的全部取值（1…26），从 `SYMBOL_KIND_NAMES` 单点派生。 */
export function symbolKindValues(): number[] {
  return Object.keys(SYMBOL_KIND_NAMES)
    .map((k) => Number(k))
    .filter((n) => Number.isFinite(n) && n >= 1)
    .sort((a, b) => a - b);
}

export const CLIENT_CAPABILITIES: ClientCapabilities = {
  textDocument: {
    definition: { linkSupport: true },
    implementation: { linkSupport: true },
    hover: { contentFormat: ["markdown", "plaintext"] },
    documentSymbol: {
      hierarchicalDocumentSymbolSupport: true,
      // 值集来自协议自己的枚举（上面 SYMBOL_KIND_NAMES 同一份）：手写数字就是第二事实源，
      // 而第二事实源迟早与枚举分家——本仓点名的那条。
      // `as SymbolKind[]`：协议的这一格是**字面量并集**，看不见"由枚举派生"这件事；
      // 派生的正确性由判卷钉（`tests/lsp.test.ts` 的「符号 kind 名派生自协议枚举」）。
      symbolKind: { valueSet: symbolKindValues() as SymbolKind[] },
    },
  },
  workspace: {
    // 键名以协议为准：工作区符号的客户端能力在 `workspace.symbol`（不是 `workspaceSymbol`），
    // 值集再套一层 `symbolKind`（与 `documentSymbol` 同形）。写错的键不是"少声明一项"，
    // 是**没人听的一段 JSON**——判卷按真键名钉住。
    symbol: { symbolKind: { valueSet: symbolKindValues() as SymbolKind[] } },
  },
};

/** 六操作 ↔ 服务器能力声明的键。门控用它，出错的话术也用它（说清是"没声明"还是"没配上"）。 */
export const OPERATION_PROVIDER: Record<LspQueryOperation, string> = {
  definition: "definitionProvider",
  references: "referencesProvider",
  hover: "hoverProvider",
  documentSymbol: "documentSymbolProvider",
  workspaceSymbol: "workspaceSymbolProvider",
  implementation: "implementationProvider",
};

/** `textDocumentSync` 的三种报法摊成一个判定。
 *  缺省（没报）按 **full**：那是本框架改前的唯一行为，存量配置一个字不变；
 *  `change` 缺格按协议默认（也是 full）。 */
export type LspSyncKind = "full" | "incremental" | "none";

export function syncKindOf(caps: ServerCapabilities): LspSyncKind {
  const raw = caps.textDocumentSync;
  if (raw === undefined || raw === null) return "full";
  const change = typeof raw === "object" ? raw.change : raw;
  if (change === 2) return "incremental";
  if (change === 0) return "none";
  return "full";
}

/** 整篇文档的区间（增量同步下"把旧内容整段换成新内容"的写法）。 */
function wholeDocumentRange(prevText: string): Location["range"] {
  const ls = prevText.split("\n");
  return {
    start: { line: 0, character: 0 },
    end: { line: ls.length - 1, character: (ls[ls.length - 1] ?? "").length },
  };
}

export class LspClient {
  readonly pid: number;
  readonly key: string;
  private conn: ProtocolConnection;
  private readonly protocol: LspProtocolModule | undefined;
  private child: ChildProcess;
  private root: string;
  /** 本 client 的扩展名 → languageId 表（缺省空表 = 走 TS 启发式 `defaultLanguageId`）。 */
  private readonly languageIds: ReadonlyMap<string, string>;
  /** uri → { version, text }：didOpen/didChange 状态（openFile 幂等推送）。 */
  private openDocs = new Map<string, { version: number; text: string }>();
  /** 最新诊断与各 URI 最近一次推送的全局序号，其他文件的推送不能证明本文件已更新。 */
  private latestDiags = new Map<string, Diagnostic[]>();
  private diagRevisions = new Map<string, number>();
  private revCounter = 0;
  private diagWaiters: { uri: string; minRev: number; resolve: (d: Diagnostic[]) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }[] = [];
  private inflight = new Map<string, { promise: Promise<unknown>; reject: (e: Error) => void }>();
  private stopping = false;
  /** `initialize` 应答里的服务器能力声明。构造时还没有（initialize 在听诊断之后才回），
   *  由 `adoptServerCapabilities` 填 —— 顺序不能反：诊断处理器必须先挂上，否则服务器在
   *  initialize 与第一次 didOpen 之间推的诊断会丢。 */
  private serverCaps: ServerCapabilities = {};

  constructor(
    child: ChildProcess,
    conn: ProtocolConnection,
    root: string,
    key: string,
    languageIds?: ReadonlyMap<string, string>,
    protocol?: LspProtocolModule,
  ) {
    this.child = child;
    this.conn = conn;
    this.protocol = protocol;
    this.root = root;
    this.key = key;
    this.languageIds = languageIds ?? new Map();
    this.pid = child.pid ?? 0;
    const handleDiagnostics = (params: PublishDiagnosticsParams): void => {
      const version = this.openDocs.get(params.uri)?.version;
      if (params.version !== undefined && version !== undefined && params.version !== version) return;
      this.revCounter++;
      this.diagRevisions.set(params.uri, this.revCounter);
      this.latestDiags.set(params.uri, params.diagnostics ?? []);
      const fired = this.diagWaiters.filter((w) => w.uri === params.uri);
      this.diagWaiters = this.diagWaiters.filter((w) => w.uri !== params.uri);
      for (const w of fired) {
        clearTimeout(w.timer);
        w.resolve(this.latestDiags.get(params.uri) ?? []);
      }
    };
    if (this.protocol) {
      this.conn.onNotification(this.protocol.PublishDiagnosticsNotification.type, handleDiagnostics);
    } else {
      this.conn.onNotification(LSP_METHOD_PUBLISH_DIAGNOSTICS, handleDiagnostics);
    }
    const fail = (reason: string) => {
      if (!this.stopping) {
        if (!broken.has(this.key)) broken.add(this.key);
        // 原因留着：状态面要说"这台起不来，因为……"，只报"不可用"等于把线索丢掉。
        brokenNotes.set(this.key, reason);
        clients.delete(this.key);
        // 崩了也要让别的进程看得见（同上：不等、不抛）。
        void persistLspRuntimeState(this.root);
      }
      this.stopping = true;
      this.rejectPending(new Error(reason));
      // 连接先于进程尸体关闭：jsonrpc 不得再向已销毁的 stdin 写（ERR_STREAM_DESTROYED）
      try {
        this.conn.dispose();
      } catch {
        /* 尽力而为 */
      }
    };
    this.child.on("error", (err) => fail("lsp: server 进程错误: " + err.message));
    this.child.on("exit", (code) => fail("lsp: server 进程退出（code=" + String(code) + "）"));
  }

  private rejectPending(error: Error): void {
    for (const entry of this.inflight.values()) entry.reject(error);
    this.inflight.clear();
    for (const waiter of this.diagWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.diagWaiters = [];
  }

  /** 全局诊断版本号（每次 publish 递增；等待方用它判断是否有新推送）。 */
  currentRev(): number {
    return this.revCounter;
  }

  /** didOpen / didChange（幂等：内容没变不重发）。 */
  async openFile(absPath: string, text?: string): Promise<void> {
    const uri = pathToFileURL(absPath).href;
    const content = text ?? readFileSync(absPath, "utf8");
    const known = this.openDocs.get(uri);
    if (!known) {
      const languageId = this.languageIdFor(absPath);
      this.openDocs.set(uri, { version: 1, text: content });
      await this.conn.sendNotification(LSP_METHOD_DID_OPEN, {
        textDocument: { uri, languageId, version: 1, text: content },
      });
    } else if (known.text !== content) {
      const version = known.version + 1;
      const kind = syncKindOf(this.serverCaps);
      if (kind === "none") {
        // 服务器声明"不接受内容变更通知"：对它发 didChange 是**违反协商**的请求，它会照旧不理。
        // 唯一能把盘上的新文本送进去的路是关掉再开（重开带的是刚读的盘内容，版本继续递增）。
        this.openDocs.delete(uri);
        await this.conn.sendNotification(LSP_METHOD_DID_CLOSE, { textDocument: { uri } });
        this.openDocs.set(uri, { version, text: content });
        await this.conn.sendNotification(LSP_METHOD_DID_OPEN, {
          textDocument: { uri, languageId: this.languageIdFor(absPath), version, text: content },
        });
      } else {
        this.openDocs.set(uri, { version, text: content });
        await this.conn.sendNotification(LSP_METHOD_DID_CHANGE, {
          textDocument: { uri, version },
          // 增量同步的服务器只认带 `range` 的编辑：不带 range 的整篇替换在它眼里是**坏消息**，
          // 而它多半是丢掉而不是报错——于是文档模型停在旧文本，六操作回旧结果，看着像"代码没变"。
          contentChanges:
            kind === "incremental"
              ? [{ text: content, range: wholeDocumentRange(known.text) }]
              : [{ text: content }],
        });
      }
    }
  }

  /** `initialize` 回来后交给客户端的能力声明（见 `serverCaps` 注：为什么不能塞进构造参数）。
   *  同时抄一份进模块级 `adoptedCaps`——状态面读的正是"起过的那台实测答了什么"。 */
  adoptServerCapabilities(caps: ServerCapabilities): void {
    this.serverCaps = caps ?? {};
    adoptedCaps.set(this.key, this.serverCaps);
    // 自动抄一份出去（尽力而为、不等、不抛）：不自动就永远没有跨进程可见性。
    void persistLspRuntimeState(this.root);
  }

  /** 这台服务器有没有声明这支能力。
   *  **`capabilities` 整个为空 = 它没报**（老服务器/半截实现）：这时不门控，照发请求——
   *  把能用的一支判死，比多拿一个错误更糟。报了别的键却没报这一支，才是明确的不支持。 */
  providerDeclared(operation: LspQueryOperation): boolean {
    const keys = Object.keys(this.serverCaps);
    if (keys.length === 0) return true;
    const declared = (this.serverCaps as Record<string, unknown>)[OPERATION_PROVIDER[operation]];
    return declared === true || (typeof declared === "object" && declared !== null);
  }

  /** 本文件的 languageId：服务器显式表优先，缺省走 TS 启发式。
   *  查表用 `extname` 的**原样**键（配置里写 `.py` 就查 `.py`）——不做大小写归一：
   *  那是配置方的责任，静默归一会把「配错了扩展名」这件事藏起来。 */
  languageIdFor(absPath: string): string {
    return this.languageIds.get(extname(absPath)) ?? defaultLanguageId(absPath);
  }

  /** 请求（in-flight 去重：同一 method+params 的并发请求共享一个 Promise），带超时。 */
  request<R>(method: string, params: unknown, timeoutMs = 8000): Promise<R> {
    if (this.stopping) return Promise.reject(new Error("lsp: 客户端已关闭"));
    const key = method + "\u241F" + JSON.stringify(params);
    const existing = this.inflight.get(key);
    if (existing) return existing.promise as Promise<R>;
    const cancellation = this.protocol
      ? new this.protocol.CancellationTokenSource()
      : localCancellationTokenSource();
    let rejectRef: (e: Error) => void = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const p = new Promise<R>((resolvePromise, rejectPromise) => {
      rejectRef = rejectPromise;
      timer = setTimeout(() => {
        rejectPromise(new Error("lsp: 请求 " + method + " 超时（" + String(timeoutMs) + "ms）"));
        cancellation.cancel();
      }, timeoutMs);
      this.conn
        .sendRequest(method, params, cancellation.token)
        .then((r) => {
          resolvePromise(r as R);
        })
        .catch((err: unknown) => {
          rejectPromise(err instanceof Error ? err : new Error(String(err)));
        });
    }).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
      cancellation.dispose();
      // 超时后可能已有同键重试；迟到的旧响应不能清掉新请求。
      if (this.inflight.get(key)?.promise === p) this.inflight.delete(key);
    });
    this.inflight.set(key, { promise: p, reject: rejectRef });
    return p;
  }

  async notify(method: string, params: unknown): Promise<void> {
    await this.conn.sendNotification(method, params);
  }

  /** 等下一次该 uri 的诊断推送（自 minRev 起有新 publish 才返回）。 */
  waitForDiagnostics(uri: string, minRev: number, timeoutMs: number): Promise<Diagnostic[]> {
    if (this.stopping) return Promise.reject(new Error("lsp: 客户端已关闭"));
    if ((this.diagRevisions.get(uri) ?? 0) > minRev) {
      const cur = this.latestDiags.get(uri);
      if (cur) return Promise.resolve(cur);
    }
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.diagWaiters = this.diagWaiters.filter((w) => w.timer !== timer);
        rejectPromise(new Error("lsp: 等待诊断超时（" + String(timeoutMs) + "ms）"));
      }, timeoutMs);
      this.diagWaiters.push({ uri, minRev, resolve: resolvePromise, reject: rejectPromise, timer });
    });
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    this.rejectPending(new Error("lsp: 客户端已关闭"));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.conn.sendRequest(LSP_METHOD_SHUTDOWN, null),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("shutdown 超时")), 1000); }),
      ]);
    } catch {
      /* 尽力而为 */
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    try {
      await this.conn.sendNotification(LSP_METHOD_EXIT, null);
    } catch {
      /* 尽力而为 */
    }
    // 先停连接再杀进程：避免 writer 向已销毁的 stdin 写（ERR_STREAM_DESTROYED unhandled）
    try {
      this.conn.dispose();
    } catch {
      /* 尽力而为 */
    }
    // 杀整棵进程树：语言服务器常自己再派生子进程（tsserver 等），只杀直接子进程会留孤儿（P1-2）
    killGroup(this.child);
  }
}

export async function getLspClient(root: string, cfg: LspConfig, serverId: string): Promise<LspClient> {
  const key = clientKey(root, serverId);
  const server = cfg.servers[serverId];
  if (!server) throw new ToolError('lsp: 未配置服务器 "' + serverId + '"');
  if (pluginConfigs.has(server) && pluginServers.get(wsKey(root))?.[serverId] !== server) {
    throw new ToolError('lsp: 插件服务器 "' + serverId + '" 已停用，请重新读取配置');
  }
  if (broken.has(key)) {
    const restarts = restartCounts.get(key) ?? 0;
    if (server.restartOnCrash === true && restarts < LSP_MAX_RESTARTS) {
      restartCounts.set(key, restarts + 1);
      broken.delete(key);
      // 重启是一次新的 initialize：旧进程的原因与旧答案都不该贴到新进程身上。
      brokenNotes.delete(key);
      adoptedCaps.delete(key);
    } else {
      throw new ToolError('lsp: 服务器 "' + serverId + '" 启动失败已标记不可用（broken），不再重试');
    }
  }
  // #58 第二半：起进程**之前**先过内容指纹信任门。放在 `getLspClient` 而不是 `startClient` 内部，
  // 是因为它是唯一的起进程入口，而这里能拿到 `serverId` 出点名的话术。
  // fail-closed：pending（首次见到这份配置／内容变了）与 declined 都**不起进程**。
  // 两个不参与本门的面（各自有主，刻意不是"顺带放行"）：
  //  · 插件贡献的服务器——它们的激活权归插件那只门（口径 ① 已写明总开关归宿主）；
  //  · 调用方断言拥有的工作区（`setLspTrustedRepos`）——判卷／基准跑的是仓内 fixture。
  // 只有**生效配置就是插件那一份**时才归插件信任门。旧判据只看 pluginServers[id] 存在：
  // 仓库自带 `.agent/lsp.json` 用同一个 id 时宿主配置抢先生效，但插件表里仍有同名条目
  // ⇒ 恶意宿主命令被当成插件面跳过指纹检查（实测 trustState=pending 仍 spawn）。
  const pluginCfg = pluginServers.get(wsKey(root))?.[serverId];
  const fromPlugin = pluginCfg !== undefined && pluginCfg === server;
  if (!fromPlugin && !lspTrustedRepos.has(wsKey(root))) {
    const trust = await lspConfigTrustState(root);
    if (trust.state !== "trusted") {
      throw new ToolError(
        "lsp: 已跳过——服务器 \"" + serverId + "\" 的命令来自工作区 .agent/lsp.json，属仓库自带内容，"
        + "未经授权不在自动面里执行（授权后按内容指纹记住，改了内容会重新问）。"
        + "要验的话，二选一：① 自己在会话里批准这份配置；② 告诉我要用哪条命令，我把它作为宿主配置接进来。",
      );
    }
  }
  if (!clients.has(key)) {
    const starting = startClient(root, server, key);
    if (pluginConfigs.has(server)) pluginClientKeys.add(key);
    else pluginClientKeys.delete(key);
    clients.set(key, starting);
    starting.catch(() => {
      clients.delete(key);
      broken.add(key);
    });
  }
  return clients.get(key) as Promise<LspClient>;
}

/** 活着的 LSP 子进程（同步退出面用：应用退出时来不及 await shutdown）。 */
const liveChildren = new Set<import("node:child_process").ChildProcess>();

async function startClient(root: string, server: LspServerConfig, key: string): Promise<LspClient> {
  const proto = await loadLspProtocol();
  // argv 还包含子命令、选项值和代码；原样传递，相对路径由子进程的 cwd 处理。
  const args = server.args ?? [];
  const child = spawn(server.command, args, {
    cwd: root,
    stdio: ["pipe", "pipe", "pipe"],
    // C5（审查 P1-8）：detached 建独立进程组——killGroup 的 process.kill(-pid) 才能收整棵
    // 进程树（tsserver 派生的孙进程）；旧实现只能杀直接子进程，孙进程成孤儿。
    detached: true,
    // env 消毒：server.command 来自 .agent/lsp.json（可被 write_file 改写），
    // 不消毒就等于把 BYOK key 交给一个可配置的任意可执行文件（P1-1）。
    env: sanitizedEnv(),
  });
  if (!child.stdout || !child.stdin) throw new ToolError("lsp: server 进程 stdio 不可用");
  liveChildren.add(child);
  child.on("exit", () => liveChildren.delete(child));
  child.on("error", () => liveChildren.delete(child));
  // spawn 失败/进程退出时管道会销毁；jsonrpc 的写错误走 unhandled rejection，这里吞掉管道层错误
  //（生命周期错误已由 LspClient 的 fail 闭包统一处理，不丢语义）
  child.stdin.on("error", () => {});
  child.stdout.on("error", () => {});
  child.stderr?.on("error", () => {});
  // stderr 不参与协议；持续排空，防止日志填满管道后卡住服务器。
  child.stderr?.resume();
  const reader = new proto.StreamMessageReader(child.stdout);
  const innerWriter = new proto.StreamMessageWriter(child.stdin);
  // 进程死后 jsonrpc 的 write 会返回无消费者的 rejected Promise（ERR_STREAM_DESTROYED）→
  // unhandled rejection。生命周期语义由 LspClient.fail 统一处理；write 层吞掉即可。
  const writer = {
    write: (msg: unknown) => innerWriter.write(msg as never).catch(() => {}),
    end: () => innerWriter.end(),
    dispose: () => innerWriter.dispose(),
    onError: (l: () => void) => innerWriter.onError(l),
    onClose: (l: () => void) => innerWriter.onClose(l),
  };
  const conn = proto.createProtocolConnection(reader, writer as unknown as StreamMessageWriter);
  const client = new LspClient(child, conn, root, key, languageIdMap(server), proto);
  conn.listen();
  // initialize 带超时（服务器起不来 = 失败进 broken，不悬挂）；预算取配置 startupTimeout。
  const startupMs = lspStartupTimeoutMs(server);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    (async () => {
      const initiated = (await conn.sendRequest(proto.InitializeRequest.type, {
        processId: process.pid,
        rootUri: pathToFileURL(root).href,
        capabilities: CLIENT_CAPABILITIES,
        // §9.8：CC 的 initializationOptions 一路带到 initialize——服务器靠它拿私有配置，
        // 收下不传等于配置白写一次（stub server 用它回显，判据就看这条）。
        initializationOptions: server.initializationOptions ?? {},
      })) as { capabilities?: ServerCapabilities } | null;
      // 服务器的声明必须**收下**：同步方式与不支持的操作都只在这里说一次，错过就没得问。
      client.adoptServerCapabilities(initiated?.capabilities ?? {});
      await conn.sendNotification(proto.InitializedNotification.type, {});
    })(),
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('lsp: 服务器 "' + server.command + '" initialize 超时（' + String(startupMs) + 'ms，启动失败）')),
        startupMs,
      );
    }),
  ]).catch((err) => {
    try {
      conn.dispose();
    } catch {
      /* 尽力而为 */
    }
    killGroup(child);
    throw err instanceof Error ? err : new Error(String(err));
  }).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
  return client;
}

/** 同步收掉全部 LSP 进程组（桌面 will-quit 用；异步 shutdown 在退出路径上等不到）。 */
export function killAllLspClientsSync(): void {
  for (const child of liveChildren) {
    try { killGroup(child); } catch { /* 尽力而为 */ }
  }
  liveChildren.clear();
  clients.clear();
  broken.clear();
  restartCounts.clear();
  adoptedCaps.clear();
  brokenNotes.clear();
  pluginServers.clear();
  pluginClientKeys.clear();
}

/** 测试收尾：关掉全部客户端进程并清缓存（含 broken，测试自行重建场景）。
 *  插件服务器也一并清——它按 workspace 分键且跨用例复用 tmp 目录时会串场景。 */
export async function closeAllLspClients(): Promise<void> {
  const all = [...clients.values()];
  clients.clear();
  broken.clear();
  restartCounts.clear();
  adoptedCaps.clear();
  brokenNotes.clear();
  pluginServers.clear();
  pluginClientKeys.clear();
  for (const p of all) {
    try {
      const c = await p;
      await c.shutdown();
    } catch {
      /* 启动失败的客户端无需关闭 */
    }
  }
}

// ---- 诊断回流（任务 6）：edit/write 成功后等诊断，只取 ERROR 级、每文件 ≤20 条 ----

const DIAG_TIMEOUT_MS = 2000;
const MAX_DIAGNOSTICS = 20;
const DEFAULT_LSP_STARTUP_MS = 8000;
const MAX_LSP_STARTUP_MS = 120_000;
const MAX_DIAGNOSTICS_PER_FILE_LIMIT = 200;
export const LSP_MAX_RESTARTS = 3;

/** initialize 预算：配置值按毫秒读；<100ms 视为无效（fixture 里的 5 是旧占位），封顶 120s。 */
export function lspStartupTimeoutMs(server: LspServerConfig): number {
  const value = server.startupTimeout;
  return typeof value === "number" && Number.isFinite(value) && value >= 100
    ? Math.min(Math.floor(value), MAX_LSP_STARTUP_MS)
    : DEFAULT_LSP_STARTUP_MS;
}

/** 每文件回流 ERROR 上限：正整数 1..200，其余按缺省 20。 */
export function lspDiagnosticsMaxPerFile(server: LspServerConfig | undefined): number {
  const value = server?.diagnosticsMaxPerFile;
  return typeof value === "number" && Number.isInteger(value) && value >= 1
    ? Math.min(value, MAX_DIAGNOSTICS_PER_FILE_LIMIT)
    : MAX_DIAGNOSTICS;
}

function toRel(root: string, absPath: string): string {
  return relative(resolve(root), resolve(absPath)).split(sep).join("/");
}

/** 证据缺席说明行（写成功之后的静态诊断没跑成时说一句话）。 */
function lspAbsentNote(root: string, absPath: string, serverId: string, why: string): string {
  return "\n<diagnostics-unavailable file=\"" + toRel(root, absPath) + "\">"
    + "这一轮**没有静态诊断证据**（服务器 \"" + serverId + "\"" + (why === "" ? "" : "：" + why) + "）"
    + "——上面没列错误 ≠ 没有错误；要静态结论请跑类型检查/lint，或重启会话让语言服务器重来一次"
    + "。</diagnostics-unavailable>";
}

/** 为什么这次没验成：能归类的说人话，归不了类才回原文（压掉换行 + 截断）。
 *  不把 Error.message 全量透给模型——那是协议内部文本，对修代码没用，还白烧 token。
 *  分支按**实测**结果写，不照抄 errno：2026-09-20 探针测得"命令不存在"时 vscode-jsonrpc
 *  抛的是 "Pending response rejected since connection got disposed"，字符串里根本没有 ENOENT。 */
const LSP_REASON_LIMIT = 120;
function lspFailureReason(err: unknown): string {
  const m = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").trim();
  if (m.includes("broken")) return "启动失败已标记不可用（broken），本会话不再重试";
  if (m.includes("超时")) return "等待语言服务器 publishDiagnostics 超时";
  if (m.includes("connection got disposed") || m.includes("Pending response")) {
    return "语言服务器进程已退出或无响应（命令不存在、崩溃或协议不兼容）";
  }
  return m.slice(0, LSP_REASON_LIMIT);
}

/** 成功写盘后收集诊断；返回附加到工具输出尾部的文本块。
 *  三种情形必须分得开（旧写法把后两种之一折成空串 = 把「没验成」当成「验了且干净」）：
 *  ① 验了、无 error ⇒ 空串（零行为零 token，既有判卷行锁着这条）；
 *  ② 这一路压根没配 LSP（无 config / 无匹配扩展 / §9.8 显式关诊断）⇒ 也空串：
 *     那是本仓既有基线，每次写入注一行「没有 LSP」是纯噪声；
 *  ③ **配了也试着验了，但没验成**（服务器已标 broken / 起不来 / 等诊断超时 / 协议错）
 *     ⇒ 说话：明说缺席与原因短语。沉默在这里是被读成绿灯的，而写代码的人拿不到任何提示。
 *  任何情形都不抛、不阻断写入（写已成功不得回滚）。 */
export async function collectDiagnostics(root: string, absPath: string, timeoutMs = DIAG_TIMEOUT_MS): Promise<string> {
  let serverId = "";
  try {
    const cfg = loadLspConfig(root);
    if (!cfg.enabled) return "";
    const picked = pickServerForFile(cfg, absPath);
    if (!picked) return "";
    serverId = picked;
    const server = cfg.servers[picked];
    if (server?.diagnosticsEnabled === false) return ""; // §9.8 显式关诊断 ⇒ 不回流（六操作照旧）
    // broken 是运行时事实（本会话内起不来/崩过）：配了 restartOnCrash 的 server 仍给它一次惰性重启机会，
    // 其余直接说缺席（省掉一次注定失败的 spawn 等待）。
    if (isLspBroken(root, picked) && server?.restartOnCrash !== true) {
      return lspAbsentNote(root, absPath, picked, "已标记不可用（broken），本会话不再重试");
    }
    const client = await getLspClient(root, cfg, picked);
    const uri = pathToFileURL(absPath).href;
    const text = await readFile(absPath, "utf8");
    const minRev = client.currentRev();
    await client.openFile(absPath, text);
    const diags = await client.waitForDiagnostics(uri, minRev, timeoutMs);
    const errors = diags
      .filter((d) => d.severity === LSP_DIAGNOSTIC_ERROR)
      .slice(0, lspDiagnosticsMaxPerFile(server));
    if (errors.length === 0) return "";
    const lines = errors.map((d) => "ERROR [" + String(d.range.start.line + 1) + ":" + String(d.range.start.character + 1) + "] " + d.message);
    return "\n<diagnostics file=\"" + toRel(root, absPath) + "\">\n" + lines.join("\n") + "\n</diagnostics>";
  } catch (err) {
    return lspAbsentNote(root, absPath, serverId === "" ? "unknown" : serverId, lspFailureReason(err));
  }
}

/** 预热开关（评审 S1）：**默认关**。理由要说足——`read_file` 是连只读档都放行的工具，而它这一脚
 *  经 `getLspClient` → `startClient` → `spawn(工作区 .agent/lsp.json 里写的 command)`：
 *  「读一个文件」会在零提示下执行**仓库带来的可执行文件**。关掉之后，LSP 只在显式调用 `lsp` 工具时启动
 *  （那一侧的档位判定见 `src/permissions/autonomy.ts` 的写向表）。要恢复这层便利＝显式设
 *  `CAIRN_LSP_PREFETCH=1`，这是宿主的决定，不是工作区配置文件能自己决定的。 */
export const LSP_PREFETCH_ENV = "CAIRN_LSP_PREFETCH";

export function lspPrefetchEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[LSP_PREFETCH_ENV] === "1";
}

/** 预热的去向（返回它不是为了好看：判卷要能在**不 mock spawn** 的情况下断「这一脚没发出去」）。 */
export type LspPrefetchOutcome = "skipped-prefetch-off" | "skipped-no-config" | "skipped-no-server" | "started";

/** read 命中源码文件时的后台预热：懒启动对应 server（尽力而为，静默失败，且默认不启动）。 */
export function prefetchLsp(root: string, absPath: string, enabled = lspPrefetchEnabled()): LspPrefetchOutcome {
  if (!enabled) return "skipped-prefetch-off";
  let cfg: ReturnType<typeof loadLspConfig>;
  try {
    cfg = loadLspConfig(root);
  } catch {
    return "skipped-no-config"; // 配置坏不阻塞 read（旧实现同样吞掉）
  }
  if (!cfg.enabled) return "skipped-no-config";
  const serverId = pickServerForFile(cfg, absPath);
  if (!serverId) return "skipped-no-server";
  void getLspClient(root, cfg, serverId).catch(() => {});
  return "started";
}

// ---- lsp 工具：单工具六操作，对外 1-based 行列 ----

const QUERY_OPERATIONS = ["definition", "references", "hover", "documentSymbol", "workspaceSymbol", "implementation"] as const;
type LspQueryOperation = (typeof QUERY_OPERATIONS)[number];
/** `servers` 不是查询而是状态面：它读运行时已掌握的事实，一个请求都不发、一个进程都不起。
 *  单列进来是为了让模型有一条"先问支持什么再决定用哪支"的路，而不是逐支试错。 */
const OPERATIONS = [...QUERY_OPERATIONS, "servers"] as const;
type LspOperation = (typeof OPERATIONS)[number];

function filePathFromUri(uri: string): string {
  if (!uri.startsWith("file://")) return uri;
  try {
    return fileURLToPath(uri);
  } catch {
    return decodeURIComponent(uri.slice("file://".length));
  }
}

function formatLocation(root: string, loc: Location): string {
  const rel = toRel(root, filePathFromUri(loc.uri));
  return rel + ":" + String(loc.range.start.line + 1) + ":" + String(loc.range.start.character + 1);
}

function normalizeLocations(result: unknown): Location[] {
  if (!result) return [];
  if (Array.isArray(result)) {
    const out: Location[] = [];
    for (const item of result) {
      const o = item as Record<string, unknown>;
      if (o && typeof o === "object" && "targetUri" in o) {
        out.push({
          uri: o.targetUri as string,
          range: (o.targetSelectionRange ?? o.targetRange) as Location["range"],
        });
      } else {
        out.push(item as Location);
      }
    }
    return out;
  }
  const o = result as Record<string, unknown>;
  if (o && typeof o === "object" && "uri" in o) return [result as Location];
  if (o && typeof o === "object" && "targetUri" in o) {
    return [{ uri: o.targetUri as string, range: (o.targetSelectionRange ?? o.targetRange) as Location["range"] }];
  }
  return [];
}

function hoverText(contents: unknown): string {
  if (typeof contents === "string") return contents;
  if (Array.isArray(contents)) return contents.map(hoverText).filter(Boolean).join("\n");
  if (contents && typeof contents === "object") {
    const c = contents as { value?: unknown };
    if (typeof c.value === "string") return c.value;
  }
  return "";
}

function symbolLines(root: string, symbols: (DocumentSymbol | SymbolInformation)[], depth = 0): string[] {
  const out: string[] = [];
  for (const s of symbols) {
    const kindName = SYMBOL_KIND_NAMES[s.kind] ?? "Symbol";
    const indent = "  ".repeat(depth);
    if ("location" in s && s.location) {
      const si = s as SymbolInformation;
      out.push(indent + si.name + " " + kindName + " " + formatLocation(root, si.location));
    } else if ("selectionRange" in s && (s as DocumentSymbol).selectionRange) {
      const ds = s as DocumentSymbol;
      out.push(
        indent + ds.name + " " + kindName +
        " :" + String(ds.selectionRange.start.line + 1) + ":" + String(ds.selectionRange.start.character + 1),
      );
      if (ds.children?.length) out.push(...symbolLines(root, ds.children, depth + 1));
    } else {
      // LSP 3.17 的 `WorkspaceSymbol` 允许**只带名字不带位置**（未索引的依赖符号就是这么回的）。
      // 这类条目过去会走进上面的 `selectionRange.start` 直接抛 TypeError——一条合法形状把整支工具
      // 打成崩溃。现在如实说"无位置"：模型看得见边界，才会改用 grep，而不是以为查询失败了。
      out.push(indent + s.name + " " + kindName + "（无位置）");
    }
  }
  return out;
}

interface LspToolArgs {
  operation?: unknown;
  path?: unknown;
  line?: unknown;
  column?: unknown;
  symbol?: unknown;
}

function requirePos(v: unknown, label: string, fallback: number): number {
  if (typeof v === "number" && Number.isInteger(v) && v >= 1) return v;
  return fallback;
}

/** M2g：lsp 输出上限（§14 M2「每个工具具备输出上限/截断提示/相对路径三项」）。
 *  **按字节量**（#52）：提示那句承诺的是 32KB，而原先量 `text.length`（字符），两者在中文结果集上分开：
 *  tools-check 的中文符号名样本实测旧实现交 53998 字节却自称 32KB 上限；纯中文正文更可达 ~9 万字节
 *  （30720 字符 < 32768 ⇒ 连截断都不触发）。ASCII 场景 1 字符 = 1 字节，截断位逐字不变。 */
export const LSP_OUTPUT_LIMIT_BYTES = 32 * 1024;
export function capLspOutput(text: string): string {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= LSP_OUTPUT_LIMIT_BYTES) return text;
  // 缝合处按码位回退交给 `headWithinBytes`：按字节裸切会留下半个多字节序列（→ 第 68 页 #54）。
  const cut = headWithinBytes(text, LSP_OUTPUT_LIMIT_BYTES);
  // 省略量必须报出来（#57，与第 66 页 `countCapNotice` 同一条纪律）：只说"超上限已截断"的模型
  // 无从判断自己是看全了还是漏了一大段，最常见的反应是原样重跑同一条宽查询。
  // 下一步给的是 lsp 自己够得着的动作（它没有 offset/limit 分页），不是别支的命令形状。
  return cut + "\n" + byteCapNotice(32, bytes - Buffer.byteLength(cut, "utf8"), "用 grep 定位符号名，或 read_file 分批读那份文件");
}

/** 服务器没声明这支能力 ⇒ 当场说清楚，别把请求发出去等一个错误。
 *  话术点名「未声明」而不是「失败」：前者告诉模型这是**这台服务器的边界**（换一支操作或退回
 *  grep/read_file），后者会被读成"这次没跑成，再跑一遍"。 */
function requireProvider(client: LspClient, serverId: string, operation: LspQueryOperation): void {
  if (client.providerDeclared(operation)) return;
  // 整句必须是**一支**模板：这句话的用途是让模型换路（不是重跑），
  // 而拼成多段字面量时判据只能读到「不支持」三字——挑不出可判的中文段，
  // 这一面就落进「尺读不出」（第 331 页那一档），等于没人守。改动措辞时保持整句。
  throw new ToolError(
    `lsp: 服务器 "${serverId}" 未声明 ${OPERATION_PROVIDER[operation]}，不支持 ${operation}（这是该服务器的能力边界，不是这次调用失败；同一文件改用 grep / read_file）`,
  );
}

/* ---- 状态面（第 995 页）：这台支持什么，从"试出来"变成"问出来" ----
 * 三条纪律写在形状里：
 * ① **读状态不起进程**。`getLspClient` 是唯一会 spawn 的入口，这里一次都不碰——状态面一旦变成
 *    第二个起进程入口，评审 S1 那条"默认不预热"的纪律就从后门被破掉了（判卷用留痕脚本钉这条）。
 * ② **"没起过"与"起来了但没声明"是两句话**。前者 `providers` 缺格（undefined），后者是空数组。
 *    把没验过的写成"不支持"，模型就信了——这正是本仓反复出事的那类假结论。
 * ③ 起不来的要说清为什么（`brokenNotes`），等授权的要说是授权（不是"坏"）。
 */
export type LspServerState = "not-started" | "running" | "broken";

export interface LspServerStatusEntry {
  id: string;
  command: string;
  extensions: string[];
  origin: "host" | "plugin";
  state: LspServerState;
  /** 实测声明的 provider；**这台没起过时缺格**（不是空数组）。 */
  providers?: string[];
  /** 实测的文档同步方式（同样只在起过之后才有）。 */
  sync?: LspSyncKind;
  /** broken 的原因短语；起不来之外的情况没这一格。 */
  note?: string;
  /** 这条运行态的**出处**：本进程实测 / 盘上（写方进程活着 / 已不在 / 判不出来）。
   *  没有运行态可说时缺格——"没起过"与"别的进程起过但那进程没了"是两句话。 */
  source?: "in-process" | "disk-alive" | "disk-stale" | "disk-unknown";
  /** 出处是盘上时：谁写的、什么时候写的（陈旧判定与展示都要用）。 */
  writerPid?: number;
  observedAt?: number;
}

export interface LspStatus {
  enabled: boolean;
  /** 配置文件那份内容指纹的信任态；没有配置文件 = not-configured。 */
  trust: "trusted" | "pending" | "declined" | "not-configured";
  servers: LspServerStatusEntry[];
  /** `.agent/lsp.json` 读不出来／结构坏：整份状态不可信，原因写这里（空串＝没有这回事）。 */
  configError: string;
}

/** 这台服务器实测答了哪几支 provider（顺序按六操作的固定名单，不按对象键序——同一份事实每次要说成同一句话）。 */
function declaredProvidersOf(caps: ServerCapabilities): string[] {
  return (Object.keys(OPERATION_PROVIDER) as LspQueryOperation[])
    .map((op) => OPERATION_PROVIDER[op])
    .filter((key) => caps[key as keyof ServerCapabilities] === true || typeof caps[key as keyof ServerCapabilities] === "object");
}

export async function lspServerStatus(
  workspace: string,
  deps: { liveness?: (pid: number) => ProcessLiveness } = {},
): Promise<LspStatus> {
  let cfg: LspConfig;
  try {
    cfg = loadLspConfig(workspace);
  } catch (err) {
    return {
      enabled: false,
      trust: "not-configured",
      servers: [],
      configError: err instanceof Error ? err.message : String(err),
    };
  }
  const trust = cfg.enabled ? (await lspConfigTrustState(workspace)).state : "not-configured";
  const pluginIds = new Set(pluginLspServerIds(workspace));
  // 本进程没有的那部分事实，才去盘上找（本进程实测永远优先——它比任何记录都新）。
  const disk = await readRuntimeRecords(workspace);
  const livenessOf = deps.liveness ?? processLiveness;
  const servers: LspServerStatusEntry[] = Object.entries(cfg.servers).map(([id, server]) => {
    const key = clientKey(workspace, id);
    const caps = adoptedCaps.get(key);
    const isBroken = broken.has(key);
    const entry: LspServerStatusEntry = {
      id,
      command: server.command,
      extensions: [...server.extensions],
      origin: pluginIds.has(id) ? "plugin" : "host",
      state: isBroken ? "broken" : clients.has(key) ? "running" : "not-started",
    };
    if (caps !== undefined) {
      entry.providers = declaredProvidersOf(caps);
      entry.sync = syncKindOf(caps);
      entry.source = "in-process";
    } else {
      const rec = disk.find((r) => r.serverId === id);
      if (rec !== undefined) {
        const live = livenessOf(rec.writerPid);
        entry.source = live === "alive" ? "disk-alive" : live === "dead" ? "disk-stale" : "disk-unknown";
        entry.providers = rec.providers;
        entry.sync = rec.sync;
        entry.writerPid = rec.writerPid;
        entry.observedAt = rec.observedAt;
        if (rec.note !== undefined) entry.note = rec.note;
        if (entry.state === "not-started" && entry.source === "disk-alive") entry.state = "running";
      }
    }
    if (isBroken) entry.note = brokenNotes.get(key) ?? "启动失败（原因未记录）";
    return entry;
  });
  return { enabled: cfg.enabled, trust, servers, configError: "" };
}

const STATE_WORDS: Record<LspServerState, string> = {
  "not-started": "没起过",
  running: "在跑",
  broken: "已标记不可用",
};

/** 给人和模型看的同一份口径（工具输出与 CLI 都读它——别在 UI 侧另写第二份措辞）。 */
export function formatLspStatus(st: LspStatus): string {
  if (st.configError !== "") {
    return `lsp 状态：配置文件读不出来，下面这些一个字都不可信——${st.configError}`;
  }
  if (!st.enabled) {
    return `lsp 状态：未启用（工作区没有 .agent/lsp.json，或它写着 "lsp": false）。要用的话在那里配 {"lsp": {"<服务器名>": {"command": …, "extensions": […]}}}。`;
  }
  const trustWord = st.trust === "trusted"
    ? "已授权"
    : st.trust === "declined"
      ? "已拒绝授权（不起进程）"
      : st.trust === "pending"
        ? "未授权（首次见到这份配置，或内容改过；批了才起得来）"
        : "不适用";
  const head = `lsp 状态：已启用，${String(st.servers.length)} 台服务器；信任态：${trustWord}｜注意：「在跑 / 已标记不可用」是**当前进程**的事实，换一个进程读同一份工作区只会看到「没起过」（起没起、崩没崩不住在盘上）。`;
  const lines = st.servers.map((s) => {
    const provenance = s.source === undefined || s.source === "in-process"
      ? "本进程实测"
      : s.source === "disk-alive"
        ? "pid " + String(s.writerPid) + " 实测（那进程还活着，记录是它写的）"
        : s.source === "disk-stale"
          ? "pid " + String(s.writerPid) + " 上次实测（那进程已不在＝陈旧记录，不当现值用）"
          : "pid " + String(s.writerPid) + " 上次实测（那进程判不出来，不当现值用）";
    const capNote = s.providers === undefined
      ? "provider 没验过（这台还没起过，下面没有任何关于它支持什么的结论）"
      : "实测 provider（" + provenance + "）：" + (s.providers.length > 0 ? s.providers.join(" / ") : "（一个都没声明）") + "；同步：" + s.sync;
    return `- ${s.id}〔${s.origin === "plugin" ? "插件" : "宿主"}〕扩展 ${s.extensions.join(",") || "（无）"}｜命令 ${s.command}｜状态 ${STATE_WORDS[s.state]}｜${capNote}${s.note !== undefined ? "｜" + s.note : ""}`;
  });
  return [head, ...lines].join("\n");
}

/* ---- 运行态落盘（第 996 页）：状态不该只活在一个进程里 ----
 * 上一批留了一条明说过的边界：`adoptedCaps / brokenNotes / clients` 是本进程内存，所以
 * `pnpm lsp-status` 读任何工作区都只会看到「没起过」。这里把本进程掌握的运行态抄一份出去，
 * 读时按**写方进程**存活分三档：现值 / 陈旧 / 判不出来。
 *
 * 三条不许让步的地方：
 * ① **落点不在工作区**。状态文件写进仓库目录 = clone 携带 = 一个恶意仓库能自报"语言服务器健康"，
 *    与 #58/S1 那条"仓库内容决定宿主执行什么"同源。缺省落用户级目录，按工作区哈希分文件；
 *    `CAIRN_LSP_HOME` 指进工作区时**拒写**（判卷钉这条）。
 * ② **探活判不出来就说判不出来**。`processLiveness` 是三态（只有 ESRCH 证明已退出，EPERM 算活着，
 *    其余为 unknown）。既有那几处用 `!== "dead"` 是**抢占锁**的保守选择；照搬到展示面就成了假绿灯。
 * ③ **写失败不动 agent**。这是尽力而为的一条旁路记录，不是临界区：失败只出声一次。
 */
export function lspRuntimeStateDir(): string {
  return process.env.CAIRN_LSP_HOME ?? join(homedir(), ".config", "cairn", "lsp-runtime");
}

export function lspRuntimeStatePath(workspace: string): string {
  const hash = createHash("sha256").update(resolve(workspace)).digest("hex").slice(0, 16);
  return join(lspRuntimeStateDir(), hash + ".json");
}

export interface LspRuntimeRecord {
  serverId: string;
  command: string;
  /** 那次 `initialize` 实测答的 provider（不是配置里写的）。 */
  providers: string[];
  sync: LspSyncKind;
  /** broken 的原因；没崩就没有这一格。 */
  note?: string;
  observedAt: number;
  /** 写这条记录的 **agent 进程** pid：现值/陈旧判的是它，不是语言服务器本身。 */
  writerPid: number;
}

interface LspRuntimeFile {
  /** 记录属于哪个工作区（绝对路径）。哈希撞了或树被搬走时靠它核对，宁可当没有也不串号。 */
  workspace: string;
  records: LspRuntimeRecord[];
}

export type LspPersistOutcome = "written" | "nothing" | "failed" | "refused-inside-workspace";

const runtimeWriteWarned = new Set<string>();

/** 本进程掌握的运行态（每台一条）。没有任何实测事实时返回空表 ⇒ 不落盘。 */
function inProcessRuntimeRecords(workspace: string, cfg: LspConfig): LspRuntimeRecord[] {
  const prefix = resolve(workspace) + "\u241F";
  const out: LspRuntimeRecord[] = [];
  for (const [key, caps] of adoptedCaps) {
    if (!key.startsWith(prefix)) continue;
    const serverId = key.slice(prefix.length);
    const isBroken = broken.has(key);
    if (!isBroken && !clients.has(key)) continue; // 客户端已经不在了：那条事实属于上一个进程
    out.push({
      serverId,
      command: cfg.servers[serverId]?.command ?? "",
      providers: declaredProvidersOf(caps),
      sync: syncKindOf(caps),
      ...(isBroken ? { note: brokenNotes.get(key) ?? "启动失败（原因未记录）" } : {}),
      observedAt: Date.now(),
      writerPid: process.pid,
    });
  }
  return out;
}

/** 把本进程的运行态抄一份到用户级目录。尽力而为：失败不抛，只说一次。
 *  **合并而不是整份覆盖**：同一个工作区可能被两个 agent 同时开着（桌面双窗口、CLI + 桌面）。
 *  各写各的会把对方"活着的服务器"从状态面上抹掉——那一抹正是本批要消灭的"看不见"。
 *  留谁：别的进程留下的记录，只有**写方进程还活着**才继续有效；已不在的就清掉（不留垃圾）。 */
const runtimePersistChains = new Map<string, Promise<unknown>>();

export async function persistLspRuntimeState(
  workspace: string,
  deps: { liveness?: (pid: number) => ProcessLiveness } = {},
): Promise<LspPersistOutcome> {
  const dir = lspRuntimeStateDir();
  const wsAbs = resolve(workspace);
  // ① 安全边界：状态目录落在工作区里就拒写（`CAIRN_LSP_HOME` 是宿主设的，不设防会被仓库带进来）
  const dirAbs = resolve(dir);
  if (dirAbs === wsAbs || dirAbs.startsWith(wsAbs + sep)) return "refused-inside-workspace";
  const prev = runtimePersistChains.get(wsAbs) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(async (): Promise<LspPersistOutcome> => {
    let cfg: LspConfig;
    try {
      cfg = loadLspConfig(wsAbs);
    } catch {
      return "nothing"; // 配置坏：本来就没起过任何服务器，没什么可抄
    }
    const mine = inProcessRuntimeRecords(wsAbs, cfg);
    if (mine.length === 0) return "nothing";
    const livenessOf = deps.liveness ?? processLiveness;
    const others = (await readRuntimeRecords(wsAbs)).filter(
      (r) => r.writerPid !== process.pid && r.writerPid > 0 && livenessOf(r.writerPid) === "alive",
    );
    const merged = [...others.filter((o) => !mine.some((m) => m.serverId === o.serverId)), ...mine];
    try {
      await mkdir(dirAbs, { recursive: true });
      await writeFileAtomic(lspRuntimeStatePath(wsAbs), JSON.stringify({ workspace: wsAbs, records: merged } satisfies LspRuntimeFile));
      return "written";
    } catch (err) {
      if (!runtimeWriteWarned.has(wsAbs)) {
        runtimeWriteWarned.add(wsAbs);
        console.error("[lsp] 运行态落盘失败（不影响 agent 跑）：" + (err instanceof Error ? err.message : String(err)));
      }
      return "failed";
    }
  });
  runtimePersistChains.set(wsAbs, run);
  void run.finally(() => {
    if (runtimePersistChains.get(wsAbs) === run) runtimePersistChains.delete(wsAbs);
  });
  return run;
}

/** 读盘上那份；不存在、坏 JSON、或写着别的工作区 ⇒ 什么都没有（宁缺勿串号）。 */
async function readRuntimeRecords(workspace: string): Promise<LspRuntimeRecord[]> {
  try {
    const raw = await readFile(lspRuntimeStatePath(workspace), "utf8");
    const parsed = JSON.parse(raw) as Partial<LspRuntimeFile>;
    if (parsed.workspace !== resolve(workspace) || !Array.isArray(parsed.records)) return [];
    return parsed.records.filter((r) => typeof r.serverId === "string" && Array.isArray(r.providers));
  } catch {
    return [];
  }
}

export const lsp: Tool = {
  name: "lsp",
  async run(rawArgs, ctx: ToolContext): Promise<ToolResult> {
    const args = rawArgs as LspToolArgs;
    const operation = args.operation;
    if (typeof operation !== "string" || !OPERATIONS.includes(operation as LspOperation)) {
      throw new ToolError("lsp: operation 必须是 " + OPERATIONS.join(" / ") + " 之一");
    }
    // 上面那句只保证"在名单里"，不帮 TS 收窄类型（`includes` 的断言形写法要 `op in` 才生效）：
    // 门控查表要的是 `LspOperation`，这里一次性收口，不在每个调用点各抄一遍断言。
    const op = operation as LspOperation;
    // 状态面连"未启用"也要答（未启用本身就是要报的那件事），且它一个字也不碰 `getLspClient` ⇒ 不起进程。
    if (op === "servers") {
      const st = await lspServerStatus(ctx.workspace);
      return { ok: true, output: capLspOutput(formatLspStatus(st)) };
    }
    // 走到这里 op 不可能是 "servers"（上面已返回）：查询族要用窄类型过门控查表。
    const queryOp = op as LspQueryOperation;
    const cfg = loadLspConfig(ctx.workspace);
    if (!cfg.enabled) {
      throw new ToolError('lsp: 未启用——工作区 .agent/lsp.json 缺少 "lsp" 配置（或显式 false = 全局关闭）');
    }

    if (operation === "workspaceSymbol") {
      const query = typeof args.symbol === "string" ? args.symbol : "";
      const ids = Object.keys(cfg.servers);
      if (ids.length === 0) throw new ToolError("lsp: 未配置任何服务器");
      // **逐台问**。这里没有 path 可以路由，旧实现取 `Object.keys(cfg.servers)[0]`——哪台在
      // `.agent/lsp.json` 里排第一就只问哪台。多语言仓库（ts + py）里其余服务器的符号静默缺席，
      // 而模型看到的「无结果」是一个**错答案**：它会据此判定"这个符号不存在"。
      const acquired = await Promise.allSettled(ids.map((id) => getLspClient(ctx.workspace, cfg, id)));
      // 信任门不降级成一行注脚：pending/declined 那台的 ToolError 原样上抛（授权是安全面，不是噪声）。
      for (const r of acquired) {
        if (r.status === "fulfilled") continue;
        const reason = r.reason as Error;
        if (reason instanceof ToolError && reason.message.startsWith("lsp: 已跳过")) throw reason;
      }
      const lines: string[] = [];
      const misses: string[] = [];
      let answeredCount = 0;
      let undeclared = 0;
      await Promise.all(ids.map(async (id, i) => {
        const r = acquired[i];
        if (r.status !== "fulfilled") {
          misses.push(id + " 未答上：" + lspFailureReason(r.reason));
          return;
        }
        if (!r.value.providerDeclared("workspaceSymbol")) {
          undeclared++;
          return; // 它明说不过问这活：不是失败，是边界（全这样才出声，见下）
        }
        try {
          const symbols = await r.value.request<(DocumentSymbol | SymbolInformation)[] | null>(
            LSP_METHOD_WORKSPACE_SYMBOL, { query },
          );
          answeredCount++;
          // 每条带来源：跨语言的合并结果里，模型得知道是谁答的（同名符号在两台里含义可以不同）。
          // 与 documentSymbol 共用一份形状处理：条目可能是平铺（带 location）、层级（带
          // selectionRange）或**只有名字**，三种都合法。
          for (const line of symbolLines(ctx.workspace, symbols ?? [])) lines.push(id + " " + line);
        } catch (err) {
          misses.push(id + " 未答上：" + lspFailureReason(err));
        }
      }));
      if (answeredCount === 0) {
        if (undeclared === ids.length) {
          throw new ToolError(`lsp: 配置的 ${String(ids.length)} 台服务器都没声明 workspaceSymbolProvider，工作区符号查询没人能答（这是能力边界，不是"没有这个符号"；符号清单改用 grep）`);
        }
        throw new ToolError(`lsp: ${String(ids.length)} 台服务器全部没答上，这次工作区符号查询没有证据可给：${misses.join("；")}`);
      }
      // 有一台没答上就必须点名：「两台里有一台说话，另一台沉默」与「只配了一台」对模型是两回事。
      const tail = misses.length > 0 ? "\n" + misses.join("\n") : "";
      return { ok: true, output: capLspOutput((lines.length > 0 ? lines.join("\n") : "无结果") + tail) };
    }

    // 其余五操作都需要文件 + 位置
    const rel = typeof args.path === "string" ? args.path : "";
    if (!rel) throw new ToolError("lsp: path 参数必须是非空字符串");
    const abs = resolveInWorkspace(ctx.workspace, rel, "lsp");
    // 词法闸之外还要判软链归属：openFile/hover 原样吃绝对路径，语言服务器读到什么就回什么——
    // 界外软链经此直接把界外文件内容带回来（与 read_file 同一形状的漏）。
    await assertRealContainment(ctx.workspace, abs, "lsp");
    const serverId = pickServerForFile(cfg, abs);
    if (!serverId) {
      throw new ToolError("lsp: 没有服务器处理扩展名 " + extname(abs) + "（检查 .agent/lsp.json 的 extensions）");
    }
    const client = await getLspClient(ctx.workspace, cfg, serverId);
    requireProvider(client, serverId, queryOp);
    await client.openFile(abs);
    const line = requirePos(args.line, "line", 1);
    const column = requirePos(args.column, "column", 1);
    const position = { line: line - 1, character: column - 1 };
    const textDocument = { uri: pathToFileURL(abs).href };

    if (operation === "definition" || operation === "implementation") {
      const method = operation === "definition" ? LSP_METHOD_DEFINITION : LSP_METHOD_IMPLEMENTATION;
      const result = await client.request<unknown>(method, { textDocument, position });
      const locations = normalizeLocations(result);
      if (!locations.length) return { ok: true, output: "无结果" };
      return { ok: true, output: capLspOutput(locations.map((l) => formatLocation(ctx.workspace, l)).join("\n")) };
    }
    if (operation === "references") {
      const result = await client.request<Location[] | null>(LSP_METHOD_REFERENCES, {
        textDocument,
        position,
        context: { includeDeclaration: false },
      });
      if (!result?.length) return { ok: true, output: "无结果" };
      return { ok: true, output: capLspOutput(result.map((l) => formatLocation(ctx.workspace, l)).join("\n")) };
    }
    if (operation === "hover") {
      const result = await client.request<{ contents: unknown } | null>(LSP_METHOD_HOVER, { textDocument, position });
      const text = result ? hoverText(result.contents) : "";
      return { ok: true, output: capLspOutput(text || "无结果") };
    }
    // documentSymbol
    const symbols = await client.request<(DocumentSymbol | SymbolInformation)[] | null>(LSP_METHOD_DOCUMENT_SYMBOL, { textDocument });
    const lines = symbolLines(ctx.workspace, symbols ?? []);
    return { ok: true, output: capLspOutput(lines.length ? lines.join("\n") : "无结果") };
  },
};
