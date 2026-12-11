// goal 面（M3a/§12.3 的续跑判据与目标写入面）——拆分面（同 provider-key-inject 先例）：实现从
// agent-runner.ts 搬来本轻模块，装配根按原路径继续导出，调用方零改动。
// 本模块不反向依赖装配根：它需要装配根的两处活状态（事件推送、价键派生），由装配根启动时
// `setGoalHandlerDeps` 注入（同 settings-handlers 的 `setSettingsHostDeps` 形态）。
import { createEventLog, replay, type AgentEvent, type GoalTurnOrigin, type VerifyDeclaration } from "../events";
import type { ReplaySnapshot } from "../events/log";
import { goalReminder, goalStopDecision, goalWindowSpend, parseGoalSpec, projectGoal, type GoalView } from "../agent/goal";
import { goalDriftBlockReason } from "../agent/goal-drift";
import { hasWorkerAttribution } from "../agent/context";
import { traceGoal } from "../agent/goal-trace";
import type { LoopOptions } from "../agent/loop";
import { scanStreamEvent } from "../agent/worker-projection";
import { isConclusiveVerification } from "../agent/worker-report";
import { captureWorkspaceRevision } from "../agent/workspace-revision";
import { verifyVersionIssue } from "../agent/verify";
import { resolveVerifyConfig } from "../agent/verify-plan";
import type { MainModelSelection } from "./provider-runtime";
import { pathOf } from "./sessions";
import { resolveSessionRoot } from "./session-handlers";
import { store } from "./settings-handlers";

export interface GoalHandlerDeps {
  /** 事件推给壳（`hooks.onEvent` 的活转发：钩子可在首场 run 之后才注册/取消注册）。 */
  onEvent: (e: AgentEvent, logPath?: string) => void;
  /** 价键派生（与拨号同一个数；定义住装配根，避免装配根 ↔ 轻模块成环）。 */
  budgetPriceKeyOf: (selection: MainModelSelection) => string;
}

let deps: GoalHandlerDeps | null = null;
/** 装配根启动时注入（可重入：判卷 `vi.resetModules` 重组时按新装配根重注）。 */
export function setGoalHandlerDeps(d: GoalHandlerDeps): void {
  deps = d;
}
function D(): GoalHandlerDeps {
  if (!deps) throw new Error("goal-handlers: 装配根未注入依赖（唯一入口 setGoalHandlerDeps）");
  return deps;
}

/** goal 事件的唯一出口：落流 + 推事件（带 session_id）。
 *  为什么必须有这个 helper：渲染层按 `e.session_id !== real.id` 把不可归因的事件丢掉，
 *  所以少了这个标记就是「JSONL 里有、live 界面上没有」——用户看不见"为什么不跑了"，
 *  而 replay 又看得见（两路不一致，正是本仓点名的形状）。三处 goal 写入点共用一份。 */
export async function emitGoalEvent(logPath: string, sessionId: string | undefined, ev: AgentEvent): Promise<void> {
  await createEventLog(logPath).append(ev);
  D().onEvent(sessionId !== undefined ? ({ ...ev, session_id: sessionId } as AgentEvent) : ev, logPath);
}

/** run 中途抛错时补的那一条 `goal_stopped`（异常收场也是「不跑了」，也得让用户看得见）。
 *  为什么必须有它：续跑判据 `goalNextTurn` 长在 `handleAgentRun` 的圈里、在 `runAgent` **外面**，
 *  异常一冒头就整圈跳过它 ⇒ 盘上一条停止都没有，而芯片读的是 `projectGoal` 投影 ⇒ 界面继续说「续跑中」，
 *  实际那条 run 已经死了（把没发生的事报成在发生，与「不可知不许当免费」同一条纪律）。
 *  停没停一律现读投影（与被量的对象同一个函数），不在这里另算一份「我觉得它停了」。 */
