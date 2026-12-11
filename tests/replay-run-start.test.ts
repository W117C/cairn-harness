import { readFileSync } from "node:fs";
import { appendFile, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeAllEventLogs, createEventLog, replayAtRunStart, replayIncremental } from "../src/events/log";
import { openSegmentAfterCompaction, prepareSegmentAfterCompaction } from "../src/main/segments-auto";
import type { AgentEvent } from "../src/events";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, readFile: vi.fn(fs.readFile) };
});

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "cairn-run-replay-")); });
afterEach(async () => {
  await closeAllEventLogs();
  await rm(root, { recursive: true, force: true });
});

const user = (content: string): AgentEvent => ({ type: "user_message", content });
const line = (event: AgentEvent): string => JSON.stringify(event) + "\n";
const compaction: AgentEvent = {
  type: "compaction", trigger: "auto", reason: "threshold", summary: "history", tokens_before: 100, tokens_after: 10,
  compressed_event_ids: [], summary_offset: 0,
};

it("启动始终重新读取磁盘，此后只读取新增的完整行", async () => {
  const path = join(root, "session.jsonl");
  const prior = user("old");
  const updated = user("new");
  const addition = user("after startup");
  await writeFile(path, line(prior));
  expect((await replayAtRunStart(path)).events).toEqual([prior]);
  await writeFile(path, line(updated)); // 同一 inode、同一文件尺寸，启动不能沿用旧事件。
  expect((await replayAtRunStart(path)).events).toEqual([updated]);
  await appendFile(path, line(addition));

  vi.mocked(readFileSync).mockClear();
  expect(await replayIncremental(path)).toEqual([updated, addition]);
  expect(vi.mocked(readFileSync).mock.calls.filter(([fd]) => typeof fd === "number")).toHaveLength(0);
});

it("先读取缺终止换行的完整旧事件，续写之后再递增缓存", async () => {
  const path = join(root, "old-session.jsonl");
  const prior = user("old unclosed line");
  const addition = user("next line");
  await writeFile(path, JSON.stringify(prior));
  expect((await replayAtRunStart(path)).events).toEqual([prior]);
  expect(await replayIncremental(path)).toEqual([]);

  await createEventLog(path).append(addition);
  expect(await replayIncremental(path)).toEqual([prior, addition]);
});

it("段检查复用启动时读到的原文，包括缺终止换行的完整压缩记录", async () => {
  const path = join(root, "session.jsonl");
  await writeFile(path, line(user("message")) + JSON.stringify(compaction));
  const prepared = prepareSegmentAfterCompaction(await replayAtRunStart(path));
  vi.mocked(readFile).mockClear();

  expect(await openSegmentAfterCompaction(path, prepared)).toBe(2);
  expect(vi.mocked(readFile)).not.toHaveBeenCalled();
  expect(await replayIncremental(path)).toEqual([
    user("message"), compaction,
    { type: "session_meta_update", patch: { segment: "2", segment_reason: "compaction" }, ts: expect.any(Number) },
  ]);
});

it("启动后追加消息，旧压缩记录不能再开新段", async () => {
  const path = join(root, "session.jsonl");
  await writeFile(path, line(compaction));
  const prepared = prepareSegmentAfterCompaction(await replayAtRunStart(path));
  await appendFile(path, line(user("new message")));
  expect(await openSegmentAfterCompaction(path, prepared)).toBeNull();
});

it.each(["overwrite", "replace"])("启动后等长 %s，段检查重新读取日志", async (change) => {
  const path = join(root, "session.jsonl");
  const contents = line(compaction);
  await writeFile(path, JSON.stringify(user("")).padEnd(contents.length - 1) + "\n");
  const prepared = prepareSegmentAfterCompaction(await replayAtRunStart(path));
  const previous = await stat(path);
  if (change === "replace") {
    const replacement = join(root, "replacement.jsonl");
    await writeFile(replacement, contents);
    await rename(replacement, path);
  } else {
    await writeFile(path, contents);
  }
  await utimes(path, previous.atime, previous.mtime);
  expect((await stat(path)).size).toBe(previous.size);
  expect(await openSegmentAfterCompaction(path, prepared)).toBe(2);
  expect((await replayIncremental(path))[0]).toEqual(compaction);
});
