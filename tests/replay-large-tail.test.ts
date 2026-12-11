import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { replay, replayIncremental } from "../src/events";

it("replays a large batch appended since the last read and can keep reading after it", async () => {
  const root = await mkdtemp(join(tmpdir(), "cairn-large-replay-"));
  const path = join(root, "events.jsonl");
  const line = JSON.stringify({ type: "assistant_delta", callId: "a", text: "增量" }) + "\n";
  try {
    await writeFile(path, line);
    expect(await replayIncremental(path)).toHaveLength(1);
    await appendFile(path, line.repeat(150_000));
    expect(await replayIncremental(path)).toHaveLength(150_001);
    await appendFile(path, JSON.stringify({ type: "assistant_message", content: "尾部" }) + "\n");
    const all = await replayIncremental(path);
    expect(all).toHaveLength(150_002);
    expect(all.at(-1)).toEqual({ type: "assistant_message", content: "尾部" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("advances offsets by the bytes on disk, even when a legacy string contains an invalid UTF-8 byte", async () => {
  const root = await mkdtemp(join(tmpdir(), "cairn-replay-byte-offset-"));
  const path = join(root, "events.jsonl");
  try {
    await writeFile(path, Buffer.concat([Buffer.from('{"type":"user_message","content":"'), Buffer.from([255]), Buffer.from('"}\n')]));
    expect(await replayIncremental(path)).toEqual(await replay(path));
    await appendFile(path, JSON.stringify({ type: "assistant_message", content: "still here" }) + "\n");
    expect(await replayIncremental(path)).toEqual(await replay(path));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
