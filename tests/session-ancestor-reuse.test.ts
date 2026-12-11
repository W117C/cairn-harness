import { mkdtemp, readFile, realpath, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { readSessionView, type AgentEvent } from "../src/events";
import { searchSessions } from "../src/main/session-search";

const bytesReadByFile = vi.hoisted(() => new Map<string, number>());
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    readFile: vi.fn(fs.readFile),
    async open(...args: Parameters<typeof fs.open>) {
      const handle = await fs.open(...args);
      const path = args[0];
      if (typeof path !== "string") return handle;
      const read = handle.read.bind(handle);
      handle.read = (async (...params: unknown[]) => {
        const result = await Reflect.apply(read, handle, params) as { bytesRead: number };
        bytesReadByFile.set(path, (bytesReadByFile.get(path) ?? 0) + result.bytesRead);
        return result;
      }) as typeof handle.read;
      return handle;
    },
  };
});

let root = "";
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

const user = (content: string): AgentEvent => ({ type: "user_message", content });
const encode = (events: AgentEvent[]) => events.map((event) => JSON.stringify(event)).join("\n") + "\n";

it("repeated branch reads reuse an unchanged ancestor and still see a replacement with the same size", async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "cairn-ancestor-reuse-")));
  const parent = join(root, "parent.jsonl");
  const child = join(root, "child.jsonl");
  const afterBoundary = user("continued in a different branch");
  await writeFile(parent, encode([user("original"), afterBoundary]));
  await writeFile(child, encode([
    { type: "session_meta", fork: { from_session_path: parent, boundary_event_id: 1 } },
    user("child"),
  ]));
  const ref = { workspace: root, sessionId: "child" };
  vi.mocked(readFile).mockClear();

  const first = await readSessionView(ref, root);
  const parentEvent = first.entries[0]?.event;
  expect(parentEvent).toEqual(user("original"));
  if (parentEvent?.type === "user_message") parentEvent.content = "changed by the caller";
  const second = await readSessionView(ref, root);
  expect(second.entries[0]?.event).toEqual(user("original"));
  expect(vi.mocked(readFile).mock.calls.filter(([path]) => path === parent)).toHaveLength(1);

  const replacement = join(root, "replacement");
  await writeFile(replacement, encode([user("replaced"), afterBoundary]));
  await rename(replacement, parent);
  expect((await readSessionView(ref, root)).entries[0]?.event).toEqual(user("replaced"));

  // Full validation still matters beyond the inherited prefix. A malformed middle row invalidates the parent.
  await writeFile(parent, encode([user("replaced")]) + "broken\n" + encode([afterBoundary]));
  await expect(readSessionView(ref, root)).rejects.toThrow("非尾部坏行");
});

it("the search budget stops a fork's large ancestor before reading its entire log", async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "cairn-ancestor-search-budget-")));
  const parent = join(root, "parent.jsonl");
  await writeFile(parent, encode([user("a small inherited message"), user("x".repeat(1024 * 1024))]));
  await utimes(parent, 0, 0);
  await writeFile(join(root, "child.jsonl"), encode([
    { type: "session_meta", fork: { from_session_path: parent, boundary_event_id: 1 } },
    user("child"),
  ]));
  vi.mocked(readFile).mockClear();
  bytesReadByFile.clear();
  const result = await searchSessions({ root, query: "inherited", budgetBytes: 500 });
  expect(result).toMatchObject({ kind: "partial", truncatedSessions: ["child"], scannedBytes: 500 });
  expect(vi.mocked(readFile).mock.calls.filter(([path]) => path === parent)).toHaveLength(0);
  expect(bytesReadByFile.get(parent)).toBe(1_024); // One header probe, zero bytes of the oversized body.
});
