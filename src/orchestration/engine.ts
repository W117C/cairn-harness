import { createHash, randomUUID } from "node:crypto";
import { STEERING_TEXT_MAX_CHARS } from "../agent/steering-channel";
import type { AgentEvent } from "../events";
import { decideRuntimeControl, expandRuntimeFlow, runtimeGroups } from "./control-node";
import { OrchestrationStore } from "./store";
import { parsePlan, validProgress } from "./validate";
import { nextActions, retryAt } from "./schedule";
import { ORCHESTRATION_HEARTBEAT_MS, ORCHESTRATION_LEASE_MS } from "./types";
import type {
  ControlCommand,
  ExecutionBackend,
  ExecutionHeartbeat,
  ExecutionProgress,
  ExecutionRequest,
  ExecutionResult,
  OrchestrationStamp,
  OrchestrationView,
  RuntimeControlEvent,
  RuntimeControlGroup,
  RuntimeControlStamp,
  VerificationResult,
} from "./types";

const ACTIONS = new Set(["approve_plan", "reject_plan", "pause_plan", "resume_plan", "cancel_plan", "pause_task", "resume_task", "cancel_task", "takeover_task", "retry_task", "merge_task", "reject_merge", "rollback_task", "signal_task"]);
function hash(value: unknown): string { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
const own = <T>(record: Record<string, T>, key: string): T | undefined => Object.hasOwn(record, key) ? record[key] : undefined;
function nonempty(value: unknown, name: string): asserts value is string { if (typeof value !== "string" || !value.trim() || value.length > 256) throw new Error(name + " is invalid"); }
function cost(value: number): void { if (!Number.isFinite(value) || value < 0) throw new Error("backend returned invalid spent_usd"); }
const activeKey = (planId: string, version: number, taskId: string) => JSON.stringify([planId, version, taskId]);
interface ActiveRun {
  request: ExecutionRequest;
  controller: AbortController;
  promise: Promise<void>;
  signals?: string[];
}
interface RuntimeControlAbort {
  kind: "runtime_control";
  group_id: string;
  task_id: string;
  reason: "winner" | "quorum";
}

function controlAbortReason(signal: AbortSignal): RuntimeControlAbort | null {
  const reason = signal.reason;
  return reason !== null && typeof reason === "object" && (reason as { kind?: unknown }).kind === "runtime_control"
    ? reason as RuntimeControlAbort
    : null;
}

/** Durable intent precedes effects. Worker reports never directly grant completion. */
export class OrchestrationEngine {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly active = new Map<string, ActiveRun>();
  private stopped = false;
  constructor(private readonly options: { store: OrchestrationStore; backend: ExecutionBackend; enabled?: boolean; onEvent?: (event: AgentEvent) => void }) {}
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => undefined).then(fn); this.chain = next; return next;
  }
  private async append(event: AgentEvent): Promise<void> {
    await this.options.store.append(event);
    // The observer is not the journal: a UI failure cannot turn a durable write into a retry.
    try { this.options.onEvent?.(event); } catch { /* persisted event remains authoritative */ }
  }
  private async controlEvent(
    planId: string,
    version: number,
    control: RuntimeControlStamp,
  ): Promise<void> {
    const failed = control.event === "group_failed";
    await this.append({
      type: "agent_status",
      agent_id: "control:" + planId + ":" + control.group_id,
      status: failed ? "failed" : "done",
      reason: control.event,
      orchestration: {
        schema_version: 1,
        plan_id: planId,
        version,
        actor: "kernel",
        control,
      },
    });
  }
  private groupsFor(view: OrchestrationView, planId: string): RuntimeControlGroup[] {
    const plan = own(view.plans, planId);
    if (!plan?.plan.flow) return [];
    return runtimeGroups(expandRuntimeFlow(plan.plan.flow));
  }
  private async settleRuntimeControls(view: OrchestrationView): Promise<boolean> {
    let changed = false;
    for (const plan of Object.values(view.plans)) {
      if (plan.phase !== "approved" || !plan.controls) continue;
      for (const group of this.groupsFor(view, plan.plan.plan_id)) {
        const current = own(plan.controls, group.id);
        if (!current || current.status !== "pending") continue;
        const states = Object.fromEntries(group.candidates.flatMap((candidate) =>
          candidate.task_ids.map((taskId) => [taskId, own(plan.tasks, taskId)?.phase ?? "cancelled"])));
        const decision = decideRuntimeControl(group, states);
        if (decision.status === "pending") continue;
        const candidates = group.candidates.flatMap((candidate) => candidate.task_ids).sort();
        const event: RuntimeControlEvent = decision.status === "failed"
          ? "group_failed"
          : group.strategy === "race" ? "race_won" : "quorum_reached";
        const control: RuntimeControlStamp = {
          event,
          group_id: group.id,
          strategy: group.strategy,
          quorum: group.quorum,
          candidates,
          ...(decision.winners.length > 0 ? { winners: decision.winners } : {}),
          ...(decision.cancelled.length > 0 ? { cancelled: decision.cancelled } : {}),
          ...(decision.reason ? { reason: decision.reason } : {}),
        };
        await this.controlEvent(plan.plan.plan_id, plan.plan.version, control);
        changed = true;
        for (const taskId of decision.cancelled) {
          for (const run of this.active.values()) {
            if (run.request.plan.plan_id === plan.plan.plan_id &&
                run.request.plan.version === plan.plan.version &&
                run.request.task.task_id === taskId &&
                !run.controller.signal.aborted) {
              run.controller.abort({
                kind: "runtime_control",
                group_id: group.id,
                task_id: taskId,
                reason: group.strategy === "race" || group.strategy === "any" ? "winner" : "quorum",
              } satisfies RuntimeControlAbort);
            }
          }
        }
      }
    }
    return changed;
  }
  view(): Promise<OrchestrationView> { return this.options.store.view(); }
  private async previous(requestId: string, digest: string): Promise<{ done: boolean; requested: boolean }> {
    const prior = await this.options.store.command(requestId);
    if (prior && (prior.conflicted || prior.digest !== digest)) throw new Error("request_id reused with different payload");
    if (prior?.result && prior.result.ok !== true) throw new Error(String(prior.result.error ?? "previous request failed"));
    return { done: prior?.result !== undefined, requested: prior !== undefined };
  }
  private async commandEvent(command: { request_id: string; plan_id: string; version: number; task_id?: string; action: string; run_id?: string; attempt?: number }, digest: string, stage: "request" | "result", error?: string): Promise<void> {
    const source = stage === "result"
      ? (await this.options.store.command(command.request_id))?.source_event_id ?? 0
      : own((await this.view()).plans, command.plan_id)?.source_event_id ?? 0;
    await this.append({ type: "card_action", card_id: command.plan_id, source_event_id: source,
      card_type: "orchestration", action: command.action,
      payload: { stage, digest, ...(stage === "result" ? { ok: error === undefined, ...(error ? { error } : {}) } : {}) },
      orchestration: { schema_version: 1, plan_id: command.plan_id, version: command.version, actor: "kernel", request_id: command.request_id, ...(command.task_id ? { task_id: command.task_id } : {}),
        ...(command.run_id ? { run_id: command.run_id, attempt: command.attempt } : {}) },
    });
  }
  async submit(value: unknown, requestId: string): Promise<OrchestrationView> {
    nonempty(requestId, "request_id");
    const plan = parsePlan(value);
    await this.serial(async () => {
      const digest = hash({ action: "submit_plan", plan });
      const previous = await this.previous(requestId, digest);
      if (previous.done) return;
      const view = await this.view(); const prior = own(view.plans, plan.plan_id);
      if (prior && prior.plan.version === plan.version && hash(prior.plan) !== hash(plan)) throw new Error("plan version is immutable");
      if (prior && prior.plan.version !== plan.version && plan.version !== prior.plan.version + 1) throw new Error("plan versions must increase by one");
      if (prior && prior.plan.version !== plan.version && Object.values(prior.tasks).some(t => t.run_id && !["done", "failed", "cancelled", "paused"].includes(t.phase))) throw new Error("previous plan still owns live runs");
      const cmd = { request_id: requestId, plan_id: plan.plan_id, version: plan.version, action: "submit_plan" };
      if (!previous.requested) await this.commandEvent(cmd, digest, "request");
      if (!prior || prior.plan.version !== plan.version) {
        await this.append({ type: "plan_proposed", callId: "orch:" + requestId, plan: { goal: plan.goal, files: [], orchestration: plan } });
      }
      await this.commandEvent(cmd, digest, "result");
    });
    return this.view();
  }
  async control(command: ControlCommand): Promise<OrchestrationView> {
    nonempty(command?.request_id, "request_id"); nonempty(command.plan_id, "plan_id");
    if (!ACTIONS.has(command.action) || !Number.isInteger(command.version)) throw new Error("unknown orchestration command/version");
    const digest = hash(command);
    await this.serial(async () => {
      const previous = await this.previous(command.request_id, digest);
      if (previous.done) return;
      const view = await this.view(); const plan = own(view.plans, command.plan_id);
      if (!plan || plan.plan.version !== command.version) throw new Error("unknown or stale plan version");
      // Crash window: the state event landed, the control result did not. Retrying the same
      // request id must record the result, not reject a transition that already happened.
      if (previous.requested && ["approve_plan", "reject_plan"].includes(command.action)) {
        const expected = command.action === "approve_plan" ? "approved" : "rejected";
        if (plan.phase === expected) { await this.commandEvent(command, digest, "result"); return; }
      }
      if (command.action.endsWith("_task") || ["merge_task", "reject_merge"].includes(command.action)) {
        if (!command.task_id || !own(plan.tasks, command.task_id)) throw new Error("unknown task");
      }
      if (command.action === "retry_task") {
        const t = own(plan.tasks, command.task_id!)!;
        if (!["failed", "cancelled", "needs_you"].includes(t.phase) || t.attempt >= t.task.max_attempts) throw new Error("task cannot be retried");
      }
      const phases: Partial<Record<ControlCommand["action"], string[]>> = {
        approve_plan: ["proposed"], reject_plan: ["proposed"], pause_plan: ["approved"], resume_plan: ["paused"], cancel_plan: ["proposed", "approved", "paused"],
      };
      if (phases[command.action] && !phases[command.action]!.includes(plan.phase)) throw new Error("invalid plan control transition");
      const task = command.task_id ? own(plan.tasks, command.task_id) : undefined;
      if (command.action === "signal_task") {
        nonempty(command.run_id, "run_id");
        const message = command.message;
        if (typeof message !== "string" || !message.trim() || message.length > STEERING_TEXT_MAX_CHARS) throw new Error("signal message is invalid");
        const run = this.active.get(activeKey(command.plan_id, command.version, command.task_id!));
        if (task?.phase !== "running" || run?.request.run_id !== command.run_id || run.controller.signal.aborted) throw new Error("signal requires a live matching run");
        if (!run.signals) throw new Error("backend does not accept signals");
        if (run.signals.length) throw new Error("run already has a pending signal");
        const bound = { ...command, attempt: task.attempt };
        if (!previous.requested) await this.commandEvent(bound, digest, "request");
        if (!run.signals || run.controller.signal.aborted) {
          const error = "run stopped accepting signals";
          await this.commandEvent(bound, digest, "result", error);
          throw new Error(error);
        }
        run.signals.push(message.trim());
        await this.commandEvent(bound, digest, "result");
        return;
      }
      if (command.action === "resume_task" && task?.phase !== "paused" && task?.reason !== "paused by user") throw new Error("task is not paused");
      if (["pause_task", "takeover_task", "cancel_task"].includes(command.action) && task && ["done", "failed", "cancelled"].includes(task.phase)) throw new Error("task already terminated");
      // Publication and rollback require a live retained result and explicit backend support.
      if (["merge_task", "reject_merge"].includes(command.action)) throw new Error("delivery is controlled by the verified execution queue; manual delivery is unavailable");
      if (command.action === "rollback_task" && (task?.phase !== "done" || !task.run_id || !this.options.backend.rollback)) throw new Error("verified delivered task with backend rollback support required");
      if (!previous.requested) await this.commandEvent(command, digest, "request");
      if (["cancel_plan", "cancel_task", "takeover_task", "pause_task"].includes(command.action)) {
        const targets = [...this.active.values()].filter(a => a.request.plan.plan_id === command.plan_id && a.request.plan.version === command.version && (!command.task_id || a.request.task.task_id === command.task_id));
        for (const run of targets) {
          run.controller.abort(command.action === "pause_task" ? "pause" : undefined);
        }
        // Execute never waits on this command queue: cancellation can await confirmed stop safely.
        await Promise.all(targets.map(run => run.promise));
      }
      if (command.action === "rollback_task") {
        const request: ExecutionRequest = {
          plan: structuredClone(plan.plan), task: structuredClone(task!.task), run_id: task!.run_id!, request_id: "rollback:" + task!.run_id!, signal: new AbortController().signal,
          context: { plan_goal: plan.plan.goal, plan_non_goals: plan.plan.non_goals, task_goal: task!.task.goal, task_non_goals: task!.task.non_goals,
            inputs: task!.task.inputs, write_scopes: task!.task.write_scopes, acceptance: task!.task.contract.acceptance,
            capability: plan.plan.agents.find(a => a.agent_spec_id === task!.task.agent_spec)!.capability, budget: { usd: 0 } },
        };
        try { await this.options.backend.rollback!(request); }
        catch (error) { await this.commandEvent(command, digest, "result", String(error instanceof Error ? error.message : error)); throw error; }
      }
      if (["approve_plan", "reject_plan"].includes(command.action)) {
        await this.append({ type: "plan_approved", callId: "orch:" + command.request_id, approved: command.action === "approve_plan",
          orchestration: { schema_version: 1, plan_id: command.plan_id, version: command.version, actor: "kernel", request_id: command.request_id } });
      }
      await this.commandEvent(command, digest, "result");
    });
    return this.view();
  }
  async tick(): Promise<number> {
    return this.serial(async () => {
      if (this.options.enabled !== true || this.stopped) return 0;
      const view = await this.view();
      await this.settleRuntimeControls(view);
      const current = await this.view();
      const actions = nextActions(current, { max_concurrency: this.options.backend.max_concurrency, now: Date.now() });
      let started = 0;
      for (const action of actions) {
        if (action.kind === "cancel") {
          const observedPlan = own(current.plans, action.plan_id);
          const observedTask = observedPlan ? own(observedPlan.tasks, action.task_id) : undefined;
          if (observedPlan?.phase !== "cancelled") {
            // Progress can append outside the command queue after this tick's snapshot.
            const latest = await this.view();
            const latestPlan = own(latest.plans, action.plan_id);
            const latestTask = latestPlan ? own(latestPlan.tasks, action.task_id) : undefined;
            if (!observedTask?.run_id || latestTask?.run_id !== observedTask.run_id ||
                latestTask.lease_expires_at === undefined || latestTask.lease_expires_at > Date.now() ||
                ["done", "failed", "cancelled", "paused"].includes(latestTask.phase)) continue;
          }
          let aborted = false;
          for (const run of this.active.values()) if (run.request.plan.plan_id === action.plan_id && run.request.plan.version === action.version && run.request.task.task_id === action.task_id && run.request.run_id === observedTask?.run_id) { run.controller.abort(); aborted = true; }
          if (!aborted) {
            const p = own(current.plans, action.plan_id); const t = p ? own(p.tasks, action.task_id) : undefined;
            if (t && !["done", "failed", "cancelled"].includes(t.phase)) {
              await this.append({ type: "agent_status", agent_id: t.agent_id ?? "unspawned:" + action.task_id, status: "cancelled", reason: action.reason ?? "lease expired; confirmed no live executor", orchestration: { schema_version: 1, plan_id: action.plan_id, version: action.version, task_id: action.task_id, actor: "kernel", phase: "cancelled" } });
            }
          }
          continue;
        }
        if (action.kind === "escalate") {
          const task = (() => { const p = own(current.plans, action.plan_id); return p ? own(p.tasks, action.task_id) : undefined; })();
          if (task && ["planned", "queued"].includes(task.phase)) {
            const cmd = { request_id: randomUUID(), plan_id: action.plan_id, version: action.version, task_id: action.task_id, action: "takeover_task" };
            const digest = hash(cmd); await this.commandEvent(cmd, digest, "request"); await this.commandEvent(cmd, digest, "result");
          }
          continue;
        }
        if (action.kind !== "dispatch") continue;
        const p = own(current.plans, action.plan_id); const t = p ? own(p.tasks, action.task_id) : undefined;
        if (!p || !t) continue;
        const key = activeKey(action.plan_id, action.version, action.task_id);
        if (this.active.has(key)) continue;
        const runId = randomUUID(); const controller = new AbortController();
        const request: ExecutionRequest = {
          plan: structuredClone(p.plan), task: structuredClone(t.task), run_id: runId, request_id: runId,
          context: { plan_goal: p.plan.goal, plan_non_goals: p.plan.non_goals, task_goal: t.task.goal, task_non_goals: t.task.non_goals, inputs: t.task.inputs,
            write_scopes: t.task.write_scopes, acceptance: t.task.contract.acceptance, capability: p.plan.agents.find(s => s.agent_spec_id === t.task.agent_spec)!.capability,
            budget: { usd: Math.max(0, t.task.budget.usd - t.spent_usd) },
            ...(t.progress ? { previous_progress: structuredClone(t.progress) } : {}) }, signal: controller.signal,
        };
        const startedAt = Date.now();
        const stamp: OrchestrationStamp = { schema_version: 1, plan_id: p.plan.plan_id, version: p.plan.version, task_id: t.task.task_id, run_id: runId,
          attempt: t.attempt + 1, phase: "running", actor: "kernel", request_id: runId, reserved_usd: request.context.budget.usd,
          lease_expires_at: Math.min(startedAt + ORCHESTRATION_LEASE_MS, request.task.deadline_ms ?? Infinity) };
        await this.append({ type: "agent_spawned", agent_id: "orch:" + runId, parent_event_id: p.source_event_id, mode: t.task.lane === "read" ? "read" : "write",
          task: t.task.goal, max_turns: p.plan.agents.find(s => s.agent_spec_id === t.task.agent_spec)!.max_turns, permission_mode: t.task.lane === "read" ? "read-only" : "default", resources: t.task.write_scopes, orchestration: stamp, ts: startedAt });
        const active: ActiveRun = { request, controller, promise: Promise.resolve(), ...(this.options.backend.accepts_signals ? { signals: [] } : {}) };
        this.active.set(key, active);
        active.promise = Promise.resolve().then(() => this.execute(active, stamp, startedAt)).finally(() => this.active.delete(key));
        // Prevent an unhandled rejection while a UI is polling instead of awaiting drain.
        void active.promise.catch(() => undefined);
        started++;
      }
      const controlChanged = await this.settleRuntimeControls(await this.view());
      return started + (controlChanged ? 1 : 0);
    });
  }
  private async status(stamp: OrchestrationStamp, phase: NonNullable<OrchestrationStamp["phase"]>, reason?: string, ts?: number): Promise<void> {
    await this.append({ type: "agent_status", agent_id: "orch:" + stamp.run_id,
      status: phase === "done" ? "done" : phase === "failed" ? "failed" : phase === "cancelled" ? "cancelled" : "running",
      ...(reason ? { reason } : {}), ts, orchestration: { ...stamp, actor: "kernel", phase } });
  }
  private async execute(run: ActiveRun, stamp: OrchestrationStamp, startedAt: number): Promise<void> {
    const { request } = run;
    let progressOpen = true;
    let lastRenewedAt = startedAt;
    let lastProgressAt = -Infinity;
    const heartbeat = async (progress?: ExecutionProgress): Promise<ExecutionHeartbeat> => {
      const state = () => ({ cancelled: request.signal.aborted, paused: request.signal.aborted && request.signal.reason === "pause" });
      const now = Date.now();
      if (!progressOpen || request.signal.aborted || now >= stamp.lease_expires_at!) return state();
      const details = validProgress(progress) && now - lastProgressAt >= ORCHESTRATION_HEARTBEAT_MS ? { ...progress } : undefined;
      const expiresAt = now - lastRenewedAt >= ORCHESTRATION_HEARTBEAT_MS
        ? Math.min(now + ORCHESTRATION_LEASE_MS, request.task.deadline_ms ?? Infinity) : stamp.lease_expires_at!;
      if (expiresAt === stamp.lease_expires_at && details === undefined) return state();
      if (expiresAt > stamp.lease_expires_at!) lastRenewedAt = now;
      if (details !== undefined) lastProgressAt = now;
      stamp = { ...stamp, lease_expires_at: expiresAt };
      // Do not join the command queue: cancellation waits for this executor to stop.
      await this.append({ type: "agent_status", agent_id: "orch:" + stamp.run_id, status: "running", ts: now,
        orchestration: { ...stamp, actor: "kernel", phase: "running", ...(details ? { progress: details } : {}) } });
      return state();
    };
    const backendRequest: ExecutionRequest = { ...request, heartbeat, onProgress: async (progress) => { await heartbeat(progress); } };
    let charged = 0;
    let recorded = 0;
    let backendReturned = false;
    let lateRecorded = false;
    const recordLateResult = async (): Promise<void> => {
      const reason = controlAbortReason(request.signal);
      if (!backendReturned || reason === null || lateRecorded) return;
      lateRecorded = true;
      const group = request.plan.flow
        ? runtimeGroups(expandRuntimeFlow(request.plan.flow)).find((candidate) => candidate.id === reason.group_id)
        : undefined;
      await this.controlEvent(request.plan.plan_id, request.plan.version, {
        event: "late_result_rejected",
        group_id: reason.group_id,
        strategy: group?.strategy ?? "race",
        quorum: group?.quorum ?? 1,
        candidates: group?.candidates.flatMap((candidate) => candidate.task_ids).sort() ?? [request.task.task_id],
        candidate_id: request.task.task_id,
        reason: "result arrived after the runtime group had already selected its outcome",
      });
    };
    try {
      const spec = request.plan.agents.find(s => s.agent_spec_id === request.task.agent_spec)!;
      const unsupported = this.options.backend.supports(request.task, spec);
      if (unsupported) { await this.status(stamp, "failed", unsupported); return; }
      request.signal.throwIfAborted();
      const result: ExecutionResult = await this.options.backend.execute({
        ...backendRequest,
        ...(run.signals ? { takeSignals: () => request.signal.aborted ? [] : run.signals?.splice(0) ?? [] } : {}),
      });
      delete run.signals;
      backendReturned = true;
      cost(result.spent_usd); charged += result.spent_usd;
      nonempty(result.agent_id, "producer agent_id"); nonempty(result.revision, "revision");
      if (charged > request.context.budget.usd) throw new Error("backend exceeded reserved budget");
      await recordLateResult();
      request.signal.throwIfAborted();
      // Persist the real producer identity so an independent verifier cannot impersonate it.
      await this.append({ type: "agent_result", agent_id: "orch:" + stamp.run_id, status: "done", summary: result.summary,
        artifacts: { verified: "absent", spent_usd: result.spent_usd }, usage: { inputTokens: 0, outputTokens: 0 }, tool_stats: {},
        orchestration: { ...stamp, phase: "verifying", actor: "producer", revision: result.revision, spent_usd: result.spent_usd, evidence: "absent", producer_id: result.agent_id,
          output: { artifacts: result.artifacts, evidence: result.evidence } } });
      recorded += result.spent_usd;
      const verified: VerificationResult = await this.options.backend.verify({ ...backendRequest, context: { ...request.context, budget: { usd: request.context.budget.usd - charged } } }, result);
      cost(verified.spent_usd); charged += verified.spent_usd;
      if (charged > request.context.budget.usd) throw new Error("verifier exceeded reserved budget");
      if (verified.verifier_id === result.agent_id) throw new Error("producer cannot verify its own result");
      const pass = verified.verdict === "pass" && verified.revision === result.revision && verified.checks.length === request.task.contract.acceptance.length
        && verified.checks.every(c => c.verdict === "pass" && c.detail.trim()) && request.task.contract.acceptance.every(c => verified.checks.some(v => v.id === c.id)
          && (c.kind !== "command" || verified.results?.some(r => r.command === c.run && r.ok && r.exitCode === 0 && !r.cause)));
      await this.append({ type: "verify_result", callId: "verify:" + request.run_id, agent_id: "orch:" + stamp.run_id, ok: pass, attempt: stamp.attempt!, maxAttempts: request.task.max_attempts,
        results: verified.results ?? [], orchestration: { ...stamp, actor: "verifier", phase: "verifying", verifier_id: verified.verifier_id, revision: verified.revision,
          verdict: pass ? "pass" : verified.verdict === "unverifiable" ? "unverifiable" : "fail", evidence: pass ? "verified" : "failed", checks: verified.checks, spent_usd: verified.spent_usd } });
      recorded += verified.spent_usd;
      request.signal.throwIfAborted();
      if (!pass) {
        progressOpen = false;
        const now = Date.now();
        const retry = verified.verdict === "fail" && verified.revision === result.revision && charged < request.context.budget.usd
          ? retryAt(request.task, stamp.attempt!, now) : undefined;
        await this.status(retry === undefined ? stamp : { ...stamp, retry_at: retry },
          verified.verdict === "unverifiable" ? "needs_you" : "failed", "independent verification: " + verified.verdict, now);
        return;
      }
      if (request.task.contract.effect !== "none") {
        if (!this.options.backend.deliver) { progressOpen = false; await this.status(stamp, "needs_you", "backend has no controlled delivery"); return; }
        await this.status(stamp, "merging");
        const delivered = await this.options.backend.deliver(backendRequest, result);
        if (delivered.revision !== result.revision) throw new Error("delivery revision changed after verification");
        await this.append({ type: "agent_status", agent_id: "orch:" + stamp.run_id, status: "running", orchestration: { ...stamp, actor: "delivery", phase: "merging", revision: delivered.revision } });
      }
      progressOpen = false;
      await this.status({ ...stamp, revision: result.revision }, "done");
    } catch (error) {
      delete run.signals;
      progressOpen = false;
      await recordLateResult();
      // A user/kernel cancellation has no reported cost yet; do not turn the whole remaining
      // reservation into spend (that makes a cancelled task unretryable). A real backend error
      // keeps the reservation: it may have incurred unreported provider cost.
      const paused = request.signal.aborted && request.signal.reason === "pause";
      const needsYou = error !== null && typeof error === "object" &&
        (error as { needsYou?: unknown }).needsYou === true;
      const remaining = request.signal.aborted
        ? Math.max(0, charged - recorded)
        : Math.max(0, Math.max(request.context.budget.usd, charged) - recorded);
      const phase = paused ? "paused" : request.signal.aborted ? "cancelled" : needsYou ? "needs_you" : "failed";
      await this.status(
        { ...stamp, spent_usd: remaining },
        phase,
        paused ? "paused by user" : String(error instanceof Error ? error.message : error),
      );
    }
  }
  /** Run until nothing can proceed. Blocked/needs-you tasks remain visible, not falsely completed. */
  async runUntilIdle(): Promise<OrchestrationView> {
    for (;;) {
      const started = await this.tick();
      const pending = [...this.active.values()].map(a => a.promise);
      if (this.stopped || this.options.enabled !== true) break;
      let waitMs = 1_000;
      if (!pending.length && !started) {
        const view = await this.view();
        const now = Date.now();
        const retries = Object.values(view.plans).filter(p => p.phase === "approved")
          .flatMap(p => Object.values(p.tasks)).filter(t => t.phase === "queued" && t.retry_at !== undefined);
        if (!retries.length) break;
        waitMs = Math.min(waitMs, Math.max(0, Math.min(...retries.map(t => t.retry_at!)) - now));
      }
      // Re-tick at least once a second so an expired lease can abort a hung backend.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const wake = new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); });
        await (pending.length ? Promise.race([...pending, wake]) : wake);
      } finally { clearTimeout(timer); }
    }
    return this.view();
  }
  async recover(): Promise<OrchestrationView> {
    await this.serial(async () => {
      const view = await this.view();
      for (const p of Object.values(view.plans)) for (const t of Object.values(p.tasks)) {
        if (t.run_id && ["running", "verifying", "merging"].includes(t.phase) && ![...this.active.values()].some(a => a.request.run_id === t.run_id)) {
          await this.status({ schema_version: 1, plan_id: p.plan.plan_id, version: p.plan.version, task_id: t.task.task_id, run_id: t.run_id, attempt: t.attempt }, "needs_you", "interrupted run; confirm the old executor stopped before retry");
        }
      }
    });
    return this.view();
  }
  async stop(): Promise<void> {
    this.stopped = true;
    await this.serial(async () => {
      const runs = [...this.active.values()];
      for (const run of runs) run.controller.abort();
      await Promise.all(runs.map(r => r.promise));
    });
  }
}
