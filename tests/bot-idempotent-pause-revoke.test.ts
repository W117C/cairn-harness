import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { projectBotDispatchLedger } from "../src/agent/bots";
import { eventsForCurrentRun } from "../src/agent/delivery-guard";
import { SubmissionLedger } from "../src/agent/submission-ledger";
import { createEventLog, replay, type AgentEvent, type BotDispatchOrigin } from "../src/events";
import { KNOWN_TYPES } from "../src/events/types";
import { findEffectiveVerifyDeclaration } from "../src/events/verify-declaration";
import { resolveBotOrTeamDispatch, type BotDispatchOutcome } from "../src/main/bot-dispatch";
import { BotTeamRegistry } from "../src/main/bot-registry";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("ADR 0005 幂等派发、暂停与权限吊销", () => {
  it("ADR 0005：零新增事件类型且 replay() 逐字原样返回", async () => {
    // Zero new event kinds added to KNOWN_TYPES.
    expect((KNOWN_TYPES as Record<string, unknown>).bot_dispatch).toBeUndefined();
    expect(KNOWN_TYPES.user_message).toBe(true);
    expect(KNOWN_TYPES.agent_spawned).toBe(true);
    expect(KNOWN_TYPES.agent_result).toBe(true);

    const root = await makeTempDir("cairn-adr0005-bot-");
    const logPath = join(root, "events.jsonl");

    const origin: BotDispatchOrigin = {
      kind: "bot_dispatch",
      requestId: "req-adr-1",
      botId: "bot-a",
      teamId: "team-1",
      handle: "BotA",
    };
    const rawEvents: AgentEvent[] = [
      { type: "user_message", content: "run check", origin },
      {
        type: "agent_spawned",
        agent_id: "w-1",
        parent_event_id: 1,
        mode: "read",
        task: "run check",
        max_turns: 4,
        permission_mode: "default",
        requestId: "req-adr-1",
        botId: "bot-a",
        teamId: "team-1",
      },
      {
        type: "agent_result",
        agent_id: "w-1",
        status: "done",
        summary: "all green",
        artifacts: {},
        usage: { inputTokens: 10, outputTokens: 5 },
        tool_stats: { read_file: 1 },
        requestId: "req-adr-1",
        botId: "bot-a",
        teamId: "team-1",
      },
    ];

    const lines = rawEvents.map((e) => JSON.stringify(e));
    await writeFile(logPath, lines.join("\n") + "\n", "utf8");

    const replayed = await replay(logPath);
    // replay() stays dumb & verbatim.
    expect(replayed.map((e) => JSON.stringify(e))).toEqual(lines);

    const projected = projectBotDispatchLedger(replayed);
    expect(projected.get("req-adr-1")).toEqual({
      botId: "bot-a",
      teamId: "team-1",
      status: "completed",
      eventId: 3,
    });

    // Rewind drops subsequent dispatches cleanly while preserving 1-based eventIds.
    const withRewind: AgentEvent[] = [
      rawEvents[0]!,
      { type: "session_rewind", to_event_id: 1 },
      { type: "user_message", content: "rewound", origin: { ...origin, requestId: "req-rewound" } },
    ];
    const rewoundMap = projectBotDispatchLedger(withRewind);
    expect(rewoundMap.has("req-adr-1")).toBe(true);
    expect(rewoundMap.has("req-rewound")).toBe(false);
  });

  it("暂停立即拦截派发；恢复后以相同 requestId 跨重启重放返回 deduplicated=true 且绝不重复执行", async () => {
    const root = await makeTempDir("cairn-bot-idem-");
    const ws = join(root, "ws");
    const memRoot = join(root, "memory");
    await mkdir(ws, { recursive: true });
    const reg = new BotTeamRegistry(join(root, "bots.json"));
    const bot = await reg.upsertBot({
      id: "coder-1",
      name: "Coder",
      handle: "Coder",
      role: "implement",
      model: "glm-5",
      allowedProjects: [ws],
      allowedTools: ["read_file", "write_file"],
    });

    const logPath = join(root, "session.jsonl");
    let execCount = 0;

    // 1. Initial dispatch with ledger1 executes once and logs BotDispatchOrigin.
    const ledger1 = new SubmissionLedger<BotDispatchOutcome>();
    const first = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@Coder build module",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "req-100",
        ledger: ledger1,
        logPath,
        requestedTools: ["read_file"],
      },
      async (resolved) => {
        execCount += 1;
        const log = createEventLog(logPath);
        try {
          await log.append({
            type: "agent_spawned",
            agent_id: "w-100",
            parent_event_id: 1,
            mode: "write",
            task: resolved.body,
            max_turns: 4,
            permission_mode: "default",
            requestId: resolved.requestId,
            botId: resolved.bot.id,
          });
          await log.append({
            type: "agent_result",
            agent_id: "w-100",
            status: "done",
            summary: "done",
            artifacts: {},
            usage: { inputTokens: 1, outputTokens: 1 },
            tool_stats: {},
            requestId: resolved.requestId,
            botId: resolved.bot.id,
          });
        } finally {
          await log.close?.();
        }
      },
    );
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.deduplicated).toBe(false);
    expect(execCount).toBe(1);

    // Same in-process SubmissionLedger resubmission does not re-execute.
    const inProcDup = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@Coder build module",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "req-100",
        ledger: ledger1,
        logPath,
      },
      async () => {
        execCount += 1;
      },
    );
    expect(inProcDup.ok).toBe(true);
    expect(execCount).toBe(1);

    // 2. Pause Bot -> immediate next dispatch is blocked and does not invoke execute.
    await reg.setBotPaused(bot.id, true);
    const pausedRes = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@Coder new task while paused",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "req-101",
        ledger: ledger1,
        logPath,
      },
      async () => {
        execCount += 1;
      },
    );
    expect(pausedRes).toMatchObject({ ok: false, reason: "paused", botId: bot.id });
    expect(execCount).toBe(1);

    // 3. Resume Bot + simulate process/ledger restart (new SubmissionLedger + replayed JSONL log)
    //    Resubmitting the SAME requestId ("req-100") returns deduplicated: true and NEVER re-executes!
    await reg.setBotPaused(bot.id, false);
    const ledgerAfterRestart = new SubmissionLedger<BotDispatchOutcome>();
    const afterRestart = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@Coder build module",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "req-100",
        ledger: ledgerAfterRestart,
        logPath,
      },
      async () => {
        execCount += 1;
      },
    );
    expect(afterRestart.ok).toBe(true);
    if (!afterRestart.ok) throw new Error("expected ok");
    expect(afterRestart.deduplicated).toBe(true);
    expect(afterRestart.ledgerStatus).toBe("completed");
    expect(execCount).toBe(1);

    // A fresh requestId after resume succeeds normally.
    const freshAfterResume = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@Coder fresh task",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "req-102",
        ledger: ledgerAfterRestart,
        logPath,
      },
      async () => {
        execCount += 1;
      },
    );
    expect(freshAfterResume.ok).toBe(true);
    if (freshAfterResume.ok) expect(freshAfterResume.deduplicated).toBe(false);
    expect(execCount).toBe(2);
  });

  it("暂停 Team/leadBot 与吊销 Bot 项目或工具权限立即拦截下一次派发", async () => {
    const root = await makeTempDir("cairn-bot-revoke-");
    const ws1 = join(root, "ws-1");
    const ws2 = join(root, "ws-2");
    const memRoot = join(root, "memory");
    await mkdir(ws1, { recursive: true });
    await mkdir(ws2, { recursive: true });

    const reg = new BotTeamRegistry(join(root, "bots.json"));
    const lead = await reg.upsertBot({
      id: "lead",
      name: "Lead",
      handle: "Lead",
      role: "lead",
      allowedProjects: [ws1, ws2],
      allowedTools: ["read_file", "write_file", "run_shell"],
    });
    const team = await reg.upsertTeam({
      id: "squad",
      name: "Squad",
      handle: "Squad",
      leadBotId: lead.id,
      memberBotIds: [],
    });

    let calls = 0;
    const exec = async () => {
      calls += 1;
    };

    // Pause Team -> blocked.
    await reg.setTeamPaused(team.id, true);
    const teamPaused = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@Squad work",
        workspace: ws1,
        memoryRoot: memRoot,
        requestId: "r-team-paused",
      },
      exec,
    );
    expect(teamPaused).toMatchObject({ ok: false, reason: "paused", teamId: team.id });
    expect(calls).toBe(0);

    // Unpause Team, pause leadBot -> still blocked!
    await reg.setTeamPaused(team.id, false);
    await reg.setBotPaused(lead.id, true);
    const leadPaused = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@Squad work",
        workspace: ws1,
        memoryRoot: memRoot,
        requestId: "r-lead-paused",
      },
      exec,
    );
    expect(leadPaused).toMatchObject({ ok: false, reason: "paused", botId: lead.id, teamId: team.id });
    expect(calls).toBe(0);

    // Unpause leadBot, revoke tool "run_shell" -> immediate next dispatch requesting run_shell is blocked.
    await reg.setBotPaused(lead.id, false);
    await reg.revokeBotTool(lead.id, "run_shell");
    const toolRevoked = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@Lead run command",
        workspace: ws1,
        memoryRoot: memRoot,
        requestId: "r-tool-revoked",
        requestedTools: ["read_file", "run_shell"],
      },
      exec,
    );
    expect(toolRevoked).toMatchObject({ ok: false, reason: "tool-revoked", botId: lead.id });
    expect(calls).toBe(0);

    // Allowed tool still passes in ws1.
    const allowedOk = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@Lead read only",
        workspace: ws1,
        memoryRoot: memRoot,
        requestId: "r-tool-ok",
        requestedTools: ["read_file"],
      },
      exec,
    );
    expect(allowedOk.ok).toBe(true);
    expect(calls).toBe(1);

    // Revoke project ws1 -> immediate next dispatch in ws1 is blocked, while ws2 still passes.
    await reg.revokeBotProject(lead.id, ws1 + "/");
    const projRevoked = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@Lead read in ws1",
        workspace: ws1,
        memoryRoot: memRoot,
        requestId: "r-proj-revoked",
        requestedTools: ["read_file"],
      },
      exec,
    );
    expect(projRevoked).toMatchObject({ ok: false, reason: "scope-revoked", botId: lead.id });
    expect(calls).toBe(1);

    const ws2Ok = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@Lead read in ws2",
        workspace: ws2,
        memoryRoot: memRoot,
        requestId: "r-proj-ws2-ok",
        requestedTools: ["read_file"],
      },
      exec,
    );
    expect(ws2Ok.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it("暂停拒绝落 paused 审计记录且不重复堆积，verify/交付边界忽略 paused bot_dispatch", async () => {
    const root = await makeTempDir("cairn-bot-paused-log-");
    const ws = join(root, "ws");
    const memRoot = join(root, "memory");
    await mkdir(ws, { recursive: true });
    const reg = new BotTeamRegistry(join(root, "bots.json"));
    const bot = await reg.upsertBot({
      id: "audit-bot",
      name: "AuditBot",
      handle: "AuditBot",
      allowedProjects: [ws],
      allowedTools: ["read_file"],
    });
    const logPath = join(root, "session.jsonl");
    await reg.setBotPaused(bot.id, true);

    let execs = 0;
    const exec = async () => {
      execs += 1;
    };
    const first = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@AuditBot do thing",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "req-paused-log",
        logPath,
      },
      exec,
    );
    expect(first).toMatchObject({ ok: false, reason: "paused", botId: bot.id });
    expect(execs).toBe(0);

    const events = await replay(logPath);
    expect(events).toHaveLength(1);
    const pausedEvent = events[0]!;
    expect(pausedEvent.type).toBe("user_message");
    if (pausedEvent.type === "user_message") {
      expect(pausedEvent.origin).toMatchObject({
        kind: "bot_dispatch",
        requestId: "req-paused-log",
        botId: bot.id,
        handle: "AuditBot",
        paused: true,
      });
    }
    expect(projectBotDispatchLedger(events).get("req-paused-log")).toMatchObject({
      botId: bot.id,
      status: "paused",
      eventId: 1,
    });

    // Same requestId paused again: no duplicate audit record appended.
    const second = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@AuditBot do thing",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "req-paused-log",
        logPath,
      },
      exec,
    );
    expect(second).toMatchObject({ ok: false, reason: "paused", botId: bot.id });
    expect(await replay(logPath)).toHaveLength(1);
    expect(execs).toBe(0);

    // Resume + retry the same requestId: paused is not a dispatched dedup hit, so it runs.
    await reg.setBotPaused(bot.id, false);
    const retried = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@AuditBot do thing",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "req-paused-log",
        logPath,
      },
      exec,
    );
    expect(retried.ok).toBe(true);
    if (retried.ok) expect(retried.deduplicated).toBe(false);
    expect(execs).toBe(1);
    expect(projectBotDispatchLedger(await replay(logPath)).get("req-paused-log")).toMatchObject({
      status: "dispatched",
    });

    // Pure consumers ignore paused bot_dispatch records as task/run boundaries.
    const pausedOrigin: BotDispatchOrigin = {
      kind: "bot_dispatch",
      requestId: "req-paused-pure",
      botId: "audit-bot",
      handle: "AuditBot",
      paused: true,
    };
    const verifyEvents = [
      { type: "user_message", content: "real task" },
      { type: "session_meta", verify: { commands: ["pnpm test"] } },
      { type: "user_message", content: "@AuditBot paused", origin: pausedOrigin },
    ] as AgentEvent[];
    const decl = findEffectiveVerifyDeclaration(verifyEvents);
    expect(decl?.eventId).toBe(2);
    expect(decl?.anchorEventId).toBe(1);

    const guardEvents = [
      { type: "user_message", content: "real task" },
      { type: "assistant_message", content: "working" },
      { type: "user_message", content: "@AuditBot paused", origin: pausedOrigin },
    ] as AgentEvent[];
    const current = eventsForCurrentRun(guardEvents);
    expect(current).toHaveLength(3);
    expect(current[0]).toMatchObject({ type: "user_message", content: "real task" });
  });

  it("budgetUsd 达到上限时 fail-closed 拒绝派发（bot 与 team/lead/成员）", async () => {
    const root = await makeTempDir("cairn-bot-budget-");
    const ws = join(root, "ws");
    const memRoot = join(root, "memory");
    await mkdir(ws, { recursive: true });
    const reg = new BotTeamRegistry(join(root, "bots.json"));

    const bot = await reg.upsertBot({
      id: "budget-bot",
      name: "BudgetBot",
      handle: "BudgetBot",
      allowedProjects: [ws],
      allowedTools: ["read_file"],
      budgetUsd: 1.5,
    });
    let calls = 0;
    const exec = async () => {
      calls += 1;
    };
    const over = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@BudgetBot work",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "r-budget-over",
        spentUsd: 1.5,
      },
      exec,
    );
    expect(over).toMatchObject({ ok: false, reason: "budget-exceeded", botId: bot.id });
    const under = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@BudgetBot work",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "r-budget-under",
        spentUsd: 0.5,
      },
      exec,
    );
    expect(under.ok).toBe(true);
    expect(calls).toBe(1);

    const lead = await reg.upsertBot({
      id: "budget-lead",
      name: "BudgetLead",
      handle: "BudgetLead",
      allowedProjects: [ws],
      allowedTools: ["read_file"],
      budgetUsd: 5,
    });
    const member = await reg.upsertBot({
      id: "budget-member",
      name: "BudgetMember",
      handle: "BudgetMember",
      allowedProjects: [ws],
      allowedTools: ["read_file"],
      budgetUsd: 2,
    });
    await reg.upsertTeam({
      id: "budget-team",
      name: "BudgetTeam",
      handle: "BudgetTeam",
      leadBotId: lead.id,
      memberBotIds: [member.id],
      budgetUsd: 3,
    });

    const memberOver = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@BudgetTeam work",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "r-budget-member",
        spentUsd: 2,
      },
      exec,
    );
    expect(memberOver).toMatchObject({
      ok: false,
      reason: "budget-exceeded",
      botId: member.id,
      teamId: "budget-team",
    });
    const teamOver = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@BudgetTeam work",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "r-budget-team",
        spentUsd: 3,
      },
      exec,
    );
    expect(teamOver).toMatchObject({
      ok: false,
      reason: "budget-exceeded",
      botId: lead.id,
      teamId: "budget-team",
    });
    const invalid = await resolveBotOrTeamDispatch(
      {
        registry: reg,
        message: "@BudgetBot work",
        workspace: ws,
        memoryRoot: memRoot,
        requestId: "r-budget-invalid",
        spentUsd: -1,
      },
      exec,
    );
    expect(invalid).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(calls).toBe(1);
  });
});
