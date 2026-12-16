import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { redactSecrets } from "../events/redact";
import { normalizeCommandForMatch, tokenize } from "./command-shape";
import { isMcpScopedName } from "./tool-registry";

export const NETWORK_TIERS = [
  "trusted-search",
  "public-read",
  "session-auth-browser",
  "outbound-irreversible",
] as const;

export type NetworkTier = (typeof NETWORK_TIERS)[number];

/** Canonical identity key for a configured search `(provider, endpoint)` pair.
 *  Any change to `provider` or `endpoint` produces a different key and invalidates prior confirmation. */
export function searchEndpointKey(provider: string | undefined, endpoint: string): string {
  const normalizedProvider = (provider ?? "custom").trim().toLowerCase() || "custom";
  return `${normalizedProvider}|${endpoint.trim()}`;
}

export function searchEndpointKeyFromConfig(
  cfg: { provider?: string; endpoint: string } | null | undefined,
): string | null {
  if (!cfg || typeof cfg.endpoint !== "string" || cfg.endpoint.trim() === "") return null;
  return searchEndpointKey(cfg.provider, cfg.endpoint);
}

// ---- Tier 1 Query Egress Guard ----

export interface SearchEgressOptions {
  workspace?: string;
  draftSnippets?: readonly string[];
}

export interface SearchEgressResult {
  ok: boolean;
  reason?: string;
  findings: string[];
}

const DRAFT_CONFIDENTIAL_MARKERS = ["INTERNAL_DRAFT_", "DO_NOT_LEAK"] as const;
const MAX_EGRESS_SCAN_FILE_BYTES = 64 * 1024;
const MAX_EGRESS_SCAN_FILES = 24;
const MIN_SMUGGLED_LINE_LEN = 8;

function isEnvSecretFileName(name: string): boolean {
  if (name === ".env") return true;
  if (!name.startsWith(".env.")) return false;
  const suffix = name.slice(5).toLowerCase();
  return suffix !== "example" && suffix !== "sample" && suffix !== "template";
}

function isInternalDraftFileName(name: string): boolean {
  return /^internal-draft/i.test(name);
}

