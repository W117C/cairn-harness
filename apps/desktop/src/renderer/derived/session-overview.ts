import type { AgentEvent } from "../../../../../src/main/ipc-protocol";
import { changedFilesOf } from "./context-data";
import { todoProjection, type TodoProjection } from "./todo";

export interface OverviewFile {
  path: string;
  name: string;
  dir: string;
  change: "created" | "modified" | "unknown";
  snapshotId?: string;
  round: number;
}

export interface SessionOverview {
  files: OverviewFile[];
  subagentCount: number;
  skillsUsed: string[];
  toolCallCount: number;
  durationSec: number;
  todos: TodoProjection | null;
  progressPct: number | null;
}

/** 从事件流投影会话「概览」工作区所需的全部事实指标（纯函数，零 IO/时钟）。 */
export function projectSessionOverview(
  events: readonly AgentEvent[],
  liveElapsedSec: number,
  running: boolean,
): SessionOverview {
  const files: OverviewFile[] = changedFilesOf(events).map((f) => {
    const slash = f.path.lastIndexOf("/");
    return {
      path: f.path,
      name: slash >= 0 ? f.path.slice(slash + 1) : f.path,
      dir: slash > 0 ? f.path.slice(0, slash) : "",
      change: f.change,
      round: f.round,
      ...(f.snapshotId !== undefined ? { snapshotId: f.snapshotId } : {}),
    };
  });

  const agentIds = new Set<string>();
  let anonymousAgents = 0;
  const skillsUsed: string[] = [];
  const seenSkills = new Set<string>();
  let toolCallCount = 0;
  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = Number.NEGATIVE_INFINITY;

  for (const e of events) {
    const ts = (e as { ts?: number }).ts;
    if (typeof ts === "number" && Number.isFinite(ts) && ts > 0) {
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }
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
    } else if (e.type === "tool_call") {
      toolCallCount += 1;
    }
  }

  const todos = todoProjection(events);
  const progressPct = todos !== null && todos.total > 0
    ? Math.round((todos.done / todos.total) * 100)
    : null;
  const spanSec = Number.isFinite(minTs) && Number.isFinite(maxTs) && maxTs > minTs
    ? Math.max(0, Math.round((maxTs - minTs) / 1000))
    : 0;
  const durationSec = running && liveElapsedSec > 0 ? Math.round(liveElapsedSec) : spanSec;

  return {
    files,
    subagentCount: agentIds.size + anonymousAgents,
    skillsUsed,
    toolCallCount,
    durationSec,
    todos,
    progressPct,
  };
}
