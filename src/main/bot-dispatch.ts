import {
  botMemoryDir,
  checkBotAccess,
  parseBotMention,
  projectBotDispatchLedger,
  type BotDefinition,
  type BotDispatchLedgerEntry,
  type TeamDefinition,
} from "../agent/bots";
import type { SubmissionLedger } from "../agent/submission-ledger";
import { createEventLog, replay, type AgentEvent, type BotDispatchOrigin } from "../events";
import type { BotTeamRegistry } from "./bot-registry";
import type { BotSpendTarget } from "./bot-spend";

export interface BotDispatchInput {
  registry: BotTeamRegistry;
  message: string;
  botId?: string;
  teamId?: string;
  workspace: string;
  memoryRoot: string;
  requestId: string;
  ledger?: SubmissionLedger<BotDispatchOutcome>;
  logPath?: string;
  requestedTools?: readonly string[];
  /** 已累计花费（USD）；大于 0 的 budgetUsd 在此达到或超过时 fail-closed 拒绝派发。 */
  spentUsd?: number;
  /** 按目标分别读取累计花费（bot / team 各一本账）；给了就优先于 spentUsd。 */
  spentUsdFor?: (target: BotSpendTarget) => number;
  /** true 时派发层不写 origin user_message，由调用方 run loop 写（同一份 origin/content）。 */
  deferOriginWrite?: boolean;
  /** "inflight" 只做并发在飞去重（submitOnce）；缺省 "forever" 保留 submit 的既有语义。 */
  ledgerMode?: "forever" | "inflight";
}

export interface ResolvedBotDispatch {
  targetKind: "bot" | "team";
  handle: string;
  body: string;
  requestId: string;
  bot: BotDefinition;
  team?: TeamDefinition;
  leadBot?: BotDefinition;
  members: BotDefinition[];
  acceptanceOwnerBotId: string;
  modelLock: string | null;
  memoryDir: string;
}

/** 派发给模型的身份说明：日志仍只记用户原话，避免把内部角色说明写进转录。 */
export function botDispatchPreamble(resolved: ResolvedBotDispatch): string {
  const bot = resolved.bot;
  const lines = [
    `你现在是智能体「${bot.name}」（@${bot.handle}）。角色：${bot.role}。`,
  ];
  if (resolved.team !== undefined) {
    lines.push(`你是团队「${resolved.team.name}」的负责人，先分工再动手。成员：`);
    if (resolved.members.length === 0) {
      lines.push("- （当前没有可调用的成员）");
    } else {
      for (const member of resolved.members) {
        lines.push(`- ${member.name}（@${member.handle}）：${member.role}`);
      }
    }
    lines.push("需要成员动手时用 spawn_agent 把任务交出去，并用 wait_for_agents 收回结果。用户拍板前不要宣称作品已经完成。");
  }
  return lines.join("\n");
}

export type BotDispatchBlockReason =
  | "not-found"
  | "no-mention"
  | "paused"
  | "scope-revoked"
  | "tool-revoked"
  | "budget-exceeded"
  | "invalid-request";

export type BotDispatchOutcome =
  | {
      ok: true;
      deduplicated: boolean;
      resolved: ResolvedBotDispatch;
      ledgerStatus?: "dispatched" | "completed";
      ledgerEventId?: number;
    }
  | {
      ok: false;
      deduplicated: false;
      reason: BotDispatchBlockReason;
      detail: string;
      botId?: string;
      teamId?: string;
      ledgerEventId?: number;
    };

