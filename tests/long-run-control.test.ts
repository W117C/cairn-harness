// 长任务控制面的真实入口回归（spec §7 / §8.2）。控制事件只由 handleGoalSet / handleAgentRun
// 的生产判据写出；这里不手工伪造 goal_paused / goal_stopped，也不绕过 JSONL → replay。
import { writeFileSync } from "node:fs";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEventLog, numericCompactionIds, replay, type AgentEvent } from "../src/events";
import {
  handleAgentRun,
  handleCompact,
  handleGoalSet,
  handlePlanDecide,
  initSessionsDir,
  initSettingsStore,
  runAgent,
  setAppHooks,
  setSettings,
} from "../src/main/agent-runner";
import { pathOf } from "../src/main/sessions";
import { projectGoal } from "../src/agent/goal";
import { projectSessionContext } from "../src/agent/session-view-context";
import { projectContext } from "../src/agent/context";
import { loadEvolution } from "../src/agent/evolution";

const providerStreams = vi.hoisted(() => ({ calls: 0 }));
const replayProbe = vi.hoisted(() => ({ calls: 0, armed: false }));
vi.mock("../src/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/events")>();
  return {
    ...actual,
    async replay(...args: Parameters<typeof actual.replay>) {
      if (replayProbe.armed) replayProbe.calls += 1;
      return await actual.replay(...args);
    },
  };
});
vi.mock("../src/main/provider-assembly", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/main/provider-assembly")>();
  return {
    ...actual,
    createProvider(...args: Parameters<typeof actual.createProvider>) {
      const provider = actual.createProvider(...args);
      return {
        ...provider,
        async *stream(...streamArgs: Parameters<typeof provider.stream>) {
          providerStreams.calls += 1;
          yield* provider.stream(...streamArgs);
        },
      };
    },
  };
});

let root = "";
let workspace = "";
let sessions = "";
let scriptPath = "";
let logPath = "";

const TEXT_ONLY = '{"type":"assistant_message","content":"这一轮结束了。"}\n';
const DRIFT_TEXT = "其实我们要的是另一个目标。";
const ARCHIVED_FACT = "ARCHIVED_FACT_513";

async function script(raw: string): Promise<void> {
  await writeFile(scriptPath, raw, "utf8");
}

async function driftScript(): Promise<void> {
  await script([
    JSON.stringify({ type: "assistant_message", content: DRIFT_TEXT }),
    JSON.stringify({ type: "tool_call", id: "drift-call", name: "read_file", args: { path: "probe.txt" } }),
    JSON.stringify({ type: "assistant_message", content: "这行不应被消费" }),
  ].join("\n") + "\n");
}

async function events(): Promise<AgentEvent[]> {
  return replay(logPath);
}

async function demoSettings(name = "settings.json"): Promise<void> {
  initSettingsStore(join(root, name));
  await setSettings({ provider: "demo", model: "", autoMemory: false });
}

beforeEach(async () => {
  providerStreams.calls = 0;
  replayProbe.calls = 0;
  replayProbe.armed = false;
  root = await mkdtemp(join(tmpdir(), "goal-run-"));
  workspace = join(root, "ws");
  sessions = join(root, "sessions");
  scriptPath = join(root, "script.jsonl");
  logPath = pathOf(sessions, "s-plain");
  await mkdir(sessions, { recursive: true });
  await mkdir(workspace, { recursive: true });
  initSessionsDir(sessions);
  await script(TEXT_ONLY);
});

afterEach(async () => {
  delete process.env.M3A_MAIN_SCRIPT;
  setAppHooks({ onEvent: undefined });
  await rm(root, { recursive: true, force: true });
});

