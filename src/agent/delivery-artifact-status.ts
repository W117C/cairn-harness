import { lstat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { isSensitivePath } from "../sensitive-paths";
import { resolveInWorkspace, resolveWorkspaceReadPath } from "../tools/base";

const LABEL = "delivery-budget";

export type DeliveryArtifactState = "present-non-empty" | "empty" | "missing" | "unknown";

export interface DeliveryArtifactStatus {
  path: string;
  state: DeliveryArtifactState;
  bytes?: number;
}

function relativeForCompare(workspace: string, path: string): string {
  return relative(resolve(workspace), path).split(sep).join("/");
}

function unknown(path: string): DeliveryArtifactStatus {
  return { path, state: "unknown" };
}

/** Metadata-only check. It never opens the candidate, never follows a link, and
 * reports every blocked/racing/unsupported case as unknown rather than guessing. */
export async function inspectDeliveryArtifact(
  workspace: string,
  path: string,
): Promise<DeliveryArtifactStatus> {
  if (isSensitivePath(path, true)) return unknown(path);

  let abs: string;
  try {
    abs = resolveInWorkspace(workspace, path, LABEL);
  } catch {
    return unknown(path);
  }

  try {
    const landed = await resolveWorkspaceReadPath(workspace, abs, LABEL);
    if (landed.rel.split(sep).join("/") !== relativeForCompare(workspace, abs)) {
      return unknown(path);
    }
    const info = await lstat(abs);
    if (info.isSymbolicLink() || !info.isFile()) return unknown(path);
    return info.size === 0
      ? { path, state: "empty", bytes: 0 }
      : { path, state: "present-non-empty", bytes: info.size };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR"
      ? { path, state: "missing" }
      : unknown(path);
  }
}

export async function inspectDeliveryArtifacts(
  workspace: string,
  paths: readonly string[],
): Promise<DeliveryArtifactStatus[]> {
  return await Promise.all(paths.map((path) => inspectDeliveryArtifact(workspace, path)));
}

function describeArtifact(status: DeliveryArtifactStatus): string {
  const label = status.state === "present-non-empty"
    ? "存在且非空" + (status.bytes === undefined ? "" : "，" + String(status.bytes) + " bytes")
    : status.state === "empty"
      ? "空文件，0 bytes"
      : status.state === "missing"
        ? "未找到"
        : "无法确认";
  return status.path + "（" + label + "）";
}

function compactArtifactState(state: DeliveryArtifactState): string {
  return state === "present-non-empty"
    ? "存在且非空"
    : state === "empty"
      ? "空文件"
      : state === "missing"
        ? "未找到"
        : "无法确认";
}

export function formatDeliveryArtifactStatusSequence(
  statuses: readonly DeliveryArtifactStatus[],
): string {
  return statuses.map((status) => compactArtifactState(status.state)).join("、");
}

export function formatDeliveryArtifactStatuses(
  statuses: readonly DeliveryArtifactStatus[],
): string {
  if (statuses.length === 0) return "";
  return "交付文件核对：" + statuses.map(describeArtifact).join("、")
    + "。存在且非空只表示当前磁盘状态，不代表本轮创建或内容验收通过。";
}