export async function emitGoalStoppedOnThrow(logPath: string, sessionId: string | undefined, err: unknown): Promise<void> {
  // 会话日志一行都没落过 ⇒ replay 会 ENOENT。那是「这一场没有目标」，不是文件错误（同 handleGoalSet 的口径）。
  const events = await replay(logPath).catch((e: unknown) => {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return [] as AgentEvent[];
    throw e;
  });
  const view = projectGoal(events);
  if (view === null || view.stopped !== null) return; // 没设过目标 / 已经停过 ⇒ 逐字零行为
  const reason =
    "run 中途抛错，没走到续跑判据 ⇒ goal 自动续跑已停（这一轮不会再跑，界面上不许再显示「续跑中」）：" +
    (err instanceof Error ? err.message : String(err));
  await emitGoalEvent(logPath, sessionId, scanStreamEvent(
    { type: "goal_stopped", reason, turn: view.turn, evidence: view.evidence },
  ));
}

interface GoalRunAddress {
  logPath: string;
  sessionId?: string;
  unattended?: boolean;
}

async function recordGoalHold(args: GoalRunAddress, view: GoalView, reason: string, stop = false): Promise<void> {
  const event: AgentEvent = stop || args.unattended
    ? { type: "goal_stopped", reason, turn: view.turn, evidence: view.evidence }
    : { type: "goal_paused", reason, turn: view.turn };
  await emitGoalEvent(args.logPath, args.sessionId, scanStreamEvent(event));
}

/** Only explicit changes to an active user goal need a fresh read of the event log. */
export function createGoalDriftGuard(
  args: GoalRunAddress,
  onBlocked: () => void,
): NonNullable<LoopOptions["goalDriftGuard"]> {
  return async (text) => {
    if (goalDriftBlockReason(text) === null) return null;
    const events = await replay(args.logPath);
    const trace = traceGoal(events);
    if (trace === null || trace.paused !== null || trace.stopped !== null) return null;
    let userMessage: string | undefined;
    for (let index = events.length - 1; index > trace.at; index--) {
      const event = events[index]!;
      if (event.type !== "user_message" || hasWorkerAttribution(event)) continue;
      if (event.origin !== undefined && event.origin.kind !== "steering") continue;
      userMessage = event.content;
      break;
    }
    const reason = goalDriftBlockReason(text, trace.spec.objective, userMessage);
    if (reason === null) return null;
    return {
      reason,
      async record() {
        onBlocked();
        const now = await replay(args.logPath);
        const view = projectGoal(now);
        // A user can update the goal while the tool receipt is being recorded.
        if (view === null || view.paused !== null || view.stopped !== null || now.length - view.window.length - 1 !== trace.at) return;
        const outcome = args.unattended ? "。无人值守，已停止自动续跑。" : "。已暂停，等待用户确认。";
        await recordGoalHold(args, view, reason + outcome);
      },
    };
  };
}

interface GoalVerificationAddress {
  workspace: string;
  verifyDeclaration?: VerifyDeclaration;
  signal?: AbortSignal;
}

function lastGoalVerification(view: GoalView) {
  for (let index = view.window.length - 1; index >= 0; index--) {
    const event = view.window[index]!;
    if (!hasWorkerAttribution(event) && isConclusiveVerification(event)) return event;
  }
  return undefined;
}

/** 异常退出先记为可能写入。开启自动验收时，只因已证实的版本变化补验旧的通过结果。 */
export async function workspaceChangedSinceGoalVerification(
  logPath: string, workspace: string, signal?: AbortSignal,
): Promise<boolean> {
  const view = await goalViewOf(logPath);
  if (view === null || view.paused !== null || view.stopped !== null || signal?.aborted) return false;
  const previous = lastGoalVerification(view);
  if (previous?.ok !== true || previous.versionEvidence?.kind !== "bound") return false;
  const current = await captureWorkspaceRevision(workspace, signal);
  return current.kind === "captured" && current.digest !== previous.versionEvidence.workspaceRevision;
}

