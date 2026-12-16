// 可分享包（Stage 6）：只导出脱敏后的工作流/Bot/产物；API key/密钥、本地绝对路径与
// 未授权会话日志在导出与导入两侧都会被剥掉。范围预览在写入/导入前给出，访问令牌与
// 授权撤销落在 share-grants.json（只存 token 哈希，不存明文）；绑定授权的包内嵌
// 由 token 派生密钥认证的 grantProof，供收件机离线校验范围/过期/内容摘要。
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { writeFileAtomic } from "../atomic-write";
import { isRecord } from "../is-record";

export const SHARE_BUNDLE_FORMAT = "cairn-share-v1" as const;
export const SHARE_GRANTS_SCHEMA_VERSION = 1 as const;
export const SHARE_MAX_BYTES = 2 * 1024 * 1024;
export const SHARE_SCOPES = ["workflows", "bots", "artifacts", "sessions"] as const;
export type ShareScope = (typeof SHARE_SCOPES)[number];

const DEFAULT_EXPORT_SCOPES: readonly ShareScope[] = ["workflows", "bots", "artifacts"];

export interface SanitizationCounts {
  secrets: number;
  paths: number;
  sessionLogs: number;
}

export interface ShareScopeSummary {
  scope: ShareScope;
  included: boolean;
  count: number;
  available: number;
  itemNames: string[];
  strippedSecrets: number;
  strippedPaths: number;
  blockedSessionLogs: number;
  reason?: string;
}

export interface ShareExportPreview {
  format: typeof SHARE_BUNDLE_FORMAT;
  scopes: ShareScopeSummary[];
  totals: {
    items: number;
    secretsStripped: number;
    pathsStripped: number;
    sessionLogsBlocked: number;
  };
  warnings: string[];
}

export interface ShareGrantProof {
  version: 1;
  /** 必须等于顶层 grantId = sha256(token)。 */
  id: string;
  scopes: ShareScope[];
  expiresAt: string | null;
  /** sha256(canonicalJson(去掉 grantId/grantProof 的包内容投影))。 */
  bundleDigest: string;
  /** HMAC-SHA256(token 派生密钥, canonicalJson(除 mac 外的证明字段))。 */
  mac: string;
}

export interface ShareBundle {
  format: typeof SHARE_BUNDLE_FORMAT;
  exportedAt: string;
  scopes: ShareScope[];
  workflows: Record<string, unknown>[];
  bots: Record<string, unknown>[];
  teams: Record<string, unknown>[];
  artifacts: Record<string, unknown>[];
  sessions?: Record<string, unknown>[];
  grantId?: string;
  grantProof?: ShareGrantProof;
}

export interface ShareBundleInput {
  workflows?: readonly unknown[];
  bots?: readonly unknown[];
  teams?: readonly unknown[];
  artifacts?: readonly unknown[];
  sessions?: readonly unknown[];
}

export interface ShareExportGrant {
  token: string;
  scopes: readonly ShareScope[];
  expiresAt: string | null;
}

export interface ShareExportOptions {
  scopes?: readonly ShareScope[];
  /** 会话日志按 id 显式授权；未列出的会话一律剔除。 */
  authorizedSessionIds?: readonly string[];
  exportedAt?: string;
  /** 绑定刚签发的分享授权：写入 grantId 与可离线验证的 grantProof（不写明文 token）。 */
  grant?: ShareExportGrant;
  /** 旧调用方仅写 grantId（无证明，只在本机账本可验证时有效）。 */
  grantId?: string;
}

export interface ShareImportOptions {
  accessToken?: string;
  /** 本机 share-grants.json 状态：匹配授权时以账本撤销/过期/范围为准；不匹配时验证包内证明。 */
  grants?: ShareGrantsState;
  now?: string;
  scopes?: readonly ShareScope[];
}

export interface ShareImportPreview extends ShareExportPreview {
  ok: boolean;
  error?: string;
  exportedAt?: string;
  inventory: { workflows: number; bots: number; teams: number; artifacts: number; sessions: number };
}

export type ShareImportResult =
  | { ok: true; bundle: ShareBundle; preview: ShareImportPreview }
  | { ok: false; error: string; preview: ShareImportPreview };

export class ShareBundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShareBundleError";
  }
}

