import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { findToolCallEventId, replay, replayIncremental } from "../src/events/log";

it("同一文件等长更新后，增量历史和工具调用位置跟随磁盘", async () => {
  const root = await mkdtemp(join(tmpdir(), "cairn-edited-log-"));
  const path = join(root, "history.jsonl");
  const first = { type: "tool_call", id: "first", name: "read_file", args: { path: "old.md" } };
  const added = { type: "tool_call", id: "added", name: "read_file", args: { path: "new.md" } };
  try {
    await writeFile(path, JSON.stringify(first) + "\n");
    expect(await findToolCallEventId(path, first.id)).toBe(1);
    expect(await replayIncremental(path)).toEqual([first]);
    const before = await stat(path);

    await writeFile(path, JSON.stringify(added) + "\n");
    const after = await stat(path);
    expect(after.ino).toBe(before.ino);
    expect(after.size).toBe(before.size);
    expect(await replayIncremental(path)).toEqual(await replay(path));
    expect(await findToolCallEventId(path, first.id)).toBe(0);
    expect(await findToolCallEventId(path, added.id)).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
