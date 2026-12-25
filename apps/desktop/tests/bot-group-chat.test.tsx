import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BotGroupChat } from "../src/renderer/components/bots/BotGroupChat";
import { teamActivityOf } from "../src/renderer/derived/work-surface";
import type { AgentEvent } from "../../../src/main/ipc-protocol";
import { readAppSurface } from "./helpers/app-surface";

describe("Bot 群聊", () => {
  it("用户能观看并拍板", () => {
    const html = renderToStaticMarkup(
      <BotGroupChat
        teamName="网页小组"
        onApprove={() => undefined}
        onStop={() => undefined}
      />,
    );
    expect(html).toContain("网页小组");
    expect(html).toContain("同意继续");
    expect(html).toContain("先停");
  });

  it("对话里能看见谁做了什么", () => {
    const html = renderToStaticMarkup(
      <BotGroupChat
        teamName="网页小组"
        activity={[{ who: "网页小组 负责人", what: "先分工" }, { who: "画页面", what: "接手：写首页" }]}
        onApprove={() => undefined}
        onStop={() => undefined}
      />,
    );
    expect(html).toContain("网页小组 负责人");
    expect(html).toContain("先分工");
    expect(html).toContain("画页面");
    expect(html).toContain("接手：写首页");
  });

  it("拍板发生在对话旁，并带着团队句柄继续；先停走现有取消", () => {
    const surface = readAppSurface();
    expect(surface).toContain("<BotGroupChat");
    expect(surface).toContain("同意，按刚才的分工继续");
    expect(surface).toContain("@${teamChat.handle}");
    expect(surface).toContain("cancelRunHeal(activeId, activeWorkspace)");
    expect(surface).toContain("activity={teamActivity}");
  });
});

describe("teamActivityOf", () => {
  it("团队派发后列出负责人发言和成员接手", () => {
    const events = [
      {
        type: "user_message",
        content: "一起做网页",
        origin: { kind: "bot_dispatch", requestId: "r1", botId: "lead", teamId: "team-1", handle: "WebTeam" },
      },
      { type: "assistant_message", content: "我来分工" },
      { type: "agent_spawned", agent_id: "w1", parent_event_id: 2, mode: "write", task: "写首页", role: "画页面", max_turns: 4, permission_mode: "auto" },
    ] as AgentEvent[];
    expect(teamActivityOf(events)).toEqual([
      { who: "WebTeam 负责人", what: "我来分工" },
      { who: "画页面", what: "接手：写首页" },
    ]);
  });
});