const SECRET_KEY_SET = new Set([
  "apikey", "apikeys", "secret", "secretkey", "clientsecret", "token", "accesstoken",
  "refreshtoken", "idtoken", "authtoken", "sessiontoken", "bearer", "password", "passwd",
  "passphrase", "authorization", "cookie", "cookies", "credential", "credentials",
  "privatekey", "accesskey", "keyenvname",
]);
const SESSION_LOG_KEYS = /^(?:sessionlogs?|transcripts?|transcriptpath|eventspath|jsonlpath|rawlog|sessionjsonl)$/i;
const PATH_KEYS = new Set([
  "workspace", "projectpath", "parentdir", "skillmdpath", "logpath", "sourcepath", "root",
  "cwd", "filepath", "installedpath", "targetroot", "disabledroot", "projectroot", "pluginroot",
  "dir", "directory", "path",
]);
const STRONGLY_LOCAL_PATH_KEYS = new Set([
  "workspace", "projectpath", "parentdir", "skillmdpath", "logpath", "sourcepath", "filepath",
  "installedpath", "targetroot", "disabledroot", "projectroot", "pluginroot",
]);
const PATH_LIST_KEYS = new Set(["allowedprojects"]);
const PURCHASE_KEY_RE = /(?:apikey|secret|token|password|passwd|passphrase|credential|privatekey|accesskey)$/;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isSecretKey(key: string): boolean {
  const normalized = normalizeKey(key);
  if (SECRET_KEY_SET.has(normalized)) return true;
  // `maxTokens`/`tokens` 是计数不是凭据；单数 token 及各种 *Token 才是密钥。
  if (normalized.endsWith("tokens")) return false;
  return PURCHASE_KEY_RE.test(normalized);
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function shareTokenHash(token: string): string {
  return sha256Hex(token);
}

const HEX64_RE = /^[a-f0-9]{64}$/;

/** 与 JSON 序列化结果无关的确定性序列化：对象键排序、数组保序。 */
function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const body = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",");
    return `{${body}}`;
  }
  return "null";
}

/** 授权范围统一按 SHARE_SCOPES 声明顺序去重，供证明载荷与校验使用。 */
function canonicalScopes(scopes: readonly ShareScope[]): ShareScope[] {
  const set = new Set(scopes);
  return SHARE_SCOPES.filter((scope) => set.has(scope));
}

/** 证明摘要覆盖的包内容投影（不含 grantId/grantProof）；缺省键按缺省计入。 */
function shareContentForDigest(root: Record<string, unknown>): Record<string, unknown> {
  const content: Record<string, unknown> = {
    format: root.format,
    exportedAt: root.exportedAt,
    scopes: root.scopes,
    workflows: root.workflows,
    bots: root.bots,
    teams: root.teams,
    artifacts: root.artifacts,
  };
  if (Object.prototype.hasOwnProperty.call(root, "sessions")) content.sessions = root.sessions;
  return content;
}

function shareGrantProofKey(token: string): Buffer {
  return createHmac("sha256", token).update("cairn-share-v1/share-grant-proof-key", "utf8").digest();
}

interface ShareGrantProofPayload {
  version: 1;
  id: string;
  scopes: ShareScope[];
  expiresAt: string | null;
  bundleDigest: string;
}

function shareGrantProofMac(token: string, payload: ShareGrantProofPayload): Buffer {
  return createHmac("sha256", shareGrantProofKey(token)).update(canonicalJson(payload), "utf8").digest();
}

function parseShareGrantProof(raw: unknown): ShareGrantProof | null {
  if (!isRecord(raw)) return null;
  const expectedKeys = ["bundleDigest", "expiresAt", "id", "mac", "scopes", "version"];
  const keys = Object.keys(raw).sort();
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) return null;
  if (raw.version !== 1) return null;
  if (typeof raw.id !== "string" || !HEX64_RE.test(raw.id)) return null;
  if (typeof raw.bundleDigest !== "string" || !HEX64_RE.test(raw.bundleDigest)) return null;
  if (typeof raw.mac !== "string" || !HEX64_RE.test(raw.mac)) return null;
  if (!(raw.expiresAt === null || isTimestamp(raw.expiresAt))) return null;
  const rawScopes = raw.scopes;
  if (!Array.isArray(rawScopes) || rawScopes.length === 0) return null;
  if (!rawScopes.every((scope): scope is ShareScope => typeof scope === "string" && (SHARE_SCOPES as readonly string[]).includes(scope))) {
    return null;
  }
  const scopes = canonicalScopes(rawScopes);
  if (scopes.length !== rawScopes.length || scopes.some((scope, index) => scope !== rawScopes[index])) return null;
  return {
    version: 1,
    id: raw.id,
    scopes,
    expiresAt: raw.expiresAt,
    bundleDigest: raw.bundleDigest,
    mac: raw.mac,
  };
}