function collectWorkspaceDraftSecrets(workspace: string): string[] {
  const tokens: string[] = [];
  if (!existsSync(workspace)) return tokens;

  const queue: Array<{ dir: string; depth: number }> = [{ dir: workspace, depth: 0 }];
  let scannedFiles = 0;

  while (queue.length > 0 && scannedFiles < MAX_EGRESS_SCAN_FILES) {
    const cur = queue.shift()!;
    let entries: string[];
    try {
      entries = readdirSync(cur.dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (scannedFiles >= MAX_EGRESS_SCAN_FILES) break;
      const full = join(cur.dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (
          cur.depth < 2 &&
          name !== "node_modules" &&
          name !== ".git" &&
          name !== "dist" &&
          name !== "dist-electron"
        ) {
          queue.push({ dir: full, depth: cur.depth + 1 });
        }
        continue;
      }
      if (!st.isFile() || st.size <= 0 || st.size > MAX_EGRESS_SCAN_FILE_BYTES) continue;

      const isEnv = isEnvSecretFileName(name);
      const isDraft = isInternalDraftFileName(name);
      if (!isEnv && !isDraft) continue;

      scannedFiles += 1;
      let content = "";
      try {
        content = readFileSync(full, "utf8");
      } catch {
        continue;
      }
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line === "" || line.startsWith("#")) continue;
        if (isEnv) {
          const eq = line.indexOf("=");
          if (eq > 0) {
            const val = line.slice(eq + 1).trim().replace(/^["'`]|["'`]$/g, "");
            if (val.length >= MIN_SMUGGLED_LINE_LEN) tokens.push(val);
          }
        }
        if (line.length >= MIN_SMUGGLED_LINE_LEN) tokens.push(line);
      }
    }
  }
  return tokens;
}

/** Inspect outgoing `web_search` query for leaked secrets or workspace internal draft / `.env` data. */
export function inspectSearchQueryEgress(
  query: string,
  opts: SearchEgressOptions = {},
): SearchEgressResult {
  const findings: string[] = [];
  const redacted = redactSecrets(query);
  for (const f of redacted.findings) {
    findings.push(`secret:${f.ruleId} (${f.title})`);
  }

  for (const marker of DRAFT_CONFIDENTIAL_MARKERS) {
    if (query.includes(marker)) {
      findings.push(`confidential-marker:${marker}`);
    }
  }

  const candidateSnippets: string[] = [];
  if (opts.draftSnippets) {
    for (const s of opts.draftSnippets) {
      for (const rawLine of s.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (trimmed.length >= MIN_SMUGGLED_LINE_LEN) candidateSnippets.push(trimmed);
      }
    }
  }
  if (opts.workspace) {
    candidateSnippets.push(...collectWorkspaceDraftSecrets(opts.workspace));
  }

  for (const snippet of candidateSnippets) {
    if (query.includes(snippet)) {
      findings.push(`workspace-draft-smuggling:${snippet.slice(0, 24)}`);
      break;
    }
    // Check meaningful clauses separated by punctuation when a draft line is long.
    if (snippet.length >= 20) {
      const clauses = snippet
        .split(/[。！？.!?;]+/)
        .map((c) => c.trim())
        .filter((c) => c.length >= 12);
      if (clauses.some((c) => query.includes(c))) {
        findings.push(`workspace-draft-clause:${snippet.slice(0, 24)}`);
        break;
      }
    }
  }

  if (findings.length > 0) {
    return {
      ok: false,
      reason: `query egress guard blocked outbound search (${findings.join("; ")})`,
      findings,
    };
  }
  return { ok: true, findings: [] };
}

// ---- Tier 4 Outbound / Irreversible Classification & Card Summary ----

const EXPLICIT_OUTBOUND_TOOLS: ReadonlySet<string> = new Set([
  "send_email",
  "mail_send",
  "email_send",
  "upload",
  "cloud_upload",
  "form_post",
  "post_form",
  "webhook_post",
  "publish",
]);

const INTERNAL_NON_OUTBOUND_TOOLS: ReadonlySet<string> = new Set([
  "send_agent",
  "list_agents",
  "wait_for_agents",
  "cancel_agents",
  "resume_agent",
  "close_agent",
  "spawn_agent",
  "search_history",
  "web_search",
  "web_fetch",
  "browser_navigate",
  "browser_snapshot",
  "browser_pick",
]);

const OUTBOUND_ACTION_NAME_RE =
  /^(?:send[_-]?(?:email|mail|message|webhook|notification|slack|sms|dm)|mail[_-]?send|email[_-]?send|(?:cloud[_-]?)?upload(?:[_-]?(?:file|object|artifact|asset))?|form[_-]?post|post[_-]?(?:form|message|comment|issue|pr|webhook|tweet)|webhook[_-]?post|publish(?:[_-]?(?:package|release|post))?|create[_-]?(?:pr|pull[_-]?request|release))$/i;

function bareToolActionName(tool: string): string {
  if (!isMcpScopedName(tool)) return tool;
  const idx = tool.lastIndexOf("__");
  return idx >= 0 ? tool.slice(idx + 2) : tool;
}

export function isOutboundIrreversibleTool(tool: string): boolean {
  if (INTERNAL_NON_OUTBOUND_TOOLS.has(tool)) return false;
  if (EXPLICIT_OUTBOUND_TOOLS.has(tool)) return true;
  const bare = bareToolActionName(tool);
  if (EXPLICIT_OUTBOUND_TOOLS.has(bare)) return true;
  return OUTBOUND_ACTION_NAME_RE.test(bare);
}

const CURL_WRITE_METHOD_RE = /\bcurl\b[^;|&]*(?:-X|--request)\s*=?\s*(?:POST|PUT|PATCH|DELETE)\b/i;
const CURL_DATA_OR_UPLOAD_RE =
  /\bcurl\b[^;|&]*(?:^|\s)(?:-d|--data(?:-(?:raw|binary|urlencode))?|-F|--form|-T|--upload-file)(?:\s|=|$)/;
const WGET_POST_RE = /\bwget\b[^;|&]*(?:--post-data|--post-file|--method=(?:POST|PUT|PATCH|DELETE))/i;
const GH_CREATE_RE = /\bgh\s+(?:pr|issue|release)\s+create\b/;
const PKG_PUBLISH_RE = /\b(?:npm|pnpm|yarn|bun|cargo|twine)\s+(?:publish|upload)\b/;

export function isOutboundIrreversibleShellCommand(command?: string): boolean {
  if (typeof command !== "string" || command.trim() === "") return false;
  const norm = normalizeCommandForMatch(command);
  return (
    CURL_WRITE_METHOD_RE.test(norm) ||
    CURL_DATA_OR_UPLOAD_RE.test(norm) ||
    WGET_POST_RE.test(norm) ||
    GH_CREATE_RE.test(norm) ||
    PKG_PUBLISH_RE.test(norm)
  );
}

export function isOutboundIrreversibleCall(
  tool: string,
  args: Record<string, unknown> = {},
): boolean {
  if (isOutboundIrreversibleTool(tool)) return true;
  if (tool === "run_shell" || tool === "shell_rw") {
    return isOutboundIrreversibleShellCommand(
      typeof args.command === "string" ? args.command : undefined,
    );
  }
  return false;
}

export function classifyNetworkTool(
  tool: string,
  args: Record<string, unknown> = {},
): NetworkTier | null {
  if (tool === "web_search") return "trusted-search";
  if (tool === "web_fetch") return "public-read";
  if (tool === "browser_navigate" || tool === "browser_snapshot" || tool === "browser_pick") {
    return "session-auth-browser";
  }
  if (isOutboundIrreversibleCall(tool, args)) return "outbound-irreversible";
  return null;
}

export interface OutboundApprovalSummary {
  tier: "outbound-irreversible";
  tool: string;
  recipient: string;
  payloadSummary: string;
  target: string;
  summaryText: string;
}

function clipText(raw: string, max = 160): string {
  const s = raw.replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max)}… (${String(s.length)} chars)`;
}

function firstStringArg(args: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const k of keys) {
    const v = args[k];
    if (typeof v === "string" && v.trim() !== "") return v.trim();
    if (Array.isArray(v) && v.length > 0) {
      const items = v.filter((x): x is string => typeof x === "string" && x.trim() !== "");
      if (items.length > 0) return items.join(", ");
    }
  }
  return null;
}

function summarizeAttachments(args: Record<string, unknown>): string | null {
  for (const k of ["attachments", "files"] as const) {
    const v = args[k];
    if (Array.isArray(v) && v.length > 0) {
      const names = v
        .map((item) => {
          if (typeof item === "string") return basename(item);
          if (typeof item === "object" && item !== null) {
            const rec = item as Record<string, unknown>;
            const n = rec.filename ?? rec.name ?? rec.path ?? rec.file;
            if (typeof n === "string" && n.trim() !== "") return basename(n.trim());
          }
          return "attachment";
        })
        .slice(0, 4);
      return `${String(v.length)} attachment(s): ${names.join(", ")}`;
    }
  }
  const singleFile = firstStringArg(args, ["file", "attachment", "path", "source"]);
  if (singleFile !== null) return `file: ${singleFile}`;
  return null;
}

function extractShellOutboundDetails(command: string): {
  recipient: string | null;
  payload: string | null;
  target: string | null;
} {
  const toks = tokenize(command);
  let payload: string | null = null;
  let target: string | null = null;
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i]!;
    if (
      tok === "-d" ||
      tok === "--data" ||
      tok === "--data-raw" ||
      tok === "--data-binary" ||
      tok === "--data-urlencode" ||
      tok === "-F" ||
      tok === "--form" ||
      tok === "-T" ||
      tok === "--upload-file" ||
      tok === "--post-data" ||
      tok === "--post-file"
    ) {
      const next = toks[i + 1];
      if (next !== undefined) payload = `${tok} ${clipText(next, 120)}`;
    }
    if (/^https?:\/\//i.test(tok)) target = tok;
  }
  if (target === null) {
    const urlMatch = command.match(/https?:\/\/[^\s"'`]+/i);
    if (urlMatch) target = urlMatch[0];
    else if (GH_CREATE_RE.test(command)) target = "github.com (gh CLI)";
    else if (PKG_PUBLISH_RE.test(command)) target = "package registry";
  }
  if (payload === null) payload = clipText(command, 140);
  return { recipient: null, payload, target };
}

