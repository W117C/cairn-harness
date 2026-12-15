/** 延迟工具目录的纯检索面：给定目录与查询，按确定性 BM25 排序返回候选。
 *
 *  目录只描述「有什么、怎么调」；它不携带权限判定，也不激活任何东西。
 *  激活仍走各工具自己的门（MCP 的 `mcp_activate` + `gatedMcpTool`）。 */

import { isRecord } from "../is-record";

export interface ToolCatalogEntry {
  /** 可执行名（静态工具名 / MCP scoped 名）。 */
  name: string;
  description: string;
  /** 执行定义使用的完整 schema；查找预览可按需截短说明字段。 */
  inputSchema: Record<string, unknown>;
  source: "static" | "mcp";
  /** MCP 的 `plugin/server` 键；静态工具缺席。 */
  server?: string;
  /** 此刻是否已进入模型面。只作提示，不是权限。 */
  active: boolean;
  /** 调用哪个元工具可以让它进入下一轮工具面（仅未激活的 MCP 工具）。 */
  activation?: { tool: "mcp_activate"; server: string; tool_name: string };
}

export interface ToolSearchHit {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  source: ToolCatalogEntry["source"];
  server?: string;
  active: boolean;
  activation?: ToolCatalogEntry["activation"];
  /** inputSchema 是仅供模型查看的缩略副本；false/缺席表示与执行面原对象相同。 */
  inputSchemaTruncated?: boolean;
  score: number;
  matched: string[];
}

export interface ToolSearchOutcome {
  ok: boolean;
  /** ok=false 时的原因（空查询 / 超长查询）；不出部分结果。 */
  error?: string;
  query: string;
  hits: ToolSearchHit[];
  /** 目录里实际参与打分的条目数。 */
  scanned: number;
  /** 目录扫描或命中结果有省略；false 才表示本次查询看到了完整候选集。 */
  truncated: boolean;
}

export const TOOL_SEARCH_MAX_QUERY_CHARS = 200;
export const TOOL_SEARCH_MAX_RESULTS = 8;
export const TOOL_SEARCH_DEFAULT_RESULTS = 5;
/** 只给显式要求有界首扫的调用方使用；生产默认扫完整目录，避免第 513 项起永久不可发现。 */
export const TOOL_SEARCH_SCAN_LIMIT = 512;
/** 查找结果里的工具说明有界。 */
export const TOOL_SEARCH_DESCRIPTION_CHAR_LIMIT = 300;
/** schema 只缩略说明字符串；执行面保留完整原对象，结构与约束不改。 */
export const TOOL_SEARCH_SCHEMA_DESCRIPTION_CHAR_LIMIT = 600;

const BM25_K1 = 1.2;
const BM25_B = 0.75;

function tokenize(text: string): string[] {
  const normalized = text.toLowerCase();
  const words = normalized.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0);
  const out: string[] = [];
  for (const word of words) {
    out.push(word);
    // CJK 没有空格分词：整段按字二元组补一遍，避免「回显」只能靠整串命中。
    if (/[\u3400-\u9fff]/u.test(word)) {
      const chars = Array.from(word);
      if (chars.length === 1) out.push(chars[0]!);
      for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i]! + chars[i + 1]!);
    }
  }
  return out;
}

function uniqueTokens(text: string): Set<string> {
  return new Set(tokenize(text));
}

function capResultDescription(text: string): string {
  if (text.length <= TOOL_SEARCH_DESCRIPTION_CHAR_LIMIT) return text;
  const lineEnd = text.lastIndexOf("\n", TOOL_SEARCH_DESCRIPTION_CHAR_LIMIT);
  const cut = lineEnd > Math.floor(TOOL_SEARCH_DESCRIPTION_CHAR_LIMIT * 0.5)
    ? lineEnd
    : TOOL_SEARCH_DESCRIPTION_CHAR_LIMIT;
  return text.slice(0, cut)
    + " …[truncated: 描述 " + String(text.length) + " 字符超 "
    + String(TOOL_SEARCH_DESCRIPTION_CHAR_LIMIT) + " 上限]";
}

function capSchemaDescription(text: string): string {
  if (text.length <= TOOL_SEARCH_SCHEMA_DESCRIPTION_CHAR_LIMIT) return text;
  const lineEnd = text.lastIndexOf("\n", TOOL_SEARCH_SCHEMA_DESCRIPTION_CHAR_LIMIT);
  const cut = lineEnd > Math.floor(TOOL_SEARCH_SCHEMA_DESCRIPTION_CHAR_LIMIT * 0.5)
    ? lineEnd
    : TOOL_SEARCH_SCHEMA_DESCRIPTION_CHAR_LIMIT;
  return text.slice(0, cut) + " …[参数说明截断]";
}

