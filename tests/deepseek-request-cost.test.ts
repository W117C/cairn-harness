import { describe, expect, it } from "vitest";
import { RequestMeter, deepSeekCost } from "../src/agent/metering";
import type { ModelOutput } from "../src/providers";
import { streamDeepSeek } from "../src/providers/deepseek";
import { streamOpenAI } from "../src/providers/openai";

const complete = {
  prompt_tokens: 10_000, completion_tokens: 1_000, prompt_cache_hit_tokens: 8_000,
  completion_tokens_details: { reasoning_tokens: 400 },
};
const reply = (usage?: unknown) => ({ choices: [{ message: { content: "ok" }, delta: { content: "ok" }, finish_reason: "stop" }], usage });
const sse = (...frames: unknown[]) => new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n");

async function run(usage: unknown, options: {
  stream?: boolean; disabled?: boolean; generic?: boolean; model?: string; override?: string; attempts?: Response[];
} = {}) {
  const meter = new RequestMeter();
  const bodies: string[] = [];
  const events: ModelOutput[] = [];
  const stream = options.stream ?? false;
  const fetchImpl: typeof fetch = async (_, init) => {
    bodies.push(String(init?.body));
    return options.attempts?.shift() ?? (stream ? sse(reply(usage)) : Response.json(reply(usage)));
  };
  const endpoint = "https://offline.invalid";
  const opts = {
    apiKey: "offline", model: options.model ?? "deepseek-flash", stream, fetchImpl,
    extraBody: options.override ? { model: options.override } : undefined,
    metering: options.disabled ? undefined : { meter, category: "main" as const },
  };
  const output = options.generic ? streamOpenAI([], { ...opts, baseURL: endpoint }) : streamDeepSeek([], { ...opts, endpoint });
  for await (const event of output) events.push(event);
  return { ...meter.seal(), events, bodies, usages: events.filter(e => e.type === "usage") };
}

