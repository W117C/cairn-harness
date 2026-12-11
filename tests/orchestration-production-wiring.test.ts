import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OrchestrationEngine } from "../src/orchestration/engine";
import { OrchestrationStore } from "../src/orchestration/store";
import { parsePlan } from "../src/orchestration/validate";
import { IDLE_PAUSE_REASON, teamRoundArbiter } from "../src/orchestration/round-arbiter";
import { createWorkspaceOrchestrationBackend } from "../src/main/orchestration-backend";
import { DEFAULT_MODEL_TABLE } from "../src/providers/registry";
import type { MainModelSelection } from "../src/main/provider-runtime";
import type { ExecutionRequest, FlowTask, OrchPlan } from "../src/orchestration/types";
import { orchestrationPlan } from "./orchestration-fixture";
import { startRemoteWorkerServer } from "./helpers/remote-worker-server";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

function selection(id = "anthropic-cheap"): MainModelSelection {
  const spec = DEFAULT_MODEL_TABLE.find((row) => row.id === id)!;
  return { kind: spec.provider as MainModelSelection["kind"], spec, modelExplicit: true } as MainModelSelection;
}

describe("Phase 2A · orchestration production wiring", () => {
  it("parsePlan 与 OrchestrationEngine 真实传递并展开 dynamic flow bindings（含 race 控制组）", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orch-flow-bindings-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const base = orchestrationPlan();
    const baseTask = base.tasks[0]!;
    const raceTask = (id: string): FlowTask => ({ ...structuredClone(baseTask), task_id: id });
    const rawPlan = {
      ...base,
      tasks: [],
      bindings: { useRace: true, items: ["a", "b"] },
      flow: {
        kind: "branch",
        when: { ref: "useRace" },
        then: {
          kind: "race",
          steps: [
            { kind: "task", task: raceTask("cand-1") },
            { kind: "task", task: raceTask("cand-2") },
          ],
        },
        else: { kind: "task", task: raceTask("fallback") },
      },
    };

    const parsed = parsePlan(rawPlan);
    expect(parsed.tasks.map((t) => t.task_id)).toEqual(["cand-1", "cand-2"]);
    expect(parsed.bindings).toEqual({ useRace: true, items: ["a", "b"] });

    // 非对象 bindings 仍 fail-closed
    expect(() => parsePlan({ ...rawPlan, bindings: ["bad"] })).toThrow(/bindings/);

    const store = await OrchestrationStore.open(join(dir, "events.jsonl"));
    cleanup.push(() => store.close());
    const localBackend = {
      id: "local-stub",
      max_concurrency: 2,
      supports: () => null,
      execute: async (req: ExecutionRequest) => ({
        agent_id: `a-${req.task.task_id}`,
        summary: "done",
        revision: "r1",
        artifacts: [],
        evidence: { answer: "ok" },
        spent_usd: 0.01,
      }),
      verify: async (_req: ExecutionRequest, res: { revision: string }) => ({
        verdict: "pass" as const,
        verifier_id: "v1",
        revision: res.revision,
        checks: [{ id: "answer", verdict: "pass" as const, detail: "ok" }],
        spent_usd: 0,
      }),
    };
    const engine = new OrchestrationEngine({ store, backend: localBackend, enabled: true });
    await engine.submit(rawPlan, "req-flow-1");
    await engine.control({ request_id: "req-flow-approve", plan_id: base.plan_id, version: base.version, action: "approve_plan" });
    const view = await engine.runUntilIdle();
    const pv = view.plans[base.plan_id]!;
    expect(Object.keys(pv.controls ?? {}).length).toBeGreaterThan(0);
    expect(Object.values(pv.tasks).some((t) => t.phase === "done")).toBe(true);
  });

  it("teamRoundArbiter 透传 mode / mentioned / silent 与 idleRounds 停机守卫", () => {
    const arbiter = teamRoundArbiter({
      members: [
        { id: "t1", role: "开发" },
        { id: "t2", role: "主持人" },
        { id: "t3", role: "测试" },
      ],
      mode: "chairFirst",
      silent: ["t3"],
    });
    expect(arbiter({ plan_id: "p", version: 1, task_ids: ["t1", "t2", "t3"] })).toEqual({
      paused: false,
      order: ["t2", "t1", "t3"],
    });

    const idleArbiter = teamRoundArbiter({
      members: [{ id: "t1", role: "主持人" }],
      idleRounds: 6,
      idleLimit: 6,
    });
    expect(idleArbiter({ plan_id: "p", version: 1, task_ids: ["t1"] })).toEqual({
      paused: true,
      reason: IDLE_PAUSE_REASON,
    });
  });

  it("createWorkspaceOrchestrationBackend 接入受权 remote-backend 路由且未授权 fail-closed", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "fixture-key");
    const ws = await mkdtemp(join(tmpdir(), "orch-routed-ws-"));
    const dataDir = await mkdtemp(join(tmpdir(), "orch-routed-data-"));
    cleanup.push(() => rm(ws, { recursive: true, force: true }));
    cleanup.push(() => rm(dataDir, { recursive: true, force: true }));

    const base = orchestrationPlan(2);
    const localTask = base.tasks[0]!;
    const remoteTask: FlowTask = { ...structuredClone(localTask), task_id: "remote-read-1", goal: "Remote target task" };
    const spec = base.agents[0]!;
    const price = { inputPerMTok: 1, outputPerMTok: 5, cacheReadPerMTok: 0.1, cacheWritePerMTok: 1.25, calibrated: true as const };

    const deniedBackend = await createWorkspaceOrchestrationBackend(ws, dataDir, {
      selection: selection(),
      price,
      remote: {
        authorized: false,
        shouldRouteRemote: (task) => task.task_id.startsWith("remote-"),
      },
    });
    expect(deniedBackend).not.toBeNull();
    expect(deniedBackend!.supports(localTask, spec)).toBeNull();
    expect(deniedBackend!.supports(remoteTask, spec)).toContain("not authorized");

    const remote = await startRemoteWorkerServer({
      token: "routed-secret",
      grant: structuredClone(spec.capability),
    });
    cleanup.push(() => remote.close());

    const routedBackend = await createWorkspaceOrchestrationBackend(ws, dataDir, {
      selection: selection(),
      price,
      remote: {
        authorized: true,
        backend: {
          baseUrl: remote.url,
          token: "routed-secret",
          capability: structuredClone(spec.capability),
        },
        shouldRouteRemote: (task) => task.task_id.startsWith("remote-"),
      },
    });
    expect(routedBackend).not.toBeNull();
    expect(routedBackend!.id).toContain("remote-json-v1");
    expect(routedBackend!.supports(remoteTask, spec)).toBeNull();

    const remotePlan: OrchPlan = { ...base, tasks: [remoteTask] };
    const execReq: ExecutionRequest = {
      plan: remotePlan,
      task: remoteTask,
      run_id: "run-remote-1",
      request_id: "req-remote-1",
      context: {
        plan_goal: remotePlan.goal,
        plan_non_goals: remotePlan.non_goals,
        task_goal: remoteTask.goal,
        task_non_goals: remoteTask.non_goals,
        inputs: remoteTask.inputs,
        write_scopes: remoteTask.write_scopes,
        acceptance: remoteTask.contract.acceptance,
        capability: spec.capability,
        budget: remoteTask.budget,
      },
      signal: new AbortController().signal,
    };
    const res = await routedBackend!.execute(execReq);
    expect(res.summary).toBe("remote complete");
    const ver = await routedBackend!.verify(execReq, res);
    expect(ver.verdict).toBe("pass");

    // 远程失联只阻断该远程任务，本地 supports 不受阻塞
    await remote.close();
    await expect(routedBackend!.execute(execReq)).rejects.toThrow();
    expect(routedBackend!.supports(localTask, spec)).toBeNull();
  });
});
