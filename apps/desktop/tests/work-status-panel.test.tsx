// 原「工作状态面板（顶栏 pill）」判卷。ADR 0021 把顶栏的目标胶囊与运行状态胶囊一起下架：
// 运行读数 / todo / 目标只剩一个主场——输入区上方的 WorkProgressStrip。
// 本文件前半段（todoProjection 纯投影）原样保留；后半段改写为**同一批读数的现主场**断言，
// 逐条对应：
//   · pill 给阶段+耗时 / 面板给清单  → 进度条一行给「N/M · 当前项 · 运行 Xs · N 步」，展开给清单
//   · embedded 详情                  → 详情弹层里仍是同一个组件（不是第二套读数）
//   · 空仪表不摆                     → 没有 todo 且不在跑 ⇒ 整条不渲染
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { act } from "react";
import { render } from "./helpers/render";
import { fire, type ElementNode } from "./helpers/dom-host";
import { WorkProgressStrip } from "../src/renderer/components/WorkProgressStrip";
import { todoProjection, currentTodoText } from "../src/renderer/derived/todo";
import { getStrings, setLocale } from "../src/renderer/state/locale";
import type { AgentEvent } from "../../../src/events";

const todoEvents = [
  { type: "user_message", content: "干活" },
  { type: "todo_updated", callId: "t1", items: [{ text: "退出行为修复", state: "done" }, { text: "侧边栏瘦身", state: "pending" }, { text: "方案自治", state: "pending" }] },
  { type: "todo_updated", callId: "t2", items: [{ text: "退出行为修复", state: "done" }, { text: "侧边栏瘦身", state: "done" }, { text: "方案自治", state: "pending" }] },
] as unknown as AgentEvent[];

const noop = (): void => undefined;
const stripProps = {
  goalVisible: false,
  goalTrace: null,
  onPauseGoal: noop,
  onResumeGoal: noop,
  onClearGoal: noop,
  onDismissGoal: noop,
};

describe("todoProjection（纯投影）", () => {
  it("读最后一条 = 当前清单；done 计数对", () => {
    const t = todoProjection(todoEvents)!;
    expect(t.total).toBe(3);
    expect(t.done).toBe(2);
    expect(t.items[2]).toEqual({ text: "方案自治", state: "pending" });
  });

  it("没有清单 ⇒ null；currentTodoText = 首个未完成，全完 ⇒ 末项", () => {
    expect(todoProjection([{ type: "user_message", content: "x" }] as unknown as AgentEvent[])).toBeNull();
    expect(currentTodoText(todoProjection(todoEvents))).toBe("方案自治");
    // 单条清单（1/3 完成）：首个未完成 = 「侧边栏瘦身」
    const mid = todoProjection([todoEvents[1]!] as unknown as AgentEvent[])!;
    expect(currentTodoText(mid)).toBe("侧边栏瘦身");
    const full = todoProjection([
      { type: "todo_updated", callId: "t", items: [{ text: "甲", state: "done" }, { text: "乙", state: "done" }] },
    ] as unknown as AgentEvent[])!;
    expect(currentTodoText(full)).toBe("乙");
  });

  it("子流隔离：worker（非空 agent_id）的 todo_updated 不覆盖主会话清单；空串 agent_id 仍归主会话", () => {
    const withWorker = [
      ...todoEvents,
      { type: "todo_updated", callId: "w-t1", agent_id: "worker-1", items: [{ text: "子任务内部步骤", state: "pending" }] },
    ] as unknown as AgentEvent[];
    const projected = todoProjection(withWorker)!;
    expect(projected.total).toBe(3);
    expect(currentTodoText(projected)).toBe("方案自治");

    const workerOnly = [
      { type: "todo_updated", callId: "w-t1", agent_id: "worker-1", items: [{ text: "子任务内部步骤", state: "pending" }] },
    ] as unknown as AgentEvent[];
    expect(todoProjection(workerOnly)).toBeNull();

    const emptyAgentId = [
      { type: "todo_updated", callId: "m-t1", agent_id: "", items: [{ text: "主会话清单", state: "pending" }] },
    ] as unknown as AgentEvent[];
    expect(todoProjection(emptyAgentId)?.items[0]?.text).toBe("主会话清单");
  });
});

