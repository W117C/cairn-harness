import { describe, expect, it } from "vitest";
import { botDispatchPreamble, type ResolvedBotDispatch } from "../src/main/bot-dispatch";
import type { BotDefinition, TeamDefinition } from "../src/agent/bots";

const stamp = "2026-01-01T00:00:00.000Z";

function bot(partial: Partial<BotDefinition> & Pick<BotDefinition, "id" | "name" | "handle" | "role">): BotDefinition {
  return {
    model: null,
    allowedProjects: ["*"],
    allowedTools: ["read_file"],
    memoryNamespace: partial.id,
    budgetUsd: 0,
    paused: false,
    createdAt: stamp,
    updatedAt: stamp,
    ...partial,
  };
}

describe("botDispatchPreamble", () => {
  it("单 Bot 带上角色", () => {
    const lead = bot({ id: "a", name: "阿页", handle: "AYe", role: "改网页" });
    const resolved: ResolvedBotDispatch = {
      targetKind: "bot",
      handle: "AYe",
      body: "做一页介绍",
      requestId: "r1",
      bot: lead,
      members: [],
      acceptanceOwnerBotId: lead.id,
      modelLock: null,
      memoryDir: "/tmp/mem",
    };
    const text = botDispatchPreamble(resolved);
    expect(text).toContain("阿页");
    expect(text).toContain("改网页");
    expect(text).not.toContain("团队");
  });

  it("团队列出成员并要求分工", () => {
    const lead = bot({ id: "lead", name: "负责人", handle: "Lead", role: "分工" });
    const member = bot({ id: "m1", name: "画页", handle: "Painter", role: "做页面" });
    const team: TeamDefinition = {
      id: "t1",
      name: "网页组",
      handle: "WebTeam",
      leadBotId: lead.id,
      memberBotIds: [member.id],
      budgetUsd: 0,
      paused: false,
      createdAt: stamp,
      updatedAt: stamp,
    };
    const resolved: ResolvedBotDispatch = {
      targetKind: "team",
      handle: "WebTeam",
      body: "一起做",
      requestId: "r2",
      bot: lead,
      team,
      leadBot: lead,
      members: [member],
      acceptanceOwnerBotId: lead.id,
      modelLock: null,
      memoryDir: "/tmp/mem",
    };
    const text = botDispatchPreamble(resolved);
    expect(text).toContain("网页组");
    expect(text).toContain("画页");
    expect(text).toContain("spawn_agent");
  });
});
