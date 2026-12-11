import { randomUUID, createHash } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { createEventLog, replay, type AgentEvent, type EventLog } from "../events";
import { replayWithHash } from "../events/log";
import { writeFileAtomic } from "../atomic-write";
import { enqueueByKey } from "../keyed-queue";
import { tryCreateLockFile } from "../main/lock-file";
import { processLiveness } from "../process-liveness";
import { projectOrchestration } from "./project";
import type { OrchestrationView } from "./types";

/** One process owns a journal. A live or unidentifiable lock fails closed; a dead pid is reclaimable. */
export class OrchestrationStore {
  private readonly pending = new Map<string, Promise<void>>();
  private closed = false;
  private readonly log: EventLog;
  private constructor(readonly path: string, private readonly token: string) { this.log = createEventLog(path); }
  static async open(path: string): Promise<OrchestrationStore> {
    await mkdir(dirname(path), { recursive: true });
    const token = randomUUID();
    const lockPath = path + ".writer.lock";
    const record = JSON.stringify({ pid: process.pid, token });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const lock = await tryCreateLockFile(lockPath, record, { mode: 0o600, sync: true });
      if (lock !== null) {
        await lock.close();
        return new OrchestrationStore(path, token);
      }
      const owner = JSON.parse(await readFile(lockPath, "utf8").catch(() => "{}")) as { pid?: unknown };
      if (processLiveness(owner.pid) !== "dead") {
        throw new Error("orchestration writer lock exists; close the owner or confirm it stopped before removing " + lockPath);
      }
      await rm(lockPath, { force: true });
    }
    throw new Error("orchestration writer lock could not be acquired: " + path);
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    return enqueueByKey(this.pending, this.path, fn);
  }
  append(event: AgentEvent): Promise<void> {
    return this.serial(async () => {
      if (this.closed) throw new Error("orchestration store closed");
      await this.log.append(event);
    });
  }
  async events(): Promise<AgentEvent[]> {
    await this.pending.get(this.path);
    try { return await replay(this.path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  }
  async view(): Promise<OrchestrationView> {
    // JSONL is authoritative. Snapshot is an inspectable cache, never trusted for execution.
    return projectOrchestration(await this.events());
  }
  async snapshot(): Promise<void> {
    await this.serial(async () => {
      if (this.closed) throw new Error("orchestration store closed");
      const source = await replayWithHash(this.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return { events: [], sha256: createHash("sha256").digest("hex") };
      });
      const snapshot = { schema_version: 1, hash: source.sha256, view: projectOrchestration(source.events) };
      await writeFileAtomic(this.path + ".snapshot.json", JSON.stringify(snapshot), { mode: 0o600, parentExists: true });
    });
  }
  async close(): Promise<void> {
    await this.serial(async () => {
      if (this.closed) return;
      this.closed = true;
      await this.log.close?.();
      try {
        const owner = JSON.parse(await readFile(this.path + ".writer.lock", "utf8")) as { token?: string };
        if (owner.token === this.token) await rm(this.path + ".writer.lock");
      } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    });
  }
}
