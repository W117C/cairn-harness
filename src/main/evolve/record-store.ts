import { readFile, readdir } from "node:fs/promises";
import { writeFileAtomic } from "../../atomic-write";
import { isRecord } from "../../is-record";

export class EvolveRecordExistsError extends Error {}

export async function readEvolveRecord(path: string): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export async function writeEvolveRecord(path: string, record: object, existsMessage?: string): Promise<string> {
  try {
    await writeFileAtomic(path, JSON.stringify(record, null, 2) + "\n", { createOnly: existsMessage !== undefined });
  } catch (error) {
    const failure = error as NodeJS.ErrnoException | null;
    if (existsMessage !== undefined && failure?.code === "EEXIST" && failure.syscall === "link") {
      throw new EvolveRecordExistsError(existsMessage, { cause: error });
    }
    throw error;
  }
  return path;
}

export async function listEvolveRecords<T extends { id: string; createdAt: number }>(
  directory: string,
  load: (id: string) => Promise<T | null>,
  order: "oldest" | "newest",
  includeName: (name: string) => boolean = () => true,
): Promise<T[]> {
  const names = await readdir(directory).catch(() => []);
  const recordNames = names.sort().filter((name) => name.endsWith(".json") && includeName(name));
  const records: T[] = [];
  const batchSize = 8;
  for (let i = 0; i < recordNames.length; i += batchSize) {
    const batch = await Promise.all(recordNames.slice(i, i + batchSize).map((name) => load(name.slice(0, -".json".length))));
    for (const record of batch) if (record !== null) records.push(record);
  }
  const direction = order === "oldest" ? 1 : -1;
  return records.sort((a, b) => (a.createdAt - b.createdAt) * direction || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
