// 收队等待的编排器面：真 Orchestrator + 脚本化 worker 模型（零网络，临时目录）。
// 形状照 tests/agents.test.ts 的 makeOrch/hangModel 先例，不复用其夹具以免跨文件耦合。
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEventLog, type AgentEvent } from "../src/events";
import { Orchestrator, scriptedWorkerModel, type SpawnArgs } from "../src/agent/orchestrator";
import type { ApprovalsChainsSupervise } from "../src/agent/orchestrator-approvals";

let work: string;
let logPath: string;
beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "join-wait-"));
  logPath = join(work, "events.jsonl");
  await writeFile(logPath, "", "utf8");
});
afterEach(async () => { await rm(work, { recursive: true, force: true }).catch(() => {}); });

const REPORT = "## 结论\n- 查完了。\n\n## 证据路径\n- src/a.ts:1\n\n## 风险\n- 无。\n\n## 未决问题\n- 无。";
// 剧本必须自带 usage 事件：w.usage 只由子流的 usage 累加（orchestrator 的 workerPipeline），
// 不给 ⇒ 断言用量就成了「测了个 0」。
const doneModel = (): ReturnType<typeof scriptedWorkerModel> =>
  scriptedWorkerModel([
    { type: "assistant_message", content: REPORT },
    { type: "usage", inputTokens: 5, outputTokens: 7 },
  ]);

function makeOrch(
  model: (a: SpawnArgs) => ReturnType<typeof scriptedWorkerModel>,
  over?: { ringTimeoutMs?: number; approvalTimeoutMs?: number },
) {
  const events: AgentEvent[] = [];
  const orch = new Orchestrator({
    logPath, workspace: work, parentMode: "auto",
    ...(over?.ringTimeoutMs !== undefined ? { ringTimeoutMs: over.ringTimeoutMs } : {}),
    ...(over?.approvalTimeoutMs !== undefined ? { approvalTimeoutMs: over.approvalTimeoutMs } : {}),
    emit: async (e) => { events.push(e); await createEventLog(logPath).append(e); },
    modelFor: model,
  });
  return { orch, events };
}

/** 挂起模型：吐完交付文本后停在 promise 上（worker 保持未终态，供超时/取消判定）。 */
function hangUntilRelease(release: Map<string, () => void>) {
  return (args: SpawnArgs): ReturnType<typeof scriptedWorkerModel> =>
    (async function* () {
      yield { type: "assistant_message", content: REPORT } as unknown as AgentEvent;
      yield { type: "usage", inputTokens: 1, outputTokens: 1 } as unknown as AgentEvent;
      await new Promise<void>((res) => release.set(String(args.task), res));
    }) as unknown as ReturnType<typeof scriptedWorkerModel>;
}

