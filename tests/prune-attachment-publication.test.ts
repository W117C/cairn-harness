import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { attachmentPathFor, computePrune, writePruneAttachments } from "../src/agent/prune";
import type { AgentEvent } from "../src/events";

const staging = vi.hoisted(() => ({
  pending: undefined as { path: string; paused: () => void; resume: Promise<void> } | undefined,
}));

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  const pauseWrite = (handle: import("node:fs/promises").FileHandle, pending: NonNullable<typeof staging.pending>) =>
    async (content: unknown): Promise<void> => {
      const bytes = Buffer.from(String(content));
      await handle.write(bytes.subarray(0, 16));
      pending.paused();
      await pending.resume;
      await handle.write(bytes.subarray(16));
    };

  return {
    ...fs,
    async open(...args: Parameters<typeof fs.open>) {
      const handle = await fs.open(...args);
      const pending = staging.pending;
      if (pending && typeof args[0] === "string" && args[0].startsWith(pending.path + ".tmp-")) {
        staging.pending = undefined;
        handle.writeFile = pauseWrite(handle, pending);
      }
      return handle;
    },
    async writeFile(...args: Parameters<typeof fs.writeFile>) {
      const pending = staging.pending;
      if (pending === undefined || args[0] !== pending.path) return fs.writeFile(...args);
      staging.pending = undefined;
      const handle = await fs.open(pending.path, "wx", 0o600);
      try {
        await pauseWrite(handle, pending)(args[1]);
      } finally {
        await handle.close();
      }
    },
  };
});

let dir: string;
afterEach(async () => {
  staging.pending = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

it("另一次装配只能引用已完整写好的裁剪附件", async () => {
  dir = await mkdtemp(tmpdir() + "/cairn-prune-publish-");
  const output = "large output ".repeat(10_000);
  const events: AgentEvent[] = [
    { type: "user_message", content: "first task" },
    { type: "tool_call", id: "old", name: "read_file", args: { path: "document.txt" } },
    { type: "tool_result", callId: "old", ok: true, output },
    { type: "user_message", content: "follow-up" },
  ];
  const outcome = computePrune({
    events, attachmentsDir: dir, sessionId: "s", workspace: dir,
    config: { protectTokens: 1, recentRounds: 1, minimumTokens: 1 },
  });
  expect([...outcome.replacements.keys()]).toEqual([3]);
  const path = attachmentPathFor(dir, "s", "old");
  let notifyPaused!: () => void;
  let resumeWrite!: () => void;
  const paused = new Promise<void>((resolve) => { notifyPaused = resolve; });
  const resume = new Promise<void>((resolve) => { resumeWrite = resolve; });
  staging.pending = { path, paused: notifyPaused, resume };
  const first = writePruneAttachments(events, outcome, dir, "s");
  try {
    await Promise.race([paused, first.then(() => { throw new Error("first writer did not pause"); })]);
    const confirmed = await writePruneAttachments(events, outcome, dir, "s");
    expect(confirmed.has(3)).toBe(true);
    expect(await readFile(path, "utf8")).toBe(output);
  } finally {
    resumeWrite();
    await first;
  }
});
