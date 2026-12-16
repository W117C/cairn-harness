import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createEventLog, type AgentEvent, type ToolResultEvent } from "../src/events";
import {
  Orchestrator,
  scriptedWorkerModel,
  type DelegationPolicy,
  type OrchestratorOptions,
  type SpawnArgs,
} from "../src/agent/orchestrator";
import { runDelegationComparison } from "../scripts/delegation-eval";

const exec = promisify(execFile);

let work = "";
let repo = "";
let logPath = "";

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "delegation-discipline-"));
  repo = join(work, "repo");
  await mkdir(repo, { recursive: true });
  const g = (...args: string[]) => exec("git", args, { cwd: repo });
  await g("init");
  await g("config", "user.email", "delegation@test.local");
  await g("config", "user.name", "Delegation Test");
  await writeFile(join(repo, "account.mjs"), "export class Account {}\n", "utf8");
  await writeFile(join(repo, "account.test.mjs"), "import test from 'node:test';\n", "utf8");
  await writeFile(join(repo, "README.md"), "# test\n", "utf8");
  await g("add", ".");
  await g("commit", "-m", "seed");
  logPath = join(work, "events.jsonl");
});

beforeEach(async () => {
  await writeFile(logPath, "", "utf8");
});

afterAll(async () => {
  await rm(work, { recursive: true, force: true }).catch(() => {});
});

const fastModel = (): ReturnType<typeof scriptedWorkerModel> =>
  scriptedWorkerModel([
    { type: "assistant_message", content: "done\nverdict: pass" } as AgentEvent,
  ] as unknown as Parameters<typeof scriptedWorkerModel>[0]);

function makeOrch(over: {
  budget?: OrchestratorOptions["budget"];
  delegationPolicy?: DelegationPolicy;
  modelFor?: (args: SpawnArgs) => ReturnType<typeof scriptedWorkerModel>;
} = {}): { orch: Orchestrator; events: AgentEvent[] } {
  const events: AgentEvent[] = [];
  const orch = new Orchestrator({
    logPath,
    workspace: repo,
    parentMode: "auto",
    emit: async (e) => {
      events.push(e);
      await createEventLog(logPath).append(e);
    },
    modelFor: over.modelFor ?? fastModel,
    ...(over.budget !== undefined ? { budget: over.budget } : {}),
    ...(over.delegationPolicy !== undefined ? { delegationPolicy: over.delegationPolicy } : {}),
  });
  return { orch, events };
}