describe("长任务控制面端到端（真实 handleAgentRun / JSONL / replay）", () => {
  it("未知成本：交互暂停，显式恢复后下一轮结束再次暂停", async () => {
    await demoSettings("settings-unknown-cost.json");
    logPath = pathOf(sessions, "s-long");
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await script(TEXT_ONLY);
    await handleGoalSet({ sessionId: "s-long", objective: "修绿", maxTurns: 8, maxUsd: 0.01 });
    await expect(access(logPath)).resolves.toBeUndefined();
    const usageLog = createEventLog(logPath);
    await usageLog.append({ type: "usage", inputTokens: 1_000, outputTokens: 500 });
    await usageLog.close?.();
    const first = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-long" },
      { workspace, sessionId: "s-long", logPath, unattended: false },
    );
    expect(first.ok, JSON.stringify(first)).toBe(true);
    expect(projectGoal(await replay(logPath))?.paused).toContain("成本");
    expect((await handleGoalSet({ sessionId: "s-long", resume: true })).ok).toBe(true);
    const nextUsageLog = createEventLog(logPath);
    await nextUsageLog.append({ type: "usage", inputTokens: 1_000, outputTokens: 500 });
    await nextUsageLog.close?.();
    const second = await handleAgentRun(
      { message: "继续", mode: "auto", sessionId: "s-long" },
      { workspace, sessionId: "s-long", logPath, unattended: false },
    );
    expect(second.ok, JSON.stringify(second)).toBe(true);
    expect((await replay(logPath)).filter((e) => e.type === "goal_paused")).toHaveLength(2);
    expect((await events()).filter((e) => e.type === "goal_stopped")).toHaveLength(0);
  });

  it("交互漂移暂停 → 显式恢复 → 下一轮正常脚本可运行", async () => {
    await demoSettings("settings-drift.json");
    logPath = pathOf(sessions, "s-long");
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await driftScript();
    expect((await handleGoalSet({ sessionId: "s-long", objective: "修现有失败测试", maxTurns: 8 })).ok).toBe(true);
    const first = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-long" },
      { workspace, sessionId: "s-long", logPath, unattended: false },
    );
    expect(first.ok, JSON.stringify(first)).toBe(true);
    const paused = await events();
    expect(paused.filter((e) => e.type === "goal_paused")).toHaveLength(1);
    expect(projectGoal(paused)?.paused)
      .toBe("目标漂移：C:goal-replacement「其实我们要的是」⇒ 已暂停，请确认是否调整目标");
    expect(paused.some((e) => e.type === "tool_result" && e.callId === "drift-call" && e.blockedBy === "goal-drift")).toBe(true);
    const callAt = paused.findIndex((e) => e.type === "tool_call" && e.id === "drift-call");
    const resultAt = paused.findIndex((e) => e.type === "tool_result" && e.callId === "drift-call");
    const pauseAt = paused.findIndex((e) => e.type === "goal_paused");
    expect(callAt).toBeGreaterThanOrEqual(0);
    expect(resultAt).toBeGreaterThan(callAt);
    expect(pauseAt).toBeGreaterThan(resultAt);
    const wire = projectContext(paused);
    const assistantAt = wire.findIndex((m) => m.tool_calls?.some((call) => call.id === "drift-call"));
    expect(assistantAt).toBeGreaterThanOrEqual(0);
    expect(wire[assistantAt + 1]).toMatchObject({ role: "tool", tool_call_id: "drift-call" });
    expect(wire.findIndex((m) => String(m.content).includes("goal_paused"))).toBeGreaterThan(assistantAt + 1);

    expect((await handleGoalSet({ sessionId: "s-long", resume: true })).ok).toBe(true);
    await script(TEXT_ONLY);
    const second = await handleAgentRun(
      { message: "已确认，继续", mode: "auto", sessionId: "s-long" },
      { workspace, sessionId: "s-long", logPath, unattended: false },
    );
    expect(second.ok, JSON.stringify(second)).toBe(true);
    const resumed = await events();
    expect(resumed.some((e) => e.type === "assistant_message" && e.content === "这一轮结束了。")).toBe(true);
    expect(resumed.filter((e) => e.type === "goal_paused")).toHaveLength(1);
    expect(resumed.filter((e) => e.type === "goal_resumed")).toHaveLength(1);
  });

  it("同一漂移脚本在无人值守路径落终态停止，不落暂停", async () => {
    await demoSettings("settings-unattended.json");
    logPath = pathOf(sessions, "s-long");
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await driftScript();
    expect((await handleGoalSet({ sessionId: "s-long", objective: "修现有失败测试", maxTurns: 8 })).ok).toBe(true);
    const result = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-long" },
      { workspace, sessionId: "s-long", logPath, unattended: true },
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const evts = await events();
    const stops = evts.filter((e) => e.type === "goal_stopped");
    expect(stops).toHaveLength(1);
    expect(stops[0]?.type === "goal_stopped" && stops[0].reason)
      .toBe("目标漂移：C:goal-replacement「其实我们要的是」⇒ 已停止，不再自动续跑；请确认是否调整目标");
    expect(evts.filter((e) => e.type === "goal_paused")).toHaveLength(0);
    expect(evts.some((e) => e.type === "tool_result" && e.callId === "drift-call" && e.blockedBy === "goal-drift")).toBe(true);
    expect(projectGoal(evts)?.stopped)
      .toBe("目标漂移：C:goal-replacement「其实我们要的是」⇒ 已停止，不再自动续跑；请确认是否调整目标");
  });

  it("guard 前人工换设目标：旧 run 不得暂停新目标窗口", async () => {
    await demoSettings("settings-goal-race-before-guard.json");
    logPath = pathOf(sessions, "s-long");
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await writeFile(join(workspace, "probe.txt"), "ok", "utf8");
    await driftScript();
    expect((await handleGoalSet({ sessionId: "s-long", objective: "旧目标", maxTurns: 2 })).ok).toBe(true);
    let replacement: ReturnType<typeof handleGoalSet> | undefined;
    const result = await handleAgentRun(
      { message: "开始", mode: "full-access", sessionId: "s-long" },
      {
        workspace,
        sessionId: "s-long",
        logPath,
        onAppend(event) {
          if (event.type === "tool_call" && event.id === "drift-call") {
            replacement = handleGoalSet({ sessionId: "s-long", sessionsRoot: sessions, objective: "替代目标", maxTurns: 2 });
          }
        },
      },
    );
    expect(replacement).toBeDefined();
    await expect(replacement).resolves.toMatchObject({ ok: true });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const evts = await events();
    expect(evts.filter((e) => e.type === "goal_set").map((e) => e.type === "goal_set" && e.objective)).toEqual(["旧目标", "替代目标"]);
    expect(evts.find((e) => e.type === "tool_result" && e.callId === "drift-call"), JSON.stringify(evts))
      .toMatchObject({ ok: true });
    expect(evts.filter((e) => e.type === "goal_paused")).toHaveLength(0);
    expect(projectGoal(evts)?.spec.objective).toBe("替代目标");
  });

  it("guard 与 commit 之间人工换设目标：旧漂移不得提交也不得在续跑判据暂停新窗口", async () => {
    await demoSettings("settings-goal-race-before-commit.json");
    logPath = pathOf(sessions, "s-long");
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await driftScript();
    expect((await handleGoalSet({ sessionId: "s-long", objective: "旧目标", maxTurns: 2 })).ok).toBe(true);
    let replacement: ReturnType<typeof handleGoalSet> | undefined;
    const result = await handleAgentRun(
      { message: "开始", mode: "full-access", sessionId: "s-long" },
      {
        workspace,
        sessionId: "s-long",
        logPath,
        onAppend(event) {
          if (event.type === "tool_result" && event.callId === "drift-call" && event.blockedBy === "goal-drift") {
            replacement = handleGoalSet({ sessionId: "s-long", sessionsRoot: sessions, objective: "替代目标", maxTurns: 2 });
          }
        },
      },
    );
    expect(replacement).toBeDefined();
    await expect(replacement).resolves.toMatchObject({ ok: true });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const evts = await events();
    expect(evts.filter((e) => e.type === "goal_set").map((e) => e.type === "goal_set" && e.objective)).toEqual(["旧目标", "替代目标"]);
    expect(evts.find((e) => e.type === "tool_result" && e.callId === "drift-call"), JSON.stringify(evts))
      .toMatchObject({ ok: false, blockedBy: "goal-drift" });
    expect(evts.filter((e) => e.type === "goal_paused")).toHaveLength(0);
    expect(projectGoal(evts)?.spec.objective).toBe("替代目标");
  });

  it("run 中途换设目标：旧漂移不污染新窗口，换设后的写盘触发下一轮自动续跑", async () => {
    await demoSettings("settings-goal-replacement-continues.json");
    logPath = pathOf(sessions, "s-long");
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await script([
      JSON.stringify({ type: "assistant_message", content: DRIFT_TEXT }),
      JSON.stringify({ type: "tool_call", id: "replacement-read", name: "read_file", args: { path: "probe.txt" } }),
      JSON.stringify({ type: "tool_call", id: "replacement-write", name: "write_file", args: { path: "written.txt", content: "ok" } }),
      JSON.stringify({ type: "assistant_message", content: "换设后的写盘已完成。" }),
    ].join("\n") + "\n");
    await writeFile(join(workspace, "probe.txt"), "ok", "utf8");
    expect((await handleGoalSet({ sessionId: "s-long", objective: "旧目标", maxTurns: 2 })).ok).toBe(true);
    let replacement: ReturnType<typeof handleGoalSet> | undefined;
    const result = await handleAgentRun(
      { message: "开始", mode: "full-access", sessionId: "s-long" },
      {
        workspace,
        sessionId: "s-long",
        logPath,
        onAppend(event) {
          if (event.type === "tool_call" && event.id === "replacement-read") {
            replacement = handleGoalSet({ sessionId: "s-long", sessionsRoot: sessions, objective: "替代目标", maxTurns: 2 });
          }
          if (event.type === "user_message" && event.origin?.kind === "goal") {
            writeFileSync(scriptPath, TEXT_ONLY, "utf8");
          }
        },
      },
    );
    expect(replacement).toBeDefined();
    await expect(replacement).resolves.toMatchObject({ ok: true });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const evts = await events();
    expect(evts.find((e) => e.type === "tool_result" && e.callId === "replacement-write"), JSON.stringify(evts))
      .toMatchObject({ ok: true });
    const goalTurns = evts.filter((e) => e.type === "user_message" && e.origin?.kind === "goal");
    expect(goalTurns).toHaveLength(1);
    expect(goalTurns[0]?.type === "user_message" && goalTurns[0].content).toContain("替代目标");
    expect(evts.some((e) => e.type === "assistant_message" && e.content === "这一轮结束了。")).toBe(true);
    expect(evts.filter((e) => e.type === "goal_paused")).toHaveLength(0);
    const stop = evts.find((e) => e.type === "goal_stopped");
    expect(stop?.type === "goal_stopped" && /^轮次上限 \d+ 已用尽而目标未达成/u.test(stop.reason)).toBe(true);
  });

  it("自动续跑提醒不授权漂移：第一轮写盘，第二轮漂移工具不得执行", async () => {
    await demoSettings("settings-auto-drift.json");
    logPath = pathOf(sessions, "s-long");
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await script([
      JSON.stringify({ type: "tool_call", id: "first-write", name: "write_file", args: { path: "written.txt", content: "ok" } }),
      JSON.stringify({ type: "assistant_message", content: "第一轮已写盘，先收束。" }),
    ].join("\n") + "\n");
    expect((await handleGoalSet({ sessionId: "s-long", objective: "修现有失败测试", maxTurns: 5 })).ok).toBe(true);
    const result = await handleAgentRun(
      { message: "开始", mode: "full-access", sessionId: "s-long" },
      {
        workspace,
        sessionId: "s-long",
        logPath,
        onAppend(event) {
          if (event.type === "user_message" && event.origin?.kind === "goal") {
            writeFileSync(scriptPath, [
              JSON.stringify({ type: "assistant_message", content: DRIFT_TEXT }),
              JSON.stringify({ type: "tool_call", id: "auto-drift-read", name: "read_file", args: { path: "written.txt" } }),
            ].join("\n") + "\n", "utf8");
          }
        },
      },
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const evts = await events();
    expect(evts.find((e) => e.type === "tool_result" && e.callId === "first-write"), JSON.stringify(evts)).toMatchObject({ ok: true });
    expect(evts.some((e) => e.type === "user_message" && e.origin?.kind === "goal")).toBe(true);
    expect(evts.some((e) => e.type === "tool_result" && e.callId === "auto-drift-read" && e.blockedBy === "goal-drift")).toBe(true);
    expect(evts.some((e) => e.type === "tool_result" && e.callId === "auto-drift-read" && e.ok)).toBe(false);
    expect(evts.filter((e) => e.type === "goal_paused")).toHaveLength(1);
  });

  it("跨 run 用户授权仍抑制同范围漂移，自动续跑不误暂停", async () => {
    await demoSettings("settings-cross-run-auth.json");
    logPath = pathOf(sessions, "s-long");
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await script([
      JSON.stringify({ type: "tool_call", id: "auth-first-write", name: "write_file", args: { path: "written.txt", content: "ok" } }),
      JSON.stringify({ type: "assistant_message", content: "第一轮已写盘。" }),
    ].join("\n") + "\n");
    expect((await handleGoalSet({ sessionId: "s-long", objective: "修现有失败测试", maxTurns: 2 })).ok).toBe(true);
    const result = await handleAgentRun(
      { message: "把目标改成只做导出，继续吧", mode: "full-access", sessionId: "s-long" },
      {
        workspace,
        sessionId: "s-long",
        logPath,
        onAppend(event) {
          if (event.type === "user_message" && event.origin?.kind === "goal") {
            writeFileSync(scriptPath, [
              JSON.stringify({ type: "assistant_message", content: "目标要改成只做导出。" }),
              JSON.stringify({ type: "tool_call", id: "auth-second-read", name: "read_file", args: { path: "written.txt" } }),
            ].join("\n") + "\n", "utf8");
          }
        },
      },
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const evts = await events();
    expect(evts.some((e) => e.type === "user_message" && e.origin?.kind === "goal")).toBe(true);
    expect(evts.find((e) => e.type === "tool_result" && e.callId === "auth-second-read"), JSON.stringify(evts))
      .toMatchObject({ ok: true });
    expect(evts.filter((e) => e.type === "goal_paused")).toHaveLength(0);
  });

  it("跨 run 已批准计划仍排除原文复述，自然结束不误暂停", async () => {
    await demoSettings("settings-cross-run-plan.json");
    logPath = pathOf(sessions, "s-long");
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await script([
      JSON.stringify({ type: "tool_call", id: "plan-cross-run", name: "propose_plan", args: {
        goal: DRIFT_TEXT,
        files: [{ path: "written.txt", action: "create", summary: "写一个文件" }],
      } }),
      JSON.stringify({ type: "tool_call", id: "plan-first-write", name: "write_file", args: { path: "written.txt", content: "ok" } }),
      JSON.stringify({ type: "assistant_message", content: "方案已批准并写盘。" }),
    ].join("\n") + "\n");
    expect((await handleGoalSet({ sessionId: "s-long", objective: "修现有失败测试", maxTurns: 2 })).ok).toBe(true);
    const result = await handleAgentRun(
      { message: "先提方案再执行", mode: "full-access", sessionId: "s-long" },
      {
        workspace,
        sessionId: "s-long",
        logPath,
        planRequired: false,
        onAppend(event) {
          if (event.type === "user_message" && event.origin?.kind === "goal") {
            writeFileSync(scriptPath, JSON.stringify({
              type: "assistant_message",
              content: "按已批准计划：其实我们要的是另一个目标，我继续执行。",
            }) + "\n", "utf8");
          }
        },
        onEvent(event) {
          if (event.type === "plan_proposed") void handlePlanDecide(true, event.callId);
        },
      },
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const evts = await events();
    expect(evts.some((e) => e.type === "plan_approved" && e.approved)).toBe(true);
    expect(evts.some((e) => e.type === "assistant_message" && e.content.includes("按已批准计划"))).toBe(true);
    expect(evts.filter((e) => e.type === "goal_paused")).toHaveLength(0);
  });

  it("漂移暂停后 handleAgentRun 全部 provider 流只剩主请求，本地进化证据仍保留", async () => {
    await demoSettings("settings-no-reflect-after-pause.json");
    await setSettings({ autoMemory: true });
    logPath = pathOf(sessions, "s-long");
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await driftScript();
    expect((await handleGoalSet({ sessionId: "s-long", objective: "修现有失败测试", maxTurns: 8 })).ok).toBe(true);
    const result = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-long" },
      { workspace, sessionId: "s-long", logPath, unattended: false },
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(providerStreams.calls, "主请求 +  awaited 收尾反思/尾工的总 provider 流调用数").toBe(1);
    const evolution = await loadEvolution(workspace);
    expect(evolution?.patches).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "goal-reconfirm", driftCount: 1 }),
    ]));
  });

  it("无目标自然结束：漂移预检在 replay 前短路，只保留收束本身需要的四次读盘", async () => {
    await demoSettings("settings-no-goal-preflight.json");
    logPath = pathOf(sessions, "s-plain");
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    const evts = await runAgent({
      workspace,
      sessionId: "s-plain",
      logPath,
      message: "做点事",
      mode: "auto",
      goalWindowAt: null,
      goalSessionEvents: [],
      onAppend(event) {
        if (event.type === "assistant_message" && event.content === "这一轮结束了。") replayProbe.armed = true;
      },
    });
    expect(evts.some((e) => e.type === "assistant_message" && e.content === "这一轮结束了。")).toBe(true);
    // 主 loop 后的合法读盘：delivery guard、solpi finish、post-run readings、最终返回 replay。
    // 自然结束漂移预检若先 replay 再发现无目标，这里会多出第五次。
    expect(replayProbe.calls).toBe(4);
  });

  it("自然结束漂移在续跑判据前关闭模型尾工，本地进化证据仍保留", async () => {
    await demoSettings("settings-no-reflect-after-natural-drift.json");
    await setSettings({ autoMemory: true });
    logPath = pathOf(sessions, "s-long");
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await script(JSON.stringify({ type: "assistant_message", content: DRIFT_TEXT }) + "\n");
    expect((await handleGoalSet({ sessionId: "s-long", objective: "修现有失败测试", maxTurns: 8 })).ok).toBe(true);
    const result = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-long" },
      { workspace, sessionId: "s-long", logPath, unattended: false },
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(providerStreams.calls, "自然结束漂移也不得发起 distill/reflection provider 流").toBe(1);
    const evts = await events();
    expect(evts.filter((e) => e.type === "goal_paused")).toHaveLength(1);
    const evolution = await loadEvolution(workspace);
    expect(evolution?.patches).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "goal-reconfirm", driftCount: 1 }),
    ]));
  });

  it("513+ 事件压缩后，search_history 仍从完整来源视图命中首条旧事实", async () => {
    await demoSettings("settings-history.json");
    logPath = pathOf(sessions, "s-history");
    const log = createEventLog(logPath);
    await log.append({ type: "user_message", content: "找回旧事实" });
    await log.append({ type: "tool_call", id: "archived-call", name: "read_file", args: { path: "old.txt" } });
    await log.append({ type: "tool_result", callId: "archived-call", ok: true, output: ARCHIVED_FACT });
    for (let i = 0; i < 512; i++) {
      await log.append({ type: "assistant_message", content: "填充回复 " + String(i) });
    }
    await log.close?.();
    expect((await events()).length).toBeGreaterThanOrEqual(513);

    const previousDemo = process.env.M1D_COMPACTION_DEMO;
    const previousKey = process.env.CAIRN_API_KEY;
    process.env.M1D_COMPACTION_DEMO = "1";
    delete process.env.CAIRN_API_KEY;
    try {
      const compacted = await handleCompact({ sessionId: "s-history", sessionsRoot: sessions });
      expect(compacted.ok, compacted.error).toBe(true);
      const afterCompaction = await events();
      const compaction = afterCompaction.find((e) => e.type === "compaction");
      expect(compaction).toBeDefined();
      expect(numericCompactionIds(compaction!)).toContain(3);
      const contextText = projectSessionContext(afterCompaction).map((m) => String(m.content ?? "")).join("\n");
      expect(contextText).not.toContain(ARCHIVED_FACT);
    } finally {
      if (previousDemo === undefined) delete process.env.M1D_COMPACTION_DEMO;
      else process.env.M1D_COMPACTION_DEMO = previousDemo;
      if (previousKey === undefined) delete process.env.CAIRN_API_KEY;
      else process.env.CAIRN_API_KEY = previousKey;
    }

    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await script([
      JSON.stringify({ type: "tool_call", id: "history-search", name: "search_history", args: { query: ARCHIVED_FACT } }),
      JSON.stringify({ type: "assistant_message", content: "找到了旧事实。" }),
    ].join("\n") + "\n");
    const run = await handleAgentRun(
      { message: "ARCHIVED_FACT_513 是什么？", mode: "read-only", sessionId: "s-history" },
      { workspace, sessionId: "s-history", logPath },
    );
    expect(run.ok, JSON.stringify(run)).toBe(true);
    const afterSearch = await events();
    const hit = afterSearch.find((e) => e.type === "tool_result" && e.callId === "history-search");
    expect(hit?.type === "tool_result" && hit.ok).toBe(true);
    const payload = JSON.parse(hit?.type === "tool_result" ? hit.output : "{}") as {
      kind?: string;
      scannedEvents?: number;
      hits?: Array<{ ref?: { sessionId?: string; eventId?: number }; excerpt?: string }>;
    };
    expect(payload.kind).toBe("ok");
    expect(payload.scannedEvents).toBeGreaterThanOrEqual(513);
    expect(payload.hits?.[0]?.ref).toEqual(expect.objectContaining({ sessionId: "s-history", eventId: 3 }));
    expect(payload.hits).toEqual(expect.arrayContaining([
      expect.objectContaining({
        ref: expect.objectContaining({ sessionId: "s-history", eventId: 3 }),
        excerpt: expect.stringContaining(ARCHIVED_FACT),
      }),
    ]));
  });

  it("goal_paused / goal_resumed 在 projectSessionContext 返回的消息中可见", async () => {
    await demoSettings("settings-control-context.json");
    logPath = pathOf(sessions, "s-long");
    expect((await handleGoalSet({ sessionId: "s-long", objective: "修绿", maxTurns: 8 })).ok).toBe(true);
    expect((await handleGoalSet({ sessionId: "s-long", pause: true })).ok).toBe(true);
    expect((await handleGoalSet({ sessionId: "s-long", resume: true })).ok).toBe(true);
    const evts = await events();
    expect(evts.filter((e) => e.type === "goal_paused")).toHaveLength(1);
    expect(evts.filter((e) => e.type === "goal_resumed")).toHaveLength(1);
    const contextText = projectSessionContext(evts).map((m) => String(m.content ?? "")).join("\n");
    expect(contextText).toContain("goal_paused");
    expect(contextText).toContain("用户暂停目标");
    expect(contextText).toContain("goal_resumed");
  });
});
