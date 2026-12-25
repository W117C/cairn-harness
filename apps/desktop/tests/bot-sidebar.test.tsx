// Stage 5 侧栏 Bot/Team 判卷：真 DOM 挂载 BotTeamSection，钉住列表加载、暂停/恢复、
// 撤销项目/工具范围三条契约；另钉 Sidebar 挂区块与 SkillsPane 毕业技能控制接线。
import "./helpers/dom-host-install";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fire, type ElementNode } from "./helpers/dom-host";
import { readAppSurface } from "./helpers/app-surface";
import { BotsPage } from "../src/renderer/components/bots/BotsPage";
import type { BotDefinition, TeamDefinition } from "../../../src/main/ipc-protocol";

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await act(async () => { await Promise.resolve(); });
}

function walk(node: ElementNode, out: ElementNode[] = []): ElementNode[] {
  out.push(node);
  for (const child of node.childNodes) walk(child, out);
  return out;
}

function buttons(host: ElementNode): ElementNode[] {
  return walk(host).filter((n) => n.tagName === "BUTTON");
}

function byLabel(host: ElementNode, label: string): ElementNode {
  const btn = buttons(host).find((b) => b.getAttribute("aria-label") === label);
  if (btn === undefined) throw new Error(`button not found: ${label}`);
  return btn;
}

const bot: BotDefinition = {
  id: "coder", name: "Coder", handle: "Coder", role: "dev", model: null,
  allowedProjects: ["/workspace/a"], allowedTools: ["read_file"], memoryNamespace: "ns-secret-uuid",
  budgetUsd: 5, paused: false, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
};
const team: TeamDefinition = {
  id: "core-team", name: "Core Team", handle: "CoreTeam", leadBotId: "coder",
  memberBotIds: ["coder"], budgetUsd: 10, paused: false,
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("Bot 独立页（原侧栏 Bot/Team 区块）", () => {
  const win = globalThis.window as unknown as { agent?: Record<string, unknown> };
  let savedAgent: Record<string, unknown> | undefined;

  afterEach(() => {
    win.agent = savedAgent;
    (globalThis.document.body as unknown as ElementNode).childNodes.length = 0;
  });

  async function mount(agent: Record<string, unknown>): Promise<{ host: ElementNode; unmount: () => Promise<void> }> {
    savedAgent = win.agent;
    win.agent = agent;
    const host = globalThis.document.createElement("div") as unknown as ElementNode;
    (globalThis.document.body as unknown as ElementNode).appendChild(host);
    let root: Root | null = null;
    await act(async () => {
      root = createRoot(host as unknown as Element);
      root.render(createElement(BotsPage) as ReactNode);
    });
    await flush();
    return { host, unmount: async () => { await act(async () => { root?.unmount(); }); } };
  }

  it("没有智能体时只提供创建智能体入口，不铺开表单或无效的团队入口", async () => {
    const { host, unmount } = await mount({ listBotsTeams: async () => ({ bots: [], teams: [] }) });
    expect(buttons(host).filter(b => b.textContent.includes("创建智能体"))).toHaveLength(1);
    expect(host.textContent).not.toContain("创建团队");
    expect(walk(host).some(n => n.tagName === "INPUT")).toBe(false);
    await unmount();
  });

  it("加载注册表并渲染 Bots/Teams、句柄与范围", async () => {
    const { host, unmount } = await mount({
      listBotsTeams: vi.fn(async () => ({ bots: [bot], teams: [team] })),
    });
    const text = walk(host).map((n) => n.textContent).join(" ");
    expect(walk(host).some(n => n.tagName === "INPUT")).toBe(false);
    expect(buttons(host).some(b => b.textContent.includes("创建团队"))).toBe(true);
    const details = walk(host).filter(n => n.tagName === "DETAILS");
    expect(details).toHaveLength(2);
    expect(details.every(n => !n.hasAttribute("open"))).toBe(true);
    expect(text).toContain("@Coder");
    expect(text).toContain("@CoreTeam");
    expect(host.textContent).toContain("项目：/workspace/a");
    expect(host.textContent).toContain("工具：阅读");
    expect(host.textContent).not.toContain("工具：read_file");
    expect(host.textContent).toContain("单独保存");
    expect(host.textContent).not.toContain("ns-secret-uuid");
    await unmount();
  });

  it("暂停/恢复 Bot 与 Team 立即调用控制面并刷新行状态", async () => {
    const setBotPaused = vi.fn(async (_id: string, paused: boolean) => ({ ...bot, paused }));
    const setTeamPaused = vi.fn(async (_id: string, paused: boolean) => ({ ...team, paused }));
    const { host, unmount } = await mount({
      listBotsTeams: async () => ({ bots: [bot], teams: [team] }),
      setBotPaused,
      setTeamPaused,
    });
    await act(async () => { fire(byLabel(host, "暂停 Coder"), "onClick"); });
    await flush();
    expect(setBotPaused).toHaveBeenCalledWith("coder", true);
    expect(host.textContent).toContain("已暂停");
    expect(byLabel(host, "恢复 Coder")).toBeTruthy();

    await act(async () => { fire(byLabel(host, "暂停 Core Team"), "onClick"); });
    await flush();
    expect(setTeamPaused).toHaveBeenCalledWith("core-team", true);
    await unmount();
  });

  it("撤销项目/工具范围立即调用控制面并从清单移除", async () => {
    const revokeBotProject = vi.fn(async (_id: string, _p: string) => ({ ...bot, allowedProjects: [] }));
    const revokeBotTool = vi.fn(async (_id: string, _t: string) => ({ ...bot, allowedProjects: [], allowedTools: [] }));
    const { host, unmount } = await mount({
      listBotsTeams: async () => ({ bots: [bot], teams: [] }),
      revokeBotProject,
      revokeBotTool,
    });
    const projectBtn = buttons(host).find((b) => b.textContent.includes("项目：/workspace/a"));
    if (projectBtn === undefined) throw new Error("project scope button missing");
    await act(async () => { fire(projectBtn, "onClick"); });
    await flush();
    expect(revokeBotProject).toHaveBeenCalledWith("coder", "/workspace/a");
    expect(host.textContent).not.toContain("项目：/workspace/a");

    const toolBtn = buttons(host).find((b) => b.textContent.includes("工具：阅读"));
    if (toolBtn === undefined) throw new Error("tool scope button missing");
    await act(async () => { fire(toolBtn, "onClick"); });
    await flush();
    expect(revokeBotTool).toHaveBeenCalledWith("coder", "read_file");
    expect(host.textContent).not.toContain("工具：阅读");
    await unmount();
  });

  it("Bot 页接线：侧栏不再挂 Bot 区块；整页版接同一组控制面通道；技能中心暴露毕业技能启用/回滚", () => {
    const surface = readAppSurface();
    expect(surface).not.toContain("<BotTeamSection />");
    expect(surface).toContain("BotsPage");
    expect(surface).toContain("listBotsTeams(");
    expect(surface).toContain("setBotPaused(");
    expect(surface).toContain("revokeBotProject(");
    expect(surface).toContain("revokeBotTool(");
    expect(surface).toContain("setTeamPaused(");
    expect(surface).toContain("listGraduatedSkills(");
    expect(surface).toContain("setGraduatedSkillEnabled(");
    expect(surface).toContain("rollbackGraduatedSkill(");
  });
});
