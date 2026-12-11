import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readlink } from "node:fs/promises";
import { promisify } from "node:util";
import { isRecord } from "./is-record";
import { processLiveness, type ProcessLiveness } from "./process-liveness";

export interface ProcessIdentity {
  pid: number;
  startedAt: number;
  hostId: string;
}

const execFileAsync = promisify(execFile);

/** Read the OS start time at the same resolution in every process. */
export async function processStartedAt(pid: number): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync("ps", ["-p", String(pid), "-o", "lstart="], {
      timeout: 2_000,
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    });
    const parsed = Date.parse(stdout.trim() + " UTC");
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function readLocalHostId(): Promise<string | null> {
  try {
    let identity: string | undefined;
    if (process.platform === "darwin") {
      const { stdout } = await execFileAsync("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {
        timeout: 2_000,
      });
      identity = /"IOPlatformUUID"\s*=\s*"([a-f\d-]+)"/iu.exec(stdout)?.[1]?.toLowerCase();
    } else if (process.platform === "linux") {
      const [machineId, namespace] = await Promise.all([
        readFile("/etc/machine-id", "utf8"),
        readlink("/proc/self/ns/pid"),
      ]);
      if (/^[a-f\d]{32}$/iu.test(machineId.trim())) identity = machineId.trim().toLowerCase() + "/" + namespace;
    }
    // A session can be opened on another machine. Only persist a scoped hash of the local identifier.
    if (identity === undefined) return null;
    return createHash("sha256").update("cairn/local-executor/" + process.platform + "/" + identity).digest("hex");
  } catch {
    return null;
  }
}

let hostIdPromise: Promise<string | null> | undefined;
let executorPromise: Promise<ProcessIdentity | null> | undefined;

function localHostId(): Promise<string | null> {
  return hostIdPromise ??= readLocalHostId();
}

export function localExecutorIdentity(): Promise<ProcessIdentity | null> {
  return executorPromise ??= Promise.all([localHostId(), processStartedAt(process.pid)]).then(([hostId, startedAt]) =>
    hostId === null || startedAt === null ? null : { pid: process.pid, startedAt, hostId });
}

export function processIdentityKey(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const { pid, startedAt, hostId } = value;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0 ||
      typeof startedAt !== "number" || !Number.isSafeInteger(startedAt) || startedAt <= 0 ||
      typeof hostId !== "string" || !/^[a-f\d]{64}$/u.test(hostId)) return null;
  return JSON.stringify([hostId, pid, startedAt]);
}

export async function executorLiveness(identity: ProcessIdentity): Promise<ProcessLiveness> {
  if (identity.hostId !== await localHostId()) return "unknown";
  const liveness = processLiveness(identity.pid);
  if (liveness !== "alive") return liveness;
  const startedAt = await processStartedAt(identity.pid);
  if (startedAt === identity.startedAt) return "alive";
  // A later start identifies a reused PID. An unreadable or earlier date gives no proof of exit.
  return startedAt !== null && startedAt > identity.startedAt ? "dead" : "unknown";
}
