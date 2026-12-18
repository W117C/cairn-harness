import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentEvent } from "../../../src/events";
import { TasksPane } from "../src/renderer/components/TasksPane";

const ev = (e: unknown) => e as AgentEvent;

describe("TasksPane 执行状态与交付验收结论分离", () => {
  it("spawn 带工具面：任务卡可展开看工具名与规格字符数；旧日志没记则不出现这一块", () => {
    const withFace = renderToStaticMarkup(
      <TasksPane
        events={[
          ev({
            type: "agent_spawned", agent_id: "w-face", parent_event_id: 1, mode: "read", task: "调研",
            tool_names: ["glob", "read_file", "shell_ro"], tool_spec_chars: 4321, ts: 1000,
          }),
        ]}
      />,
    );
    expect(withFace).toContain("工具面 · 3 把 · 规格 4321 字符");
    expect(withFace).toContain("glob、read_file、shell_ro");

    const legacy = renderToStaticMarkup(
      <TasksPane
        events={[ev({ type: "agent_spawned", agent_id: "w-old", parent_event_id: 1, mode: "read", task: "调研", ts: 1000 })]}
      />,
    );
    expect(legacy).not.toContain("工具面 ·");
  });

  it("spawn 带模型/权限/步数：卡片逐格透出，真拨模型与申报档相同时不重复摆一枚", () => {
    const html = renderToStaticMarkup(
      <TasksPane
        events={[
          ev({
            type: "agent_spawned", agent_id: "w-face2", parent_event_id: 1, mode: "write", task: "改实现",
            model: "deepseek-chat", usage_model: "deepseek-chat", permission_mode: "default", max_turns: 24, ts: 1000,
          }),
        ]}
      />,
    );
    expect(html).toContain("deepseek-chat");
    expect(html).toContain("default");
    expect(html).toContain("24 步");
    // 两格同值时只留一枚 chip（重复摆两遍是噪声，不是信息）。
    expect(html.match(/deepseek-chat/g)).toHaveLength(1);
    expect(html).not.toContain("undefined");
  });

  it("write worker status=done + verified=failed：同时渲染「执行完成」与「交付未通过」，提示先修复或复核且合并按钮降级为非主按钮", () => {
    const html = renderToStaticMarkup(
      <TasksPane
        events={[
          ev({ type: "agent_spawned", agent_id: "w-fail", parent_event_id: 1, mode: "write", task: "修复校验", ts: 1000 }),
          ev({ type: "agent_status", agent_id: "w-fail", status: "done", ts: 2000 }),
          ev({
            type: "agent_result",
            agent_id: "w-fail",
            status: "done",
            summary: "单测未过",
            artifacts: { files_changed: ["a.ts"], verified: "failed" },
          }),
        ]}
      />,
    );
    expect(html).toContain("执行完成");
    expect(html).toContain("验收：交付未通过");
    expect(html).toContain("chip danger");
    expect(html).toContain("未通过验收，建议先修复或复核");
    expect(html).toContain('class="mini-btn ghost">合并…</button>');
    expect(html).not.toContain('class="mini-btn primary">合并…</button>');
  });

  it("write worker status=done + files_changed=[\"a.ts\"] + verified=undefined：渲染「执行完成」与「交付未验证」（不可省略）", () => {
    const html = renderToStaticMarkup(
      <TasksPane
        events={[
          ev({ type: "agent_spawned", agent_id: "w-absent", parent_event_id: 1, mode: "write", task: "改写 a.ts", ts: 1000 }),
          ev({ type: "agent_status", agent_id: "w-absent", status: "done", ts: 2000 }),
          ev({
            type: "agent_result",
            agent_id: "w-absent",
            status: "done",
            summary: "已写入",
            artifacts: { files_changed: ["a.ts"] },
          }),
        ]}
      />,
    );
    expect(html).toContain("执行完成");
    expect(html).toContain("验收：交付未验证");
    expect(html).toContain("chip warn");
    expect(html).toContain("未通过验收，建议先修复或复核");
    expect(html).toContain('class="mini-btn ghost">合并…</button>');
  });

  it("write worker status=done + verified=stale：渲染「执行完成」与「交付过期」", () => {
    const html = renderToStaticMarkup(
      <TasksPane
        events={[
          ev({ type: "agent_spawned", agent_id: "w-stale", parent_event_id: 1, mode: "write", task: "改写 b.ts", ts: 1000 }),
          ev({ type: "agent_status", agent_id: "w-stale", status: "done", ts: 2000 }),
          ev({
            type: "agent_result",
            agent_id: "w-stale",
            status: "done",
            summary: "旧验证",
            artifacts: { files_changed: ["b.ts"], verified: "stale" },
          }),
        ]}
      />,
    );
    expect(html).toContain("执行完成");
    expect(html).toContain("验收：交付过期");
    expect(html).toContain("chip warn");
    expect(html).toContain("未通过验收，建议先修复或复核");
    expect(html).toContain('class="mini-btn ghost">合并…</button>');
  });

  it("read worker status=done：渲染「执行完成」与「交付通过」（无未通过警告）", () => {
    const html = renderToStaticMarkup(
      <TasksPane
        events={[
          ev({ type: "agent_spawned", agent_id: "w-read", parent_event_id: 1, mode: "read", task: "调研模块", ts: 1000 }),
          ev({ type: "agent_status", agent_id: "w-read", status: "done", ts: 2000 }),
          ev({
            type: "agent_result",
            agent_id: "w-read",
            status: "done",
            summary: "调研完毕",
            artifacts: {},
          }),
        ]}
      />,
    );
    expect(html).toContain("执行完成");
    expect(html).toContain("验收：交付通过");
    expect(html).toContain("chip ok");
    expect(html).not.toContain("未通过验收，建议先修复或复核");
  });

  it("write worker status=done + verified=verified：验收通过时保留 primary 合并按钮且不显示警告", () => {
    const html = renderToStaticMarkup(
      <TasksPane
        events={[
          ev({ type: "agent_spawned", agent_id: "w-ok", parent_event_id: 1, mode: "write", task: "修复完成", ts: 1000 }),
          ev({ type: "agent_status", agent_id: "w-ok", status: "done", ts: 2000 }),
          ev({
            type: "agent_result",
            agent_id: "w-ok",
            status: "done",
            summary: "全部通过",
            artifacts: { files_changed: ["c.ts"], verified: "verified" },
          }),
        ]}
      />,
    );
    expect(html).toContain("执行完成");
    expect(html).toContain("验收：交付通过");
    expect(html).toContain("chip ok");
    expect(html).toContain('class="mini-btn primary">合并…</button>');
    expect(html).not.toContain("未通过验收，建议先修复或复核");
  });
});