describe("M3 Track D: budget reservation for final delivery acceptance", () => {
  it("computes acceptanceReserveUsd from reserveAcceptanceUsd / reserveAcceptanceRatio and clamps below maxUsd", () => {
    const ratioOrch = makeOrch({
      budget: { maxUsd: 1.0, pricePerMTok: 1 },
      delegationPolicy: { enabled: true, reserveAcceptanceRatio: 0.2 },
    }).orch;
    expect(ratioOrch.acceptanceReserveUsd()).toBeCloseTo(0.2, 6);

    const fixedOrch = makeOrch({
      budget: { maxUsd: 1.0, pricePerMTok: 1 },
      delegationPolicy: { enabled: true, reserveAcceptanceUsd: 0.35, reserveAcceptanceRatio: 0.2 },
    }).orch;
    expect(fixedOrch.acceptanceReserveUsd()).toBeCloseTo(0.35, 6);

    const clampedOrch = makeOrch({
      budget: { maxUsd: 0.5, pricePerMTok: 1 },
      delegationPolicy: { enabled: true, reserveAcceptanceUsd: 2.0 },
    }).orch;
    expect(clampedOrch.acceptanceReserveUsd()).toBeLessThan(0.5);
    expect(clampedOrch.acceptanceReserveUsd()).toBeGreaterThan(0);

    const disabledOrch = makeOrch({
      budget: { maxUsd: 1.0, pricePerMTok: 1 },
      delegationPolicy: { enabled: false, reserveAcceptanceUsd: 0.2 },
    }).orch;
    expect(disabledOrch.acceptanceReserveUsd()).toBe(0);
  });

  it("blocks new worker spawns before exhausting the acceptance reserve while keeping hold=budget", async () => {
    const { orch, events } = makeOrch({
      budget: { maxUsd: 1.0, pricePerMTok: 1 },
      delegationPolicy: { enabled: true, reserveAcceptanceUsd: 0.2 },
    });

    // Spend $0.70 (below $0.80 spawn cap = $1.00 - $0.20 reserve)
    await orch.appendProtocol({ type: "usage", inputTokens: 500_000, outputTokens: 200_000 } as AgentEvent);
    expect(orch.budgetBlocked()).toBe(false);

    const allowed = await orch.spawn({ mode: "read", task: "调研模块 A", resources: ["README.md"] }, { callId: "res-ok" });
    expect(allowed.ok).toBe(true);
    await orch.waitAll(15_000);

    // Spend another $0.12 -> total $0.82 >= $0.80 (still < $1.00, leaving $0.18 in reserve)
    await orch.appendProtocol({ type: "usage", inputTokens: 80_000, outputTokens: 40_000 } as AgentEvent);
    expect(orch.budgetEstimateUsd()).toBeCloseTo(0.82, 4);
    expect(orch.budgetBlocked()).toBe(true);

    const blocked = await orch.spawn({ mode: "read", task: "越过验收保留线", resources: ["account.mjs"] }, { callId: "res-block" });
    expect(blocked.ok).toBe(false);
    expect(blocked.hold).toBe("budget");
    expect(blocked.output).toContain("会话成本超限");
    expect(blocked.output).toContain("验收预算保留");

    const ev = events.find((e): e is ToolResultEvent => e.type === "tool_result" && e.callId === "res-block");
    expect(ev?.hold).toBe("budget");
    expect(ev?.output).toContain("验收预算保留");
  });

  it("preserves legacy budget behavior when delegationPolicy is omitted", async () => {
    const { orch } = makeOrch({
      budget: { maxUsd: 1.0, pricePerMTok: 1 },
    });
    await orch.appendProtocol({ type: "usage", inputTokens: 600_000, outputTokens: 250_000 } as AgentEvent);
    expect(orch.acceptanceReserveUsd()).toBe(0);
    expect(orch.budgetBlocked()).toBe(false);
    const allowed = await orch.spawn({ mode: "read", task: "legacy spawn" }, { callId: "legacy-1" });
    expect(allowed.ok).toBe(true);
    await orch.waitAll(15_000);
  });
});

describe("M3 Track D: policy-gated write delegation discipline", () => {
  it("denies ungrounded single-file or empty-resource write delegation when enabled", async () => {
    const { orch, events } = makeOrch({
      delegationPolicy: { enabled: true, reserveAcceptanceRatio: 0.15, minIndependentWriteTargets: 2 },
    });

    const emptyRes = await orch.spawn({ mode: "write", task: "修 account.mjs" }, { callId: "deny-empty" });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.output).toBe("spawn_agent: 单文件/非独立改动禁止无依据拆分委派，请由单代理直接完成并留出验收预算");
    expect("hold" in emptyRes).toBe(false);

    const singleFile = await orch.spawn(
      { mode: "write", task: "修 account.mjs", resources: ["account.mjs"] },
      { callId: "deny-single" },
    );
    expect(singleFile.ok).toBe(false);
    expect(singleFile.output).toContain("单文件/非独立改动禁止无依据拆分委派");

    // Overlapping glob + file inside same directory/single-target must not bypass minIndependentWriteTargets=2
    const overlapping = await orch.spawn(
      { mode: "write", task: "修 account.mjs", resources: ["account.mjs", "./account.mjs"] },
      { callId: "deny-dup" },
    );
    expect(overlapping.ok).toBe(false);
    expect(overlapping.output).toContain("单文件/非独立改动禁止无依据拆分委派");

    expect(events.filter((e) => e.type === "agent_spawned")).toHaveLength(0);
  });

  it("denies a second active write worker covering the same single file even with workstream justification", async () => {
    let releaseFirst = (): void => {};
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const { orch } = makeOrch({
      delegationPolicy: { enabled: true, minIndependentWriteTargets: 2 },
      modelFor: (args) => {
        if (String(args.task).includes("first")) {
          return (async function* () {
            await firstGate;
            yield { type: "assistant_message", content: "done" } as AgentEvent;
          }) as unknown as ReturnType<typeof scriptedWorkerModel>;
        }
        return fastModel();
      },
    });

    const w1 = await orch.spawn(
      {
        mode: "write",
        task: "first independent workstream",
        resources: ["account.mjs"],
        context: { decisions: ["independent workstream: first"] },
      },
      { callId: "ws-1" },
    );
    expect(w1.ok).toBe(true);

    const w2 = await orch.spawn(
      {
        mode: "write",
        task: "second overlapping workstream",
        resources: ["account.mjs"],
        context: { decisions: ["independent workstream: second"] },
      },
      { callId: "ws-2" },
    );
    expect(w2.ok).toBe(false);
    expect(w2.output).toContain("单文件/非独立改动禁止无依据拆分委派");

    releaseFirst();
    await orch.waitAll(15_000);
  });

  it("allows justified multi-target write splits, read research splits, and recovery respawns", async () => {
    const { orch } = makeOrch({
      budget: { maxUsd: 2.0, pricePerMTok: 1 },
      delegationPolicy: { enabled: true, reserveAcceptanceRatio: 0.15, minIndependentWriteTargets: 2 },
    });

    const readResearch = await orch.spawn(
      { mode: "read", task: "只读调研并发问题", resources: ["account.mjs"] },
      { callId: "allow-read" },
    );
    expect(readResearch.ok).toBe(true);

    const multiModule = await orch.spawn(
      { mode: "write", task: "修复并发扣款并补回归测试", resources: ["account.mjs", "account.test.mjs"] },
      { callId: "allow-write" },
    );
    expect(multiModule.ok).toBe(true);
    await orch.waitAll(15_000);

    const respawned = await orch.respawn(
      { mode: "write", task: "崩溃恢复重派单文件", resources: ["account.mjs"] },
      { callId: "allow-respawn" },
    );
    expect(respawned.ok).toBe(true);

    await orch.waitAll(15_000);
  });

  it("allows single-file write delegation under legacy default (delegationPolicy omitted)", async () => {
    const { orch } = makeOrch();
    const res = await orch.spawn({ mode: "write", task: "legacy single write", resources: ["account.mjs"] }, { callId: "legacy-w" });
    expect(res.ok).toBe(true);
    await orch.waitAll(15_000);
  });

  it("wires delegationPolicy into buildSessionOrchestrator in session-assembly.ts", () => {
    const assemblySrc = readFileSync(fileURLToPath(new URL("../src/main/session-assembly.ts", import.meta.url)), "utf8");
    expect(assemblySrc).toContain("delegationPolicy:");
    expect(assemblySrc).toContain("reserveAcceptanceRatio: 0.15");
    expect(assemblySrc).toContain("minIndependentWriteTargets: 2");
  });
});

