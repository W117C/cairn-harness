import { randomUUID, createHash } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { createEventLog, invalidateEventLogHandle, redactEventForLog, replay, resolveHandle, type AgentEvent, type EventLog } from "../events";
import { processLiveness } from "../process-liveness";
import { createOrchestrationProjection } from "./project";
import type { OrchestrationView } from "./types";

/** Bound the active generation. Closed generations remain readable for audit and recovery. */
const DEFAULT_LIMITS = { maxEventsPerGeneration: 512, maxBytesPerGeneration: 8 * 1024 * 1024 };
type GenerationLimits = typeof DEFAULT_LIMITS;
interface CommandReceipt {
  digest: unknown;
  conflicted: boolean;
  source_event_id?: number;
  result?: { ok: unknown; error: unknown };
}

/** One process owns a journal. A live or unidentifiable lock fails closed; a dead pid is reclaimable. */
export class OrchestrationStore {
  private chain: Promise<unknown> = Promise.resolve();
  private closed = false;
  private log: EventLog;
  private generation = 0;
  private generationEvents = 0;
  private generationBytes = 0;
  private projection = createOrchestrationProjection();
  private readonly receipts = new Map<string, CommandReceipt>();
  private dirty = false;
  private constructor(readonly path: string, private readonly token: string, private readonly limits: GenerationLimits) {
    this.log = createEventLog(path);
  }
  static async open(path: string, options: Partial<GenerationLimits> = {}): Promise<OrchestrationStore> {
    const limits = { ...DEFAULT_LIMITS, ...options };
    for (const limit of Object.values(limits)) {
      if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("invalid orchestration journal generation limit");
    }
    await mkdir(dirname(path), { recursive: true });
    const token = randomUUID();
    let lock = null;
    for (let attempt = 0; attempt < 2 && lock === null; attempt += 1) {
      try { lock = await open(path + ".writer.lock", "wx", 0o600); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const owner = JSON.parse(await readFile(path + ".writer.lock", "utf8").catch(() => "{}")) as { pid?: unknown };
        if (processLiveness(owner.pid) === "dead") { await rm(path + ".writer.lock", { force: true }); continue; }
        throw new Error("orchestration writer lock exists; close the owner or confirm it stopped before removing " + path + ".writer.lock");
      }
    }
    if (lock === null) throw new Error("orchestration writer lock could not be acquired: " + path);
    try { await lock.writeFile(JSON.stringify({ pid: process.pid, token })); await lock.sync(); }
    finally { await lock.close(); }
    const store = new OrchestrationStore(path, token, limits);
    try { await store.load(); }
    catch (error) { await store.close(); throw error; }
    return store;
  }
  private generationPath(generation = this.generation): string {
    return generation === 0 ? this.path : `${this.path}.generation-${generation}.jsonl`;
  }
  private async readGeneration(generation: number): Promise<AgentEvent[]> {
    try { return await replay(this.generationPath(generation)); }
    catch (error) {
      if (generation === 0 && this.generation === 0 && (error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  private index(event: AgentEvent): void {
    this.projection.append(event);
    if (event.type !== "card_action" || event.card_type !== "orchestration" || !event.orchestration?.request_id) return;
    const key = event.orchestration.request_id;
    const digest = event.payload?.digest;
    const prior = this.receipts.get(key) ?? { digest, conflicted: false };
    if (prior.digest !== digest) prior.conflicted = true;
    if (event.payload?.stage === "request") prior.source_event_id ??= this.projection.view.last_event_id;
    if (event.payload?.stage === "result") prior.result ??= { ok: event.payload.ok, error: event.payload.error };
    this.receipts.set(key, prior);
  }
  private async load(): Promise<void> {
    const prefix = basename(this.path) + ".generation-";
    const numbers = (await readdir(dirname(this.path)))
      .filter(name => name.startsWith(prefix) && /^\d+\.jsonl$/.test(name.slice(prefix.length)))
      .map(name => Number(name.slice(prefix.length, -".jsonl".length)))
      .sort((a, b) => a - b);
    if (numbers.some((value, index) => value !== index + 1)) throw new Error("orchestration journal generation gap");
    this.generation = numbers.length;
    const path = this.generationPath();
    const size = await stat(path).then(info => info.size, (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" && this.generation === 0) return 0;
      throw error;
    });
    // Complete or repair the writable tail using the same rules as the session log.
    if (size) this.generationBytes = (await (await resolveHandle(path)).stat()).size;
    else this.generationBytes = 0;
    this.log = createEventLog(path);
    this.projection = createOrchestrationProjection();
    this.receipts.clear();
    for (let generation = 0; generation <= this.generation; generation++) {
      const events = await this.readGeneration(generation);
      for (const event of events) this.index(event);
      if (generation === this.generation) this.generationEvents = events.length;
    }
    this.dirty = false;
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => undefined).then(async () => {
      if (this.dirty && !this.closed) await this.load();
      return fn();
    });
    this.chain = next;
    return next;
  }
  append(event: AgentEvent): Promise<void> {
    return this.serial(async () => {
      if (this.closed) throw new Error("orchestration store closed");
      const stamped = event as AgentEvent & { ts?: number };
      if (stamped.ts === undefined) stamped.ts = Date.now();
      const line = JSON.stringify(redactEventForLog(event));
      const bytes = Buffer.byteLength(line) + 1;
      if (bytes > this.limits.maxBytesPerGeneration) throw new Error("orchestration journal entry exceeds generation byte limit");
      try {
        if (this.generationEvents >= this.limits.maxEventsPerGeneration || this.generationBytes + bytes > this.limits.maxBytesPerGeneration) {
          await invalidateEventLogHandle(this.generationPath());
          this.generation++;
          this.log = createEventLog(this.generationPath());
          this.generationEvents = 0;
          this.generationBytes = 0;
        }
        await this.log.append(event);
        this.generationEvents++;
        this.generationBytes += bytes;
        this.index(JSON.parse(line) as AgentEvent);
      } catch (error) {
        await invalidateEventLogHandle(this.generationPath());
        this.dirty = true;
        throw error;
      }
    });
  }
  events(): Promise<AgentEvent[]> {
    return this.serial(async () => {
      const events: AgentEvent[] = [];
      for (let generation = 0; generation <= this.generation; generation++) {
        for (const event of await this.readGeneration(generation)) events.push(event);
      }
      return events;
    });
  }
  view(): Promise<OrchestrationView> {
    // The in-process projection folds each committed line once. Cold start always replays JSONL.
    return this.serial(async () => structuredClone(this.projection.view));
  }
  command(requestId: string): Promise<CommandReceipt | undefined> {
    return this.serial(async () => structuredClone(this.receipts.get(requestId)));
  }
  async snapshot(): Promise<void> {
    await this.serial(async () => {
      if (this.closed) throw new Error("orchestration store closed");
      const hash = createHash("sha256");
      for (let generation = 0; generation <= this.generation; generation++) {
        try { hash.update(await readFile(this.generationPath(generation))); }
        catch (error) {
          if (this.generation !== 0 || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      const snapshot = { schema_version: 1, hash: hash.digest("hex"), view: this.projection.view };
      const temp = this.path + ".snapshot-" + this.token;
      await writeFile(temp, JSON.stringify(snapshot), { mode: 0o600 });
      await rename(temp, this.path + ".snapshot.json");
    });
  }
  async close(): Promise<void> {
    // Even an unreadable journal must release its writer lock.
    const close = this.chain.catch(() => undefined).then(async () => {
      if (this.closed) return;
      this.closed = true;
      await invalidateEventLogHandle(this.generationPath());
      try {
        const owner = JSON.parse(await readFile(this.path + ".writer.lock", "utf8")) as { token?: string };
        if (owner.token === this.token) await rm(this.path + ".writer.lock");
      } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    });
    this.chain = close;
    await close;
  }
}