const SCHEMA_MAP_KEYS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
]);
const SCHEMA_VALUE_KEYS = new Set([
  "additionalProperties",
  "additionalItems",
  "unevaluatedProperties",
  "unevaluatedItems",
  "propertyNames",
  "contains",
  "contentSchema",
  "items",
  "not",
  "if",
  "then",
  "else",
]);
const SCHEMA_ARRAY_KEYS = new Set(["prefixItems", "allOf", "anyOf", "oneOf"]);

/** 只遍历 JSON Schema 中承载子 schema 的关键字；const/default/enum 等约束值原样保留。 */
function capSearchSchemaNode(value: unknown, tally: { clamped: number }): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const next = capSearchSchemaNode(item, tally);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? out : value;
  }
  if (!isRecord(value)) return value;

  let out = value;
  let changed = false;
  const capOwn = (key: string, next: unknown): void => {
    if (next === value[key]) return;
    if (!changed) {
      out = { ...value };
      changed = true;
    }
    out[key] = next;
  };

  if (typeof value.description === "string") {
    const description = capSchemaDescription(value.description);
    if (description !== value.description) {
      tally.clamped++;
      capOwn("description", description);
    }
  }

  for (const [key, child] of Object.entries(value)) {
    if (SCHEMA_MAP_KEYS.has(key) && isRecord(child)) {
      let mapOut = child;
      let mapChanged = false;
      for (const [name, schema] of Object.entries(child)) {
        const next = capSearchSchemaNode(schema, tally);
        if (next === schema) continue;
        if (!mapChanged) {
          mapOut = { ...child };
          mapChanged = true;
        }
        mapOut[name] = next;
      }
      if (mapChanged) capOwn(key, mapOut);
      continue;
    }
    if (SCHEMA_VALUE_KEYS.has(key)) {
      capOwn(key, capSearchSchemaNode(child, tally));
      continue;
    }
    if (SCHEMA_ARRAY_KEYS.has(key) && Array.isArray(child)) {
      capOwn(key, capSearchSchemaNode(child, tally));
    }
  }
  return out;
}

function capSearchInputSchema(schema: Record<string, unknown>): {
  schema: Record<string, unknown>;
  clamped: number;
} {
  const tally = { clamped: 0 };
  return {
    schema: capSearchSchemaNode(schema, tally) as Record<string, unknown>,
    clamped: tally.clamped,
  };
}

interface ScoredEntry {
  entry: ToolCatalogEntry;
  matchRank: number;
  score: number;
  matched: string[];
}

interface PreparedCatalogEntry {
  entry: ToolCatalogEntry;
  nameTokens: string[];
  docTokens: string[];
}

/** 名称与描述一起进打分面；名称 token 额外加权。
 *  精确标识符（完整名 / bare 名 / 查询是名字的一段）享有显式加成，
 *  这样「找 `echo`」不会被一段长描述里的语义散文压过去。 */
function scoreEntry(prepared: PreparedCatalogEntry, queryTokens: readonly string[], queryRaw: string, idf: Map<string, number>, avgdl: number): ScoredEntry | null {
  const { entry, nameTokens, docTokens: all } = prepared;
  if (all.length === 0) return null;
  const tf = new Map<string, number>();
  for (const t of all) tf.set(t, (tf.get(t) ?? 0) + 1);
  const dl = all.length;
  let score = 0;
  const matched: string[] = [];
  for (const q of queryTokens) {
    const idfValue = idf.get(q);
    if (idfValue === undefined) continue;
    const freq = tf.get(q);
    if (freq === undefined) continue;
    score += idfValue * (freq * (BM25_K1 + 1)) / (freq + BM25_K1 * (1 - BM25_B + BM25_B * dl / avgdl));
    if (!matched.includes(q)) matched.push(q);
  }
  const query = queryRaw.trim();
  const queryLower = query.toLowerCase();
  const nameLower = entry.name.toLowerCase();
  const bareName = entry.name.includes("__")
    ? entry.name.slice(entry.name.lastIndexOf("__") + 2)
    : entry.name;
  const bareNameLower = bareName.toLowerCase();
  let matchRank = 0;
  if (query === entry.name) matchRank = 4;
  else if (queryLower === nameLower) matchRank = 3;
  else if (query === bareName) matchRank = 2;
  else if (queryLower === bareNameLower) matchRank = 1;

  if (queryLower === nameLower || queryLower === bareNameLower) score += 12;
  else if (nameTokens.includes(queryLower)) score += 5;
  else if (queryLower.length >= 3 && nameLower.includes(queryLower)) score += 2;
  if (queryLower.length >= 3 && entry.description.toLowerCase().includes(queryLower)) score += 1.5;
  if (score <= 0) return null;
  return {
    entry,
    matchRank,
    score: Math.round(score * 10_000) / 10_000,
    matched: matched.slice(0, 12),
  };
}