describe("M3 Track D: controlled A/B/C delegation comparison across P3, R4, O6", () => {
  it("produces deterministic A/B/C outcomes showing Arm B preserves acceptance reserve and blocks ungrounded P3 split", async () => {
    const report = await runDelegationComparison();
    expect(report.tasks).toEqual(["P3", "R4", "O6"]);
    expect(report.results).toHaveLength(9);

    const cell = (taskId: "P3" | "R4" | "O6", arm: "A" | "B" | "C") =>
      report.results.find((r) => r.taskId === taskId && r.arm === arm)!;

    // Arm A: Single-agent passes all 3 without spawning
    expect(report.summaries.A.tasksPassed).toBe(3);
    expect(report.summaries.A.totalWorkersSpawned).toBe(0);
    expect(report.summaries.A.budgetBlownCount).toBe(0);

    // Arm B: Policy-gated delegation rejects ungrounded P3 split, allows R4/O6 parallel splits, preserves acceptance budget
    expect(report.summaries.B.tasksPassed).toBe(3);
    expect(report.summaries.B.budgetBlownCount).toBe(0);
    expect(cell("P3", "B").workersRejectedByPolicy).toBe(1);
    expect(cell("P3", "B").workersSpawned).toBe(0);
    expect(cell("P3", "B").acceptanceCompleted).toBe(true);
    expect(cell("R4", "B").workersSpawned).toBe(3);
    expect(cell("R4", "B").acceptanceCompleted).toBe(true);
    expect(cell("O6", "B").workersSpawned).toBe(2);
    expect(cell("O6", "B").acceptanceCompleted).toBe(true);

    // Arm C: Ungrounded over-delegation blows budget before final acceptance on P3/R4/O6
    expect(cell("P3", "C").workersSpawned).toBeGreaterThan(1);
    expect(cell("P3", "C").budgetExhaustedBeforeAcceptance).toBe(true);
    expect(cell("P3", "C").acceptanceCompleted).toBe(false);
    expect(report.summaries.C.budgetBlownCount).toBeGreaterThanOrEqual(1);
    expect(report.summaries.C.tasksPassed).toBeLessThan(3);
  }, 60_000);
});
