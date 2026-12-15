import { describe, expect, it } from "vitest";
import { DEPENDENCY_ESCALATION_REASON, nextActions, writeScopesConflict } from "../src/orchestration/schedule";
import type { FlowTask, OrchestrationView, PlanView } from "../src/orchestration/types";

function task(id: string, extra: Partial<FlowTask> = {}): FlowTask {
  return {
    task_id: id,
    goal: id,
    non_goals: [],
    agent_spec: "worker",
    lane: "write",
    depends_on: [],
    write_scopes: [`src/${id}.ts`],
    inputs: [],
    contract: { acceptance: [], effect: "workspace" },
    budget: { usd: 2 },
    max_attempts: 2,
    priority: 0,
    ...extra,
  };
}

function plan(tasks: FlowTask[], max = 4): PlanView {
  return {
    plan: {
      plan_id: "p",
      version: 1,
      goal: "priority path",
      non_goals: [],
      domain: "coding",
      tasks,
      agents: [],
      budget: { usd: 100 },
      max_concurrency: max,
      policy_ref: "test",
      created_by: "user",
    },
    phase: "approved",
    tasks: Object.fromEntries(tasks.map(value => [
      value.task_id,
      { task: value, phase: "planned", attempt: 0, evidence: "absent", spent_usd: 0, reserved_usd: 0 },
    ])),
    spent_usd: 0,
    reserved_usd: 0,
    source_event_id: 1,
  };
}

function view(value: PlanView): OrchestrationView {
  return { plans: { [value.plan.plan_id]: value }, anomalies: [], last_event_id: 1, now: 50 };
}

function finish(value: PlanView, ids: readonly string[]): void {
  for (const id of ids) {
    value.tasks[id]!.phase = "done";
    value.tasks[id]!.attempt = 1;
  }
}

function runCurrent(value: PlanView, maxConcurrency: number): string[][] {
  const waves: string[][] = [];
  while (waves.length <= value.plan.tasks.length) {
    const ids = nextActions(view(value), { max_concurrency: maxConcurrency })
      .filter(action => action.kind === "dispatch")
      .map(action => action.task_id);
    if (ids.length === 0) return waves;
    waves.push(ids);
    finish(value, ids);
  }
  throw new Error("current scheduler did not settle");
}

function runLegacy(value: PlanView, maxConcurrency: number): string[][] {
  const waves: string[][] = [];
  while (waves.length <= value.plan.tasks.length) {
    let budget = value.plan.budget.usd - value.spent_usd - value.reserved_usd;
    const held: FlowTask[] = [];
    const ready = Object.values(value.tasks)
      .filter(entry =>
        ["planned", "queued"].includes(entry.phase) &&
        entry.attempt < entry.task.max_attempts &&
        entry.task.depends_on.every(id => value.tasks[id]?.phase === "done"))
      .sort((a, b) =>
        b.task.priority - a.task.priority ||
        (a.task.task_id < b.task.task_id ? -1 : a.task.task_id > b.task.task_id ? 1 : 0));
    const ids: string[] = [];
    for (const entry of ready) {
      if (ids.length >= maxConcurrency) break;
      const reserved = entry.task.budget.usd - entry.spent_usd;
      if (reserved <= 0 || reserved > budget + 1e-9 || held.some(other => writeScopesConflict(entry.task, other))) continue;
      ids.push(entry.task.task_id);
      held.push(entry.task);
      budget -= reserved;
    }
    if (ids.length === 0) return waves;
    waves.push(ids);
    finish(value, ids);
  }
  throw new Error("legacy scheduler did not settle");
}

