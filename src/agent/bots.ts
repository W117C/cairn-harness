import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AgentEvent } from "../events";
import { effectiveEntries } from "../events/projection";

export interface BotDefinition {
  id: string;
  name: string;
  handle: string;
  role: string;
  model: string | null;
  allowedProjects: string[];
  allowedTools: string[];
  memoryNamespace: string;
  budgetUsd: number;
  paused: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TeamDefinition {
  id: string;
  name: string;
  handle?: string;
  leadBotId: string;
  memberBotIds: string[];
  budgetUsd: number;
  paused: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ParsedBotMention {
  handle: string;
  body: string;
}

/**
 * Parse a leading `@BotName ...` or `@TeamName ...` mention while ignoring email
 * addresses such as `user@domain.com` or malformed `@user@domain.com`.
 */
export function parseBotMention(message: string): ParsedBotMention | null {
  if (typeof message !== "string") return null;
  const trimmed = message.trimStart();
  if (!trimmed.startsWith("@")) return null;
  const match = trimmed.match(
    /^@([\p{L}\p{N}][\p{L}\p{N}_-]*(?:\.[\p{L}\p{N}_-]+)*)(?:[:：,]?(?=\s|$))([\s\S]*)$/u,
  );
  if (!match) return null;
  const handle = match[1]!;
  const body = (match[2] ?? "").trim();
  return { handle, body };
}

/** Deterministically sanitize a botId into a single safe directory component. */
export function sanitizeBotId(botId: string): string {
  if (typeof botId !== "string" || botId.trim() === "") {
    throw new Error("botId must be a non-empty string");
  }
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(botId)) {
    return botId;
  }
  const slug = botId.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64) || "bot";
  const suffix = createHash("sha256").update(botId, "utf8").digest("hex").slice(0, 8);
  return `${slug}-${suffix}`;
}

/** Strict per-Bot memory isolation root: `<baseMemoryRoot>/bots/<sanitizedBotId>`. */
export function botMemoryDir(baseMemoryRoot: string, botId: string): string {
  if (typeof baseMemoryRoot !== "string" || baseMemoryRoot.trim() === "") {
    throw new Error("baseMemoryRoot must be a non-empty string");
  }
  const botsRoot = join(baseMemoryRoot, "bots");
  const sanitized = sanitizeBotId(botId);
  const dir = join(botsRoot, sanitized);
  const rel = relative(botsRoot, dir);
  if (rel === "" || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
    throw new Error(`botMemoryDir escaped base root for botId=${JSON.stringify(botId)}`);
  }
  return dir;
}

/**
 * Canonicalize a project path for access comparison, resolving symlinks through
 * the deepest existing ancestor (handles macOS `/var` -> `/private/var` even for
 * not-yet-created subdirectories) and falling back cleanly to `resolve`.
 */
export function canonicalBotProjectPath(projectPath: string): string {
  if (typeof projectPath !== "string" || projectPath.trim() === "" || projectPath.includes("\u0000")) {
    return "";
  }
  const abs = resolve(projectPath.trim());
  try {
    return realpathSync(abs);
  } catch {
    // Walk up until an existing ancestor resolves cleanly via realpathSync.
    let current = abs;
    const tail: string[] = [];
    for (;;) {
      const parent = dirname(current);
      if (parent === current) return abs;
      tail.unshift(current.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
      current = parent;
      try {
        return join(realpathSync(current), ...tail);
      } catch {
        // continue walking up
      }
    }
  }
}

export interface BotAccessRequest {
  workspace: string;
  tool?: string;
}

export type BotAccessResult = { ok: true } | { ok: false; reason: string };

/** Check whether a bot is permitted to run in `req.workspace` (and use `req.tool`). */
export function checkBotAccess(bot: BotDefinition, req: BotAccessRequest): BotAccessResult {
  if (bot.paused) {
    return { ok: false, reason: "paused" };
  }

  const canonicalWorkspace = canonicalBotProjectPath(req.workspace);
  if (canonicalWorkspace === "") {
    return { ok: false, reason: "scope-revoked" };
  }

  if (!bot.allowedProjects.includes("*")) {
    const projectAllowed = bot.allowedProjects.some(
      (entry) => entry !== "*" && canonicalBotProjectPath(entry) === canonicalWorkspace,
    );
    if (!projectAllowed) {
      return { ok: false, reason: "scope-revoked" };
    }
  }

  if (req.tool !== undefined && !bot.allowedTools.includes("*")) {
    if (req.tool.trim() === "" || !bot.allowedTools.includes(req.tool)) {
      return { ok: false, reason: "tool-revoked" };
    }
  }

  return { ok: true };
}

export interface BotDispatchLedgerEntry {
  botId: string;
  teamId?: string;
  status: "dispatched" | "completed" | "paused";
  eventId: number;
}

/**
 * ADR 0005 pure projection over raw/replayed events: derives per-`requestId` dispatch
 * state from `user_message.origin` (`kind === "bot_dispatch"`), `agent_spawned`, and
 * `agent_result` optional fields without mutating `events` or modifying `replay()`.
 */
export function projectBotDispatchLedger(
  events: readonly AgentEvent[],
): Map<string, BotDispatchLedgerEntry> {
  const ledger = new Map<string, BotDispatchLedgerEntry>();
  const entries = effectiveEntries(events);

  for (const { event, eventId } of entries) {
    if (event.type === "user_message" && event.origin?.kind === "bot_dispatch") {
      const origin = event.origin;
      if (typeof origin.requestId !== "string" || origin.requestId.length === 0) continue;
      if (typeof origin.botId !== "string" || origin.botId.length === 0) continue;
      const prev = ledger.get(origin.requestId);
      const status: BotDispatchLedgerEntry["status"] =
        prev?.status === "completed"
          ? "completed"
          : origin.paused === true
            ? "paused"
            : "dispatched";
      const teamId = origin.teamId ?? prev?.teamId;
      ledger.set(origin.requestId, {
        botId: origin.botId,
        ...(teamId !== undefined ? { teamId } : {}),
        status,
        eventId,
      });
      continue;
    }

    if (event.type === "agent_spawned") {
      const requestId = event.requestId;
      if (typeof requestId !== "string" || requestId.length === 0) continue;
      const prev = ledger.get(requestId);
      const botId =
        typeof event.botId === "string" && event.botId.length > 0
          ? event.botId
          : (prev?.botId ?? event.agent_id);
      const teamId =
        typeof event.teamId === "string" && event.teamId.length > 0
          ? event.teamId
          : prev?.teamId;
      const status: BotDispatchLedgerEntry["status"] =
        prev?.status === "completed" ? "completed" : "dispatched";
      ledger.set(requestId, {
        botId,
        ...(teamId !== undefined ? { teamId } : {}),
        status,
        eventId,
      });
      continue;
    }

    if (event.type === "agent_result") {
      const requestId = event.requestId;
      if (typeof requestId !== "string" || requestId.length === 0) continue;
      const prev = ledger.get(requestId);
      const botId =
        typeof event.botId === "string" && event.botId.length > 0
          ? event.botId
          : (prev?.botId ?? event.agent_id);
      const teamId =
        typeof event.teamId === "string" && event.teamId.length > 0
          ? event.teamId
          : prev?.teamId;
      ledger.set(requestId, {
        botId,
        ...(teamId !== undefined ? { teamId } : {}),
        status: "completed",
        eventId,
      });
    }
  }

  return ledger;
}
