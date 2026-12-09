// 会话日志的进程内运行态。sessions.ts 与 agent-runner.ts 共用这里的占用登记和授权生命周期。
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { AutonomySession } from "../permissions/autonomy";
import type { AskGate } from "./ask-gate";

const liveRunPaths = new Set<string>();
const mutatingPaths = new Set<string>();
type ApprovalMemory = Pick<AutonomySession, "sessionScopes" | "consecutiveAutoApprovals" | "breakerTripped">;
const approvalsByLogPath = new Map<string, { identity: string; workspace: string; gate: AskGate; memory: ApprovalMemory }>();

/** 连续消息复用用户授权，仍为每轮重新加载规则和风险条件。日志被替换后旧授权失效。 */
export async function bindSessionApprovals(
  logPath: string,
  workspace: string,
  gate: AskGate,
  autonomy: AutonomySession,
): Promise<(() => void) | undefined> {
  const path = resolve(logPath);
  const file = await stat(path, { bigint: true }).catch(() => undefined);
  if (!file?.isFile()) {
    approvalsByLogPath.delete(path);
    return undefined;
  }

  const identity = `${file.dev}:${file.ino}:${file.birthtimeNs}`;
  const root = resolve(workspace);
  const previous = approvalsByLogPath.get(path);
  if (previous?.identity === identity && previous.workspace === root && previous.gate === gate) {
    Object.assign(autonomy, previous.memory);
  } else {
    approvalsByLogPath.delete(path);
  }

  return () => {
    const { sessionScopes, consecutiveAutoApprovals, breakerTripped } = autonomy;
    if (sessionScopes.size === 0) return;
    approvalsByLogPath.set(path, { identity, workspace: root, gate, memory: { sessionScopes, consecutiveAutoApprovals, breakerTripped } });
  };
}

/** 「这条会话日志正被占用」：run 在跑，或正被删除/重命名。 */
export function isSessionLogBusy(logPath: string): boolean {
  const key = resolve(logPath);
  return liveRunPaths.has(key) || mutatingPaths.has(key);
}

export function markSessionRunLive(logPath: string): void {
  liveRunPaths.add(resolve(logPath));
}

export function unmarkSessionRunLive(logPath: string): void {
  liveRunPaths.delete(resolve(logPath));
}

/** 删除/重命名窗口：读事件、写事件、起跑都要让路（否则写到已 unlink 的 inode）。 */
export function markSessionMutating(logPath: string): void {
  const path = resolve(logPath);
  mutatingPaths.add(path);
  approvalsByLogPath.delete(path);
}

export function unmarkSessionMutating(logPath: string): void {
  mutatingPaths.delete(resolve(logPath));
}
