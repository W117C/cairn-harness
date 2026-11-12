import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Orchestrator, type OrchestratorOptions } from "../src/agent/orchestrator";
import { renderJoinPayload } from "../src/agent/orchestrator-join";
import { createEventLog, type AgentEvent } from "../src/events";
import type { GlmMessage } from "../src/providers/glm";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function worker(modelFor: OrchestratorOptions["modelFor"], budget?: OrchestratorOptions["budget"], maxTurns = 1) {
  const workspace = await mkdtemp(join(tmpdir(), "worker-continuation-"));
  cleanup.push(() => rm(workspace, { recursive: true, force: true }));
  await writeFile(join(workspace, "evidence.txt"), "retained evidence");
  const logPath = join(workspace, "events.jsonl");
  const log = createEventLog(logPath);
  const events: AgentEvent[] = [];
  const orchestrator = new Orchestrator({ workspace, logPath, parentMode: "read-only", modelFor, budget,
    async emit(event) { await log.append(event); events.push(event); } });
  cleanup.push(async () => { await orchestrator.cancelAll(); await log.close?.(); });
  const result = await orchestrator.spawn({ mode: "read", task: "Read evidence", max_turns: maxTurns }, { callId: "start" });
  expect(result.ok).toBe(true);
  const agentId = (JSON.parse(result.output) as { agent_id: string }).agent_id;
  return { orchestrator, agentId, events };
}

it("joins a partial worker promptly and resumes the same run, transcript and tool ledger", async () => {
  const requests: GlmMessage[][] = [];
  const { orchestrator, agentId, events } = await worker(() => async function* (messages) {
    requests.push(messages);
    if (requests.length === 1) {
      yield { type: "assistant_message", content: "Partial findings" };
      yield { type: "tool_call", id: "read", name: "read_file", args: { path: "evidence.txt" } };
      return;
    }
    if (requests.length === 2) {
      yield { type: "tool_call", id: "read", name: "read_file", args: { path: "evidence.txt" } };
      yield { type: "assistant_message", content: "More findings" };
      return;
    }
    yield { type: "assistant_message", content: "Final findings" };
  });
  const partial = await orchestrator.waitForAgents([agentId], 600);
  expect(partial.rows[0]).toMatchObject({ status: "waiting_input", summary: "Partial findings", summary_trust: "worker_report" });
  expect(partial.timedOut).toEqual([]);
  expect(requests).toHaveLength(1);
  expect(renderJoinPayload(partial)).toContain("独立核验");
  expect(orchestrator.resumeAgent(agentId)).toBe(true);
  // Replaying the same submission ID keeps one tool execution. Another allowance
  // is needed before the model can report a terminal response with no tool call.
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  expect(JSON.stringify(requests[1])).toContain("retained evidence");
  expect(events.filter(event => event.type === "tool_result" && event.callId === "read")).toHaveLength(1);
  expect(events.filter(event => event.type === "agent_spawned")).toHaveLength(1);
  expect((await orchestrator.waitForAgents([agentId], 600)).rows[0]).toMatchObject({ status: "waiting_input", summary: "More findings" });
  expect(orchestrator.resumeAgent(agentId)).toBe(true);
  expect((await orchestrator.waitForAgents([agentId], 600)).rows[0]).toMatchObject({ status: "done", summary: "Final findings" });
});

it("blocks the next worker request when the parent session budget is spent", async () => {
  let requests = 0;
  const { orchestrator, agentId, events } = await worker(() => async function* () {
    requests++;
    if (requests > 1) {
      yield { type: "assistant_message", content: "Unbudgeted request ran" };
      return;
    }
    yield { type: "usage", inputTokens: 10_000, outputTokens: 0 };
    yield { type: "tool_call", id: "read", name: "read_file", args: { path: "evidence.txt" } };
  }, { maxUsd: 0.005, pricePerMTok: 1 }, 2);
  const joined = await orchestrator.waitForAgents([agentId], 600);
  expect(joined.rows[0]).toMatchObject({ status: "failed" });
  expect(orchestrator.resumeAgent(agentId)).toBe(false);
  expect(requests).toBe(1);
  expect(events).toContainEqual(expect.objectContaining({ type: "agent_status", status: "failed", reason: "session budget exhausted" }));
});
