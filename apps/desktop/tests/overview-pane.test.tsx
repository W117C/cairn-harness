import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentEvent } from "../../../src/main/ipc-protocol";
import { projectSessionOverview } from "../src/renderer/derived/session-overview";
import { OverviewPane } from "../src/renderer/components/context/OverviewPane";
import { setLocale } from "../src/renderer/state/locale";

afterEach(() => setLocale("zh-CN"));

const sampleEvents = [
  { type: "user_message", content: "优化桌面", ts: 1_000, skill: { invoke: "/modern-web-guidance", args: "" } },
  { type: "agent_spawned", agent_id: "sub-1", parent_event_id: 2, mode: "worker", task: "审查样式", ts: 2_000 },
  { type: "tool_call", id: "c1", name: "read_file", args: { path: "README.md" }, ts: 3_000 },
  { type: "tool_result", callId: "c1", ok: true, output: "ok", ts: 4_000 },
  { type: "tool_call", id: "c2", name: "edit_file", args: { path: "apps/desktop/src/main/index.ts" }, ts: 5_000 },
  { type: "tool_result", callId: "c2", ok: true, output: "ok", ts: 6_000 },
  {
    type: "todo_updated",
    callId: "t1",
    ts: 65_000,
    items: [
      { text: "更新右侧概览", state: "done" },
      { text: "跑通全部门禁", state: "pending" },
    ],
  },
] as unknown as AgentEvent[];

describe("projectSessionOverview（纯投影）", () => {
  it("从事件流精准统计文件、子智能体、技能、工具调用数、用时与任务进度", () => {
    const ov = projectSessionOverview(sampleEvents, 0, false);
    expect(ov.subagentCount).toBe(1);
    expect(ov.skillsUsed).toEqual(["/modern-web-guidance"]);
    expect(ov.toolCallCount).toBe(2);
    expect(ov.durationSec).toBe(64);
    expect(ov.files.map((f) => [f.name, f.dir])).toEqual([
      ["index.ts", "apps/desktop/src/main"],
    ]);
    expect(ov.todos).toMatchObject({ done: 1, total: 2 });
    expect(ov.progressPct).toBe(50);
  });

  it("运行中优先采用实时 elapsedSec", () => {
    const ov = projectSessionOverview(sampleEvents, 128, true);
    expect(ov.durationSec).toBe(128);
  });
});

describe("OverviewPane（右侧概览面板）", () => {
  it("按真实指标渲染中英文工作台行、文件与进度卡，无数据时不画伪计数", () => {
    const ov = projectSessionOverview(sampleEvents, 0, false);
    const zh = renderToStaticMarkup(
      <OverviewPane
        overview={ov}
        sessionId={null}
        workspace="/w"
        running={false}
        terminalOpen
        onSelectTab={() => undefined}
        onToggleTerminal={() => undefined}
        onTogglePluginSidebar={() => undefined}
        onOpenTeam={() => undefined}
        onOpenDetails={() => undefined}
      />,
    );
    expect(zh).toContain('data-overview-pane="true"');
    expect(zh).toContain("审查");
    expect(zh).toContain("子智能体");
    expect(zh).toContain("已修改文件");
    expect(zh).toContain("index.ts");
    expect(zh).toContain("apps/desktop/src/main");
    expect(zh).toContain("已用技能");
    expect(zh).toContain("/modern-web-guidance");
    expect(zh).toContain("任务进度");
    expect(zh).toContain("50%");
    expect(zh).toContain("工具调用 2");
    expect(zh).toContain("用时 1m4s");

    setLocale("en-US");
    const empty = projectSessionOverview([], 0, false);
    const en = renderToStaticMarkup(
      <OverviewPane
        overview={empty}
        sessionId={null}
        workspace="/w"
        running={false}
        terminalOpen={false}
        onSelectTab={() => undefined}
        onToggleTerminal={() => undefined}
        onTogglePluginSidebar={() => undefined}
        onOpenTeam={() => undefined}
        onOpenDetails={() => undefined}
      />,
    );
    expect(en).toContain("Review");
    expect(en).toContain("Ready");
    expect(en).not.toContain("Modified files");
    expect(en).not.toContain("Subagents");
  });
});
