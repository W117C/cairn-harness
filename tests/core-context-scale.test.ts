import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/events";
import { projectContext } from "../src/agent/context";
import { computePrune } from "../src/agent/prune";

function contextFixture(rounds: number): AgentEvent[] {
  const events: AgentEvent[] = [{ type: "user_message", content: "long session" }];
  for (let round = 0; round < rounds; round++) {
    events.push(
      { type: "assistant_delta", callId: `a${round}`, text: `answer ${round}` },
      { type: "tool_call", id: `c${round}`, name: "read_file", args: { path: "file.ts" } },
      { type: "tool_result", callId: `c${round}`, ok: true, output: "x".repeat(128) },
    );
  }
  events.push({ type: "assistant_message", content: "done" });
  return events;
}

function pruneFixture(rounds: number): AgentEvent[] {
  const events: AgentEvent[] = [{ type: "user_message", content: "old round" }];
  for (let round = 0; round < rounds; round++) {
    events.push(
      { type: "tool_call", id: `p${round}`, name: "read_file", args: { path: "file.ts" } },
      { type: "tool_result", callId: `p${round}`, ok: true, output: "x".repeat(128) },
    );
  }
  events.push(
    { type: "user_message", content: "recent 1" },
    { type: "assistant_message", content: "recent work" },
    { type: "user_message", content: "recent 2" },
    { type: "assistant_message", content: "current work" },
  );
  return events;
}

function bestOf(fn: () => void, runs: number): number {
  const samples: number[] = [];
  for (let run = 0; run < runs; run++) {
    const started = performance.now();
    fn();
    samples.push(performance.now() - started);
  }
  return Math.min(...samples);
}

describe("core context scale", () => {
  it("projectContext grows below the quadratic threshold when events multiply by nine", () => {
    const small = contextFixture(1_000);
    const large = contextFixture(9_000);
    expect(small).toHaveLength(3_002);
    expect(large).toHaveLength(27_002);
    bestOf(() => projectContext(small), 2);
    const smallMs = Math.max(bestOf(() => projectContext(small), 5), 0.2);
    const largeMs = bestOf(() => projectContext(large), 5);
    expect(largeMs / smallMs).toBeLessThan(25);
  });

  it("computePrune grows below the quadratic threshold when events multiply by nine", () => {
    const small = pruneFixture(1_000);
    const large = pruneFixture(9_000);
    expect(small).toHaveLength(2_005);
    expect(large).toHaveLength(18_005);
    bestOf(() => computePrune({ events: small }), 2);
    const smallMs = Math.max(bestOf(() => computePrune({ events: small }), 5), 0.2);
    const largeMs = bestOf(() => computePrune({ events: large }), 5);
    expect(largeMs / smallMs).toBeLessThan(25);
  });
});
