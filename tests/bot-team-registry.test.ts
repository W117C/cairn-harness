import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  botMemoryDir,
  checkBotAccess,
  parseBotMention,
} from "../src/agent/bots";
import { deliveryAcceptanceFor } from "../src/agent/delivery-acceptance";
import { resolveBotOrTeamDispatch } from "../src/main/bot-dispatch";
import {
  BotTeamRegistry,
  BotTeamRegistryCorruptError,
  defaultBotsRegistryPath,
} from "../src/main/bot-registry";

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

describe("BotTeamRegistry & @BotName 解析", () => {
  it("支持 @BotName / @TeamName 前置提及解析，并忽略 email 地址", () => {
    expect(parseBotMention("@Researcher inspect src/events")).toEqual({
      handle: "Researcher",
      body: "inspect src/events",
    });
    expect(parseBotMention("  @team-alpha: summarize findings\nline 2")).toEqual({
      handle: "team-alpha",
      body: "summarize findings\nline 2",
    });
    expect(parseBotMention("@dev.bot, check tests")).toEqual({
      handle: "dev.bot",
      body: "check tests",
    });
    expect(parseBotMention("@Solo")).toEqual({
      handle: "Solo",
      body: "",
    });

    // Email addresses and non-leading mentions must be ignored.
    expect(parseBotMention("user@domain.com please check this")).toBeNull();
    expect(parseBotMention("email alice@example.com about @Coder")).toBeNull();
    expect(parseBotMention("hello @Coder")).toBeNull();
    expect(parseBotMention("@user@domain.com hi")).toBeNull();
    expect(parseBotMention("@")).toBeNull();
    expect(parseBotMention("@ invalid")).toBeNull();
    expect(parseBotMention("@页面助手 改标题")).toEqual({
      handle: "页面助手",
      body: "改标题",
    });
  });

  it("Bot 与 Team 跨 reload 持久化，且强制孤立的 memory namespace 与 modelLock", async () => {
    const root = await makeTempDir("cairn-bots-");
    const wsA = join(root, "ws-a");
    const wsB = join(root, "ws-b");
    await mkdir(wsA, { recursive: true });
    await mkdir(wsB, { recursive: true });
    const regPath = defaultBotsRegistryPath(root);
    expect(regPath).toBe(join(resolve(root), "bots.json"));

    const reg1 = new BotTeamRegistry(regPath);
    const lead = await reg1.upsertBot({
      id: "lead-coder",
      name: "Lead Coder",
      handle: "LeadCoder",
      role: "implement",
      model: "glm-5-plus",
      allowedProjects: [wsA],
      allowedTools: ["read_file", "write_file"],
      budgetUsd: 4.5,
    });
    const reviewer = await reg1.upsertBot({
      id: "sec-reviewer",
      name: "Security Reviewer",
      handle: "SecReviewer",
      role: "review",
      model: "glm-4-air",
      allowedProjects: [wsA, wsB],
      allowedTools: ["read_file"],
      budgetUsd: 2.0,
    });
    const outsider = await reg1.upsertBot({
      id: "outsider",
      name: "Outsider",
      handle: "Outsider",
      role: "research",
      model: null,
      allowedProjects: [wsB],
      allowedTools: ["read_file"],
    });
    const team = await reg1.upsertTeam({
      id: "core-team",
      name: "Core Team",
      handle: "CoreTeam",
      leadBotId: lead.id,
      memberBotIds: [lead.id, reviewer.id, outsider.id],
      budgetUsd: 8.0,
    });

    // Reload from disk via a fresh BotTeamRegistry instance.
    const reg2 = new BotTeamRegistry(regPath);
    const reloadedBots = await reg2.listBots();
    const reloadedTeams = await reg2.listTeams();
    expect(reloadedBots.map((b) => b.id).sort()).toEqual(["lead-coder", "outsider", "sec-reviewer"]);
    expect(reloadedTeams).toHaveLength(1);
    expect(reloadedTeams[0]).toEqual(team);

    // Strictly isolated per-Bot memory directories (including traversal sanitization).
    const memRoot = join(root, "memory");
    const leadMem = botMemoryDir(memRoot, lead.id);
    const revMem = botMemoryDir(memRoot, reviewer.id);
    expect(leadMem).toBe(join(memRoot, "bots", "lead-coder"));
    expect(revMem).toBe(join(memRoot, "bots", "sec-reviewer"));
    expect(leadMem).not.toBe(revMem);
    const escaped = botMemoryDir(memRoot, "../escape");
    expect(escaped.startsWith(join(memRoot, "bots") + "/")).toBe(true);
    expect(escaped).not.toBe(botMemoryDir(memRoot, "__escape"));

    // Dispatch single Bot -> modelLock + isolated memoryDir + acceptanceOwnerBotId.
    const botDispatch = await resolveBotOrTeamDispatch({
      registry: reg2,
      message: "@LeadCoder implement feature X",
      workspace: wsA,
      memoryRoot: memRoot,
      requestId: "req-bot-1",
    });
    expect(botDispatch.ok).toBe(true);
    if (!botDispatch.ok) throw new Error("expected ok");
    expect(botDispatch.resolved.targetKind).toBe("bot");
    expect(botDispatch.resolved.modelLock).toBe("glm-5-plus");
    expect(botDispatch.resolved.memoryDir).toBe(leadMem);
    expect(botDispatch.resolved.acceptanceOwnerBotId).toBe(lead.id);
    expect(botDispatch.resolved.body).toBe("implement feature X");

    // Dispatch Team -> leadBot is acceptanceOwnerBotId, members filtered by workspace scope.
    const teamDispatch = await resolveBotOrTeamDispatch({
      registry: reg2,
      message: "@CoreTeam ship module Y",
      workspace: wsA,
      memoryRoot: memRoot,
      requestId: "req-team-1",
    });
    expect(teamDispatch.ok).toBe(true);
    if (!teamDispatch.ok) throw new Error("expected ok");
    expect(teamDispatch.resolved.targetKind).toBe("team");
    expect(teamDispatch.resolved.leadBot?.id).toBe(lead.id);
    expect(teamDispatch.resolved.acceptanceOwnerBotId).toBe(team.leadBotId);
    expect(teamDispatch.resolved.modelLock).toBe("glm-5-plus");
    expect(teamDispatch.resolved.memoryDir).toBe(leadMem);
    // outsider only has wsB access, so it must be filtered out for wsA dispatch.
    expect(teamDispatch.resolved.members.map((m) => m.id)).toEqual([reviewer.id]);

    // Final DeliveryAcceptance verified by leadBot gate.
    const acceptance = deliveryAcceptanceFor({
      mode: "write",
      terminalResolved: true,
      terminalStatus: "done",
      lastResult: {
        artifacts: {
          files_changed: ["src/feature.ts"],
          verified: "verified",
        },
      },
    });
    expect(acceptance).toEqual({ accepted: true, evidence: "verified" });
  });

  it("新 Bot 默认 fail-closed（空项目/工具白名单），memoryNamespace 生效，Team 成员工具越权整体拒绝", async () => {
    const root = await makeTempDir("cairn-bots-hardening-");
    const ws = join(root, "ws");
    await mkdir(ws, { recursive: true });
    const memRoot = join(root, "memory");
    const reg = new BotTeamRegistry(join(root, "bots.json"));

    // Omitted whitelists must default to [] (never wildcard).
    const bare = await reg.upsertBot({ id: "bare", name: "Bare" });
    expect(bare.allowedProjects).toEqual([]);
    expect(bare.allowedTools).toEqual([]);
    const named = await reg.upsertBot({ id: "page-helper", name: "页面助手" });
    expect(named.handle).toBe("页面助手");
    expect(await reg.findBotByHandle("页面助手")).toMatchObject({ id: "page-helper" });
    const bareDispatch = await resolveBotOrTeamDispatch({
      registry: reg,
      message: "@Bare hi",
      workspace: ws,
      memoryRoot: memRoot,
      requestId: "r-bare",
    });
    expect(bareDispatch).toMatchObject({ ok: false, reason: "scope-revoked", botId: "bare" });

    const wsOnly = await reg.upsertBot({ id: "ws-only", name: "WsOnly", allowedProjects: [ws] });
    expect(wsOnly.allowedTools).toEqual([]);
    const toolBlocked = await resolveBotOrTeamDispatch({
      registry: reg,
      message: "@WsOnly run",
      workspace: ws,
      memoryRoot: memRoot,
      requestId: "r-ws-only",
      requestedTools: ["write_file"],
    });
    expect(toolBlocked).toMatchObject({ ok: false, reason: "tool-revoked", botId: "ws-only" });

    // memoryNamespace controls the isolated memoryDir, not the bot id.
    const namespaced = await reg.upsertBot({
      id: "namespaced-bot",
      name: "Namespaced",
      handle: "Namespaced",
      memoryNamespace: "shared-lab",
      allowedProjects: [ws],
      allowedTools: ["read_file"],
    });
    const nsDispatch = await resolveBotOrTeamDispatch({
      registry: reg,
      message: "@Namespaced read",
      workspace: ws,
      memoryRoot: memRoot,
      requestId: "r-ns",
      requestedTools: ["read_file"],
    });
    expect(nsDispatch.ok).toBe(true);
    if (!nsDispatch.ok) throw new Error("expected ok");
    expect(nsDispatch.resolved.memoryDir).toBe(botMemoryDir(memRoot, "shared-lab"));
    expect(nsDispatch.resolved.memoryDir).not.toBe(botMemoryDir(memRoot, namespaced.id));

    // Team member requestedTools are validated too; the whole dispatch fails closed.
    const lead = await reg.upsertBot({
      id: "team-lead",
      name: "Team Lead",
      handle: "TeamLead",
      allowedProjects: [ws],
      allowedTools: ["read_file", "write_file"],
    });
    const member = await reg.upsertBot({
      id: "team-member",
      name: "Team Member",
      handle: "TeamMember",
      allowedProjects: [ws],
      allowedTools: ["read_file"],
    });
    await reg.upsertTeam({
      id: "tool-team",
      name: "Tool Team",
      handle: "ToolTeam",
      leadBotId: lead.id,
      memberBotIds: [member.id],
    });
    const memberBlocked = await resolveBotOrTeamDispatch({
      registry: reg,
      message: "@ToolTeam edit",
      workspace: ws,
      memoryRoot: memRoot,
      requestId: "r-member-tool",
      requestedTools: ["read_file", "write_file"],
    });
    expect(memberBlocked).toMatchObject({
      ok: false,
      reason: "tool-revoked",
      botId: member.id,
      teamId: "tool-team",
    });
    const teamOk = await resolveBotOrTeamDispatch({
      registry: reg,
      message: "@ToolTeam read",
      workspace: ws,
      memoryRoot: memRoot,
      requestId: "r-team-ok",
      requestedTools: ["read_file"],
    });
    expect(teamOk.ok).toBe(true);
  });

  it("强制执行 Team leadBotId 不变量、符号链接规范路径比对与损坏文件 fail-closed", async () => {
    const root = await makeTempDir("cairn-bots-inv-");
    const realWs = join(root, "real-ws");
    const linkWs = join(root, "link-ws");
    await mkdir(realWs, { recursive: true });
    await symlink(realWs, linkWs);

    const regPath = join(root, "bots.json");
    const reg = new BotTeamRegistry(regPath);

    // Cannot create a Team whose leadBotId does not exist.
    await expect(
      reg.upsertTeam({ name: "Bad Team", leadBotId: "missing-bot" }),
    ).rejects.toThrow(/leadBotId/);

    const lead = await reg.upsertBot({
      id: "lead-1",
      name: "Lead",
      handle: "Lead1",
      role: "lead",
      allowedProjects: [realWs],
      allowedTools: ["read_file"],
    });
    await reg.upsertTeam({
      id: "team-1",
      name: "Team One",
      leadBotId: lead.id,
    });

    // Cannot delete a Bot while it is a Team's leadBotId.
    await expect(reg.deleteBot(lead.id)).rejects.toThrow(/leadBotId/);

    // Canonical path comparison accepts symlinked workspace pointing to allowed realpath.
    expect(checkBotAccess(lead, { workspace: linkWs, tool: "read_file" })).toEqual({ ok: true });
    expect(checkBotAccess(lead, { workspace: realWs + "/../real-ws/", tool: "read_file" })).toEqual({
      ok: true,
    });

    // Corrupt registry JSON must fail closed instead of silently resetting.
    await writeFile(regPath, "{not-valid-json", "utf8");
    await expect(reg.listBots()).rejects.toBeInstanceOf(BotTeamRegistryCorruptError);
  });
});
