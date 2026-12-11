import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentEvent } from "../src/events";
import { OrchestrationStore } from "../src/orchestration/store";

const lockFault = vi.hoisted(() => ({
  path: "",
  operation: "writeFile" as "writeFile" | "sync",
}));

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    readFile: vi.fn(fs.readFile),
    async open(...args: Parameters<typeof fs.open>) {
      const file = await fs.open(...args);
      if (args[0] === lockFault.path) {
        lockFault.path = "";
        file[lockFault.operation] = async () => { throw Object.assign(new Error("lock I/O failed"), { code: "EIO" }); };
      }
      return file;
    },
  };
});

let root: string;
let store: OrchestrationStore;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cairn-orchestration-failure-"));
  store = await OrchestrationStore.open(join(root, "events.jsonl"));
});
afterEach(async () => {
  vi.mocked(readFile).mockClear();
  await store.close();
  await rm(root, { recursive: true, force: true });
});

it("快照的摘要和投影取自同一次读取，即使日志读完后又有新事件", async () => {
  await store.append({ type: "user_message", content: "first" });
  const original = await readFile(store.path);
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(readFile).mockImplementationOnce(async (path, options) => {
    const bytes = await fs.readFile(path, options);
    await appendFile(store.path, '{"type":"user_message","content":"new"}\n');
    return bytes;
  });

  await store.snapshot();

  const snapshot = JSON.parse(await readFile(store.path + ".snapshot.json", "utf8"));
  expect(snapshot.hash).toBe(createHash("sha256").update(original).digest("hex"));
  expect(snapshot.view.last_event_id).toBe(1);
  expect((await store.view()).last_event_id).toBe(2);
});

it("拒绝一条无效写入后，已经写好的日志仍可读取和继续使用", async () => {
  await store.append({ type: "user_message", content: "kept" });
  const invalid = { type: "tool_result", callId: "bad", ok: true } as AgentEvent;
  await expect(store.append(invalid)).rejects.toThrow(/tool_result/);
  expect((await store.view()).last_event_id).toBe(1);
  await store.append({ type: "user_message", content: "second" });
  expect((await store.view()).last_event_id).toBe(2);
});

it.each(["writeFile", "sync"] as const)("编排写锁 %s 失败后可以重新打开相同日志", async (operation) => {
  await store.append({ type: "user_message", content: "kept" });
  await store.close();
  lockFault.path = store.path + ".writer.lock";
  lockFault.operation = operation;

  await expect(OrchestrationStore.open(store.path)).rejects.toThrow("lock I/O failed");
  await expect(readFile(store.path + ".writer.lock")).rejects.toMatchObject({ code: "ENOENT" });
  store = await OrchestrationStore.open(store.path);
  expect((await store.view()).last_event_id).toBe(1);
});
