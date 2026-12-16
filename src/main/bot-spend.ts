// Bot/Team 累计花费的小账本（<appData>/bot-spend.json）：预算闸跨重启持久化。
// 损坏或结构非法一律 fail-closed 抛错，绝不当成 0 花费把预算闸放过去。
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic-write";
import { isRecord } from "../is-record";
import { defaultBotsRegistryPath } from "./bot-registry";

export interface BotSpendTarget {
  kind: "bot" | "team";
  botId: string;
  teamId?: string;
}

export function botSpendKey(target: BotSpendTarget): string {
  return target.kind === "team" ? `team:${target.teamId ?? target.botId}` : `bot:${target.botId}`;
}

export function defaultBotSpendPath(appDataDir?: string): string {
  return join(dirname(defaultBotsRegistryPath(appDataDir)), "bot-spend.json");
}

async function readSpent(filePath: string): Promise<Record<string, number>> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Bot 花费账本损坏: ${filePath}`);
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.spent)) {
    throw new Error(`Bot 花费账本损坏: ${filePath}`);
  }
  const spent: Record<string, number> = {};
  for (const [key, value] of Object.entries(parsed.spent)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new Error(`Bot 花费账本损坏: ${filePath}`);
    }
    spent[key] = value;
  }
  return spent;
}

// 同一账本的读-改-写串行化（模块级，跨实例共用一条队列）。
const writeQueues = new Map<string, Promise<unknown>>();
function serializedWrite<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(filePath) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  writeQueues.set(filePath, next);
  const cleanup = (): void => {
    if (writeQueues.get(filePath) === next) writeQueues.delete(filePath);
  };
  void next.then(cleanup, cleanup);
  return next;
}

export class BotSpendStore {
  constructor(private readonly filePath: string) {}

  async snapshot(): Promise<Record<string, number>> {
    return await readSpent(this.filePath);
  }

  async add(entries: readonly { target: BotSpendTarget; usd: number }[]): Promise<void> {
    await serializedWrite(this.filePath, async () => {
      const spent = await readSpent(this.filePath);
      for (const { target, usd } of entries) {
        if (!Number.isFinite(usd) || usd <= 0) continue;
        const key = botSpendKey(target);
        spent[key] = Math.round(((spent[key] ?? 0) + usd) * 1e6) / 1e6;
      }
      await writeFileAtomic(this.filePath, JSON.stringify({ version: 1, spent }, null, 2) + "\n");
    });
  }
}
