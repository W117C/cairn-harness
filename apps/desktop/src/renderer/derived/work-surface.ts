// 创作主路径投影：进度是否可见、成品形态、验收条是否出现。
// 纯函数：不读时钟、不做 IO、不留模块级可变态。
import type { AgentEvent } from "../../../../../src/main/ipc-protocol";
import { isMainSessionTerminalEvent, isWorkerSubflowEvent } from "./session";

export type ProductKind = "webpage" | "try-run" | "unsupported" | "working";

export function progressVisible(running: boolean): boolean {
  return running === true;
}

export function productKind(
  diagnosis: { verdict: string; runKind: string | null } | null,
  hasHtml: boolean,
): ProductKind {
  if (diagnosis === null) return hasHtml ? "webpage" : "working";
  if (diagnosis.verdict === "unsupported" || diagnosis.verdict === "needs-info") return "unsupported";
  if (diagnosis.verdict === "supported" && diagnosis.runKind === "static") return "webpage";
  if (diagnosis.verdict === "supported") return "try-run";
  return "working";
}

export function showAcceptanceBar(input: {
  running: boolean;
  hasSession: boolean;
  events: readonly AgentEvent[];
}): boolean {
  if (!input.hasSession || input.running) return false;
  // 正常结束也可能只是纯聊天或上游的重试提示，验收必须有本轮产物。
  let done = false;
  for (let i = input.events.length - 1; i >= 0; i--) {
    const e = input.events[i]!;
    if (isWorkerSubflowEvent(e)) continue;
    if (e.type === "user_message" && e.origin?.kind !== "steering") break;
    if (e.type === "agent_status" && isMainSessionTerminalEvent(e)) {
      if (done || e.status !== "done") return false;
      done = true;
    }
    if (done && e.type === "tool_result" && e.ok &&
        (e.change !== undefined || e.artifact !== undefined || (e.changedPaths?.length ?? 0) > 0)) return true;
  }
  return false;
}

/** 已有网页仍可预览，文件夹诊断失败只在导入卡上提示。 */
export function showWorkProductBar(kind: ProductKind, acceptVisible: boolean): boolean {
  if (kind === "webpage" || kind === "try-run") return true;
  return acceptVisible;
}

/** 当前会话最后一次团队派发；后续普通用户消息会收起拍板条。 */
export function lastTeamDispatchOf(events: readonly AgentEvent[]): { handle: string; teamId: string } | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type !== "user_message") continue;
    if (e.origin?.kind === "steering") continue;
    if (e.origin?.kind === "bot_dispatch" && typeof e.origin.teamId === "string" && e.origin.teamId !== "") {
      const handle = typeof e.origin.handle === "string" && e.origin.handle !== "" ? e.origin.handle : e.origin.teamId;
      return { handle, teamId: e.origin.teamId };
    }
    return null;
  }
  return null;
}

export type TeamActivityLine = { who: string; what: string };

function clipActivity(text: string): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  return trimmed.length <= 80 ? trimmed : trimmed.slice(0, 80);
}

/** 当前团队派发之后谁做了什么：负责人发言、派出成员、成员收束。普通续聊后为空。 */
export function teamActivityOf(events: readonly AgentEvent[]): TeamActivityLine[] {
  const team = lastTeamDispatchOf(events);
  if (team === null) return [];
  let start = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type !== "user_message") continue;
    if (e.origin?.kind === "steering") continue;
    if (e.origin?.kind === "bot_dispatch" && e.origin.teamId === team.teamId) {
      start = i;
      break;
    }
    break;
  }
  if (start < 0) return [];
  const names = new Map<string, string>();
  const lines: TeamActivityLine[] = [];
  for (let i = start + 1; i < events.length; i++) {
    const e = events[i]!;
    if (e.type === "assistant_message" && ((e as { agent_id?: string }).agent_id === undefined || (e as { agent_id?: string }).agent_id === "")) {
      const what = clipActivity(e.content);
      if (what !== "") lines.push({ who: team.handle + " 负责人", what });
      continue;
    }
    if (e.type === "agent_spawned") {
      const who = typeof e.role === "string" && e.role !== "" ? e.role : e.agent_id;
      names.set(e.agent_id, who);
      lines.push({ who, what: "接手：" + clipActivity(e.task) });
      continue;
    }
    if (e.type === "agent_message" && e.kind === "report") {
      const who = names.get(e.agent_id) ?? e.agent_id;
      const what = clipActivity(e.text);
      if (what !== "") lines.push({ who, what });
      continue;
    }
    if (e.type === "agent_result") {
      const who = names.get(e.agent_id) ?? e.agent_id;
      const what = clipActivity(e.summary);
      if (what !== "") lines.push({ who, what: (e.status === "failed" ? "未完成：" : "结果：") + what });
      continue;
    }
    if (e.type === "agent_status" && typeof e.agent_id === "string" && e.agent_id !== "") {
      if (e.status === "done" || e.status === "failed" || e.status === "cancelled") {
        const who = names.get(e.agent_id) ?? e.agent_id;
        const label = e.status === "done" ? "已完成" : e.status === "failed" ? "未完成" : "已停止";
        lines.push({ who, what: label });
      }
    }
  }
  return lines;
}
