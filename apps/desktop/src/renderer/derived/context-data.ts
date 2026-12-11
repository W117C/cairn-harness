// Context 的纯数据投影：方案与跨轮改动只保留一份事实源。
import type { AgentEvent } from "../../../../../src/main/ipc-protocol";
import { turnChanges } from "./trail";

export interface PlanPaneItem {
  callId: string;
  goal: string;
  files: { action: string; path: string; summary: string }[];
  approach?: string;
  verify?: { lint?: string; test?: string };
  state: "pending" | "approved" | "rejected";
  ts?: number;
}

/** 全部方案（提交顺序）+ 决议配对；孤儿决议不编条目。 */
export function projectPlans(events: readonly AgentEvent[]): PlanPaneItem[] {
  const out: PlanPaneItem[] = [];
  const byCall = new Map<string, PlanPaneItem>();
  for (const e of events) {
    if (e.type === "plan_proposed") {
      const plan = (e as { plan: { goal: string; files: { action: string; path: string; summary: string }[]; approach?: string; verify?: { lint?: string; test?: string } } }).plan;
      const item: PlanPaneItem = {
        callId: (e as { callId: string }).callId,
        goal: plan.goal,
        files: plan.files.map((f) => ({ action: f.action, path: f.path, summary: f.summary })),
        state: "pending",
        ...(plan.approach !== undefined ? { approach: plan.approach } : {}),
        ...(plan.verify !== undefined ? { verify: plan.verify } : {}),
        ...((e as { ts?: number }).ts !== undefined ? { ts: (e as { ts?: number }).ts } : {}),
      };
      out.push(item);
      byCall.set(item.callId, item);
    } else if (e.type === "plan_approved") {
      const callId = (e as { callId: string }).callId;
      const item = byCall.get(callId);
      if (item !== undefined) item.state = (e as { approved: boolean }).approved ? "approved" : "rejected";
    }
  }
  return out;
}

/** 全轮写工具改动的跨轮去重：同一文件取最新轮次与快照，顺序保持首现序。 */
export function changedFilesOf(events: readonly AgentEvent[]): Array<{
  path: string;
  change: "created" | "modified" | "unknown";
  snapshotId?: string;
  round: number;
}> {
  const byPath = new Map<string, { path: string; change: "created" | "modified" | "unknown"; snapshotId?: string; round: number }>();
  const order: string[] = [];
  for (const t of turnChanges(events)) {
    for (const f of t.files) {
      if (!byPath.has(f.path)) order.push(f.path);
      byPath.set(f.path, { path: f.path, change: f.change, round: t.round, ...(f.snapshotId !== undefined ? { snapshotId: f.snapshotId } : {}) });
    }
  }
  return order.map((p) => byPath.get(p)!);
}

export interface SessionActivitySummary {
  subagentCount: number;
  skillsUsed: string[];
}

/** 从事件流投影会话的技能调用与子 Agent 计数（纯函数，详情弹窗「环境」页消费）。 */
export function sessionActivitySummary(events: readonly AgentEvent[]): SessionActivitySummary {
  const agentIds = new Set<string>();
  let anonymousAgents = 0;
  const skillsUsed: string[] = [];
  const seenSkills = new Set<string>();
  for (const e of events) {
    if (e.type === "agent_spawned") {
      const id = (e as { agent_id?: string }).agent_id;
      if (typeof id === "string" && id !== "") agentIds.add(id);
      else anonymousAgents += 1;
    } else if (e.type === "user_message") {
      const invoke = (e as { skill?: { invoke?: string } }).skill?.invoke?.trim();
      if (invoke !== undefined && invoke !== "" && !seenSkills.has(invoke)) {
        seenSkills.add(invoke);
        skillsUsed.push(invoke);
      }
    }
  }
  return { subagentCount: agentIds.size + anonymousAgents, skillsUsed };
}