/** 确定性检索：匹配层级降序、分数降序、名字升序。同分同名的条目按目录顺序（排序稳定）。 */
export function searchToolCatalog(
  catalog: readonly ToolCatalogEntry[],
  query: string,
  opts: { maxResults?: number; scanLimit?: number } = {},
): ToolSearchOutcome {
  const raw = query.trim();
  if (raw === "") {
    return { ok: false, error: "tool_search: query 必填（要查能力就用一句话描述；不要空查）", query: raw, hits: [], scanned: 0, truncated: false };
  }
  if (raw.length > TOOL_SEARCH_MAX_QUERY_CHARS) {
    return {
      ok: false,
      error: "tool_search: query 超过 " + String(TOOL_SEARCH_MAX_QUERY_CHARS) + " 字符（收到 " + String(raw.length) + "）——收窄到要查的能力名",
      query: raw,
      hits: [],
      scanned: 0,
      truncated: false,
    };
  }
  const scanLimit = opts.scanLimit === undefined ? catalog.length : Math.max(1, opts.scanLimit);
  const scannedCatalog = catalog.slice(0, scanLimit);
  const scanTruncated = catalog.length > scannedCatalog.length;
  const queryTokens = [...uniqueTokens(raw)];
  if (queryTokens.length === 0) {
    return { ok: true, query: raw, hits: [], scanned: scannedCatalog.length, truncated: scanTruncated };
  }
  const prepared = scannedCatalog.map((entry) => {
    const nameTokens = tokenize(entry.name);
    const descTokens = tokenize(entry.description + " " + (entry.server ?? ""));
    return { entry, nameTokens, docTokens: [...nameTokens, ...descTokens] };
  });
  const df = new Map<string, number>();
  let totalLen = 0;
  for (const { docTokens } of prepared) {
    totalLen += docTokens.length;
    for (const t of new Set(docTokens)) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const avgdl = prepared.length === 0 ? 0 : Math.max(1, totalLen / prepared.length);
  const idf = new Map<string, number>();
  for (const [t, count] of df) {
    idf.set(t, Math.log(1 + (prepared.length - count + 0.5) / (count + 0.5)));
  }
  const limit = Math.min(TOOL_SEARCH_MAX_RESULTS, Math.max(1, opts.maxResults ?? TOOL_SEARCH_DEFAULT_RESULTS));
  const ranked = prepared
    .map((candidate) => scoreEntry(candidate, queryTokens, raw, idf, avgdl))
    .filter((hit): hit is ScoredEntry => hit !== null)
    .sort((left, right) =>
      right.matchRank - left.matchRank
      || right.score - left.score
      || left.entry.name.localeCompare(right.entry.name)
    );
  const shown = ranked.slice(0, limit);
  const truncated = scanTruncated || ranked.length > shown.length;
  const hits = shown
    .map(({ entry, score, matched }) => {
      const activation = entry.activation ?? (entry.source === "mcp" && !entry.active && entry.server !== undefined
        ? { tool: "mcp_activate" as const, server: entry.server, tool_name: entry.name }
        : undefined);
      const inputSchema = capSearchInputSchema(entry.inputSchema);
      return {
        name: entry.name,
        description: capResultDescription(entry.description),
        inputSchema: inputSchema.schema,
        source: entry.source,
        ...(entry.server !== undefined ? { server: entry.server } : {}),
        active: entry.active,
        ...(activation !== undefined ? { activation } : {}),
        ...(inputSchema.clamped > 0 ? { inputSchemaTruncated: true } : {}),
        score,
        matched,
      };
    });
  return { ok: true, query: raw, hits, scanned: scannedCatalog.length, truncated };
}
