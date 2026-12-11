import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { writeFileAtomic } from "../atomic-write";
import { enqueueByKey } from "../keyed-queue";
import { eventRefKey, type EventRef } from "../events/session-ref";

interface SessionAnnotation {
  sessionId: string;
  eventId: number;
  eventRef?: EventRef;
}

// Session handlers and readers can open separate stores for the same file in one process.
const pendingWrites = new Map<string, Promise<void>>();

export class SessionAnnotationLog<Record extends SessionAnnotation> {
  constructor(private readonly path: string, private readonly parse: (line: string) => Record | null) {}

  append(createRecord: () => Record): Promise<Record> {
    return this.enqueue(async () => {
      const record = createRecord();
      await mkdir(dirname(this.path), { recursive: true });
      await appendFile(this.path, JSON.stringify(record) + "\n", "utf8");
      return record;
    });
  }

  async listAll(): Promise<{ records: Record[]; skipped: number }> {
    await pendingWrites.get(resolve(this.path));
    const records: Record[] = [];
    let skipped = 0;
    for (const line of (await this.text()).split("\n")) {
      if (line.trim() === "") continue;
      const record = this.parse(line);
      if (record === null) skipped++;
      else records.push(record);
    }
    return { records, skipped };
  }

  async latestFor(sessionId: string): Promise<Record[]> {
    const { records } = await this.listAll();
    const latest = new Map<string, Record>();
    for (const record of records) {
      if (record.sessionId !== sessionId) continue;
      const key = record.eventRef === undefined ? `#${String(record.eventId)}` : eventRefKey(record.eventRef);
      latest.set(key, record);
    }
    return [...latest.values()];
  }

  removeSession(sessionId: string): Promise<number> {
    return this.enqueue(async () => {
      const kept: string[] = [];
      let removed = 0;
      for (const line of (await this.text()).split("\n")) {
        if (line.trim() === "") continue;
        if (this.parse(line)?.sessionId === sessionId) removed++;
        else kept.push(line); // Preserve malformed rows for audit.
      }
      if (removed > 0) await writeFileAtomic(this.path, kept.length === 0 ? "" : kept.join("\n") + "\n");
      return removed;
    });
  }

  private async text(): Promise<string> {
    try {
      return await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    return enqueueByKey(pendingWrites, resolve(this.path), operation);
  }
}
