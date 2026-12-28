import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calibrateFactor, DEFAULT_COMPACTION_CONFIG, runCompaction, selectCut } from "../src/agent/compaction";
import { goalStopDecision, goalWindowSpend } from "../src/agent/goal";
import { BudgetCascadeBandit } from "../src/agent/orchestrator-budget";
import { createSessionSummarizer } from "../src/agent/session-provider";
import { createWorkerProvider } from "../src/agent/worker-runtime";
import { replay, type AgentEvent, type CompactionEvent, type UsageEvent } from "../src/events";
import { emptyUsageAnalytics, foldUsageAnalytics, mergeUsageAnalytics, usageAnalyticsSnapshot } from "../src/main/usage-analytics";
import { usageTotals } from "../src/main/usage-ledger";
import { scanUsageFile, type UsageFileCache } from "../src/main/usage-ledger-scan";
import { DEFAULT_MODEL_TABLE } from "../src/providers/registry";
import { toWorkerModel } from "../src/providers/worker-adapters";
import { streamOpenAI } from "../src/providers/openai";

const model = "deepseek-flash";
const native = { billingProvider: "deepseek" as const };
const counts = { inputTokens: 10_000, outputTokens: 1_000 };
const details = { cacheReadInputTokens: 8_000, cacheWriteInputTokens: 1_000, reasoningOutputTokens: 400 };
const main: UsageEvent = { type: "usage", ...counts, ...details, model, ...native };
const summary: CompactionEvent = {
  type: "compaction", trigger: "auto", reason: "threshold", summary: "earlier", compressed_event_ids: [1],
  summary_offset: 2, tokens_before: 500, tokens_after: 100, usage: { ...counts, ...details, ...native }, model,
};
const config = { ...DEFAULT_COMPACTION_CONFIG, inputLimit: 1_000, maxOutputReserve: 100, ratio: 0.5,
  tailMinTokens: 1, tailMaxTokens: 50, retryBackoffMs: 1 };
function history(): AgentEvent[] {
  return [{ type: "user_message", content: "goal" }, ...["a", "b", "c"].map(c => ({ type: "assistant_message" as const, content: c.repeat(800) }))];
}
function summarize(usage: unknown) {
  const transport = toWorkerModel(DEFAULT_MODEL_TABLE.find(s => s.provider === "deepseek" && s.model === model)!, {
    fetchImpl: async () => Response.json({ choices: [{ message: { content: "## Objective\n- goal\n## Work State\n- continue" }, finish_reason: "stop" }], usage }),
  });
  return createSessionSummarizer(model, undefined, (messages, opts) => transport(messages, [], { stream: opts?.stream }));
}
const summarizer = summarize({ prompt_tokens: 10_000, completion_tokens: 1_000, prompt_cache_hit_tokens: 8_000,
  cache_creation_input_tokens: 1_000, completion_tokens_details: { reasoning_tokens: 400 } });
function project(events: AgentEvent[]) {
  const acc = emptyUsageAnalytics();
  for (const event of events) foldUsageAnalytics(acc, event);
  return usageAnalyticsSnapshot(acc);
}

