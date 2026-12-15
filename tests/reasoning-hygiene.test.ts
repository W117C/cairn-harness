import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEventLog, replay, type AgentEvent } from "../src/events";
import { atomicUnits, runCompaction, serializeConversation } from "../src/agent/compaction";
import { projectContext } from "../src/agent/context";
import { searchHistory } from "../src/agent/history-search";
import { runLoop } from "../src/agent/loop";
import { failureDigestFromEvents, writeLessons } from "../src/agent/memory/distill";
import { buildMemoryInjection } from "../src/agent/memory/inject";
import { streamDeepSeek, type DeepSeekToolSpec } from "../src/providers/deepseek";
import { streamOpenAI, toOpenAiWireMessages } from "../src/providers/openai";
import type { ProviderMessage } from "../src/providers";

const SECRET_THOUGHT = "SECRET_CHAIN_OF_THOUGHT_INTERNAL_STEP";
const PUBLIC_ANSWER = "Final user-facing answer.";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function reasoningSource(endpoint: string, model: string): string {
  return createHash("sha256").update(endpoint + "\0" + model).digest("hex");
}

function sseResponse(chunks: unknown[]): Response {
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("P0-02 reasoning_content hygiene", () => {
  it("excludes raw reasoning_content from assistant_message logs, compaction input, history search, and shared memory", async () => {
    const workspace = await makeTempDir("cairn-hygiene-ws-");
    const globalRoot = await makeTempDir("cairn-hygiene-global-");
    const logPath = join(workspace, ".agent", "sessions", "hygiene-session.jsonl");
    await mkdir(dirname(logPath), { recursive: true });
    const log = createEventLog(logPath);

    const fetchImpl = (async () =>
      sseResponse([
        { id: "turn-1", choices: [{ delta: { reasoning_content: SECRET_THOUGHT } }] },
        { id: "turn-1", choices: [{ delta: { content: PUBLIC_ANSWER }, finish_reason: "stop" }] },
        { id: "turn-1", choices: [], usage: { prompt_tokens: 12, completion_tokens: 6 } },
      ])) as unknown as typeof fetch;

    await runLoop({
      workspace,
      mode: "auto",
      maxSteps: 3,
      userMessage: "Explain the result.",
      events: log,
      provider: {
        stream(messages, tools) {
          return streamOpenAI(
            messages,
            {
              apiKey: "sk-test",
              model: "deepseek-flash",
              baseURL: "https://api.deepseek.com/chat/completions",
              deepseekNative: true,
              reasoningEffort: "high",
              fetchImpl,
            },
            tools,
          );
        },
      },
    });
    await log.close?.();

    const persisted = await replay(logPath);
    expect(persisted.some((e) => e.type === "thinking_delta" && e.text.includes(SECRET_THOUGHT))).toBe(true);

    const assistantMessages = persisted.filter((e) => e.type === "assistant_message");
    const assistantDeltas = persisted.filter((e) => e.type === "assistant_delta");
    expect(assistantDeltas.map((e) => e.text).join("")).toBe(PUBLIC_ANSWER);
    for (const msg of assistantMessages) {
      expect(msg.content).not.toContain(SECRET_THOUGHT);
    }
    for (const delta of assistantDeltas) {
      expect(delta.text).not.toContain(SECRET_THOUGHT);
    }

    const projected = projectContext(persisted);
    const assistantProjected = projected.filter((m) => m.role === "assistant");
    expect(assistantProjected.map((m) => m.content).join("")).toBe(PUBLIC_ANSWER);
    expect(assistantProjected.map((m) => m.content).join("")).not.toContain(SECRET_THOUGHT);

    // Compaction serialization never forwards raw reasoning_content
    const serialized = serializeConversation(persisted, 2000);
    expect(serialized).toContain(PUBLIC_ANSWER);
    expect(serialized).not.toContain(SECRET_THOUGHT);

    // History search excludes thinking_delta / raw reasoning_content
    const searchRes = searchHistory({
      entries: persisted.map((event, idx) => ({
        event,
        ref: { workspace, sessionId: "hygiene-session", eventId: idx + 1 },
      })),
      query: SECRET_THOUGHT,
    });
    expect(searchRes.kind).toBe("ok");
    if (searchRes.kind === "ok") {
      expect(searchRes.hits).toHaveLength(0);
    }

    // Shared memory distillation & injection never capture or forward raw reasoning_content
    const failedEvents: AgentEvent[] = [
      ...persisted,
      { type: "tool_call", id: "call-fail-1", name: "read_file", args: { path: "missing.ts" } },
      { type: "tool_result", callId: "call-fail-1", ok: false, output: "ENOENT" },
      { type: "tool_call", id: "call-fail-2", name: "read_file", args: { path: "missing.ts" } },
      { type: "tool_result", callId: "call-fail-2", ok: false, output: "ENOENT" },
    ];
    expect(failureDigestFromEvents(failedEvents)).not.toContain(SECRET_THOUGHT);
    await writeLessons({
      events: failedEvents,
      logPath,
      workspace,
      emit: async () => {},
    });
    const injection = await buildMemoryInjection({
      workspace,
      globalRoot,
      queryText: SECRET_THOUGHT,
    });
    expect(injection.project ?? "").not.toContain(SECRET_THOUGHT);
    expect(injection.global ?? "").not.toContain(SECRET_THOUGHT);
  });

  it("strips stale reasoning_content cleanly when switching endpoint/gateway or model (source hash mismatch)", async () => {
    const gatewayA = "https://gateway-a.example/v1/chat/completions";
    const gatewayB = "https://gateway-b.example/v1/chat/completions";
    const sourceA = reasoningSource(gatewayA, "deepseek-flash");

    const assistantHistory: ProviderMessage[] = [
      { role: "user", content: "First question" },
      {
        role: "assistant",
        content: "First answer",
        reasoning: { content: SECRET_THOUGHT, source: sourceA },
      },
      { role: "user", content: "Follow-up question" },
    ];

    // Pure wire serializer strips mismatched source
    const sourceB = reasoningSource(gatewayB, "deepseek-flash");
    const wireB = toOpenAiWireMessages(assistantHistory, sourceB);
    expect(JSON.stringify(wireB)).not.toContain(SECRET_THOUGHT);
    expect(JSON.stringify(wireB)).not.toContain("reasoning_content");

    // Live streamOpenAI call to gateway B strips gateway A's reasoning_content
    const capturedBodies: Record<string, unknown>[] = [];
    const fetchImpl = (async (_url: unknown, init: unknown) => {
      capturedBodies.push(JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
      return sseResponse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }]);
    }) as unknown as typeof fetch;

    for await (const _ of streamOpenAI(assistantHistory, {
      apiKey: "sk-test",
      model: "deepseek-flash",
      baseURL: gatewayB,
      reasoningEffort: "high",
      fetchImpl,
    })) {
      // drain
    }
    expect(JSON.stringify(capturedBodies[0])).not.toContain(SECRET_THOUGHT);
    expect(JSON.stringify(capturedBodies[0])).not.toContain("reasoning_content");

    // Switching gateway with tool-call history and thinking disabled strips stale reasoning cleanly
    const toolHistory: ProviderMessage[] = [
      { role: "user", content: "Run check" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "tc-1", type: "function", function: { name: "read_probe", arguments: "{}" } }],
        reasoning: { content: SECRET_THOUGHT, source: sourceA },
      },
      { role: "tool", tool_call_id: "tc-1", content: "ok" },
    ];
    const tools: DeepSeekToolSpec[] = [{
      type: "function",
      function: { name: "read_probe", parameters: { type: "object", properties: {} } },
    }];

    for await (const _ of streamDeepSeek(
      toolHistory,
      { apiKey: "sk-test", model: "deepseek-flash", endpoint: gatewayB, reasoningEffort: "off", fetchImpl },
      tools,
    )) {
      // drain
    }
    expect(capturedBodies).toHaveLength(2);
    expect(JSON.stringify(capturedBodies[1])).not.toContain(SECRET_THOUGHT);
    expect(JSON.stringify(capturedBodies[1])).not.toContain("reasoning_content");

    // Switching gateway on native DeepSeek with thinking enabled + tools fails closed without leaking thought
    await expect(async () => {
      for await (const _ of streamDeepSeek(
        toolHistory,
        { apiKey: "sk-test", model: "deepseek-flash", endpoint: gatewayB, reasoningEffort: "high", fetchImpl },
        tools,
      )) {
        // drain
      }
    }).rejects.toThrow(/缺少同源 reasoning_content/);
    // Request was rejected before hitting fetchImpl
    expect(capturedBodies).toHaveLength(2);
  });

  it("handles missing reasoning_content cleanly across compaction and resume", async () => {
    const workspace = await makeTempDir("cairn-hygiene-compact-");
    const logPath = join(workspace, ".agent", "sessions", "resume.jsonl");
    await mkdir(dirname(logPath), { recursive: true });
    const log = createEventLog(logPath);

    // Legacy / non-reasoning session history: thinking_delta without e.reasoning + tool_call without reasoningId
    const rawEvents: AgentEvent[] = [
      { type: "user_message", content: "Inspect file a.ts" },
      { type: "thinking_delta", callId: "c1", text: "ephemeral non-native thinking" },
      { type: "tool_call", id: "call-1", name: "read_file", args: { path: "a.ts" } },
      { type: "tool_result", callId: "call-1", ok: true, output: "contents of a.ts" },
      { type: "assistant_message", content: "Read a.ts." },
      { type: "user_message", content: "Now summarize and continue." },
    ];
    for (const ev of rawEvents) await log.append(ev);

    const loadedBeforeCompact = await replay(logPath);
    expect(() => atomicUnits(loadedBeforeCompact)).not.toThrow();

    const projectedBefore = projectContext(loadedBeforeCompact);
    expect(projectedBefore.some((m) => m.role === "assistant" && m.reasoning !== undefined)).toBe(false);

    // Compact the earlier tool-call turn cleanly
    const compactOutcome = await runCompaction({
      events: loadedBeforeCompact,
      trigger: "manual",
      reason: "user_request",
      summarizer: async ({ conversation }) => {
        expect(conversation).not.toContain("ephemeral non-native thinking");
        return { text: "## Objective\nInspect a.ts\n## Relevant Files\n- a.ts" };
      },
      config: { tailMinTokens: 1, tailMaxTokens: 10, minProgress: 0.1 },
    });
    expect(compactOutcome.ok).toBe(true);
    if (!compactOutcome.ok) throw new Error("expected compaction to succeed");

    await log.append(compactOutcome.event);
    await log.close?.();

    // Resume from disk after compaction with DeepSeek thinking enabled + tools:
    // Because the un-reasoned tool_call was compacted into summary, resume succeeds cleanly.
    const resumedEvents = await replay(logPath);
    const resumedHistory = projectContext(resumedEvents);
    expect(resumedHistory.some((m) => m.role === "assistant" && (m.tool_calls?.length ?? 0) > 0)).toBe(false);

    const capturedBodies: Record<string, unknown>[] = [];
    const fetchImpl = (async (_url: unknown, init: unknown) => {
      capturedBodies.push(JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
      return sseResponse([{ choices: [{ delta: { content: "Resumed cleanly." }, finish_reason: "stop" }] }]);
    }) as unknown as typeof fetch;

    const tools: DeepSeekToolSpec[] = [{
      type: "function",
      function: { name: "read_file", parameters: { type: "object", properties: {} } },
    }];

    const outputs: AgentEvent[] = [];
    for await (const ev of streamDeepSeek(
      resumedHistory,
      {
        apiKey: "sk-test",
        model: "deepseek-flash",
        endpoint: "https://api.deepseek.com/chat/completions",
        reasoningEffort: "high",
        fetchImpl,
      },
      tools,
    )) {
      outputs.push(ev);
    }

    expect(capturedBodies).toHaveLength(1);
    expect(JSON.stringify(capturedBodies[0])).not.toContain("reasoning_content");
    expect(outputs.some((e) => e.type === "assistant_delta" && e.text === "Resumed cleanly.")).toBe(true);
  });
});
