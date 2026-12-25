// 派生层·运行面（纯投影）：事件流 → 相位/门/步数等运行读数。
// I3 契约：只吃 AgentEvent[]，只吐值；不读时钟、不取随机、不做 IO、不留模块级可变态。
import type { AgentEvent } from "../../../../../src/main/ipc-protocol";
import { isWorkerSubflowEvent } from "./session";
import { isRunActive, pendingClarifyOf, pendingPlanOf, runStateOf, type RunState } from "../../../../../src/agent/run-state";

export { isRunActive, pendingClarifyOf, pendingPlanOf, runStateOf };
export type { RunState };

export type RunPhase = "idle" | "thinking" | "tool" | "ask" | "clarify" | "plan";

/** 旧 RunPhase 词表 → 人读/兼容展示：唯一推导仍是 runStateOf（§7 收编）。
 *  只用于 Composer 的 `phase` 展示字段；不参与任何判定。 */
export function legacyRunPhaseOf(state: RunState): RunPhase {
  switch (state.phase) {
    case "waiting_approval": return "ask";
    case "waiting_input": return state.kind === "clarify" ? "clarify" : "plan";
    case "executing":
    case "verifying": return "tool";
    case "generating": return "thinking";
    default: return "idle";
  }
}

/** 本轮（最后一条主会话 user_message 之后）是否已有模型正文。
 *  用途：状态条不能把「正文已经开始/已经输出完、run 还在收尾」继续叫「思考中」。
 *  worker 子流正文不算（父会话唯一接收物是 agent_result）。 */
export function hasAssistantTextThisRun(events: readonly AgentEvent[]): boolean {
  let start = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (isWorkerSubflowEvent(e)) continue;
    if (e.type === "user_message") { start = i; break; }
  }
  for (let i = start; i < events.length; i++) {
    const e = events[i]!;
    if (isWorkerSubflowEvent(e)) continue;
    if (e.type === "assistant_message" && e.content.trim() !== "") return true;
    if (e.type === "assistant_delta" && e.text.trim() !== "") return true;
  }
  return false;
}

/** 状态条那一格的文案：只认 RunState（§7 收编）。不再有 Date.now 的「安静窗」判定。 */
export function runStateLabel(input: {
  state: RunState;
  stopped: boolean;
  /** 宿主事实：这一场此刻是否在跑（user_message 事件尚未到达的那一瞬用）。 */
  running: boolean;
  /** 本轮已经有模型正文（`hasAssistantTextThisRun`）。 */
  hasAnswerText: boolean;
}): string {
  if (input.stopped) return "已停止";
  switch (input.state.phase) {
    case "waiting_approval": return "等待审批";
    case "waiting_input": return input.state.kind === "clarify" ? "等待澄清" : "等待方案";
    case "executing": return "执行工具";
    case "verifying": return "验证中";
    case "generating": return input.hasAnswerText ? "生成中" : "思考中";
    case "ended": return "就绪";
    case "idle":
      if (!input.running) return "就绪";
      return input.hasAnswerText ? "收尾中" : "思考中";
  }
}

/** 步数（状态条「N 轮 · M 步」的 M）：主会话 tool_call 计数（worker 子流不计，同 projectStream 口径）。 */
export function countToolSteps(events: readonly AgentEvent[]): number {  let steps = 0;
  for (const e of events) {
    if (e.type === "tool_call" && !isWorkerSubflowEvent(e)) steps += 1;
  }
  return steps;
}

/** 本轮步数：最后一个主会话起轮消息之后的 tool_call 数；轮中插话不切轮。
 *  不能直接拿 countToolSteps（那是整条会话的累计）。工头子流程不计（与累计口径同一谓词）。 */
export function countRunSteps(events: readonly AgentEvent[]): number {
  // 找不到 user_message 时返回 0，而不是把整条会话的历史步数冒充成本轮——状态条宁可空着。
  let start = events.length;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!;
    if (event.type === "user_message" && !isWorkerSubflowEvent(event) && event.origin?.kind !== "steering") { start = i + 1; break; }
  }
  let steps = 0;
  for (let i = start; i < events.length; i += 1) {
    const e = events[i]!;
    if (e.type === "tool_call" && !isWorkerSubflowEvent(e)) steps += 1;
  }
  return steps;
}

/** 文件级回滚（v2.16）的结果提示文案（纯函数，可判卷）：还原/删除两段计数恒在；
 *  manual（轮后又被改过、取不到原件——core 拒绝静默抹掉）与 failed（越界/快照缺失）有货才显，
 *  点名路径——「看不见的降级等于没降级」。 */
export function formatRevertNotice(
  round: number,
  r: { restored: string[]; deleted: string[]; manual: { path: string; why: string }[]; failed: { path: string; error: string }[] },
): string {
  const parts = [`第 ${String(round)} 轮文件回滚：还原 ${String(r.restored.length)} 个、删除 ${String(r.deleted.length)} 个`];
  if (r.manual.length > 0) parts.push(`需手动处理 ${String(r.manual.length)} 个（${r.manual.map((m) => m.path).join("、")}）`);
  if (r.failed.length > 0) parts.push(`失败 ${String(r.failed.length)} 个（${r.failed.map((f) => f.path).join("、")}）`);
  return parts.join("；");
}