describe("recorded costs, independent of the transport meter and spending gates", () => {
  beforeEach(() => { vi.stubEnv("DEEPSEEK_API_KEY", "offline"); vi.stubEnv("DEEPSEEK_ENDPOINT", "https://offline.invalid"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("does not infer a provider from a matching gateway model or historical name alone", async () => {
    const rows: AgentEvent[] = [];
    const usage = { prompt_tokens: 10_000, completion_tokens: 1_000, prompt_cache_hit_tokens: 8_000 };
    for await (const e of streamOpenAI([], { stream: false, model, apiKey: "offline", baseURL: "https://offline.invalid",
      fetchImpl: async () => Response.json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage }),
    })) if (e.type === "usage") rows.push({ ...e, model });
    expect(project(rows).bySource).toMatchObject([{ model, estimatedCount: 0, estimatedUsd: null }]);
    const historical = { type: "usage" as const, model, ...counts, ...details };
    expect(project([historical, main]).bySource).toMatchObject([{ usageCount: 2, estimatedCount: 1, estimatedUsd: null }]);
  });

  it("keeps provider evidence on the ordinary summary without manufacturing a usage event", async () => {
    const result = await runCompaction({ events: history(), config, trigger: "auto", reason: "threshold", summarizer });
    if (!result.ok) throw new Error(result.why);
    expect(result.event.usage).toEqual({ ...counts, ...details, ...native });
    expect(usageTotals([result.event])).toMatchObject({ ...counts, usageCount: 1, cacheReadTokens: 8_000 });
    expect(project([result.event]).bySource[0]).toMatchObject({ model, source: "summary", estimatedCount: 1,
      cacheWriteTokens: 1_000, reasoningTokens: 400, cacheWriteMeasured: 1, reasoningMeasured: 1 });
    expect(project([result.event]).bySource[0].estimatedUsd).toBeCloseTo(0.001848, 12);
    expect(goalWindowSpend([result.event], model).spentUsd).toBe(0);
  });

  it("preserves a missing side in a summary, including when its other total is zero", async () => {
    const result = await summarize({ completion_tokens: 0 })({ system: "s", conversation: "c" });
    expect(result.usage).toEqual({ inputTokens: 0, inputMissing: true, outputTokens: 0, ...native });
    expect(project([{ ...summary, usage: result.usage }]).buckets[0]).toMatchObject({ inputMeasured: 0, outputMeasured: 1 });
  });

  it("counts the worker usage, not its compaction mirror, and settles only legacy totals", async () => {
    const emitted: AgentEvent[] = [];
    const settled: unknown[] = [];
    const events = history();
    const worker = createWorkerProvider({ system: [], tools: [], readEvents: () => events, model: async function* () {},
      compaction: { agentId: "w", config, summarizer, toolsSchemaChars: 0,
        onCompaction: async e => { emitted.push(e); }, onUsage: u => { settled.push(u); } } });
    for await (const _ of worker.stream([], [])) { /* consume the actual worker pipeline */ }
    expect(emitted.map(e => e.type)).toEqual(["compaction", "usage"]);
    expect(settled).toEqual([counts]);
    expect(emitted[1]).toMatchObject({ ...details, agent_id: "w" });
    expect(usageTotals(emitted)).toMatchObject({ ...counts, usageCount: 1, cacheReadTokens: 8_000 });
    expect(project(emitted).bySource).toMatchObject([{ source: "worker_summary", model, workerUsageCount: 1, estimatedCount: 1 }]);
    expect(usageTotals([emitted[0]]).usageCount).toBe(0);
  });

  it("does not conflate main, worker, prediction or adopted summary, or price a placeholder zero", () => {
    const empty = { type: "usage" as const, model, ...native, inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0 };
    const events: AgentEvent[] = [empty, { ...empty, inputMissing: true, outputMissing: true },
      { ...main, source: "compaction_prediction" }, { ...summary, usage: undefined },
      { ...main, agent_id: "w" }, { ...summary, agent_id: "w" }, summary];
    const a = project(events);
    expect(usageTotals(events)).toMatchObject({ usageCount: 5, inputTokens: 30_000, outputTokens: 3_000, cacheReadTokens: 24_000 });
    expect(a.buckets).toMatchObject([{ usageCount: 5, inputMeasured: 4, outputMeasured: 4, workerUsageCount: 1 }]);
    expect(a.bySource).toMatchObject([
      { source: "main", usageCount: 2, estimatedCount: 1, estimatedUsd: null },
      { source: "compaction_prediction", usageCount: 1, estimatedCount: 1 },
      { source: "worker", usageCount: 1, estimatedCount: 1 },
      { source: "summary", usageCount: 1, estimatedCount: 1 },
    ]);
    expect(project([empty]).bySource[0].estimatedUsd).toBe(0);
  });

  it("does not count fractional or unsafe token counts as measured receipts", () => {
    const row = { ...main, inputTokens: 10_000.5, outputTokens: Number.MAX_SAFE_INTEGER + 1, cacheReadInputTokens: 0.5 };
    expect(usageTotals([row])).toMatchObject({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 });
    expect(project([row]).bySource).toMatchObject([{ inputMeasured: 0, outputMeasured: 0, cacheReadMeasured: 0, estimatedUsd: null }]);
  });

  it("leaves a missing model, missing cache, invalid buckets and unknown tiers unpriced", () => {
    for (const row of [{ ...main, model: undefined }, { ...main, cacheReadInputTokens: undefined },
      { ...main, cacheReadInputTokens: 9_001 }, { ...main, model: "unknown" }, { ...main, cacheWriteInvalid: true as const }]) {
      expect(project([row]).bySource).toMatchObject([{ estimatedUsd: null, estimatedCount: 0 }]);
    }
    expect(project([{ ...main, model: "deepseek-strong" }]).bySource[0].estimatedUsd).toBeCloseTo(0.006952, 12);
  });

  it("scans and merges by recorded source without expanding parents, mutating cached rows or rewriting old JSONL", async () => {
    const dir = await mkdtemp(join(process.cwd(), ".usage-accounting-"));
    try {
      const old = join(dir, "old.jsonl"), child = join(dir, "child.jsonl");
      const legacy = [{ type: "usage", ...counts }, { ...summary, usage: counts }, main];
      const lines = (rows: unknown[]) => rows.map(row => JSON.stringify(row) + "\n").join("");
      await writeFile(old, lines(legacy));
      await writeFile(child, lines([{ type: "session_meta", lineage: { parent: "old", boundary: 3 } }, main, summary]));
      const cache: UsageFileCache = new Map();
      const first = await scanUsageFile(old, cache);
      expect(first.totals).toMatchObject({ usageCount: 3, inputTokens: 30_000 });
      first.analytics.bySource[0].inputTokens = 3;
      const acc = emptyUsageAnalytics();
      for (const file of [old, child]) mergeUsageAnalytics(acc, (await scanUsageFile(file, cache)).analytics);
      const rows = usageAnalyticsSnapshot(acc).bySource;
      expect(rows).toMatchObject([
        { source: "main", model: null, inputTokens: 10_000, estimatedUsd: null },
        { source: "summary", model, usageCount: 2, cacheReadMeasured: 1, estimatedCount: 1, estimatedUsd: null },
        { source: "main", model, usageCount: 2, cacheWriteTokens: 2_000, reasoningTokens: 800, estimatedCount: 2 },
      ]);
      expect(rows[2].estimatedUsd).toBeCloseTo(0.003696, 12);
      expect(await replay(old)).toEqual(legacy);
      expect(await readFile(old, "utf8")).toBe(lines(legacy));
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("keeps both budget decisions at $0.003 even though the local estimate is below it", () => {
    const spentUsd = goalWindowSpend([main, summary], model).spentUsd;
    expect(spentUsd).toBeCloseTo(0.0042, 12);
    expect(goalStopDecision({ turn: 1, spec: { objective: "test", maxTurns: 4, maxUsd: 0.003 },
      spentUsd, evidence: "absent", wrote: true, truncated: false }).kind).toBe("stop");
    const gate = new BudgetCascadeBandit({ budget: { maxUsd: 0.003, pricePerMTok: 0, priceModel: model },
      sessionUsage: main, mainUsage: main, workers: new Map(), opts: { emit: async () => {} }, cleanupWrite: async () => {} });
    expect(gate.budgetEstimateUsd()).toBeCloseTo(0.0042, 12);
    expect(gate.budgetBlocked()).toBe(true);
    expect(project([main]).bySource).toMatchObject([{ estimatedUsd: expect.closeTo(0.001848, 12) }]);
  });

  it("keeps calibration and tail selection identical across the old and enriched event sizes", () => {
    const pairs: [AgentEvent, AgentEvent][] = [
      [{ type: "usage", ...counts, ...details, model }, { ...main, inputMissing: true }],
      [{ ...summary, usage: counts }, summary],
      [{ type: "usage", ...counts, model, source: "compaction_prediction" }, { ...main, source: "compaction_prediction" }],
      [{ type: "usage", ...counts, agent_id: "w" }, { type: "usage", ...counts, ...details, agent_id: "w", workerSummaryModel: model }],
    ];
    for (const [before, after] of pairs) {
      const window = (event: AgentEvent) => [{ type: "assistant_message" as const, content: "z".repeat(3_000) }, event];
      expect(calibrateFactor(window(after))).toBe(calibrateFactor(window(before)));
      const offsets = (event: AgentEvent) => Array.from({ length: 120 }, (_, n) => selectCut(window(event),
        { ...config, tailMinTokens: n, tailMaxTokens: n },
        { availableTokens: 900, keepFirst: new Set(), excluded: new Set(), lastUserMsgId: 0, units: [] }).offset);
      const baseline = offsets(before);
      expect(new Set(baseline)).toEqual(new Set([2, 3]));
      expect(offsets(after)).toEqual(baseline);
    }
  });
});