async function replayOrEmpty(logPath: string): Promise<AgentEvent[]> {
  try {
    return await replay(logPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function syntheticFallbackBot(botId: string, handle: string): BotDefinition {
  const epoch = new Date(0).toISOString();
  return {
    id: botId,
    name: handle,
    handle,
    role: "general",
    model: null,
    allowedProjects: [],
    allowedTools: [],
    memoryNamespace: botId,
    budgetUsd: 0,
    paused: false,
    createdAt: epoch,
    updatedAt: epoch,
  };
}

async function resolveTarget(
  input: BotDispatchInput,
): Promise<
  | { ok: true; kind: "bot"; bot: BotDefinition; handle: string; body: string }
  | { ok: true; kind: "team"; team: TeamDefinition; handle: string; body: string }
  | { ok: false; reason: "no-mention" | "not-found"; detail: string }
> {
  const mention = parseBotMention(input.message);

  if (input.teamId !== undefined) {
    const team = await input.registry.getTeam(input.teamId);
    if (!team) {
      return { ok: false, reason: "not-found", detail: `Team 不存在: ${input.teamId}` };
    }
    return {
      ok: true,
      kind: "team",
      team,
      handle: mention?.handle ?? team.handle ?? team.name,
      body: mention ? mention.body : input.message.trim(),
    };
  }

  if (input.botId !== undefined) {
    const bot = await input.registry.getBot(input.botId);
    if (!bot) {
      return { ok: false, reason: "not-found", detail: `Bot 不存在: ${input.botId}` };
    }
    return {
      ok: true,
      kind: "bot",
      bot,
      handle: mention?.handle ?? bot.handle,
      body: mention ? mention.body : input.message.trim(),
    };
  }

  if (!mention) {
    return { ok: false, reason: "no-mention", detail: "消息未以 @BotName 或 @TeamName 开头" };
  }

  const bot = await input.registry.findBotByHandle(mention.handle);
  if (bot) {
    return { ok: true, kind: "bot", bot, handle: bot.handle, body: mention.body };
  }

  const team = await input.registry.findTeamByHandle(mention.handle);
  if (team) {
    return {
      ok: true,
      kind: "team",
      team,
      handle: team.handle ?? team.name,
      body: mention.body,
    };
  }

  return { ok: false, reason: "not-found", detail: `未找到 Bot 或 Team: @${mention.handle}` };
}

/**
 * Resolve and dispatch a `@BotName` / `@TeamName` request with:
 * - in-process `SubmissionLedger` deduplication;
 * - cross-restart `requestId` idempotency via `replay(logPath)` + `projectBotDispatchLedger`;
 * - immediate fail-closed enforcement for `paused`, `allowedProjects`, and `allowedTools`;
 * - strict per-Bot `memoryDir`, `modelLock`, and Team `acceptanceOwnerBotId = team.leadBotId`.
 */
export async function resolveBotOrTeamDispatch(
  input: BotDispatchInput,
  execute?: (resolved: ResolvedBotDispatch) => Promise<void>,
): Promise<BotDispatchOutcome> {
  if (typeof input.message !== "string") {
    return {
      ok: false,
      deduplicated: false,
      reason: "invalid-request",
      detail: "message 必须是字符串",
    };
  }
  if (typeof input.requestId !== "string" || input.requestId.trim() === "") {
    return {
      ok: false,
      deduplicated: false,
      reason: "invalid-request",
      detail: "requestId 必须是非空字符串",
    };
  }
  if (typeof input.workspace !== "string" || input.workspace.trim() === "") {
    return {
      ok: false,
      deduplicated: false,
      reason: "scope-revoked",
      detail: "workspace 不能为空",
    };
  }
  if (typeof input.memoryRoot !== "string" || input.memoryRoot.trim() === "") {
    return {
      ok: false,
      deduplicated: false,
      reason: "invalid-request",
      detail: "memoryRoot 不能为空",
    };
  }
  const spentUsd = input.spentUsd ?? 0;
  if (typeof spentUsd !== "number" || !Number.isFinite(spentUsd) || spentUsd < 0) {
    return {
      ok: false,
      deduplicated: false,
      reason: "invalid-request",
      detail: "spentUsd 必须是非负有限数字",
    };
  }
  const readSpent = (target: BotSpendTarget): { ok: true; usd: number } | { ok: false } => {
    const value = input.spentUsdFor !== undefined ? input.spentUsdFor(target) : spentUsd;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return { ok: false };
    return { ok: true, usd: value };
  };
  const invalidSpent = (): BotDispatchOutcome => ({
    ok: false,
    deduplicated: false,
    reason: "invalid-request",
    detail: "spentUsd 必须是非负有限数字",
  });

  const run = async (): Promise<BotDispatchOutcome> => {
    // 1. Cross-restart idempotency check against persisted JSONL event log.
    let existing: BotDispatchLedgerEntry | undefined;
    let existingRawCount = 0;
    if (input.logPath !== undefined) {
      const events = await replayOrEmpty(input.logPath);
      existingRawCount = events.length;
      existing = projectBotDispatchLedger(events).get(input.requestId);
      if (existing && (existing.status === "dispatched" || existing.status === "completed")) {
        const bot =
          (await input.registry.getBot(existing.botId)) ??
          syntheticFallbackBot(existing.botId, existing.botId);
        const team = existing.teamId ? await input.registry.getTeam(existing.teamId) : null;
        const mention = parseBotMention(input.message);
        const members: BotDefinition[] = [];
        if (team) {
          for (const memberId of team.memberBotIds) {
            if (memberId === team.leadBotId) continue;
            const m = await input.registry.getBot(memberId);
            if (m && !m.paused && checkBotAccess(m, { workspace: input.workspace }).ok) {
              members.push(m);
            }
          }
        }
        const resolved: ResolvedBotDispatch = {
          targetKind: team ? "team" : "bot",
          handle: mention?.handle ?? (team ? (team.handle ?? team.name) : bot.handle),
          body: mention ? mention.body : input.message.trim(),
          requestId: input.requestId,
          bot,
          ...(team ? { team, leadBot: bot } : {}),
          members,
          acceptanceOwnerBotId: team ? team.leadBotId : bot.id,
          modelLock: bot.model,
          memoryDir: botMemoryDir(input.memoryRoot, bot.memoryNamespace),
        };
        return {
          ok: true,
          deduplicated: true,
          resolved,
          ledgerStatus: existing.status,
          ledgerEventId: existing.eventId,
        };
      }
    }

    // 暂停拒绝也落一条 paused bot_dispatch 记录，便于审计且不重复堆积。
    const recordPausedRejection = async (fields: {
      botId: string;
      teamId?: string;
      handle?: string;
    }): Promise<{ ledgerEventId?: number }> => {
      if (input.logPath === undefined) return {};
      if (existing?.status === "paused") return { ledgerEventId: existing.eventId };
      const origin: BotDispatchOrigin = {
        kind: "bot_dispatch",
        requestId: input.requestId,
        botId: fields.botId,
        ...(fields.teamId !== undefined ? { teamId: fields.teamId } : {}),
        ...(fields.handle !== undefined ? { handle: fields.handle } : {}),
        paused: true,
      };
      const log = createEventLog(input.logPath);
      try {
        await log.append({
          type: "user_message",
          content: input.message.trim() || input.message,
          origin,
        });
      } finally {
        await log.close?.();
      }
      return { ledgerEventId: existingRawCount + 1 };
    };

    // 2. Resolve target bot or team.
    const target = await resolveTarget(input);
    if (!target.ok) {
      return {
        ok: false,
        deduplicated: false,
        reason: target.reason,
        detail: target.detail,
      };
    }

    // 3. Enforce pause + project scope + tool scope + budget (fail-closed, before execute).
    let resolved: ResolvedBotDispatch;
    if (target.kind === "bot") {
      const { bot } = target;
      if (bot.paused) {
        return {
          ok: false,
          deduplicated: false,
          reason: "paused",
          detail: `Bot ${bot.id} 已暂停`,
          botId: bot.id,
          ...(await recordPausedRejection({ botId: bot.id, handle: target.handle })),
        };
      }
      const wsAccess = checkBotAccess(bot, { workspace: input.workspace });
      if (!wsAccess.ok) {
        return {
          ok: false,
          deduplicated: false,
          reason: wsAccess.reason === "paused" ? "paused" : "scope-revoked",
          detail: `Bot ${bot.id} 无权访问工作区 ${input.workspace}`,
          botId: bot.id,
        };
      }
      for (const tool of input.requestedTools ?? []) {
        const toolAccess = checkBotAccess(bot, { workspace: input.workspace, tool });
        if (!toolAccess.ok) {
          return {
            ok: false,
            deduplicated: false,
            reason: "tool-revoked",
            detail: `Bot ${bot.id} 无权使用工具 ${tool}`,
            botId: bot.id,
          };
        }
      }
      const botSpent = readSpent({ kind: "bot", botId: bot.id });
      if (!botSpent.ok) return invalidSpent();
      if (bot.budgetUsd > 0 && botSpent.usd >= bot.budgetUsd) {
        return {
          ok: false,
          deduplicated: false,
          reason: "budget-exceeded",
          detail: `Bot ${bot.id} 预算已用尽（${botSpent.usd} >= ${bot.budgetUsd} USD）`,
          botId: bot.id,
        };
      }

      resolved = {
        targetKind: "bot",
        handle: target.handle,
        body: target.body,
        requestId: input.requestId,
        bot,
        members: [],
        acceptanceOwnerBotId: bot.id,
        modelLock: bot.model,
        memoryDir: botMemoryDir(input.memoryRoot, bot.memoryNamespace),
      };
    } else {
      const { team } = target;
      const leadBot = await input.registry.getBot(team.leadBotId);
      if (team.paused) {
        return {
          ok: false,
          deduplicated: false,
          reason: "paused",
          detail: `Team ${team.id} 已暂停`,
          botId: team.leadBotId,
          teamId: team.id,
          ...(await recordPausedRejection({
            botId: team.leadBotId,
            teamId: team.id,
            handle: target.handle,
          })),
        };
      }
      if (!leadBot) {
        return {
          ok: false,
          deduplicated: false,
          reason: "not-found",
          detail: `Team ${team.id} 的 leadBot 不存在: ${team.leadBotId}`,
          teamId: team.id,
        };
      }
      if (leadBot.paused) {
        return {
          ok: false,
          deduplicated: false,
          reason: "paused",
          detail: `Team ${team.id} 的 leadBot ${leadBot.id} 已暂停`,
          botId: leadBot.id,
          teamId: team.id,
          ...(await recordPausedRejection({
            botId: leadBot.id,
            teamId: team.id,
            handle: target.handle,
          })),
        };
      }
      const wsAccess = checkBotAccess(leadBot, { workspace: input.workspace });
      if (!wsAccess.ok) {
        return {
          ok: false,
          deduplicated: false,
          reason: wsAccess.reason === "paused" ? "paused" : "scope-revoked",
          detail: `Team ${team.id} 的 leadBot ${leadBot.id} 无权访问工作区 ${input.workspace}`,
          botId: leadBot.id,
          teamId: team.id,
        };
      }
      for (const tool of input.requestedTools ?? []) {
        const toolAccess = checkBotAccess(leadBot, { workspace: input.workspace, tool });
        if (!toolAccess.ok) {
          return {
            ok: false,
            deduplicated: false,
            reason: "tool-revoked",
            detail: `Team ${team.id} 的 leadBot ${leadBot.id} 无权使用工具 ${tool}`,
            botId: leadBot.id,
            teamId: team.id,
          };
        }
      }
      const teamSpent = readSpent({ kind: "team", botId: leadBot.id, teamId: team.id });
      if (!teamSpent.ok) return invalidSpent();
      if (team.budgetUsd > 0 && teamSpent.usd >= team.budgetUsd) {
        return {
          ok: false,
          deduplicated: false,
          reason: "budget-exceeded",
          detail: `Team ${team.id} 预算已用尽（${teamSpent.usd} >= ${team.budgetUsd} USD）`,
          botId: leadBot.id,
          teamId: team.id,
        };
      }
      const leadSpent = readSpent({ kind: "bot", botId: leadBot.id });
      if (!leadSpent.ok) return invalidSpent();
      if (leadBot.budgetUsd > 0 && leadSpent.usd >= leadBot.budgetUsd) {
        return {
          ok: false,
          deduplicated: false,
          reason: "budget-exceeded",
          detail: `Team ${team.id} 的 leadBot ${leadBot.id} 预算已用尽（${leadSpent.usd} >= ${leadBot.budgetUsd} USD）`,
          botId: leadBot.id,
          teamId: team.id,
        };
      }

      const members: BotDefinition[] = [];
      for (const memberId of team.memberBotIds) {
        if (memberId === leadBot.id) continue;
        const member = await input.registry.getBot(memberId);
        if (!member || member.paused) continue;
        if (!checkBotAccess(member, { workspace: input.workspace }).ok) continue;
        for (const tool of input.requestedTools ?? []) {
          const toolAccess = checkBotAccess(member, { workspace: input.workspace, tool });
          if (!toolAccess.ok) {
            return {
              ok: false,
              deduplicated: false,
              reason: "tool-revoked",
              detail: `Team ${team.id} 的成员 ${member.id} 无权使用工具 ${tool}`,
              botId: member.id,
              teamId: team.id,
            };
          }
        }
        const memberSpent = readSpent({ kind: "bot", botId: member.id });
        if (!memberSpent.ok) return invalidSpent();
        if (member.budgetUsd > 0 && memberSpent.usd >= member.budgetUsd) {
          return {
            ok: false,
            deduplicated: false,
            reason: "budget-exceeded",
            detail: `Team ${team.id} 的成员 ${member.id} 预算已用尽（${memberSpent.usd} >= ${member.budgetUsd} USD）`,
            botId: member.id,
            teamId: team.id,
          };
        }
        members.push(member);
      }

      resolved = {
        targetKind: "team",
        handle: target.handle,
        body: target.body,
        requestId: input.requestId,
        bot: leadBot,
        team,
        leadBot,
        members,
        acceptanceOwnerBotId: team.leadBotId,
        modelLock: leadBot.model,
        memoryDir: botMemoryDir(input.memoryRoot, leadBot.memoryNamespace),
      };
    }

    // 4. Record ADR 0005 bot_dispatch origin in JSONL log for cross-restart idempotency.
    if (input.logPath !== undefined && input.deferOriginWrite !== true) {
      const origin: BotDispatchOrigin = {
        kind: "bot_dispatch",
        requestId: input.requestId,
        botId: resolved.bot.id,
        ...(resolved.team ? { teamId: resolved.team.id } : {}),
        handle: resolved.handle,
      };
      const log = createEventLog(input.logPath);
      try {
        await log.append({
          type: "user_message",
          content: resolved.body,
          origin,
        });
      } finally {
        await log.close?.();
      }
    }

    // 5. Execute downstream dispatch handler.
    if (execute) {
      await execute(resolved);
    }

    return {
      ok: true,
      deduplicated: false,
      resolved,
    };
  };

  if (input.ledger) {
    return input.ledgerMode === "inflight"
      ? await input.ledger.submitOnce(input.requestId, run)
      : await input.ledger.submit(input.requestId, run);
  }
  return await run();
}