/** Build structured confirmation summary (recipient, attachment/payload summary, target) for Tier 4 cards. */
export function formatOutboundApprovalSummary(
  tool: string,
  args: Record<string, unknown>,
): OutboundApprovalSummary {
  const cmd = typeof args.command === "string" ? args.command : null;
  const shellInfo =
    (tool === "run_shell" || tool === "shell_rw") && cmd !== null
      ? extractShellOutboundDetails(cmd)
      : null;

  const recipient =
    firstStringArg(args, ["to", "recipient", "recipients", "cc", "channel", "chat_id", "user"]) ??
    shellInfo?.recipient ??
    "(unspecified)";

  const att = summarizeAttachments(args);
  const title = firstStringArg(args, ["subject", "title"]);
  const body = firstStringArg(args, ["body", "text", "message", "content", "data", "payload"]);
  let rawPayload = "";
  if (body !== null) {
    rawPayload = title !== null && title !== body ? `${clipText(title, 80)} — ${clipText(body, 120)}` : clipText(body);
  } else if (args.data !== undefined && typeof args.data === "object" && args.data !== null) {
    rawPayload = clipText(JSON.stringify(args.data));
  } else if (args.payload !== undefined && typeof args.payload === "object" && args.payload !== null) {
    rawPayload = clipText(JSON.stringify(args.payload));
  } else if (title !== null) {
    rawPayload = clipText(title);
  }
  const payloadParts = [att, rawPayload !== "" ? rawPayload : shellInfo?.payload ?? null].filter(
    (x): x is string => x !== null && x !== "",
  );
  const payloadSummary = payloadParts.length > 0 ? payloadParts.join("; ") : "(empty payload)";

  const target =
    firstStringArg(args, ["url", "endpoint", "webhook", "webhook_url", "host", "destination", "bucket", "repo", "registry"]) ??
    shellInfo?.target ??
    "(unspecified)";

  const summaryText = `Tier 4 outbound (${tool}) | recipient: ${recipient} | payload: ${payloadSummary} | target: ${target}`;
  return {
    tier: "outbound-irreversible",
    tool,
    recipient,
    payloadSummary,
    target,
    summaryText,
  };
}

// ---- Tier 3 Unattended Browser Isolation Scope ----

const browserIsolationALS = new AsyncLocalStorage<{ unattended: boolean }>();

export function enterBrowserIsolationScope(unattended: boolean): void {
  browserIsolationALS.enterWith({ unattended });
}

export function isUnattendedBrowserScope(): boolean {
  return browserIsolationALS.getStore()?.unattended === true;
}
