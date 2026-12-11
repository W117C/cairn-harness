import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { writeFileAtomic } from "../src/atomic-write";
import { FeedbackStore } from "../src/main/feedback";
import { PinStore } from "../src/main/pins";

vi.mock("../src/atomic-write", async (original) => {
  const module = await original<typeof import("../src/atomic-write")>();
  return { ...module, writeFileAtomic: vi.fn(module.writeFileAtomic) };
});

it.each(["feedback", "pins"] as const)("preserves a concurrent %s record from another store for the same file", async (kind) => {
  const root = await mkdtemp(join(tmpdir(), "cairn-annotation-race-"));
  const path = join(root, kind + ".jsonl");
  const removeFrom = kind === "feedback" ? new FeedbackStore(path) : new PinStore(path);
  const appendTo = kind === "feedback" ? new FeedbackStore(path) : new PinStore(path);
  const append = (sessionId: string) => appendTo instanceof FeedbackStore
    ? appendTo.append({ sessionId, eventId: 1, rating: "up" })
    : appendTo.append({ sessionId, eventId: 1, pinned: true });
  let release!: () => void;
  let replacing!: () => void;
  const paused = new Promise<void>((resolve) => { replacing = resolve; });
  const proceed = new Promise<void>((resolve) => { release = resolve; });
  const atomic = vi.mocked(writeFileAtomic);
  const actual = atomic.getMockImplementation()!;
  try {
    await append("old-session");
    atomic.mockImplementationOnce(async (...args) => {
      replacing();
      await proceed;
      await actual(...args);
    });
    const removal = removeFrom.removeSession("old-session");
    await paused;
    const addition = append("new-session");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([addition, new Promise<void>((resolve) => { timer = setTimeout(resolve, 60); })]);
    } finally {
      clearTimeout(timer);
      release();
    }
    expect(await removal).toBe(1);
    await addition;
    expect((await removeFrom.listAll()).records.map((record) => record.sessionId)).toEqual(["new-session"]);
  } finally {
    release();
    await rm(root, { recursive: true, force: true });
  }
});