describe("waitForAgents", () => {
  it("无 worker ⇒ 立即返回空批（零行为：不占轮、不建等待项）", async () => {
    const { orch } = makeOrch(doneModel);
    const out = await orch.waitForAgents([], 5_000);
    expect(out.rows).toEqual([]);
    expect(out.timedOut).toEqual([]);
  });

  it("read worker 收敛后：默认等全部 ⇒ 拿到 done 行 + summary + usage", async () => {
    const { orch } = makeOrch(doneModel);
    const r = await orch.spawn({ mode: "read", task: "调研 a" }, { callId: "s1" });
    expect(r.ok).toBe(true);
    const id = (JSON.parse(r.output) as { agent_id: string }).agent_id;
    const out = await orch.waitForAgents([], 10_000);
    const row = out.rows.find((x) => x.agent_id === id);
    expect(row?.status).toBe("done");
    expect(row?.summary).toContain(REPORT.split("\n")[1]!.slice(2)); // 「查完了。」
    expect(row?.usage).toEqual({ inputTokens: 5, outputTokens: 7 });   // 剧本给多少就是多少
  });

  it("未知 id fail-visible 摘出（喂进 waitForAgentTerminal 会永挂 + 泄漏等待项）", async () => {
    const { orch } = makeOrch(doneModel);
    const p = orch.waitForAgents(["nope-9"], 2_000);
    const out = await Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), 4_000))]);
    expect(out).not.toBeNull();                       // 没挂死
    expect(out!.rows[0]?.status).toBe("unknown");
    expect(out!.timedOut).toEqual([]);                // unknown ≠ 超时：它是问错了
  });

  it("超时：未收敛的 id 进 timedOut，已收敛的照常带 summary（超时不算失败）", async () => {
    const release = new Map<string, () => void>();
    const mixed = (args: SpawnArgs): ReturnType<typeof scriptedWorkerModel> =>
      String(args.task) === "先收" ? doneModel() : hangUntilRelease(release)(args);
    const { orch, events } = makeOrch(mixed);
    await orch.spawn({ mode: "read", task: "先收" }, { callId: "s1" });
    await orch.spawn({ mode: "read", task: "吊着" }, { callId: "s2" });
    // 等到「一个已终态、另一个确实挂在半路」这个前提成立再测——否则断言测的是时序不是行为。
    const hasDone = (): boolean =>
      events.some((e) => e.type === "agent_result" && (e as { status?: string }).status === "done");
    for (let i = 0; i < 80 && !(release.has("吊着") && hasDone()); i++) await new Promise((r) => setTimeout(r, 25));
    expect(release.has("吊着")).toBe(true);
    expect(hasDone()).toBe(true);
    const out = await orch.waitForAgents([], 300);
    expect(out.timedOut).toHaveLength(1);
    const doneRows = out.rows.filter((r) => r.status === "done");
    expect(doneRows).toHaveLength(1);
    expect(doneRows[0]!.summary).toContain("查完了。");
    expect(out.rows.find((r) => r.status === "running")?.summary).toBe("");
    for (const f of release.values()) f();
  });

  it("取消信号 ⇒ 立即收束并标 cancelled（不等满 timeout，也不动 worker）", async () => {
    const release = new Map<string, () => void>();
    const { orch } = makeOrch(hangUntilRelease(release));
    const r = await orch.spawn({ mode: "read", task: "吊着" }, { callId: "s1" });
    const id = (JSON.parse(r.output) as { agent_id: string }).agent_id;
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 50);
    const started = Date.now();
    const out = await orch.waitForAgents([], 60_000, ctrl.signal);
    expect(out.cancelled).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);   // 60s 内回来即证 abort 生效
    // 取消只结束这次等待：未收敛者由行状态呈现（timedOut 是「超时」专用面，不搭车）
    expect(out.timedOut).toEqual([]);
    expect(out.rows.find((x) => x.agent_id === id)?.status).toBe("running");
    for (const f of release.values()) f();
  });

/** 直接拿 ACS 的公开等待面（Orchestrator 没有薄委托——判卷面直接钉接线根）。 */
const acsOf = (orch: Orchestrator): ApprovalsChainsSupervise =>
  (orch as unknown as { acs: ApprovalsChainsSupervise }).acs;

async function waitFor(pred: () => boolean, ms = 4_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return pred();
}

function approvalsOf(events: AgentEvent[]): Extract<AgentEvent, { type: "approval_requested" }>[] {
  return events.filter((e): e is Extract<AgentEvent, { type: "approval_requested" }> => e.type === "approval_requested");
}


/** write 环要真 worktree ⇒ 临时目录得是 git 仓库（照 chain-lease-held 先例）。 */
async function initGitWork(): Promise<void> {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const g = promisify(execFile);
  const run = (args: string[]) => g("git", args, { cwd: work });
  await run(["init"]);
  await run(["config", "user.email", "ring-timeout@local"]);
  await run(["config", "user.name", "ring-timeout"]);
  await writeFile(join(work, "seed.txt"), "seed\n", "utf8");
  await run(["add", "-A"]);
  await run(["commit", "-m", "seed"]);
}