/** 一次 run 收束后决定是否再跑一轮。预算检查只控制下一轮。 */
export async function goalNextTurn(args: GoalRunAddress & GoalVerificationAddress & {
  aborted: () => boolean;
  runModel: MainModelSelection;
  snapshot?: ReplaySnapshot;
}): Promise<{ message: string; origin: GoalTurnOrigin } | null> {
  if (args.aborted()) return null;
  const events = args.snapshot && await args.snapshot.unchanged(args.logPath)
    ? args.snapshot.events : await replay(args.logPath);
  if (args.aborted()) return null;
  let view = projectGoal(events);
  if (view === null || view.stopped !== null || view.paused !== null) return null;

  let versionIssue: string | null = null;
  if (view.evidence === "verified" || view.evidence === "stale") {
    versionIssue = await verifyVersionIssue(args.workspace, lastGoalVerification(view)?.versionEvidence,
      () => resolveVerifyConfig(args.workspace, args.verifyDeclaration), args.signal);
    if (args.aborted()) return null;

    const latestEvents = await replay(args.logPath);
    if (args.aborted()) return null;
    const latest = projectGoal(latestEvents);
    const goalIndex = events.length - view.window.length;
    if (latest === null || latest.paused !== null || latest.stopped !== null ||
        latestEvents.length - latest.window.length !== goalIndex) return null;
    // A concurrent merge after the snapshot can invalidate the result we just read.
    if (latestEvents.slice(events.length).some((event) =>
      event.type === "tool_result" && event.workspaceEffect === "parent-changed")) {
      versionIssue = "核对验收版本时主工作区已有新合并，请重新验收";
    }
    view = { ...latest, evidence: versionIssue === null ? "verified" : "stale" };
  }

  const model = D().budgetPriceKeyOf(args.runModel);
  const cost = goalWindowSpend(view.window, model);
  const decision = goalStopDecision({
    ...cost,
    turn: view.turn,
    spec: view.spec,
    evidence: view.evidence,
    wrote: view.wrote,
    truncated: view.truncated,
  });
  if (decision.kind === "done") return null;
  if (versionIssue !== null && decision.kind === "continue") {
    const outcome = args.unattended ? "。无人值守，已停止自动续跑。" : "。已暂停自动续跑。";
    await recordGoalHold(args, view, versionIssue + outcome);
    return null;
  }
  if (decision.kind === "pause") {
    const outcome = args.unattended ? "。无人值守，已停止自动续跑。" : "。已暂停自动续跑。";
    const reason = decision.reason + (versionIssue === null ? "" : "。" + versionIssue) + outcome;
    await recordGoalHold(args, view, reason);
    return null;
  }
  if (args.unattended) {
    await recordGoalHold(args, view,
      "无人值守 run 不自动续跑：这条路上审批一律 fail-closed 拒 ⇒ 写不了盘、验不出绿，续跑只会白烧钱；" +
      "goal 模式请在有人盯着的会话里用（同一个目标，交互 run 会照常续）");
    return null;
  }
  if (decision.kind === "stop") {
    await recordGoalHold(args, view, decision.reason, true);
    return null;
  }
  const turn = view.turn + 1;
  const { spentUsd, unbookedWorkers, priceCalibrated } = cost;
  return {
    message: goalReminder(view.spec, turn, spentUsd, view.evidence, decision.hint, unbookedWorkers, priceCalibrated),
    origin: { kind: "goal", turn, max_turns: view.spec.maxTurns },
  };
}

/** 读会话当前目标态（ENOENT 容忍：日志一行都没落过 = 没有目标，不是文件错误；其余错误照常抛出可见）。
 *  clear / pause / resume 三个写入面共用这一份口径，避免各写一遍「ENOENT 算不算没有目标」。 */
async function goalViewOf(logPath: string): Promise<GoalView | null> {
  const events = await replay(logPath).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [] as AgentEvent[];
    throw err;
  });
  return projectGoal(events);
}

/** IPC "agent:goal-set"：给某个会话设定/改设目标，或清除它（goal 模式的唯一写入面）。
 *  与在途 run 并发时只做一件事——追加一条 goal_set；续跑判据在 run 结束时才读它，所以中途改设
 *  会自然从下一轮生效（不改写在飞的 run，也不锁住输入框）。
 *  `clear` 不开新事件也不开通道：停 = 追加一条带理由的 `goal_stopped`，而「停过的目标不许被
 *  用户下一条消息复活」这条语义已经有锚点守着，清除于是天然复用终态面。
 *  `pause` / `resume`（v2.16）走各自的新事件：挂起 ≠ 停止（挂起可恢复、窗口与轮次全留），
 *  所以不能复用 `goal_stopped`——那会退化成「清除」，把暂停变成不可逆。 */