describe("orchestration priority paths", () => {
  it("keeps output equivalent while finishing a two-slot mixed graph in fewer rounds", () => {
    const mixed = () => plan([
      task("a"),
      task("b"),
      task("c"),
      task("z1"),
      task("z2", { depends_on: ["z1"] }),
      task("z3", { depends_on: ["z2"] }),
    ]);
    const legacy = runLegacy(mixed(), 2);
    const current = runCurrent(mixed(), 2);

    expect(current.flat().sort()).toEqual(legacy.flat().sort());
    expect(legacy).toHaveLength(4);
    expect(current).toHaveLength(3);
    expect(current).toEqual([["z1", "a"], ["z2", "b"], ["c", "z3"]]);
  });

  it("orders same-priority ready work by deadline, then unfinished chain depth", () => {
    const value = plan([
      task("z-priority", { priority: 2, deadline_ms: 100 }),
      task("a-deadline", { deadline_ms: 60 }),
      task("f-independent", { deadline_ms: 70 }),
      task("m-chain-1", { deadline_ms: 70 }),
      task("n-chain-2", { deadline_ms: 70, depends_on: ["m-chain-1"] }),
      task("o-chain-3", { deadline_ms: 70, depends_on: ["n-chain-2"] }),
    ]);
    const ids = nextActions(view(value), { max_concurrency: 4 })
      .filter(action => action.kind === "dispatch")
      .map(action => action.task_id);
    expect(ids).toEqual(["z-priority", "a-deadline", "m-chain-1", "f-independent"]);
  });

  it("ignores paused or blocked successors and their descendants when ranking chain depth", () => {
    const paused = plan([
      task("a"),
      task("z-root"),
      task("m-paused", { depends_on: ["z-root"] }),
      task("n-descendant", { depends_on: ["m-paused"] }),
    ]);
    paused.tasks["m-paused"]!.phase = "paused";
    expect(nextActions(view(paused), { max_concurrency: 1 })
      .filter(action => action.kind === "dispatch")
      .map(action => action.task_id)).toEqual(["a"]);

    const failed = plan([
      task("a"),
      task("failed"),
      task("z-root"),
      task("m-blocked", { depends_on: ["z-root", "failed"] }),
      task("n-descendant", { depends_on: ["m-blocked"] }),
    ]);
    failed.tasks.failed.phase = "failed";
    expect(nextActions(view(failed), { max_concurrency: 1 })
      .filter(action => action.kind === "dispatch")
      .map(action => action.task_id)).toEqual(["a"]);

    const controlled = plan([
      task("a"),
      task("z-root"),
      task("m-blocked", { depends_on: ["z-root", "@group:gate"] }),
      task("n-descendant", { depends_on: ["m-blocked"] }),
    ]);
    controlled.controls = {
      gate: {
        group_id: "gate",
        status: "pending",
        strategy: "any",
        quorum: 1,
        candidates: ["z-root"],
        winners: [],
        cancelled: [],
        late_results: [],
      },
    };
    expect(nextActions(view(controlled), { max_concurrency: 1 })
      .filter(action => action.kind === "dispatch")
      .map(action => action.task_id)).toEqual(["a"]);
    controlled.controls.gate!.status = "satisfied";
    expect(nextActions(view(controlled), { max_concurrency: 1 })
      .filter(action => action.kind === "dispatch")
      .map(action => action.task_id)).toEqual(["z-root"]);
  });

  it("uses lower reservations only under slot or budget scarcity and otherwise keeps ID order", () => {
    const ample = plan([task("a", { budget: { usd: 5 } }), task("b", { budget: { usd: 1 } })]);
    expect(nextActions(view(ample), { max_concurrency: 2 })
      .filter(action => action.kind === "dispatch")
      .map(action => action.task_id)).toEqual(["a", "b"]);

    const slotScarce = plan([task("a", { budget: { usd: 5 } }), task("b", { budget: { usd: 1 } })]);
    expect(nextActions(view(slotScarce), { max_concurrency: 1 })
      .filter(action => action.kind === "dispatch")
      .map(action => action.task_id)).toEqual(["b"]);

    const budgetScarce = plan([task("a", { budget: { usd: 5 } }), task("b", { budget: { usd: 1 } })]);
    budgetScarce.plan.budget.usd = 5;
    const actions = nextActions(view(budgetScarce), { max_concurrency: 2 });
    expect(actions.filter(action => action.kind === "dispatch").map(action => action.task_id)).toEqual(["b"]);
    expect(actions.find(action => action.task_id === "a")).toMatchObject({
      kind: "escalate",
      reason: "insufficient task or plan budget",
    });

    const chainBeforeBudget = plan([
      task("z-root", { budget: { usd: 5 } }),
      task("y-child", { depends_on: ["z-root"] }),
      task("a-cheap", { budget: { usd: 1 } }),
    ]);
    expect(nextActions(view(chainBeforeBudget), { max_concurrency: 1 })
      .filter(action => action.kind === "dispatch")
      .map(action => action.task_id)).toEqual(["z-root"]);
  });

  it("preserves failed dependency and write conflict behavior", () => {
    const failed = plan([task("a"), task("b", { depends_on: ["a"] })]);
    failed.tasks.a.phase = "failed";
    failed.tasks.a.attempt = 1;
    const failedActions = nextActions(view(failed));
    expect(failedActions.some(action => action.kind === "dispatch")).toBe(false);
    expect(failedActions.find(action => action.task_id === "b")?.reason).toBe(DEPENDENCY_ESCALATION_REASON);

    const conflicted = plan([
      task("z-chain", { write_scopes: ["src/shared.ts"] }),
      task("y-child", { depends_on: ["z-chain"], write_scopes: ["src/child.ts"] }),
      task("a-conflict", { write_scopes: ["src/shared.ts"] }),
      task("b-independent", { write_scopes: ["docs/page.md"] }),
    ]);
    expect(nextActions(view(conflicted))
      .filter(action => action.kind === "dispatch")
      .map(action => action.task_id)).toEqual(["z-chain", "b-independent"]);
  });
});