describe("waitForAgentTerminal 有界等待（PROGRESS 第 1393 页第 15 条）", () => {
  it("未终态 + 短 timeoutMs ⇒ 在超时内返回 status=timeout、result 为空，worker 仍在跑且 finish 后可再等到终态", async () => {
    const release = new Map<string, () => void>();
    const { orch, events } = makeOrch(hangUntilRelease(release));
    const r = await orch.spawn({ mode: "read", task: "吊着" }, { callId: "s1" });
    const id = (JSON.parse(r.output) as { agent_id: string }).agent_id;
    expect(await waitFor(() => release.has("吊着")), "worker 没挂到半路").toBe(true);

    const started = Date.now();
    const timed = await acsOf(orch).waitForAgentTerminal(id, { timeoutMs: 40 });
    const elapsed = Date.now() - started;
    expect(timed.status).toBe("timeout");
    expect(timed.result).toBeNull();
    expect(elapsed).toBeGreaterThanOrEqual(35);
    expect(elapsed).toBeLessThan(2_000);
    // 超时 ≠ 失败、也不动 worker：它仍是 running（在途），没有被 abort/collect
    expect(orch.inFlightAgents()).toContain(id);
    expect(events.some((e) => e.type === "agent_result" && e.agent_id === id && (e as { status?: string }).status === "cancelled")).toBe(false);

    // 迟到终态：resolveTerminalWaiters 不报错，第二次等立刻拿到已终态结果（顺带证等待表无残留）
    for (const f of release.values()) f();
    await orch.waitAll(5_000);
    expect(await waitFor(() => events.some((e) => e.type === "agent_result" && e.agent_id === id), 4_000)).toBe(true);
    const again = await acsOf(orch).waitForAgentTerminal(id, { timeoutMs: 40 });
    expect(again.status).toBe("done");
    expect(again.result).not.toBeNull();
  });

  it("abort 中途触发 ⇒ 返回 status=cancelled、result 为空，worker 仍在跑；迟到终态可再等到", async () => {
    const release = new Map<string, () => void>();
    const { orch } = makeOrch(hangUntilRelease(release));
    const r = await orch.spawn({ mode: "read", task: "吊着" }, { callId: "s1" });
    const id = (JSON.parse(r.output) as { agent_id: string }).agent_id;
    expect(await waitFor(() => release.has("吊着")), "worker 没挂到半路").toBe(true);

    const ctrl = new AbortController();
    const pending = acsOf(orch).waitForAgentTerminal(id, { signal: ctrl.signal });
    await new Promise((res) => setTimeout(res, 20));
    ctrl.abort();
    const started = Date.now();
    const aborted = await pending;
    expect(aborted.status).toBe("cancelled");
    expect(aborted.result).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(orch.inFlightAgents()).toContain(id);

    for (const f of release.values()) f();
    await orch.waitAll(5_000);
    const again = await acsOf(orch).waitForAgentTerminal(id);
    expect(again.status).toBe("done");
  });

  it("超时/abort 只摘自己这一个 waiter：同 agentId 的另一等待者照样等到终态", async () => {
    const release = new Map<string, () => void>();
    const { orch } = makeOrch(hangUntilRelease(release));
    const r = await orch.spawn({ mode: "read", task: "吊着" }, { callId: "s1" });
    const id = (JSON.parse(r.output) as { agent_id: string }).agent_id;
    expect(await waitFor(() => release.has("吊着")), "worker 没挂到半路").toBe(true);

    const survivor = acsOf(orch).waitForAgentTerminal(id);
    const timed = await acsOf(orch).waitForAgentTerminal(id, { timeoutMs: 40 });
    expect(timed.status).toBe("timeout");
    // survivor 仍在等（摘超时者不能连坐）——用一个短竞速证它没被提前放行
    const raced = await Promise.race([survivor.then(() => "survived" as const), new Promise<"still-waiting">((res) => setTimeout(() => res("still-waiting"), 30))]);
    expect(raced).toBe("still-waiting");

    for (const f of release.values()) f();
    const done = await Promise.race([survivor, new Promise<null>((res) => setTimeout(() => res(null), 3_000))]);
    expect(done).not.toBeNull();
    expect(done!.status).toBe("done");
  });

  it("正常终态路径逐字不变：已终态立即返回 done/result（带/不带 opts 都一样）", async () => {
    const { orch } = makeOrch(doneModel);
    const r = await orch.spawn({ mode: "read", task: "调研 a" }, { callId: "s1" });
    const id = (JSON.parse(r.output) as { agent_id: string }).agent_id;
    await orch.waitAll(5_000);
    const plain = await acsOf(orch).waitForAgentTerminal(id);
    expect(plain.status).toBe("done");
    expect(plain.result?.summary ?? "").toContain("查完了。");
    const withOpts = await acsOf(orch).waitForAgentTerminal(id, { timeoutMs: 40 });
    expect(withOpts.status).toBe("done");
    expect(withOpts.result).toBe(plain.result);
  });

  it("pipeline 环超时 ⇒ sequencer 不假装成功：整链 failed 且点名环超时（worker 不被动，链不挂父 turn）", async () => {
    const release = new Map<string, () => void>();
    await initGitWork();
    const { orch, events } = makeOrch(hangUntilRelease(release), { ringTimeoutMs: 60 });
    const started = Date.now();
    const p = orch.spawn({ mode: "pipeline", stages: [{ role: "implement", task: "吊着" }] } as SpawnArgs, { callId: "pipe-timeout" });
    expect(await waitFor(() => approvalsOf(events).length >= 1), "链审批没出现").toBe(true);
    orch.decideWorkerApproval(approvalsOf(events)[0]!.id, true, "once");
    await p; // spawnPipeline 的回执恒是 ack（链在后台跑）；终局看事件流与 snapshot
    expect(await waitFor(() => orch.pipelineSnapshot("pipe-timeout")?.status === "failed", 4_000), "环超时后整链没有在限时内收束成 failed").toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
    const failedText = events
      .filter((e) => e.type === "tool_result")
      .map((e) => (e as { output?: string }).output ?? "")
      .join("\n");
    expect(failedText).toContain("整链 failed");
    expect(failedText).toContain("timeout");
    expect(failedText).toContain("未终态");
    // 工作现场点名：被等的那一环仍在途（超时只结束等待，不收杀 worker）
    const ringId = orch.pipelineSnapshot("pipe-timeout")?.state[0]?.agentId;
    expect(ringId).toBeTruthy();
    expect(orch.inFlightAgents()).toContain(ringId!);
    for (const f of release.values()) f();
    await orch.waitAll(5_000);
  });

  it("supervise 环超时 ⇒ 受限循环点名 timeout 中止（不把超时冒充成 worker 失败、也不喂决策机）", async () => {
    const release = new Map<string, () => void>();
    await initGitWork();
    const { orch, events } = makeOrch(hangUntilRelease(release), { ringTimeoutMs: 60 });
    const started = Date.now();
    const p = orch.spawn({ mode: "supervise", task: "吊着", supervise: { maxStages: 2 } } as SpawnArgs, { callId: "sup-timeout" });
    expect(await waitFor(() => approvalsOf(events).length >= 1), "supervise 审批没出现").toBe(true);
    orch.decideWorkerApproval(approvalsOf(events)[0]!.id, true, "once");
    const r = await p;
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("timeout");
    expect(r.output).toContain("未终态");
    // 超时没有喂给 decideSupervisor/accept：没有 [supervisor] 审计行冒充一环已判
    expect(events.some((e) => e.type === "agent_message" && (e as { text?: string }).text?.includes("[supervisor]") === true)).toBe(false);
    for (const f of release.values()) f();
    await orch.waitAll(5_000);
  });

  it("race 后台等待不被 timeout 误收杀：raceDeadline 到期而 worker 尚未收敛时，后台 .then 仍能等到 judge 命中", async () => {
    const release = new Map<string, () => void>();
    // raceDeadlineMs 经由 spawnRace 的外层 timer 收束父调用；本题钉的是「后台等待本身没有被短超时掐断」：
    // 第一个候选吊住、第二个先收敛判负，第三个释放后 judge 命中 —— 父调用若在 deadline 内回来说明后台链没被内层超时截断。
    const mixed = (args: SpawnArgs): ReturnType<typeof scriptedWorkerModel> => {
      const ctx = String(args.context ?? "");
      if (ctx === "race-candidate-2") return doneModel();
      return hangUntilRelease(release)(args) as unknown as ReturnType<typeof scriptedWorkerModel>;
    };
    const { orch, events } = makeOrch(mixed);
    const p = orch.spawnRace("吊着", 3, (res) => (res.summary ?? "").includes("查完了。"), { callId: "race-x" });
    // 第二个候选收敛判负后释放吊住的其余候选（第一个与第三个同用 hang 模型，释放键按 task 文本合并）
    expect(await waitFor(() => release.has("吊着")), "候选没吊到半路").toBe(true);
    expect(await waitFor(() => events.some((e) => e.type === "agent_result" && (e as { status?: string }).status === "done"), 4_000)).toBe(true);
    for (const f of [...release.values()]) f();
    const r = await p;
    expect(r.ok).toBe(true);
    expect(r.output).toContain('"race":true');
  });
});
});

