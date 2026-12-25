import { describe, expect, it } from "vitest";
import { lastTeamDispatchOf, productKind, progressVisible, showAcceptanceBar, showWorkProductBar, teamActivityOf } from "../src/renderer/derived/work-surface";
import type { AgentEvent } from "../../../src/main/ipc-protocol";

describe("创作主路径投影", () => {
  it("运行中进度可见", () => {
    expect(progressVisible(true)).toBe(true);
    expect(progressVisible(false)).toBe(false);
  });

  it("静态支持诊断 → 网页作品", () => {
    expect(productKind({ verdict: "supported", runKind: "static" }, true)).toBe("webpage");
  });

  it("vite 支持诊断 → 试运行", () => {
    expect(productKind({ verdict: "supported", runKind: "vite" }, true)).toBe("try-run");
  });

  it("不支持 → unsupported", () => {
    expect(productKind({ verdict: "unsupported", runKind: null }, false)).toBe("unsupported");
  });

  it("尚无诊断且未完成 → working", () => {
    expect(productKind(null, false)).toBe("working");
  });

  it("没有可预览作品时，不把文件夹诊断当成这一轮的完成态", () => {
    expect(showWorkProductBar("unsupported", false)).toBe(false);
    expect(showWorkProductBar("working", false)).toBe(false);
    expect(showWorkProductBar("webpage", false)).toBe(true);
    expect(showWorkProductBar("try-run", false)).toBe(true);
    expect(showWorkProductBar("unsupported", true)).toBe(true);
  });

  it("本轮有文件写入且主会话正常结束才显示验收条", () => {
    const write: AgentEvent = { type: "tool_result", callId: "w", ok: true, output: "", change: "created" };
    const done: AgentEvent = { type: "agent_status", status: "done" };
    const msg: AgentEvent = { type: "user_message", content: "下一轮" };
    const input = { running: false, hasSession: true, events: [msg, write, done] };
    expect(showAcceptanceBar(input)).toBe(true);
    expect(showAcceptanceBar({ ...input, running: true })).toBe(false);
    expect(showAcceptanceBar({ ...input, events: [write, { ...done, status: "failed" }] })).toBe(false);
    expect(showAcceptanceBar({ ...input, events: [write, done, msg, done] })).toBe(false);
    expect(showAcceptanceBar({ ...input, events: [msg, { ...write, ok: false }, done] })).toBe(false);
    expect(showAcceptanceBar({ ...input, events: [msg, write, { ...done, agent_id: "worker" }] })).toBe(false);
    expect(showAcceptanceBar({ ...input, events: [msg, {type: "assistant_delta", callId: "m", text: "请稍后重试"}, done] })).toBe(false);
  });

  it("团队派发后露出拍板，普通续聊则收起", () => {
    const teamTurn = {
      type: "user_message",
      content: "一起做网页",
      origin: { kind: "bot_dispatch", requestId: "r1", botId: "lead", teamId: "team-1", handle: "WebTeam" },
    } as AgentEvent;
    expect(lastTeamDispatchOf([teamTurn])).toEqual({ handle: "WebTeam", teamId: "team-1" });
    expect(lastTeamDispatchOf([teamTurn, { type: "user_message", content: "换个话题" } as AgentEvent])).toBeNull();
  });

  it("普通续聊后不再列出团队分工", () => {
    const teamTurn = {
      type: "user_message",
      content: "一起做网页",
      origin: { kind: "bot_dispatch", requestId: "r1", botId: "lead", teamId: "team-1", handle: "WebTeam" },
    } as AgentEvent;
    expect(teamActivityOf([teamTurn, { type: "assistant_message", content: "先分工" } as AgentEvent])).toEqual([
      { who: "WebTeam 负责人", what: "先分工" },
    ]);
    expect(teamActivityOf([
      teamTurn,
      { type: "assistant_message", content: "先分工" } as AgentEvent,
      { type: "user_message", content: "换个话题" } as AgentEvent,
    ])).toEqual([]);
  });
});
