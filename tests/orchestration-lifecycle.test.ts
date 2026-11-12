import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OrchestrationEngine } from "../src/orchestration/engine";
import { OrchestrationStore } from "../src/orchestration/store";
import type { ExecutionBackend, ExecutionRequest, OrchPlan } from "../src/orchestration/types";
import { orchestrationPlan } from "./orchestration-fixture";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});

async function start(backend: ExecutionBackend, plan: OrchPlan = orchestrationPlan()) {
  const directory = await mkdtemp(join(tmpdir(), "orch-lifecycle-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const store = await OrchestrationStore.open(join(directory, "events.jsonl"));
  const engine = new OrchestrationEngine({ store, backend, enabled: true });
  cleanup.push(() => store.close(), () => engine.stop());
  await engine.submit(plan, "submit");
  await engine.control({ request_id: "approve", plan_id: "plan", version: 1, action: "approve_plan" });
  return { engine, store };
}

function backendWith(execute: ExecutionBackend["execute"]): ExecutionBackend {
  return {
    id: "scripted", max_concurrency: 1, supports: () => null, execute,
    async verify(_request, result) {
      return { verdict: "pass", verifier_id: "checker", revision: result.revision, spent_usd: 0.1,
        checks: [{ id: "answer", verdict: "pass", detail: "independent evidence" }] };
    },
  };
}

const produced = { agent_id: "producer", summary: "output", revision: "rev", artifacts: [], evidence: {}, spent_usd: 0.1 };

function withResolvers<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

it("persists throttled progress and returns cancellation at the next heartbeat", async () => {
  let now = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const began = withResolvers<ExecutionRequest>();
  const finished = withResolvers<void>();
  const stopped = withResolvers<unknown>();
  const { engine, store } = await start(backendWith(async request => {
    began.resolve(request);
    await finished.promise;
    stopped.resolve(await request.heartbeat?.());
    return produced;
  }));
  try {
    await engine.tick();
    const request = await began.promise;
    await request.onProgress?.({ completed: 2, total: 5 });
    await request.onProgress?.({ completed: 3, total: 5 });
    expect((await store.view()).plans.plan!.tasks.t0!.progress).toEqual({ completed: 2, total: 5 });
    now += 60_000;
    await request.onProgress?.({ completed: 4, total: 5 });
    expect((await store.view()).plans.plan!.tasks.t0!.progress).toEqual({ completed: 4, total: 5 });
    const cancelled = engine.control({ request_id: "cancel", plan_id: "plan", version: 1, action: "cancel_task", task_id: "t0" });
    await new Promise<void>(resolve => request.signal.addEventListener("abort", () => resolve(), { once: true }));
    finished.resolve();
    expect(await stopped.promise).toMatchObject({ cancelled: true });
    expect((await cancelled).plans.plan!.tasks.t0!.phase).toBe("cancelled");
  } finally { finished.resolve(); }
});

it("waits through replayable backoff, charges each attempt, and stops retrying at the cap", async () => {
  let now = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const plan = orchestrationPlan();
  plan.tasks[0]!.max_attempts = 3;
  plan.tasks[0]!.retry = { initial_delay_ms: 100, max_delay_ms: 150 };
  const budgets: number[] = [];
  const backend = backendWith(async request => { budgets.push(request.context.budget.usd); return produced; });
  backend.verify = async () => ({ verdict: "fail", verifier_id: "checker", revision: "rev", checks: [], spent_usd: 0.1 });
  const { engine, store } = await start(backend, plan);
  await engine.tick();
  await vi.waitFor(async () => expect((await store.view()).plans.plan!.tasks.t0).toMatchObject({ phase: "queued", attempt: 1, retry_at: 1_000_100 }));
  now = 1_000_099;
  expect(await engine.tick()).toBe(0);
  now++;
  await engine.tick();
  await vi.waitFor(async () => expect((await store.view()).plans.plan!.tasks.t0).toMatchObject({ phase: "queued", attempt: 2, retry_at: 1_000_250 }));
  now = 1_000_250;
  const view = await engine.runUntilIdle();
  expect(view.plans.plan!.tasks.t0).toMatchObject({ phase: "failed", attempt: 3 });
  expect(view.plans.plan!.tasks.t0!.spent_usd).toBeCloseTo(0.6);
  expect(budgets).toEqual([1, 0.8, 0.6]);
  expect(view.anomalies).toEqual([]);
});

it("leaves an uncertain executor in needs_you even with an opted-in retry policy", async () => {
  const plan = orchestrationPlan();
  plan.tasks[0]!.retry = { initial_delay_ms: 1, max_delay_ms: 1 };
  let attempts = 0;
  const { engine } = await start(backendWith(async () => {
    attempts++;
    throw Object.assign(new Error("confirm remote executor stopped"), { needsYou: true });
  }), plan);
  expect((await engine.runUntilIdle()).plans.plan!.tasks.t0).toMatchObject({ phase: "needs_you", attempt: 1 });
  expect(attempts).toBe(1);
});

it("delivers a running signal once, rejecting stale and unsupported targets", async () => {
  const began = withResolvers<ExecutionRequest>();
  const finished = withResolvers<void>();
  const backend = backendWith(async request => {
    began.resolve(request);
    await finished.promise;
    return produced;
  });
  backend.accepts_signals = true;
  const { engine, store } = await start(backend);
  try {
    await engine.tick();
    const request = await began.promise;
    const signal = { action: "signal_task", request_id: "signal", plan_id: "plan", version: 1,
      task_id: "t0", run_id: request.run_id, message: "Please check the second artifact" } as const;
    await expect(engine.control({ ...signal, request_id: "stale", run_id: "previous" })).rejects.toThrow(/live|stale/);
    await engine.control(signal);
    await engine.control(signal);
    expect(request.takeSignals?.()).toEqual([signal.message]);
    expect(request.takeSignals?.()).toEqual([]);
    expect((await store.view()).anomalies).toEqual([]);
    finished.resolve();
    expect((await engine.runUntilIdle()).plans.plan!.tasks.t0!.phase).toBe("done");
  } finally { finished.resolve(); }
});