function verifyShareGrantProof(
  rawProof: unknown,
  grantId: string,
  root: Record<string, unknown>,
  token: string,
  scopes: readonly ShareScope[],
  now: string,
): string | null {
  const proof = parseShareGrantProof(rawProof);
  if (proof === null || proof.id !== grantId) return "分享授权证明非法";
  const digest = sha256Hex(canonicalJson(shareContentForDigest(root)));
  if (proof.bundleDigest !== digest) return "分享包内容与授权证明摘要不匹配";
  const expected = shareGrantProofMac(token, {
    version: proof.version,
    id: proof.id,
    scopes: proof.scopes,
    expiresAt: proof.expiresAt,
    bundleDigest: proof.bundleDigest,
  });
  const actual = Buffer.from(proof.mac, "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return "分享授权证明校验失败";
  if (proof.expiresAt !== null && Date.parse(proof.expiresAt) <= Date.parse(now)) return "分享授权已过期";
  if (scopes.some((scope) => !proof.scopes.includes(scope))) return "分享授权范围不包含所选范围";
  return null;
}

export function defaultShareGrantsPath(appDataDir?: string): string {
  const base = appDataDir ?? process.env.DSH_APPDATA ?? join(homedir(), ".config", "cairn");
  return join(resolve(base), "share-grants.json");
}

const INLINE_SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(api[_-]?key|access[_-]?token|secret[_-]?key|password)\s*[:=]\s*["']?[^\s"',;]+/gi,
];
const LOCAL_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/\/[^\s"'`<>)]+/gi,
  /(?<![\w:])\/(?:Users|home|private|tmp|var|opt|Volumes|mnt|root|srv|etc|usr|Library)(?:\/[^\s"'`<>)|,;]+)?/g,
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"'`<>)|,;]+/g,
];

function looksLikeLocalAbsolutePath(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "") return false;
  return /^(?:\/(?:Users|home|private|tmp|var|opt|Volumes|mnt|root|srv|etc|usr|Library)(?:\/|$)|[A-Za-z]:[\\/]|file:\/\/\/)/.test(trimmed)
    || /^\/[^\s/]/.test(trimmed);
}

interface SanitizeContext {
  counts: SanitizationCounts;
  allowSessionLogs: boolean;
  blockedSessionKeys: number;
}

function sanitizeString(text: string, ctx: SanitizeContext): string {
  let out = text;
  for (const pattern of INLINE_SECRET_PATTERNS) {
    out = out.replace(pattern, (match, group1?: string) => {
      ctx.counts.secrets += 1;
      if (pattern.source.startsWith("\\b(api")) {
        return `${group1 ?? "secret"}=[REDACTED]`;
      }
      return "[REDACTED]";
    });
  }
  for (const pattern of LOCAL_PATH_PATTERNS) {
    out = out.replace(pattern, () => {
      ctx.counts.paths += 1;
      return "[LOCAL_PATH]";
    });
  }
  return out;
}

function sanitizeValue(value: unknown, ctx: SanitizeContext, keyHint?: string): unknown {
  if (typeof value === "string") return sanitizeString(value, ctx);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, ctx));
  }
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (isSecretKey(key)) {
      ctx.counts.secrets += 1;
      continue;
    }
    if (SESSION_LOG_KEYS.test(key)) {
      if (!ctx.allowSessionLogs) {
        ctx.counts.sessionLogs += 1;
        ctx.blockedSessionKeys += 1;
        continue;
      }
      out[key] = sanitizeValue(raw, ctx);
      continue;
    }
    if (PATH_LIST_KEYS.has(normalizeKey(key)) && Array.isArray(raw)) {
      const kept: unknown[] = [];
      for (const entry of raw) {
        if (typeof entry === "string") {
          if (entry === "*") { kept.push(entry); continue; }
          if (looksLikeLocalAbsolutePath(entry)) { ctx.counts.paths += 1; continue; }
          kept.push(sanitizeString(entry, ctx));
        } else {
          kept.push(sanitizeValue(entry, ctx));
        }
      }
      out[key] = kept;
      continue;
    }
    if (PATH_KEYS.has(normalizeKey(key)) && typeof raw === "string") {
      if (looksLikeLocalAbsolutePath(raw) || STRONGLY_LOCAL_PATH_KEYS.has(normalizeKey(key)) && raw.startsWith("/")) {
        ctx.counts.paths += 1;
        continue;
      }
      out[key] = sanitizeString(raw, ctx);
      continue;
    }
    out[key] = sanitizeValue(raw, ctx);
  }
  return out;
}

function sanitizeRecordList(
  items: readonly unknown[] | undefined,
  ctx: SanitizeContext,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const item of items ?? []) {
    if (!isRecord(item)) continue;
    const sanitized = sanitizeValue(item, ctx);
    if (isRecord(sanitized)) out.push(sanitized);
  }
  return out;
}

