import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  canonicalBotProjectPath,
  sanitizeBotId,
  type BotDefinition,
  type TeamDefinition,
} from "../agent/bots";
import { writeFileAtomic } from "../atomic-write";
import { isRecord } from "../is-record";

const SCHEMA_VERSION = 1 as const;
const MAX_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 160;

interface BotRegistryState {
  version: typeof SCHEMA_VERSION;
  bots: Record<string, BotDefinition>;
  teams: Record<string, TeamDefinition>;
}

export class BotTeamRegistryCorruptError extends Error {
  constructor(filePath: string, reason: string) {
    super(`Bot/Team 注册表损坏，已拒绝覆盖: ${filePath} (${reason})`);
    this.name = "BotTeamRegistryCorruptError";
  }
}

export interface UpsertBotInput {
  id?: string;
  name: string;
  handle?: string;
  role?: string;
  model?: string | null;
  allowedProjects?: string[];
  allowedTools?: string[];
  memoryNamespace?: string;
  budgetUsd?: number;
  paused?: boolean;
}

export interface UpsertTeamInput {
  id?: string;
  name: string;
  handle?: string;
  leadBotId: string;
  memberBotIds?: string[];
  budgetUsd?: number;
  paused?: boolean;
}

export function defaultBotsRegistryPath(appDataDir?: string): string {
  const base = appDataDir ?? process.env.DSH_APPDATA ?? join(homedir(), ".config", "cairn");
  return join(resolve(base), "bots.json");
}

function isSafeId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
  );
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function assertNonEmptyText(value: unknown, field: string): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_NAME_LENGTH ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new Error(`Bot/Team ${field} 非法：须为 1–${MAX_NAME_LENGTH} 个无首尾空白/控制字符的字符`);
  }
}

function assertHandle(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/.test(value) ||
    value.length > MAX_NAME_LENGTH
  ) {
    throw new Error(`Bot/Team handle 非法: ${JSON.stringify(value)}`);
  }
}

function assertStringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${field} 必须是字符串数组`);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || item.trim() === "" || item.includes("\u0000")) {
      throw new Error(`${field} 包含非法条目`);
    }
    const trimmed = item.trim();
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function assertBudget(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error("budgetUsd 必须是非负有限数字");
  }
  return value;
}

function validateBot(raw: unknown, key: string): BotDefinition {
  if (!isRecord(raw)) throw new Error(`bots.${key} 不是对象`);
  if (!isSafeId(raw.id) || raw.id !== key) throw new Error(`bots.${key}.id 与键不一致或非法`);
  assertNonEmptyText(raw.name, "name");
  assertHandle(raw.handle);
  assertNonEmptyText(raw.role, "role");
  if (raw.model !== null && typeof raw.model !== "string") {
    throw new Error(`bots.${key}.model 非法`);
  }
  const allowedProjects = assertStringList(raw.allowedProjects, `bots.${key}.allowedProjects`);
  const allowedTools = assertStringList(raw.allowedTools, `bots.${key}.allowedTools`);
  assertNonEmptyText(raw.memoryNamespace, "memoryNamespace");
  const budgetUsd = assertBudget(raw.budgetUsd);
  if (typeof raw.paused !== "boolean") throw new Error(`bots.${key}.paused 必须是布尔值`);
  if (!isTimestamp(raw.createdAt) || !isTimestamp(raw.updatedAt)) {
    throw new Error(`bots.${key} 时间戳非法`);
  }
  return {
    id: raw.id,
    name: raw.name,
    handle: raw.handle,
    role: raw.role,
    model: raw.model,
    allowedProjects,
    allowedTools,
    memoryNamespace: raw.memoryNamespace,
    budgetUsd,
    paused: raw.paused,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

function validateTeam(raw: unknown, key: string, bots: Record<string, BotDefinition>): TeamDefinition {
  if (!isRecord(raw)) throw new Error(`teams.${key} 不是对象`);
  if (!isSafeId(raw.id) || raw.id !== key) throw new Error(`teams.${key}.id 与键不一致或非法`);
  assertNonEmptyText(raw.name, "name");
  if (raw.handle !== undefined) assertHandle(raw.handle);
  if (!isSafeId(raw.leadBotId) || !Object.prototype.hasOwnProperty.call(bots, raw.leadBotId)) {
    throw new Error(`teams.${key}.leadBotId 不存在于 bots 注册表: ${String(raw.leadBotId)}`);
  }
  const memberBotIds = assertStringList(raw.memberBotIds, `teams.${key}.memberBotIds`);
  const budgetUsd = assertBudget(raw.budgetUsd);
  if (typeof raw.paused !== "boolean") throw new Error(`teams.${key}.paused 必须是布尔值`);
  if (!isTimestamp(raw.createdAt) || !isTimestamp(raw.updatedAt)) {
    throw new Error(`teams.${key} 时间戳非法`);
  }
  return {
    id: raw.id,
    name: raw.name,
    ...(raw.handle !== undefined ? { handle: raw.handle } : {}),
    leadBotId: raw.leadBotId,
    memberBotIds,
    budgetUsd,
    paused: raw.paused,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

function validateState(raw: unknown): BotRegistryState {
  if (!isRecord(raw) || raw.version !== SCHEMA_VERSION || !isRecord(raw.bots) || !isRecord(raw.teams)) {
    throw new Error("根对象/version/bots/teams 结构非法");
  }
  const bots: Record<string, BotDefinition> = {};
  for (const [key, value] of Object.entries(raw.bots)) {
    bots[key] = validateBot(value, key);
  }
  const teams: Record<string, TeamDefinition> = {};
  for (const [key, value] of Object.entries(raw.teams)) {
    teams[key] = validateTeam(value, key, bots);
  }
  return { version: SCHEMA_VERSION, bots, teams };
}

function cloneBot(bot: BotDefinition): BotDefinition {
  return {
    ...bot,
    allowedProjects: [...bot.allowedProjects],
    allowedTools: [...bot.allowedTools],
  };
}

function cloneTeam(team: TeamDefinition): TeamDefinition {
  return {
    ...team,
    memberBotIds: [...team.memberBotIds],
  };
}

function defaultHandleFromName(name: string, fallbackId: string): string {
  const cleaned = name.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[._-]+|[._-]+$/g, "");
  if (cleaned.length > 0 && /^[A-Za-z0-9]/.test(cleaned)) return cleaned;
  return sanitizeBotId(fallbackId);
}

/**
 * Single-kernel persistent Bot & Team registry with atomic writes and serialized
 * in-process mutations. Corrupt files fail closed instead of silently overwriting.
 */
export class BotTeamRegistry {
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async listBots(): Promise<BotDefinition[]> {
    const state = await this.load();
    return Object.values(state.bots)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(cloneBot);
  }

  async listTeams(): Promise<TeamDefinition[]> {
    const state = await this.load();
    return Object.values(state.teams)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(cloneTeam);
  }

  async getBot(id: string): Promise<BotDefinition | null> {
    if (!isSafeId(id)) return null;
    const state = await this.load();
    const bot = Object.prototype.hasOwnProperty.call(state.bots, id) ? state.bots[id] : undefined;
    return bot ? cloneBot(bot) : null;
  }

  async getTeam(id: string): Promise<TeamDefinition | null> {
    if (!isSafeId(id)) return null;
    const state = await this.load();
    const team = Object.prototype.hasOwnProperty.call(state.teams, id) ? state.teams[id] : undefined;
    return team ? cloneTeam(team) : null;
  }

  async findBotByHandle(handle: string): Promise<BotDefinition | null> {
    const needle = handle.trim().toLowerCase();
    if (!needle) return null;
    const state = await this.load();
    for (const bot of Object.values(state.bots)) {
      if (bot.handle.toLowerCase() === needle) return cloneBot(bot);
    }
    return null;
  }

  async findTeamByHandle(handle: string): Promise<TeamDefinition | null> {
    const needle = handle.trim().toLowerCase();
    if (!needle) return null;
    const state = await this.load();
    for (const team of Object.values(state.teams)) {
      if (team.handle !== undefined && team.handle.toLowerCase() === needle) return cloneTeam(team);
    }
    for (const team of Object.values(state.teams)) {
      if (team.name.toLowerCase() === needle) return cloneTeam(team);
    }
    return null;
  }

  async upsertBot(input: UpsertBotInput): Promise<BotDefinition> {
    return await this.enqueue(async () => {
      if (!isRecord(input)) throw new Error("upsertBot 参数必须是对象");
      const state = await this.load();
      const id = input.id ?? randomUUID();
      if (!isSafeId(id)) throw new Error(`Bot id 非法: ${JSON.stringify(id)}`);
      const existing = Object.prototype.hasOwnProperty.call(state.bots, id) ? state.bots[id] : undefined;

      assertNonEmptyText(input.name, "name");
      const handle = input.handle ?? existing?.handle ?? defaultHandleFromName(input.name, id);
      assertHandle(handle);

      const handleLower = handle.toLowerCase();
      for (const other of Object.values(state.bots)) {
        if (other.id !== id && other.handle.toLowerCase() === handleLower) {
          throw new Error(`Bot handle 已被占用: @${handle}`);
        }
      }
      for (const team of Object.values(state.teams)) {
        if ((team.handle ?? team.name).toLowerCase() === handleLower) {
          throw new Error(`handle 已被 Team 占用: @${handle}`);
        }
      }

      const role = input.role ?? existing?.role ?? "general";
      assertNonEmptyText(role, "role");

      const model = input.model !== undefined ? input.model : (existing?.model ?? null);
      if (model !== null && typeof model !== "string") {
        throw new Error("Bot model 必须是字符串或 null");
      }

      const allowedProjects =
        input.allowedProjects !== undefined
          ? assertStringList(input.allowedProjects, "allowedProjects")
          : existing
            ? [...existing.allowedProjects]
            : [];
      const allowedTools =
        input.allowedTools !== undefined
          ? assertStringList(input.allowedTools, "allowedTools")
          : existing
            ? [...existing.allowedTools]
            : [];
      const memoryNamespace = input.memoryNamespace ?? existing?.memoryNamespace ?? sanitizeBotId(id);
      assertNonEmptyText(memoryNamespace, "memoryNamespace");
      const budgetUsd =
        input.budgetUsd !== undefined ? assertBudget(input.budgetUsd) : (existing?.budgetUsd ?? 0);
      const paused =
        input.paused !== undefined ? Boolean(input.paused) : (existing?.paused ?? false);

      const now = new Date().toISOString();
      const bot: BotDefinition = {
        id,
        name: input.name,
        handle,
        role,
        model,
        allowedProjects,
        allowedTools,
        memoryNamespace,
        budgetUsd,
        paused,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      state.bots[id] = bot;
      await this.persist(state);
      return cloneBot(bot);
    });
  }

  async deleteBot(id: string): Promise<boolean> {
    return await this.enqueue(async () => {
      if (!isSafeId(id)) return false;
      const state = await this.load();
      if (!Object.prototype.hasOwnProperty.call(state.bots, id)) return false;
      for (const team of Object.values(state.teams)) {
        if (team.leadBotId === id) {
          throw new Error(`不能删除担任 Team ${team.id} leadBotId 的 Bot: ${id}`);
        }
      }
      const now = new Date().toISOString();
      for (const team of Object.values(state.teams)) {
        if (team.memberBotIds.includes(id)) {
          team.memberBotIds = team.memberBotIds.filter((memberId) => memberId !== id);
          team.updatedAt = now;
        }
      }
      delete state.bots[id];
      await this.persist(state);
      return true;
    });
  }

  async setBotPaused(id: string, paused: boolean): Promise<BotDefinition> {
    return await this.enqueue(async () => {
      if (!isSafeId(id)) throw new Error(`Bot id 非法: ${JSON.stringify(id)}`);
      const state = await this.load();
      const bot = Object.prototype.hasOwnProperty.call(state.bots, id) ? state.bots[id] : undefined;
      if (!bot) throw new Error(`Bot 不存在: ${id}`);
      const updated: BotDefinition = {
        ...cloneBot(bot),
        paused: Boolean(paused),
        updatedAt: new Date().toISOString(),
      };
      state.bots[id] = updated;
      await this.persist(state);
      return cloneBot(updated);
    });
  }

  async revokeBotProject(id: string, projectPath: string): Promise<BotDefinition> {
    return await this.enqueue(async () => {
      if (!isSafeId(id)) throw new Error(`Bot id 非法: ${JSON.stringify(id)}`);
      if (typeof projectPath !== "string" || projectPath.trim() === "") {
        throw new Error("revokeBotProject 需要非空项目路径");
      }
      const state = await this.load();
      const bot = Object.prototype.hasOwnProperty.call(state.bots, id) ? state.bots[id] : undefined;
      if (!bot) throw new Error(`Bot 不存在: ${id}`);

      const targetCanonical = projectPath.trim() === "*" ? "*" : canonicalBotProjectPath(projectPath);
      const nextProjects = bot.allowedProjects.filter((entry) => {
        // Fail closed when revoking a concrete project from a wildcard entry.
        if (entry === "*") return false;
        if (targetCanonical === "*") return false;
        return canonicalBotProjectPath(entry) !== targetCanonical;
      });

      const updated: BotDefinition = {
        ...cloneBot(bot),
        allowedProjects: nextProjects,
        updatedAt: new Date().toISOString(),
      };
      state.bots[id] = updated;
      await this.persist(state);
      return cloneBot(updated);
    });
  }

  async revokeBotTool(id: string, tool: string): Promise<BotDefinition> {
    return await this.enqueue(async () => {
      if (!isSafeId(id)) throw new Error(`Bot id 非法: ${JSON.stringify(id)}`);
      if (typeof tool !== "string" || tool.trim() === "") {
        throw new Error("revokeBotTool 需要非空工具名");
      }
      const state = await this.load();
      const bot = Object.prototype.hasOwnProperty.call(state.bots, id) ? state.bots[id] : undefined;
      if (!bot) throw new Error(`Bot 不存在: ${id}`);

      const targetTool = tool.trim();
      const nextTools = bot.allowedTools.filter((entry) => {
        if (entry === "*") return false;
        if (targetTool === "*") return false;
        return entry !== targetTool;
      });

      const updated: BotDefinition = {
        ...cloneBot(bot),
        allowedTools: nextTools,
        updatedAt: new Date().toISOString(),
      };
      state.bots[id] = updated;
      await this.persist(state);
      return cloneBot(updated);
    });
  }

  async upsertTeam(input: UpsertTeamInput): Promise<TeamDefinition> {
    return await this.enqueue(async () => {
      if (!isRecord(input)) throw new Error("upsertTeam 参数必须是对象");
      const state = await this.load();
      const id = input.id ?? randomUUID();
      if (!isSafeId(id)) throw new Error(`Team id 非法: ${JSON.stringify(id)}`);
      const existing = Object.prototype.hasOwnProperty.call(state.teams, id) ? state.teams[id] : undefined;

      assertNonEmptyText(input.name, "name");
      if (!isSafeId(input.leadBotId) || !Object.prototype.hasOwnProperty.call(state.bots, input.leadBotId)) {
        throw new Error(`Team leadBotId 必须存在于 Bot 注册表中: ${String(input.leadBotId)}`);
      }

      const memberBotIds =
        input.memberBotIds !== undefined
          ? assertStringList(input.memberBotIds, "memberBotIds")
          : existing
            ? [...existing.memberBotIds]
            : [];
      for (const memberId of memberBotIds) {
        if (!isSafeId(memberId) || !Object.prototype.hasOwnProperty.call(state.bots, memberId)) {
          throw new Error(`Team memberBotId 不存在于 Bot 注册表中: ${memberId}`);
        }
      }

      const handle = input.handle !== undefined ? input.handle : existing?.handle;
      if (handle !== undefined) assertHandle(handle);

      const handleNeedle = (handle ?? input.name).toLowerCase();
      for (const bot of Object.values(state.bots)) {
        if (bot.handle.toLowerCase() === handleNeedle) {
          throw new Error(`Team handle/name 已被 Bot 占用: @${handle ?? input.name}`);
        }
      }
      for (const other of Object.values(state.teams)) {
        if (other.id !== id && (other.handle ?? other.name).toLowerCase() === handleNeedle) {
          throw new Error(`Team handle/name 已被占用: @${handle ?? input.name}`);
        }
      }

      const budgetUsd =
        input.budgetUsd !== undefined ? assertBudget(input.budgetUsd) : (existing?.budgetUsd ?? 0);
      const paused =
        input.paused !== undefined ? Boolean(input.paused) : (existing?.paused ?? false);

      const now = new Date().toISOString();
      const team: TeamDefinition = {
        id,
        name: input.name,
        ...(handle !== undefined ? { handle } : {}),
        leadBotId: input.leadBotId,
        memberBotIds,
        budgetUsd,
        paused,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      state.teams[id] = team;
      await this.persist(state);
      return cloneTeam(team);
    });
  }

  async deleteTeam(id: string): Promise<boolean> {
    return await this.enqueue(async () => {
      if (!isSafeId(id)) return false;
      const state = await this.load();
      if (!Object.prototype.hasOwnProperty.call(state.teams, id)) return false;
      delete state.teams[id];
      await this.persist(state);
      return true;
    });
  }

  async setTeamPaused(id: string, paused: boolean): Promise<TeamDefinition> {
    return await this.enqueue(async () => {
      if (!isSafeId(id)) throw new Error(`Team id 非法: ${JSON.stringify(id)}`);
      const state = await this.load();
      const team = Object.prototype.hasOwnProperty.call(state.teams, id) ? state.teams[id] : undefined;
      if (!team) throw new Error(`Team 不存在: ${id}`);
      const updated: TeamDefinition = {
        ...cloneTeam(team),
        paused: Boolean(paused),
        updatedAt: new Date().toISOString(),
      };
      state.teams[id] = updated;
      await this.persist(state);
      return cloneTeam(updated);
    });
  }

  private async load(): Promise<BotRegistryState> {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: SCHEMA_VERSION, bots: {}, teams: {} };
      }
      throw error;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text) as unknown;
    } catch {
      throw new BotTeamRegistryCorruptError(this.filePath, "JSON.parse 失败");
    }
    try {
      return validateState(raw);
    } catch (error) {
      throw new BotTeamRegistryCorruptError(
        this.filePath,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async persist(state: BotRegistryState): Promise<void> {
    await writeFileAtomic(this.filePath, JSON.stringify(state, null, 2) + "\n");
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.writes.then(operation);
    this.writes = next.catch(() => undefined);
    return next;
  }
}
