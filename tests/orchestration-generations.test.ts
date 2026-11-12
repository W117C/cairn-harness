import { afterEach, expect, it } from "vitest";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OrchestrationEngine } from "../src/orchestration/engine";
import { projectOrchestration } from "../src/orchestration/project";
import { OrchestrationStore } from "../src/orchestration/store";
import { replay } from "../src/events";
import type { ExecutionBackend } from "../src/orchestration/types";
import { orchestrationPlan } from "./orchestration-fixture";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function openJournal(limits: { maxEventsPerGeneration?: number; maxBytesPerGeneration?: number }) {
  const directory = await mkdtemp(join(tmpdir(), "orch-generations-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const reopen = async () => {
    const store = await OrchestrationStore.open(join(directory, "events.jsonl"), limits);
    cleanup.push(() => store.close());
    return store;
  };
  return { directory, store: await reopen(), reopen };
}

it("rotates during a 24-task run and recovers the same state, event IDs and command identities", async () => {
  const { store, directory, reopen } = await openJournal({ maxEventsPerGeneration: 16 });
  let executions = 0;
  const backend: ExecutionBackend = {
    id: "synthetic", max_concurrency: 2, supports: () => null,
    async execute(request) {
      executions++;
      return { agent_id: "producer", summary: "output", revision: request.run_id, artifacts: [], evidence: {}, spent_usd: 0.1 };
    },
    async verify(_request, result) {
      return { verdict: "pass", verifier_id: "checker", revision: result.revision, spent_usd: 0.1,
        checks: [{ id: "answer", verdict: "pass", detail: "independent evidence" }] };
    },
  };
  const plan = orchestrationPlan(24);
  plan.budget.usd = 24;
  const approve = { request_id: "approve", plan_id: "plan", version: 1, action: "approve_plan" } as const;
  const engine = new OrchestrationEngine({ store, backend, enabled: true });
  await engine.submit(plan, "submit");
  await engine.control(approve);
  const view = await engine.runUntilIdle();
  expect(Object.values(view.plans.plan!.tasks).map(task => task.phase)).toEqual(Array.from({ length: 24 }, () => "done"));
  expect(view.plans.plan!.spent_usd).toBeCloseTo(4.8);
  expect(view.anomalies).toEqual([]);
  const segments = (await readdir(directory)).filter(name => name.endsWith(".jsonl"));
  expect(segments.length).toBeGreaterThan(1);
  for (const name of segments) expect((await replay(join(directory, name))).length).toBeLessThanOrEqual(16);
  const events = await store.events();
  expect(projectOrchestration(events)).toEqual(view);
  await store.close();
  const reopened = await reopen();
  const resumed = new OrchestrationEngine({ store: reopened, backend, enabled: true });
  expect(await resumed.recover()).toEqual(view);
  expect(await resumed.submit(plan, "submit")).toEqual(view);
  expect(await resumed.control(approve)).toEqual(view);
  expect(await reopened.events()).toEqual(events);
  expect(executions).toBe(24);
});

it("keeps each new generation under the byte ceiling and refuses oversized entries atomically", async () => {
  const { store, directory } = await openJournal({ maxBytesPerGeneration: 256 });
  for (let index = 0; index < 9; index++) await store.append({ type: "user_message", content: "x".repeat(120), ts: index });
  await expect(store.append({ type: "user_message", content: "x".repeat(256) })).rejects.toThrow(/journal.*limit/);
  const segments = (await readdir(directory)).filter(name => name.endsWith(".jsonl"));
  expect(segments).toHaveLength(9);
  for (const name of segments) expect((await stat(join(directory, name))).size).toBeLessThanOrEqual(256);
  expect((await store.events()).map(event => event.ts)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
});
