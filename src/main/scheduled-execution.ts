import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic-write";
import { isRecord } from "../is-record";
import { executorLiveness, localExecutorIdentity, processIdentityKey, type ProcessIdentity } from "../process-identity";
import type { ProcessLiveness } from "../process-liveness";
import type { AutomationDefinition } from "./automations";

export interface ScheduledExecution {
  version: 1;
  occurrenceKey: string;
  sessionId: string;
  phase: "queued" | "started" | "settled";
  owner: ProcessIdentity | null;
  definitionFingerprint: string;
  sessionFingerprint: string;
}

export type ExecutionObservation =
  | { kind: "queued" | "running" | "possibly-executed" | "unknown" }
  | { kind: "not-started"; execution: ScheduledExecution };

const fingerprint = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const isFingerprint = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);

export function scheduledOccurrenceFingerprint(key: string): string {
  return fingerprint(key);
}

const executionDir = (dataDir: string) => join(dataDir, "automation-execution");
const executionFile = (key: string) => scheduledOccurrenceFingerprint(key) + ".json";
const executionPath = (dataDir: string, key: string) => join(executionDir(dataDir), executionFile(key));

export function scheduledDefinitionFingerprint(def: AutomationDefinition): string {
  const { nextRunAt: _derived, ...definition } = def;
  return fingerprint(JSON.stringify(definition));
}

/** Reuse a prepared session only while it is the same untouched log. */
export async function preparedSessionFingerprint(path: string): Promise<string | null> {
  try {
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size < 1 || info.size > 64 * 1024) return null;
      const buffer = Buffer.alloc(info.size + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== info.size) return null;
      return fingerprint(JSON.stringify([info.dev, info.ino, info.birthtimeMs, fingerprint(buffer.subarray(0, bytesRead))]));
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

export async function readScheduledExecution(dataDir: string, key: string): Promise<ScheduledExecution | null> {
  try {
    const value = parseScheduledExecution(await readFile(executionPath(dataDir, key), "utf8"));
    return value?.occurrenceKey === key ? value : null;
  } catch {
    return null;
  }
}

function parseScheduledExecution(text: string): ScheduledExecution | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (!isRecord(value) || value.version !== 1 || typeof value.occurrenceKey !== "string" || typeof value.sessionId !== "string" ||
      (value.phase !== "queued" && value.phase !== "started" && value.phase !== "settled") ||
      (value.owner !== null && processIdentityKey(value.owner) === null) ||
      !isFingerprint(value.definitionFingerprint) || !isFingerprint(value.sessionFingerprint)) return null;
  return value as unknown as ScheduledExecution;
}

export interface ScheduledOccupancy {
  state: "queued" | "running";
  owner: "alive" | "unknown";
}

/** Verify each owner once per read. Unverifiable owners still reserve a slot. */
export async function readScheduledOccupancy(dataDir: string): Promise<Map<string, ScheduledOccupancy>> {
  const dir = executionDir(dataDir);
  const occupied = new Map<string, ScheduledOccupancy>();
  const files = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  if (files.length === 0) return occupied;
  const self = processIdentityKey(await localExecutorIdentity());
  const liveness = new Map<string, ProcessLiveness>();
  if (self !== null) liveness.set(self, "alive");
  for (const name of files) {
    if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue;
    const text = await readFile(join(dir, name), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null; // An executor has just released its slot.
      throw error;
    });
    if (text === null) continue;
    const execution = parseScheduledExecution(text);
    if (execution === null || executionFile(execution.occurrenceKey) !== name) throw new Error(`定时任务运行记录损坏：${name}`);
    if (execution.phase === "settled") continue;
    let owner: ProcessLiveness = "unknown";
    if (execution.owner !== null) {
      const identity = processIdentityKey(execution.owner)!;
      owner = liveness.get(identity) ?? await executorLiveness(execution.owner);
      liveness.set(identity, owner);
    }
    if (owner !== "dead") {
      occupied.set(execution.occurrenceKey, { state: execution.phase === "queued" ? "queued" : "running", owner });
    }
  }
  return occupied;
}

async function syncPath(path: string, flags: "r" | "r+"): Promise<void> {
  const file = await open(path, flags);
  try { await file.sync(); } finally { await file.close(); }
}

/** Both the phase and its directory entry must be written before calling the executor. */
export async function writeScheduledExecution(dataDir: string, execution: ScheduledExecution): Promise<void> {
  const path = executionPath(dataDir, execution.occurrenceKey);
  await writeFileAtomic(path, JSON.stringify(execution), { mode: 0o600 });
  await syncPath(path, "r+");
  if (process.platform !== "win32") await syncPath(dirname(path), "r");
}

export async function forgetScheduledExecution(dataDir: string, key: string): Promise<void> {
  await rm(executionPath(dataDir, key), { force: true });
}

export async function observeScheduledExecution(
  dataDir: string, key: string, sessionId: string, checkOwner = executorLiveness,
): Promise<ExecutionObservation> {
  const seen = await readScheduledExecution(dataDir, key);
  if (seen?.sessionId !== sessionId) return { kind: "unknown" };
  if (seen.phase === "settled") return { kind: "possibly-executed" };
  const owner = seen.owner === null ? "unknown" : await checkOwner(seen.owner);
  if (owner === "alive") return { kind: seen.phase === "started" ? "running" : "queued" };
  if (seen.phase === "started") return { kind: "possibly-executed" };
  if (owner !== "dead") return { kind: "unknown" };

  // A previously queued owner could have written the start record just before exiting.
  const settled = await readScheduledExecution(dataDir, key);
  if (settled?.sessionId !== sessionId || processIdentityKey(settled.owner) !== processIdentityKey(seen.owner)) {
    return { kind: "unknown" };
  }
  return settled.phase === "queued" ? { kind: "not-started", execution: settled } : { kind: "possibly-executed" };
}
