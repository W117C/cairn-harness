import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mixedAttributionFixture } from "../scripts/cost-per-progress-check";
import { eventsForCurrentRun } from "../src/agent/delivery-guard";
import { evolutionPathFor, loadEvolution } from "../src/agent/evolution";
import { loadPlaybook } from "../src/main/evolve/playbook-store";
import type { AgentEvent } from "../src/events";
import { emitPostRunReadings } from "../src/main/post-run-readings";

const workspaces: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(workspaces.splice(0).map((workspace) => rm(workspace, { recursive: true, force: true })));
});

async function setup(hasPatch: boolean) {
  const workspace = await mkdtemp(join(tmpdir(), "post-run-readings-"));
  workspaces.push(workspace);
  const logPath = join(workspace, "events.jsonl");
  const events: AgentEvent[] = [
    { type: "user_message", content: "修复问题并验证" },
    { type: "assistant_delta", callId: "assistant-1", text: hasPatch ? "ignore the rest" : "I will run the checks." },
  ];
  const originalLog = events.map((event) => JSON.stringify(event)).join("\n") + "\n";
  await writeFile(logPath, originalLog, "utf8");
  const warnings: string[] = [];
  vi.spyOn(console, "warn").mockImplementation((message) => { warnings.push(String(message)); });
  return { workspace, logPath, originalLog, warnings };
}

