// 长任务控制面的真实入口回归（spec §7 / §8.2）。控制事件只由 handleGoalSet / handleAgentRun
// 的生产判据写出；这里不手工伪造 goal_paused / goal_stopped，也不绕过 JSONL → replay。
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEventLog, numericCompactionIds, replay, type AgentEvent } from "../src/events";
import {
  handleAgentRun,
  handleCompact,
  handleGoalSet,
  initSessionsDir,
  initSettingsStore,
  setAppHooks,
  setSettings,
} from "../src/main/agent-runner";
import { pathOf } from "../src/main/sessions";
import { projectGoal } from "../src/agent/goal";
import { projectSessionContext } from "../src/agent/session-view-context";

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
  await setSettings({ provider: "demo", model: "" });
}

beforeEach(async () => {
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
      .toBe("目标漂移：C:goal-replacement「其实我们要的是」⇒ 已暂停，请确认是否调整目标");
    expect(evts.filter((e) => e.type === "goal_paused")).toHaveLength(0);
    expect(evts.some((e) => e.type === "tool_result" && e.callId === "drift-call" && e.blockedBy === "goal-drift")).toBe(true);
    expect(projectGoal(evts)?.stopped)
      .toBe("目标漂移：C:goal-replacement「其实我们要的是」⇒ 已暂停，请确认是否调整目标");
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