function itemLabel(item: Record<string, unknown>, index: number): string {
  for (const key of ["name", "id", "handle", "title"]) {
    const value = item[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return `#${String(index + 1)}`;
}

function normalizeScopes(scopes: readonly ShareScope[] | undefined, fallback: readonly ShareScope[]): ShareScope[] {
  const source = scopes ?? fallback;
  const out: ShareScope[] = [];
  for (const scope of source) {
    if (!(SHARE_SCOPES as readonly string[]).includes(scope)) {
      throw new ShareBundleError(`未知分享范围：${String(scope)}`);
    }
    if (!out.includes(scope)) out.push(scope);
  }
  return out;
}

interface BuiltShare {
  bundle: ShareBundle;
  preview: ShareExportPreview;
}

function buildShare(input: ShareBundleInput, options: ShareExportOptions): BuiltShare {
  const requested = normalizeScopes(options.scopes, DEFAULT_EXPORT_SCOPES);
  const authorizedSessions = new Set(options.authorizedSessionIds ?? []);
  const totalCounts: SanitizationCounts = { secrets: 0, paths: 0, sessionLogs: 0 };
  const summaries: ShareScopeSummary[] = [];

  const countsFor = (before: SanitizationCounts): { strippedSecrets: number; strippedPaths: number; blockedSessionLogs: number } => ({
    strippedSecrets: totalCounts.secrets - before.secrets,
    strippedPaths: totalCounts.paths - before.paths,
    blockedSessionLogs: totalCounts.sessionLogs - before.sessionLogs,
  });

  const ctxFor = (allowSessionLogs: boolean): SanitizeContext => ({
    counts: totalCounts,
    allowSessionLogs,
    blockedSessionKeys: 0,
  });

  const workflows: Record<string, unknown>[] = [];
  if (requested.includes("workflows")) {
    const before = { ...totalCounts };
    const ctx = ctxFor(false);
    workflows.push(...sanitizeRecordList(input.workflows, ctx));
    const diff = countsFor(before);
    summaries.push({
      scope: "workflows", included: true, count: workflows.length,
      available: input.workflows?.length ?? 0,
      itemNames: workflows.slice(0, 20).map(itemLabel),
      ...diff,
      ...(diff.blockedSessionLogs > 0 ? { reason: `已剔除 ${String(diff.blockedSessionLogs)} 处未授权的会话日志` } : {}),
    });
  } else {
    summaries.push({
      scope: "workflows", included: false, count: 0, available: input.workflows?.length ?? 0,
      itemNames: [], strippedSecrets: 0, strippedPaths: 0, blockedSessionLogs: 0, reason: "未选择导出范围",
    });
  }

  const bots: Record<string, unknown>[] = [];
  const teams: Record<string, unknown>[] = [];
  if (requested.includes("bots")) {
    const before = { ...totalCounts };
    const ctx = ctxFor(false);
    bots.push(...sanitizeRecordList(input.bots, ctx));
    teams.push(...sanitizeRecordList(input.teams, ctx));
    const diff = countsFor(before);
    const combined = [...bots, ...teams];
    summaries.push({
      scope: "bots", included: true, count: combined.length,
      available: (input.bots?.length ?? 0) + (input.teams?.length ?? 0),
      itemNames: combined.slice(0, 20).map(itemLabel),
      ...diff,
      ...(diff.blockedSessionLogs > 0 ? { reason: `已剔除 ${String(diff.blockedSessionLogs)} 处未授权的会话日志` } : {}),
    });
  } else {
    summaries.push({
      scope: "bots", included: false, count: 0,
      available: (input.bots?.length ?? 0) + (input.teams?.length ?? 0),
      itemNames: [], strippedSecrets: 0, strippedPaths: 0, blockedSessionLogs: 0, reason: "未选择导出范围",
    });
  }

  const artifacts: Record<string, unknown>[] = [];
  if (requested.includes("artifacts")) {
    const before = { ...totalCounts };
    const ctx = ctxFor(false);
    artifacts.push(...sanitizeRecordList(input.artifacts, ctx));
    const diff = countsFor(before);
    summaries.push({
      scope: "artifacts", included: true, count: artifacts.length,
      available: input.artifacts?.length ?? 0,
      itemNames: artifacts.slice(0, 20).map(itemLabel),
      ...diff,
      ...(diff.blockedSessionLogs > 0 ? { reason: `已剔除 ${String(diff.blockedSessionLogs)} 处未授权的会话日志` } : {}),
    });
  } else {
    summaries.push({
      scope: "artifacts", included: false, count: 0, available: input.artifacts?.length ?? 0,
      itemNames: [], strippedSecrets: 0, strippedPaths: 0, blockedSessionLogs: 0, reason: "未选择导出范围",
    });
  }

  const sessions: Record<string, unknown>[] = [];
  let unauthorizedSessions = 0;
  {
    const before = { ...totalCounts };
    const ctx = ctxFor(true);
    for (const raw of input.sessions ?? []) {
      const id = isRecord(raw) && typeof raw.id === "string" ? raw.id : null;
      const authorized = id !== null && authorizedSessions.has(id);
      if (!requested.includes("sessions") || !authorized) {
        unauthorizedSessions += 1;
        totalCounts.sessionLogs += 1;
        continue;
      }
      if (isRecord(raw)) {
        const sanitized = sanitizeValue(raw, ctx);
        if (isRecord(sanitized)) sessions.push(sanitized);
      }
    }
    const diff = countsFor(before);
    const sessionRequested = requested.includes("sessions");
    const sessionIncluded = sessionRequested && sessions.length > 0;
    let reason: string | undefined;
    if (!sessionRequested) reason = "未选择导出范围";
    else if (sessions.length === 0) reason = authorizedSessions.size === 0 ? "会话日志需要显式授权" : "没有匹配授权 id 的会话日志";
    else if (unauthorizedSessions > 0) reason = `已剔除非授权会话 ${String(unauthorizedSessions)} 条`;
    summaries.push({
      scope: "sessions", included: sessionIncluded, count: sessions.length,
      available: input.sessions?.length ?? 0,
      itemNames: sessions.slice(0, 20).map(itemLabel),
      strippedSecrets: diff.strippedSecrets,
      strippedPaths: diff.strippedPaths,
      blockedSessionLogs: unauthorizedSessions,
      ...(reason !== undefined ? { reason } : {}),
    });
  }

  const scopes: ShareScope[] = requested.filter((scope) => scope !== "sessions" || sessions.length > 0);
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  if (options.grantId !== undefined && !HEX64_RE.test(options.grantId)) {
    throw new ShareBundleError("grantId 必须是 64 位十六进制 token 哈希");
  }
  const baseBundle: ShareBundle = {
    format: SHARE_BUNDLE_FORMAT,
    exportedAt,
    scopes,
    workflows,
    bots,
    teams,
    artifacts,
    ...(sessions.length > 0 ? { sessions } : {}),
  };
  let bundle: ShareBundle = baseBundle;
  if (options.grant !== undefined) {
    const grant = options.grant;
    if (typeof grant.token !== "string" || grant.token === "") {
      throw new ShareBundleError("分享授权缺少访问令牌");
    }
    const grantScopes = canonicalScopes(normalizeScopes(grant.scopes, []));
    if (grantScopes.length === 0) throw new ShareBundleError("分享授权至少需要一个范围");
    if (!(grant.expiresAt === null || isTimestamp(grant.expiresAt))) {
      throw new ShareBundleError("分享授权过期时间非法");
    }
    if (scopes.some((scope) => !grantScopes.includes(scope))) {
      throw new ShareBundleError("分享范围超出授权范围");
    }
    const id = shareTokenHash(grant.token);
    if (options.grantId !== undefined && options.grantId !== id) {
      throw new ShareBundleError("grantId 与分享授权令牌不匹配");
    }
    const bundleDigest = sha256Hex(canonicalJson(shareContentForDigest(baseBundle as unknown as Record<string, unknown>)));
    const payload: ShareGrantProofPayload = {
      version: 1,
      id,
      scopes: grantScopes,
      expiresAt: grant.expiresAt,
      bundleDigest,
    };
    bundle = {
      ...baseBundle,
      grantId: id,
      grantProof: { ...payload, mac: shareGrantProofMac(grant.token, payload).toString("hex") },
    };
  } else if (options.grantId !== undefined) {
    bundle = { ...baseBundle, grantId: options.grantId };
  }

  const warnings: string[] = [];
  if (totalCounts.secrets > 0) warnings.push(`已剔除 ${String(totalCounts.secrets)} 处 API key/密钥`);
  if (totalCounts.paths > 0) warnings.push(`已剔除 ${String(totalCounts.paths)} 处本地绝对路径`);
  if (unauthorizedSessions > 0) warnings.push(`已剔除 ${String(unauthorizedSessions)} 条未授权会话日志`);
  if (requested.includes("sessions") && sessions.length === 0) warnings.push("未包含任何已授权会话日志");

  const order: readonly ShareScope[] = ["workflows", "bots", "artifacts", "sessions"];
  summaries.sort((a, b) => order.indexOf(a.scope) - order.indexOf(b.scope));
  const items = workflows.length + bots.length + teams.length + artifacts.length + sessions.length;
  return {
    bundle,
    preview: {
      format: SHARE_BUNDLE_FORMAT,
      scopes: summaries,
      totals: {
        items,
        secretsStripped: totalCounts.secrets,
        pathsStripped: totalCounts.paths,
        sessionLogsBlocked: unauthorizedSessions,
      },
      warnings,
    },
  };
}

/** 范围预览：与导出共用同一脱敏/授权管线，但只返回计数与告警，不产生包也不写盘。 */
export function previewShareExport(input: ShareBundleInput, options: ShareExportOptions = {}): ShareExportPreview {
  return buildShare(input, options).preview;
}

export function buildShareBundle(input: ShareBundleInput, options: ShareExportOptions = {}): {
  bundle: ShareBundle;
  preview: ShareExportPreview;
} {
  const built = buildShare(input, options);
  return { bundle: built.bundle, preview: built.preview };
}

export function exportShareBundle(input: ShareBundleInput, options: ShareExportOptions = {}): {
  json: string;
  bundle: ShareBundle;
  preview: ShareExportPreview;
} {
  const { bundle, preview } = buildShareBundle(input, options);
  const json = JSON.stringify(bundle, null, 2) + "\n";
  if (Buffer.byteLength(json, "utf8") > SHARE_MAX_BYTES) {
    throw new ShareBundleError(`分享包超过上限 ${String(SHARE_MAX_BYTES)} 字节`);
  }
  return { json, bundle, preview };
}

function emptyImportPreview(error?: string): ShareImportPreview {
  return {
    ok: error === undefined,
    ...(error !== undefined ? { error } : {}),
    format: SHARE_BUNDLE_FORMAT,
    scopes: SHARE_SCOPES.map((scope) => ({
      scope, included: false, count: 0, available: 0, itemNames: [],
      strippedSecrets: 0, strippedPaths: 0, blockedSessionLogs: 0,
      ...(error !== undefined ? { reason: error } : {}),
    })),
    totals: { items: 0, secretsStripped: 0, pathsStripped: 0, sessionLogsBlocked: 0 },
    inventory: { workflows: 0, bots: 0, teams: 0, artifacts: 0, sessions: 0 },
    warnings: error !== undefined ? [error] : [],
  };
}

function parseShareRaw(raw: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  if (typeof raw === "string") {
    if (Buffer.byteLength(raw, "utf8") > SHARE_MAX_BYTES) {
      return { ok: false, error: `分享包超过上限 ${String(SHARE_MAX_BYTES)} 字节` };
    }
    try {
      return { ok: true, value: JSON.parse(raw) as unknown };
    } catch {
      return { ok: false, error: "不是合法 JSON" };
    }
  }
  if (typeof raw === "object" && raw !== null) {
    let encoded: string;
    try {
      encoded = JSON.stringify(raw);
    } catch {
      return { ok: false, error: "分享包不可序列化" };
    }
    if (Buffer.byteLength(encoded, "utf8") > SHARE_MAX_BYTES) {
      return { ok: false, error: `分享包超过上限 ${String(SHARE_MAX_BYTES)} 字节` };
    }
    return { ok: true, value: raw };
  }
  return { ok: false, error: "分享包必须是 JSON 对象" };
}

function validateGrantAccess(
  grantId: string,
  opts: ShareImportOptions,
  scopes: readonly ShareScope[],
  root: Record<string, unknown>,
): string | null {
  if (opts.accessToken === undefined || opts.accessToken === "") return "分享包需要访问令牌";
  if (shareTokenHash(opts.accessToken) !== grantId) return "访问令牌与分享包不匹配";
  const now = opts.now ?? new Date().toISOString();
  const hasProof = root.grantProof !== undefined;
  const local = opts.grants?.grants.find((item) => item.id === grantId);
  if (local !== undefined) {
    // 本机账本存有匹配授权时仍是权威：撤销/过期/范围优先按账本判定。
    if (local.revokedAt !== null) return "分享授权已撤销";
    if (local.expiresAt !== null && Date.parse(local.expiresAt) <= Date.parse(now)) return "分享授权已过期";
    if (scopes.some((scope) => !local.scopes.includes(scope))) return "分享授权范围不包含所选范围";
    if (hasProof) {
      const denied = verifyShareGrantProof(root.grantProof, grantId, root, opts.accessToken, scopes, now);
      if (denied !== null) return denied;
    }
    return null;
  }
  // 收件机没有匹配账本（或沿用旧包）时不能只看 token 哈希：必须验证包内证明。
  if (!hasProof) return "缺少可验证的分享授权";
  return verifyShareGrantProof(root.grantProof, grantId, root, opts.accessToken, scopes, now);
}

interface EvaluatedImport {
  result: ShareImportResult;
}

function evaluateImport(raw: unknown, opts: ShareImportOptions = {}): EvaluatedImport {
  const parsed = parseShareRaw(raw);
  if (!parsed.ok) return { result: { ok: false, error: parsed.error, preview: emptyImportPreview(parsed.error) } };
  if (!isRecord(parsed.value)) return { result: { ok: false, error: "分享包必须是 JSON 对象", preview: emptyImportPreview("分享包必须是 JSON 对象") } };
  const root = parsed.value;
  if (root.format !== SHARE_BUNDLE_FORMAT) {
    const error = "不是 Cairn 分享包（format 不匹配）";
    return { result: { ok: false, error, preview: emptyImportPreview(error) } };
  }
  let rawScopes: ShareScope[];
  try {
    rawScopes = normalizeScopes(
      Array.isArray(root.scopes) ? root.scopes.filter((s): s is ShareScope => typeof s === "string") : DEFAULT_EXPORT_SCOPES,
      DEFAULT_EXPORT_SCOPES,
    );
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { result: { ok: false, error, preview: emptyImportPreview(error) } };
  }
  const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const grantId = typeof root.grantId === "string" && root.grantId !== "" ? root.grantId : undefined;
  if (root.grantProof !== undefined && grantId === undefined) {
    const error = "分享包 grantProof 缺少匹配的 grantId";
    return { result: { ok: false, error, preview: emptyImportPreview(error) } };
  }
  if (grantId !== undefined && !HEX64_RE.test(grantId)) {
    const error = "分享包 grantId 非法";
    return { result: { ok: false, error, preview: emptyImportPreview(error) } };
  }
  const selected = opts.scopes !== undefined ? normalizeScopes(opts.scopes, rawScopes) : rawScopes;
  if (grantId !== undefined) {
    const denied = validateGrantAccess(grantId, opts, selected, root);
    if (denied !== null) return { result: { ok: false, error: denied, preview: emptyImportPreview(denied) } };
  }

  const input: ShareBundleInput = {
    ...(selected.includes("workflows") ? { workflows: listOf(root.workflows) } : {}),
    ...(selected.includes("bots") ? { bots: listOf(root.bots), teams: listOf(root.teams) } : {}),
    ...(selected.includes("artifacts") ? { artifacts: listOf(root.artifacts) } : {}),
    ...(selected.includes("sessions") ? { sessions: listOf(root.sessions) } : {}),
  };
  // 导入侧再走一遍脱敏（会话内容在包内已被授权过；重新清洗其内嵌密钥/路径，不再做 id 授权门）。
  const built = buildShare(input, {
    scopes: selected,
    authorizedSessionIds: listOf(root.sessions)
      .filter(isRecord)
      .map((item) => (typeof item.id === "string" ? item.id : ""))
      .filter((id) => id !== ""),
    exportedAt: typeof root.exportedAt === "string" ? root.exportedAt : new Date().toISOString(),
    ...(grantId !== undefined ? { grantId } : {}),
  });
  const bundle = built.bundle;
  const preview: ShareImportPreview = {
    ...built.preview,
    ok: true,
    ...(typeof root.exportedAt === "string" ? { exportedAt: root.exportedAt } : {}),
    inventory: {
      workflows: bundle.workflows.length,
      bots: bundle.bots.length,
      teams: bundle.teams.length,
      artifacts: bundle.artifacts.length,
      sessions: bundle.sessions?.length ?? 0,
    },
  };
  return { result: { ok: true, bundle, preview } };
}

/** 导入前预览：校验格式/范围/授权并再次脱敏，返回逐范围计数与告警。 */
export function previewShareImport(raw: unknown, opts: ShareImportOptions = {}): ShareImportPreview {
  try {
    return evaluateImport(raw, opts).result.preview;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return emptyImportPreview(error);
  }
}

export function importShareBundle(raw: unknown, opts: ShareImportOptions = {}): ShareImportResult {
  try {
    return evaluateImport(raw, opts).result;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { ok: false, error, preview: emptyImportPreview(error) };
  }
}

export function bundleSizeBytes(bundle: ShareBundle): number {
  return Buffer.byteLength(JSON.stringify(bundle), "utf8");
}

// ---- 访问令牌与授权撤销（share-grants.json） ----

export type ShareGrantVerifyFailure = "unknown" | "revoked" | "expired" | "scope" | "mismatch";

export interface ShareGrant {
  /** token 的 SHA-256（不落明文 token）。 */
  id: string;
  scopes: ShareScope[];
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  note?: string;
}

export interface ShareGrantsState {
  schemaVersion: typeof SHARE_GRANTS_SCHEMA_VERSION;
  grants: ShareGrant[];
}

export class ShareGrantStoreCorruptError extends Error {
  constructor(filePath: string, reason: string) {
    super(`分享授权账本损坏（${filePath}）：${reason}`);
    this.name = "ShareGrantStoreCorruptError";
  }
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function validateGrantState(raw: unknown, filePath: string): ShareGrantsState {
  if (!isRecord(raw) || raw.schemaVersion !== SHARE_GRANTS_SCHEMA_VERSION || !Array.isArray(raw.grants)) {
    throw new ShareGrantStoreCorruptError(filePath, "根对象/version/grants 结构非法");
  }
  const seen = new Set<string>();
  const grants: ShareGrant[] = [];
  for (const item of raw.grants) {
    if (!isRecord(item)) throw new ShareGrantStoreCorruptError(filePath, "授权条目不是对象");
    if (typeof item.id !== "string" || !/^[a-f0-9]{64}$/.test(item.id)) {
      throw new ShareGrantStoreCorruptError(filePath, "授权 id 不是 64 位哈希");
    }
    if (seen.has(item.id)) throw new ShareGrantStoreCorruptError(filePath, `授权 id 重复：${item.id}`);
    seen.add(item.id);
    if (!Array.isArray(item.scopes) || item.scopes.length === 0
      || !item.scopes.every((s) => typeof s === "string" && (SHARE_SCOPES as readonly string[]).includes(s))) {
      throw new ShareGrantStoreCorruptError(filePath, "授权 scopes 非法");
    }
    if (!isTimestamp(item.createdAt)) throw new ShareGrantStoreCorruptError(filePath, "授权 createdAt 非法");
    if (!(item.expiresAt === null || isTimestamp(item.expiresAt))) {
      throw new ShareGrantStoreCorruptError(filePath, "授权 expiresAt 非法");
    }
    if (!(item.revokedAt === null || isTimestamp(item.revokedAt))) {
      throw new ShareGrantStoreCorruptError(filePath, "授权 revokedAt 非法");
    }
    if (item.note !== undefined && typeof item.note !== "string") {
      throw new ShareGrantStoreCorruptError(filePath, "授权 note 必须是字符串");
    }
    grants.push({
      id: item.id,
      scopes: [...new Set(item.scopes as ShareScope[])],
      createdAt: item.createdAt,
      expiresAt: item.expiresAt,
      revokedAt: item.revokedAt,
      ...(item.note !== undefined ? { note: item.note } : {}),
    });
  }
  return { schemaVersion: SHARE_GRANTS_SCHEMA_VERSION, grants };
}

export class ShareGrantStore {
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  private async load(): Promise<ShareGrantsState> {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return { schemaVersion: SHARE_GRANTS_SCHEMA_VERSION, grants: [] };
      }
      throw err;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text) as unknown;
    } catch {
      throw new ShareGrantStoreCorruptError(this.filePath, "不是合法 JSON");
    }
    return validateGrantState(raw, this.filePath);
  }

  private async persist(state: ShareGrantsState): Promise<void> {
    await writeFileAtomic(this.filePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writes.then(task, task);
    this.writes = next.then(() => undefined, () => undefined);
    return next;
  }

  async loadState(): Promise<ShareGrantsState> {
    return await this.load();
  }

  async list(): Promise<ShareGrant[]> {
    const state = await this.load();
    return state.grants.map((grant) => ({ ...grant, scopes: [...grant.scopes] }));
  }

  async issue(input: {
    scopes?: readonly ShareScope[];
    expiresAt?: string | null;
    note?: string;
    now?: string;
  } = {}): Promise<{ grant: ShareGrant; token: string }> {
    return await this.enqueue(async () => {
      const scopes = normalizeScopes(input.scopes, DEFAULT_EXPORT_SCOPES);
      if (scopes.length === 0) throw new ShareBundleError("分享授权至少需要一个范围");
      const now = input.now ?? new Date().toISOString();
      const expiresAt = input.expiresAt ?? null;
      if (expiresAt !== null && (!isTimestamp(expiresAt) || Date.parse(expiresAt) <= Date.parse(now))) {
        throw new ShareBundleError("分享授权过期时间必须晚于当前时间（ISO 格式）");
      }
      const token = `cairn_share_${randomBytes(24).toString("hex")}`;
      const grant: ShareGrant = {
        id: shareTokenHash(token),
        scopes,
        createdAt: now,
        expiresAt,
        revokedAt: null,
        ...(input.note !== undefined && input.note.trim() !== "" ? { note: input.note.trim().slice(0, 200) } : {}),
      };
      const state = await this.load();
      state.grants.push(grant);
      await this.persist(state);
      return { grant: { ...grant, scopes: [...grant.scopes] }, token };
    });
  }

  /** 按 token 或授权 id 撤销；未知 id 返回 null（幂等：已撤销再撤仍返回原记录）。 */
  async revoke(tokenOrId: string, opts: { now?: string } = {}): Promise<ShareGrant | null> {
    return await this.enqueue(async () => {
      const needle = tokenOrId.trim();
      if (needle === "") return null;
      const id = /^[a-f0-9]{64}$/.test(needle) ? needle : shareTokenHash(needle);
      const state = await this.load();
      const grant = state.grants.find((item) => item.id === id);
      if (grant === undefined) return null;
      if (grant.revokedAt === null) {
        grant.revokedAt = opts.now ?? new Date().toISOString();
        await this.persist(state);
      }
      return { ...grant, scopes: [...grant.scopes] };
    });
  }

  async verify(token: string, opts: { scope?: ShareScope; bundleGrantId?: string; now?: string } = {}): Promise<
    { ok: true; grant: ShareGrant } | { ok: false; reason: ShareGrantVerifyFailure }
  > {
    const id = shareTokenHash(token);
    const state = await this.load();
    const grant = state.grants.find((item) => item.id === id);
    if (grant === undefined) return { ok: false, reason: "unknown" };
    if (opts.bundleGrantId !== undefined && opts.bundleGrantId !== grant.id) return { ok: false, reason: "mismatch" };
    if (grant.revokedAt !== null) return { ok: false, reason: "revoked" };
    const now = opts.now ?? new Date().toISOString();
    if (grant.expiresAt !== null && Date.parse(grant.expiresAt) <= Date.parse(now)) return { ok: false, reason: "expired" };
    if (opts.scope !== undefined && !grant.scopes.includes(opts.scope)) return { ok: false, reason: "scope" };
    return { ok: true, grant: { ...grant, scopes: [...grant.scopes] } };
  }
}