describe("运行状态读数只剩一个主场：WorkProgressStrip", () => {
  const todos = todoProjection(todoEvents);

  it("不在跑且没有清单 ⇒ 整条不渲染（空仪表不是诚实，是噪音）", () => {
    const h = renderToStaticMarkup(<WorkProgressStrip {...stripProps} running={false} elapsedSec={0} steps={0} todos={null} />);
    expect(h).toBe("");
  });

  it("清单在场：一行给 N/M + 当前项 + 运行读数", () => {
    const h = renderToStaticMarkup(<WorkProgressStrip {...stripProps} running elapsedSec={12} steps={3} todos={todos} />);
    const S = getStrings();
    expect(h).toContain("wps-count");
    expect(h).toContain("2/3");
    expect(h).toContain("方案自治");
    expect(h).toContain(`aria-label="${S.work.pillAria}"`);
    expect(h).toContain(`${S.work.runningLabel} 12s`);
    expect(h).toContain(`3 ${S.work.stepsUnit}`);
  });

  it("展开后逐项 ✓/○，且清单 aria 走同一份词典", async () => {
    const host = document.createElement("div");
    render(<WorkProgressStrip {...stripProps} running={false} elapsedSec={0} steps={0} todos={todos} />, host);
    const toggle = host.querySelector(".wps-toggle") as unknown as ElementNode;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector(".wps-list")).toBeNull();
    await act(async () => { fire(toggle, "onClick"); });
    const list = host.querySelector(".wps-list");
    expect(list).not.toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelectorAll(".wps-item").length).toBe(3);
    expect(host.querySelectorAll(".wps-item.done").length).toBe(2);
    expect(list?.getAttribute("aria-label")).toBe(getStrings().work.todoListAria);
  });

  it("门卡在场（compact）：收成一行，目标行让位、清单强制收起", () => {
    const h = renderToStaticMarkup(
      <WorkProgressStrip {...stripProps} compact running elapsedSec={12} steps={3} todos={todos} goalVisible goalTrace={{ spec: { objective: "收骨架", maxTurns: 8, maxUsd: 2 }, turn: 1, stopped: null, paused: null, at: 1 }} />,
    );
    expect(h).toContain("wps-count");
    expect(h).toContain("2/3");
    expect(h).not.toContain("wps-goal");
    expect(h).not.toContain("wps-list");
    expect(h).toContain('aria-expanded="false"');
  });

  it("目标行只在非 compact 时出现（目标没有第二个主场）", () => {
    const trace = { spec: { objective: "收骨架", maxTurns: 8, maxUsd: 2 }, turn: 1, stopped: null, paused: null, at: 1 };
    const full = renderToStaticMarkup(<WorkProgressStrip {...stripProps} running elapsedSec={1} steps={1} todos={null} goalVisible goalTrace={trace} />);
    expect(full).toContain("wps-goal");
    expect(full).toContain("收骨架");
  });

  it("旧 pill 模块已下架：不留空壳，不再有第二套读数", () => {
    expect(existsSync(fileURLToPath(new URL("../src/renderer/components/WorkStatusPanel.tsx", import.meta.url)))).toBe(false);
  });

  it("英文运行时读同一批键（不是第二套硬编码）", () => {
    setLocale("en-US");
    const S = getStrings();
    expect(S.work.process).toBe("Process");
    expect(S.work.todoListAria).toBe("Task list");
    const h = renderToStaticMarkup(<WorkProgressStrip {...stripProps} running elapsedSec={12} steps={3} todos={todos} />);
    expect(h).toContain("Running 12s");
    setLocale("zh-CN");
  });

  it("后台命令并入进度条：正常可展开看命令，门卡在场（compact）时一起收成单行", async () => {
    const bgTasks = [
      { id: "bg-1", command: "pnpm dev", done: false, stopped: false, timedOut: false, exitCode: null, output: "listening on 3000" },
      { id: "bg-2", command: "pnpm lint", done: true, stopped: false, timedOut: false, exitCode: 0, output: "ok" },
    ];
    const host = document.createElement("div");
    render(<WorkProgressStrip {...stripProps} running={false} elapsedSec={0} steps={0} todos={null} backgroundTasks={bgTasks} />, host);
    const toggle = host.querySelector(".wps-toggle") as unknown as ElementNode;
    expect(host.textContent).toContain("后台命令");
    expect(host.textContent).toContain("1 个运行中");
    expect(host.querySelector('[data-wps-bg-commands="true"]')).toBeNull();
    await act(async () => { fire(toggle, "onClick"); });
    const bgSection = host.querySelector('[data-wps-bg-commands="true"]');
    expect(bgSection).not.toBeNull();
    expect(bgSection?.textContent).toContain("pnpm dev");
    expect(bgSection?.textContent).toContain("pnpm lint");

    const compactHtml = renderToStaticMarkup(
      <WorkProgressStrip {...stripProps} compact running elapsedSec={12} steps={3} todos={todos} backgroundTasks={bgTasks} goalVisible goalTrace={null} />,
    );
    expect(compactHtml).toContain("后台 1 运行");
    expect(compactHtml).toContain('aria-expanded="false"');
    expect(compactHtml).not.toContain('data-wps-bg-commands="true"');
  });
});
