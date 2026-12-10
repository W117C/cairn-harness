import { describe, expect, it } from "vitest";
import { sameMessageRow } from "../src/renderer/components/Stream";
import { createAssistantDeltaBatch } from "../src/renderer/state/assistant-delta-batch";

function fixture() {
  let active = "0:/first:chat";
  let next = 0;
  const scheduled = new Map<number, () => void>();
  const commits: Array<{ view: string; events: readonly string[] }> = [];
  const batch = createAssistantDeltaBatch<string>({
    activeView: () => active,
    schedule: (callback) => {
      scheduled.set(++next, callback);
      return next;
    },
    cancel: (id) => { scheduled.delete(id); },
    commit: (view, events) => { commits.push({ view, events }); },
  });
  return {
    batch, commits, scheduled,
    view(key: string) { active = key; },
    frame() {
      for (const [id, callback] of scheduled) {
        scheduled.delete(id);
        callback();
      }
    },
  };
}

describe("live assistant renderer updates", () => {
  it("commits the first fragment immediately and batches the rest in order", () => {
    const f = fixture();
    const events = Array.from({ length: 128 }, (_, i) => String(i));
    for (const event of events) f.batch.push(event);
    expect(f.scheduled.size).toBe(1);
    expect(f.commits).toEqual([{ view: "0:/first:chat", events: events.slice(0, 1) }]);
    f.frame();
    expect(f.commits).toEqual([
      { view: "0:/first:chat", events: events.slice(0, 1) },
      { view: "0:/first:chat", events: events.slice(1) },
    ]);
    expect(f.scheduled.size).toBe(0);
  });

  it("flushes preview text before an immediate event and cancels the scheduled update", () => {
    const f = fixture();
    f.batch.push("preview");
    f.batch.push("queued preview");
    f.batch.flush();
    f.commits.push({ view: "0:/first:chat", events: ["final"] });
    f.frame();
    expect(f.scheduled.size).toBe(0);
    expect(f.commits.flatMap(({ events }) => events)).toEqual(["preview", "queued preview", "final"]);
  });

  it("discards pending text when the view is reopened or a same-named chat takes over", () => {
    const f = fixture();
    f.batch.push("first view");
    f.batch.push("obsolete preview");
    f.view("1:/first:chat");
    f.frame();
    f.batch.push("reopened view");
    f.batch.push("obsolete workspace");
    f.view("2:/second:chat");
    f.batch.push("new workspace");
    f.frame();
    expect(f.commits.flatMap(({ events }) => events)).toEqual(["first view", "reopened view", "new workspace"]);
  });
});

describe("completed message row memoization", () => {
  const row = {
    kind: "assistant" as const, seq: 1, eventId: 2, round: 1, text: "completed",
    caret: false, eventRef: { workspace: "/work", sessionId: "s", eventId: 2 },
  };

  it("reuses a row across later live frames when its source reference is rebuilt", () => {
    expect(sameMessageRow(row, { ...row, eventRef: { ...row.eventRef } })).toBe(true);
  });

  it("updates when content, provenance, actions, or the live caret changes", () => {
    expect(sameMessageRow(row, { ...row, text: "changed" })).toBe(false);
    expect(sameMessageRow(row, { ...row, eventRef: { ...row.eventRef, workspace: "/other" } })).toBe(false);
    expect(sameMessageRow(row, { ...row, caret: true })).toBe(false);
    expect(sameMessageRow(row, { ...row, actions: { onCopyText: () => undefined } })).toBe(false);
  });
});