export async function handleGoalSet(req: {
  sessionId?: string;
  /** 显式会话目录（桌面按目标工作区算，与 `handleCompact` 同口径）；缺省按会话归属解析。 */
  sessionsRoot?: string;
  objective?: unknown;
  maxTurns?: unknown;
  maxUsd?: unknown;
  clear?: unknown;
  pause?: unknown;
  resume?: unknown;
}): Promise<{ ok: boolean; error?: string; clamped?: string[] }> {
  try {
    const sessionId = req.sessionId ?? (await store().get()).currentSession;
    if (typeof sessionId !== "string" || sessionId === "") return { ok: false, error: "没有当前会话，目标无处可挂" };
    // 目标必须落进**这个会话自己的**日志：显式根优先，否则问会话归属解析器，不读单例根。
    // 单例根 = 启动时的 activeWorkspace；多工作区下它会把项目会话的 `goal_set` 写进默认工作区
    // ⇒ 侧栏多一个幽灵会话，而真会话从未被武装（续跑判据读的是真会话，live 事件却按 id 归给了
    // 真会话 ⇒ 界面说「续跑中」、盘上没目标，正是本仓点名的两路不一致）。
    const explicit = typeof req.sessionsRoot === "string" && req.sessionsRoot !== "" ? req.sessionsRoot : null;
    const dir = explicit ?? await resolveSessionRoot(sessionId);
    if (dir === null) return { ok: false, error: `会话不存在或归属未知，目标无处可挂：${sessionId}` };
    const logPath = pathOf(dir, sessionId);
    if (req.clear === true) {
      const view = await goalViewOf(logPath);
      if (view === null) return { ok: false, error: "这个会话没有设过目标 ⇒ 无可清除（不补记空停止）" };
      if (view.stopped !== null) return { ok: true }; // 已停：幂等返回，不再落第二条停止
      const stopped: AgentEvent = {
        type: "goal_stopped",
        reason: "用户清除目标 ⇒ 不再自动续跑（还要接着跑就重新设一个目标）",
        turn: view.turn,
        evidence: view.evidence,
      };
      await emitGoalEvent(logPath, sessionId, stopped);
      return { ok: true };
    }
    if (req.pause === true) {
      const view = await goalViewOf(logPath);
      if (view === null) return { ok: false, error: "这个会话没有设过目标 ⇒ 无可暂停" };
      if (view.stopped !== null) return { ok: false, error: "目标已停止（终态）⇒ 不能暂停；要接着跑请改设目标" };
      if (view.paused !== null) return { ok: true }; // 幂等：已挂起就不再补记第二条
      await emitGoalEvent(logPath, sessionId, {
        type: "goal_paused",
        reason: "用户暂停目标 ⇒ 自动续跑停手（目标仍武装，恢复后从原样接着跑）",
        turn: view.turn,
      });
      return { ok: true };
    }
    if (req.resume === true) {
      const view = await goalViewOf(logPath);
      if (view === null) return { ok: false, error: "这个会话没有设过目标 ⇒ 无可恢复" };
      if (view.stopped !== null) return { ok: false, error: "目标已停止（终态）⇒ 不能恢复；要接着跑请改设目标" };
      if (view.paused === null) return { ok: false, error: "目标没有被暂停 ⇒ 无需恢复（不补记事假事件）" };
      await emitGoalEvent(logPath, sessionId, { type: "goal_resumed", turn: view.turn });
      return { ok: true };
    }
    const parsed = parseGoalSpec({ objective: req.objective, maxTurns: req.maxTurns, maxUsd: req.maxUsd });
    if (parsed.spec === null) return { ok: false, error: parsed.errors.join("；") };
    const ev: AgentEvent = {
      type: "goal_set",
      objective: parsed.spec.objective,
      max_turns: parsed.spec.maxTurns,
      max_usd: parsed.spec.maxUsd,
    };
    await emitGoalEvent(logPath, sessionId, ev);
    return { ok: true, ...(parsed.clamped.length > 0 ? { clamped: parsed.clamped } : {}) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