describe("DeepSeek offline transport accounting", () => {
  it.each([true, false])("prices inclusive input once and preserves wire and output (stream=%s)", async stream => {
    const on = await run(complete, { stream });
    const off = await run(complete, { stream, disabled: true });
    expect(on.bodies).toHaveLength(1);
    expect(on.bodies).toEqual(off.bodies);
    expect(on.events).toEqual(off.events);
    expect(off.requests).toHaveLength(0);
    expect(on.usages).toEqual([{ type: "usage", inputTokens: 10_000, outputTokens: 1_000, cacheReadInputTokens: 8_000, reasoningOutputTokens: 400 }]);
    expect(on.totals.usage).toEqual({ inputTokens: 2_000, outputTokens: 1_000, cacheReadInputTokens: 8_000, cacheWriteInputTokens: null });
    expect(on.totals.cost).toBeCloseTo(0.001848, 12);
  });

  it("prices the wire override, not the configured model, with a disjoint write bucket", async () => {
    const r = await run({ ...complete, cache_creation_input_tokens: 1_000 }, { override: "deepseek-v4-pro" });
    expect(r.totals.usage).toMatchObject({ inputTokens: 1_000, cacheWriteInputTokens: 1_000 });
    expect(r.totals.cost).toBeCloseTo(0.006952, 12);
  });

  it("does not price a matching model on another provider or an unknown native model", async () => {
    expect((await run(complete, { generic: true })).totals.cost).toBeNull();
    expect((await run(complete, { override: "custom" })).totals.cost).toBeNull();
  });

  it.each([
    [{}, { inputMissing: true, outputMissing: true }],
    [{ prompt_tokens: 0 }, { outputMissing: true }],
    [{ completion_tokens: 0 }, { inputMissing: true }],
  ] as const)("separates omitted totals from explicit zero in %j even without the meter", async (usage, flags) => {
    for (const disabled of [true, false]) {
      const r = await run(usage, { disabled });
      expect(r.usages).toEqual([{ type: "usage", inputTokens: 0, outputTokens: 0, ...flags }]);
      if (!disabled) expect(r.totals.cost).toBeNull();
    }
  });

  it("prices reported zero and uses the last cumulative stream frame", async () => {
    const zero = { prompt_tokens: 0, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } };
    const r = await run(undefined, { stream: true, attempts: [sse({ usage: complete }, reply(zero))] });
    expect(r.usages).toEqual([{ type: "usage", inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0 }]);
    expect(r.totals.cost).toBe(0);
    const absent = await run(undefined);
    expect(absent.usages).toHaveLength(0);
    expect(absent.totals.cost).toBeNull();
  });

  it.each([
    { prompt_cache_hit_tokens: undefined }, { prompt_cache_hit_tokens: 10_001 },
    { cache_creation_input_tokens: 2_001 }, { cache_creation_input_tokens: -1 },
    { completion_tokens: undefined }, { prompt_tokens: undefined }, { prompt_tokens: 10_000.5 },
  ])("rejects incomplete or invalid buckets %j", async patch => {
    expect((await run({ ...complete, ...patch })).totals.cost).toBeNull();
  });

  it("retains the measured receipt when a missing cache split prevents pricing", async () => {
    const report = await run({ prompt_tokens: 10, completion_tokens: 8 });
    expect(report.totals.usage).toMatchObject({ inputTokens: 10, outputTokens: 8, cacheReadInputTokens: null });
    expect(report.totals.cost).toBeNull();
  });

  it("requires all prices even if an unreported write would otherwise fold into input", () => {
    const usage = { inputTokens: 2_000, outputTokens: 1_000, cacheReadInputTokens: 8_000, cacheWriteInputTokens: null };
    const prices = { inputTokens: 0.3, outputTokens: 1.2, cacheReadInputTokens: 0.006, cacheWriteInputTokens: 0.3 };
    for (const key of Object.keys(prices)) expect(deepSeekCost(usage, { ...prices, [key]: null })).toBeNull();
    expect(deepSeekCost(usage, { ...prices, cacheWriteInputTokens: 0.4 })).toBeNull();
  });

  it.each([true, false])("counts a 502 receipt before retry without emitting it (stream=%s)", async stream => {
    const failed = Response.json({ error: { message: "retry" }, usage: complete },
      { status: 502, headers: { "retry-after": "0" } });
    const r = await run(complete, { stream, attempts: [failed] });
    expect(r.requests.map(x => x.outcome)).toEqual(["failed", "ok"]);
    expect(r.usages).toHaveLength(1);
    expect(r.bodies).toHaveLength(2);
    expect(r.bodies[0]).toBe(r.bodies[1]);
    expect(r.requests[0].cost).toBeCloseTo(0.001848, 12);
    expect(r.totals.cost).toBeCloseTo(0.003696, 12);
  });

  it.each([200, 400])("keeps the usage of a non-streaming error without masking HTTP %i", async status => {
    const meter = new RequestMeter();
    const output = streamDeepSeek([], { stream: false, model: "deepseek-flash", apiKey: "offline",
      endpoint: "https://offline.invalid", metering: { meter, category: "summary" },
      fetchImpl: async () => Response.json({ error: { message: "rejected" }, usage: complete }, { status }),
    });
    await expect(output.next()).rejects.toThrow(status === 200 ? "响应错误" : "HTTP 400");
    expect(meter.seal().requests).toMatchObject([{ outcome: "failed", cost: expect.closeTo(0.001848, 12) }]);
  });

  it("accounts separately for failed attempts with and without usage, but only emits the success", async () => {
    const error = { type: "502", message: "offline retry" };
    const r = await run(complete, { stream: true, attempts: [sse({ error }), sse({ error, usage: complete })] });
    expect(r.requests.map(x => x.outcome)).toEqual(["failed", "failed", "ok"]);
    expect(new Set(r.bodies).size).toBe(1);
    expect(r.usages).toHaveLength(1);
    expect(r.requests[0].cost).toBeNull();
    expect(r.requests[1].cost).toBeCloseTo(0.001848, 12);
    expect(r.requests[2].cost).toBeCloseTo(0.001848, 12);
    expect(r.totals.cost).toBeNull();
  });
});