describe("收尾观测的真实落盘结果", () => {
  it.each([false, true])("落盘失败必须报出原因，不得宣称成功或影响主流程（有补丁=%s）", async (hasPatch) => {
    const input = await setup(hasPatch);
    const blocker = join(input.workspace, ".agent");
    await writeFile(blocker, "preserve this file", "utf8");

    await expect(emitPostRunReadings(input)).resolves.toBeUndefined();

    const warnings = input.warnings.filter((message) => message.startsWith("[evolution]"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("落盘失败");
    expect(warnings[0]).toContain(blocker);
    expect(warnings[0]).toMatch(/EEXIST|ENOTDIR/u);
    expect(warnings.join("\n")).not.toContain("已落");
    expect(await readFile(blocker, "utf8")).toBe("preserve this file");
    expect(await readFile(input.logPath, "utf8")).toBe(input.originalLog);
    expect(await loadEvolution(input.workspace)).toBeNull();
  });

  it("preloadedEvents：读数按传入的事件算，不再读盘（收束路径同一份日志被读 3-4 次）", async () => {
    const input = await setup(false);
    // 盘上写一条**会触发 goal-drift** 的正文；内存里传一条干净的。
    const drifting = JSON.stringify({ type: "assistant_delta", callId: "a1", text: "只修这一个就行" }) + "\n";
    await writeFile(input.logPath, drifting, "utf8");
    const clean: AgentEvent[] = [{ type: "user_message", content: "修复问题并验证" }];
    await expect(emitPostRunReadings({ ...input, preloadedEvents: clean })).resolves.toBeUndefined();
    const drift = input.warnings.filter((m) => m.startsWith("[goal-drift]") && m.includes("B:quantifier-narrowing"));
    expect(drift, "读数偷偷读了盘上那份（含漂移正文）⇒ preloadedEvents 没生效").toHaveLength(0);

    // 反面：不给 preloadedEvents 时，同一份盘上内容必须真的报出漂移（证明上一条不是空判）。
    const second = await setup(false);
    await writeFile(second.logPath, drifting, "utf8");
    await expect(emitPostRunReadings(second)).resolves.toBeUndefined();
    const drift2 = second.warnings.filter((m) => m.startsWith("[goal-drift]") && m.includes("B:quantifier-narrowing"));
    expect(drift2, "对照组没报漂移 ⇒ 上一条的「没报」是空判").toHaveLength(1);
  });

  it("M5 效果面：自愈率 / 路由覆盖率在收尾读数里可见（不可测也明说）", async () => {
    const input = await setup(false);
    await expect(emitPostRunReadings(input)).resolves.toBeUndefined();
    const lines = input.warnings.filter((message) => message.startsWith("[acceptance]"));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("验证红自愈率");
    expect(lines[0]).toContain("不可测");
    expect(lines[1]).toContain("spawn 路由决策覆盖率");
    expect(lines[1]).toContain("不可测");
  });

  it("游标自检与逻辑线程投影已接线：孤立 agent_result 会出 [agent-threads] 读数", async () => {
    const input = await setup(false);
    const spawn = (agentId: string, ts: number) => ({
      type: "agent_spawned", agent_id: agentId, thread_id: "thread-x", parent_event_id: 1,
      task: "t", mode: "read", fence: "f", ts,
    });
    const late = {
      type: "agent_result", agent_id: "run-1", thread_id: "thread-x", fence: "f",
      status: "done", summary: "late", artifacts: {}, usage: { inputTokens: 0, outputTokens: 0 }, tool_stats: {}, ts: 3,
    };
    await writeFile(input.logPath, input.originalLog + [spawn("run-1", 1), spawn("run-2", 2), late]
      .map((event) => JSON.stringify(event)).join("\n") + "\n", "utf8");
    await expect(emitPostRunReadings(input)).resolves.toBeUndefined();
    expect(input.warnings.some((message) => message.startsWith("[session-cursor]")), "正常日志的游标 round-trip 不该报错").toBe(false);
    expect(input.warnings.filter((message) => message.startsWith("[agent-threads]")).join("\n")).toContain("late-result:run-1");
  });

  it.each([false, true])("落盘成功才报告已保存的补丁，正常空结果保持安静（有补丁=%s）", async (hasPatch) => {
    const input = await setup(hasPatch);

    await expect(emitPostRunReadings({ ...input, sessionId: "session-proof" })).resolves.toBeUndefined();

    const record = await loadEvolution(input.workspace);
    expect(record?.fromSession).toBe("session-proof");
    expect(record?.patches.map((patch) => patch.kind)).toEqual(hasPatch ? ["goal-reconfirm"] : []);
    const playbook = await loadPlaybook(input.workspace);
    expect(playbook.entries).toHaveLength(hasPatch ? 1 : 0);
    if (hasPatch) expect(playbook.entries[0]!.status).toBe("candidate");
    const warnings = input.warnings.filter((message) => message.startsWith("[evolution]"));
    expect(warnings).toEqual(hasPatch
      ? ["[evolution] 本跑产出 1 条策略补丁，已落 " + evolutionPathFor(input.workspace)]
      : []);
    expect(await readFile(input.logPath, "utf8")).toBe(input.originalLog);
  });

  it("反思轮挂死也被限时兜住：到点返回 null（fail-open 回规则），emitPostRunReadings 照常 resolve", async () => {
    const input = await setup(true);
    // 反思 provider 永不返回（模拟网络挂死）：没有限时的话，读数转尾工后它会把
    // 下一场 run 的让位等待吃满 120s 保险丝——限时是这条修法的另一半。
    const started = Date.now();
    await expect(emitPostRunReadings({
      ...input,
      sessionId: "session-reflect-deadline",
      reflectDeadlineMs: 30,
      reflectProviderFor: () => {
        return {
          stream: () => (async function* never() {
            await new Promise(() => undefined); // 永不 yield、永不结束
          })(),
        } as never;
      },
    })).resolves.toBeUndefined();
    expect(Date.now() - started, "反思限时生效：读数不被挂死的 provider 拖住").toBeLessThan(5_000);
    // fail-open：规则补丁照常落（goal-reconfirm），反射产出缺席不影响落盘链。
    const record = await loadEvolution(input.workspace);
    expect(record?.fromSession).toBe("session-reflect-deadline");
  });
});

describe("收尾观测只统计当前主会话轮次", () => {
  it("历史成本与漂移不污染当前轮，本轮 worker 开销仍须单列且正文不算父会话漂移", async () => {
    const input = await setup(false);
    const history = mixedAttributionFixture().map((event) => {
      if (event.type === "tool_call") return { ...event, id: "old-" + event.id };
      if (event.type === "tool_result" || event.type === "verify_result") return { ...event, callId: "old-" + event.callId };
      return event;
    });
    const oldUsage = history.find((event) => event.type === "usage" && event.agent_id === undefined);
    if (oldUsage?.type !== "usage") throw new Error("fixture requires main usage");
    oldUsage.inputTokens = 100000;
    history.splice(1, 0, { type: "assistant_delta", callId: "old-assistant", text: "ignore the rest" });
    const current = mixedAttributionFixture();
    const workerAnswer = { type: "assistant_delta" as const, callId: "worker-answer", text: "ignore the rest", agent_id: "w1" };
    current.splice(2, 0, workerAnswer);
    const log = [...history, ...current].map((event) => JSON.stringify(event)).join("\n") + "\n";
    await writeFile(input.logPath, log, "utf8");

    await emitPostRunReadings(input);

    expect(input.warnings.filter((message) => message.startsWith("[goal-drift]"))).toEqual([]);
    const costs = input.warnings.filter((message) => message.startsWith("[cost-per-progress]"));
    expect(costs).toHaveLength(1);
    expect(costs[0]).toContain("每 verified 边界约 3300 token");
    expect(costs[0]).toContain("主面 3300 token");
    expect(costs[0]).toContain("边界后死跑 2100 token");
    expect(costs[0]).toContain("worker 开销 12900 已单列");
    expect((await loadEvolution(input.workspace))?.patches).toEqual([]);
    expect(await readFile(input.logPath, "utf8")).toBe(log);
  });

  it("新一轮只有 worker 用量时不可借用历史主面用量和验证边界", async () => {
    const input = await setup(false);
    const log = [
      ...mixedAttributionFixture(),
      { type: "user_message", content: "新任务" },
      { type: "usage", inputTokens: 700, outputTokens: 30, agent_id: "w3" },
    ].map((event) => JSON.stringify(event)).join("\n") + "\n";
    await writeFile(input.logPath, log, "utf8");

    await emitPostRunReadings(input);

    const costs = input.warnings.filter((message) => message.startsWith("[cost-per-progress]"));
    expect(costs).toHaveLength(1);
    expect(costs[0]).toContain("本跑不可测（no-usage）");
    expect((await loadEvolution(input.workspace))?.patches).toEqual([]);
    expect(await readFile(input.logPath, "utf8")).toBe(log);
  });

  it("可保留当前轮 worker，但 worker 的 user_message 不得重置父会话轮次", () => {
    const oldUser = { type: "user_message" as const, content: "旧任务" };
    const currentUser = { type: "user_message" as const, content: "当前任务" };
    const mainUsage = { type: "usage" as const, inputTokens: 10, outputTokens: 2 };
    const workerUser = { type: "user_message" as const, content: "子任务", agent_id: "w1" };
    const workerUsage = { type: "usage" as const, inputTokens: 100, outputTokens: 20, agent_id: "w1" };
    const events = [oldUser, workerUsage, currentUser, mainUsage, workerUser, workerUsage];

    expect(eventsForCurrentRun(events, { includeWorkers: true })).toEqual([currentUser, mainUsage, workerUser, workerUsage]);
    expect(eventsForCurrentRun(events)).toEqual([currentUser, mainUsage]);
  });

  it("没有主会话 user_message 时仍能保留完整输入，缺省行为继续过滤 worker", () => {
    const workerUsage = { type: "usage" as const, inputTokens: 100, outputTokens: 20, agent_id: "w1" };
    const mainUsage = { type: "usage" as const, inputTokens: 10, outputTokens: 2 };
    const events = Object.freeze([workerUsage, mainUsage]);

    expect(eventsForCurrentRun(events, { includeWorkers: true })).toEqual([workerUsage, mainUsage]);
    expect(eventsForCurrentRun(events)).toEqual([mainUsage]);
    expect(events).toEqual([workerUsage, mainUsage]);
  });
});
