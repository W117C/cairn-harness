// DeepSeek native wire 判卷（2026-12-12）：官方 V4.1 形状与别家「OpenAI 兼容」有三处硬差别——
//   ① `thinking` 缺省 **enabled**：不发字段 = 服务端开思考 ⇒ 适配层必须**永远显式**写开关；
//   ② 档位放在顶层 `reasoning_effort`，`thinking` 只留开关；
//   ③ 思考 + 工具时，同源历史里的 `reasoning_content` 必须完整回放（包括连续工具调用）。
// 外加：缓存读数（prompt_cache_hit_tokens / prompt_tokens_details.cached_tokens）、图像 parts。
// 这组此前没有专门判卷（reasoning-wire 只覆盖通用 OpenAI 形状），native 分支等于裸奔。
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { streamDeepSeek, type DeepSeekToolSpec } from "../src/providers/deepseek";
import type { ProviderMessage } from "../src/providers";

const KEY = "sk-test-deepseek";
const STANDARD = "https://api.deepseek.com/chat/completions";
const BETA = "https://api.deepseek.com/beta/chat/completions";

type Captured = { body: Record<string, unknown>; events: { type: string; [k: string]: unknown }[] };

async function run(opts: {
  endpoint?: string;
  reasoningEffort?: "off" | "low" | "medium" | "high" | "max";
  messages?: ProviderMessage[];
  sse?: string;
  tools?: DeepSeekToolSpec[];
  extraBody?: Record<string, unknown>;
}): Promise<Captured> {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = (async (_url: unknown, init: unknown) => {
    bodies.push(JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
    return new Response(opts.sse ?? 'data: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n', {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }) as unknown as typeof fetch;
  const events: { type: string; [k: string]: unknown }[] = [];
  for await (const e of streamDeepSeek(opts.messages ?? [{ role: "user", content: "hi" }], {
    apiKey: KEY,
    model: "deepseek-flash",
    endpoint: opts.endpoint ?? STANDARD,
    fetchImpl,
    ...(opts.reasoningEffort !== undefined ? { reasoningEffort: opts.reasoningEffort } : {}),
    ...(opts.extraBody !== undefined ? { extraBody: opts.extraBody } : {}),
  }, opts.tools)) {
    events.push(e as unknown as { type: string; [k: string]: unknown });
  }
  return { body: bodies[0]!, events };
}

/** 与适配器内部同一条来源哈希：sha256(endpoint + "\0" + model)。 */
function reasoningSource(endpoint: string, model = "deepseek-flash"): string {
  return createHash("sha256").update(endpoint + "\0" + model).digest("hex");
}

describe("thinking 开关：DeepSeek 的「不表态」= 开，适配层必须显式写", () => {
  it("未给 effort / off ⇒ thinking:{type:'disabled'}，且不发顶层 reasoning_effort", async () => {
    for (const effort of [undefined, "off"] as const) {
      const { body } = await run(effort === undefined ? {} : { reasoningEffort: effort });
      expect(body.thinking).toEqual({ type: "disabled" });
      expect("reasoning_effort" in body).toBe(false);
    }
  });

  it("给了档位 ⇒ thinking:{type:'enabled'}，effort 在顶层", async () => {
    for (const effort of ["low", "high", "max"] as const) {
      const { body } = await run({ reasoningEffort: effort });
      expect(body.thinking).toEqual({ type: "enabled" });
      expect(body.reasoning_effort).toBe(effort);
    }
  });
});

describe("reasoning_content 回放分域：思考 + 工具时只回传同源历史", () => {
  const history = (source: string): ProviderMessage[] => [
    { role: "user", content: "上一问" },
    {
      role: "assistant",
      content: "上一答",
      reasoning: { content: "上一次的思考", source },
    } as ProviderMessage,
    { role: "user", content: "接着来" },
  ];
  const tools: DeepSeekToolSpec[] = [{
    type: "function",
    function: { name: "read_probe", parameters: { type: "object", properties: {} } },
  }];
  const toolHistory = (source: string): ProviderMessage[] => [
    { role: "user", content: "查两轮" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call-1", type: "function", function: { name: "read_probe", arguments: "{}" } }],
      reasoning: { content: "第一轮思考", source },
    } as ProviderMessage,
    { role: "tool", tool_call_id: "call-1", content: "一" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call-2", type: "function", function: { name: "read_probe", arguments: "{}" } }],
      reasoning: { content: "第二轮思考", source },
    } as ProviderMessage,
    { role: "tool", tool_call_id: "call-2", content: "二" },
    { role: "user", content: "继续" },
  ];

  it("标准端点 + 思考 + 工具：同源 reasoning_content 原样回放", async () => {
    const { body } = await run({
      messages: history(reasoningSource(STANDARD)),
      reasoningEffort: "high",
      tools,
    });
    const msgs = body.messages as Record<string, unknown>[];
    const assistant = msgs.find((m) => m.role === "assistant");
    expect(assistant).toBeDefined();
    expect(assistant?.reasoning_content).toBe("上一次的思考");
  });

  it.each([BETA, "https://api.deepseek.com/beta2/chat/completions"])(
    "%s + 思考 + 工具：按同源历史回放，不靠 /beta 路径猜协议",
    async (endpoint) => {
      const source = reasoningSource(endpoint);
      const { body } = await run({ endpoint, messages: history(source), reasoningEffort: "high", tools });
      const msgs = body.messages as Record<string, unknown>[];
      expect(msgs.find((m) => m.role === "assistant")?.reasoning_content).toBe("上一次的思考");
    },
  );

  it("连续工具调用：每个同源 assistant tool_calls 都带回自己的 reasoning_content", async () => {
    const source = reasoningSource(STANDARD);
    const { body } = await run({
      messages: toolHistory(source),
      reasoningEffort: "high",
      tools,
    });
    const msgs = body.messages as Record<string, unknown>[];
    const assistants = msgs.filter((m) => m.role === "assistant");
    expect(assistants.map((m) => m.reasoning_content)).toEqual(["第一轮思考", "第二轮思考"]);
  });

  it("来源 hash 不匹配（别家/别端点留下的思考）⇒ 不回放（不拿错模型的思考喂输入）", async () => {
    const { body } = await run({
      messages: history("not-this-source"),
      reasoningEffort: "high",
      tools,
    });
    const msgs = body.messages as Record<string, unknown>[];
    expect("reasoning_content" in msgs.find((m) => m.role === "assistant")!).toBe(false);
  });

  it("非思考 ⇒ 即使来源相同也不回放", async () => {
    const { body } = await run({
      messages: history(reasoningSource(STANDARD)),
      reasoningEffort: "off",
      tools,
    });
    expect(JSON.stringify(body.messages)).not.toContain("reasoning_content");
  });

  it("无工具 ⇒ 即使思考来源相同也不回放", async () => {
    const { body } = await run({
      messages: history(reasoningSource(STANDARD)),
      reasoningEffort: "high",
    });
    expect(JSON.stringify(body.messages)).not.toContain("reasoning_content");
  });

  it("旧记录缺同源 reasoning_content ⇒ 发请求前给出可操作错误", async () => {
    await expect(run({
      messages: [{
        role: "assistant",
        content: null,
        tool_calls: [{ id: "old-call", type: "function", function: { name: "read_probe", arguments: "{}" } }],
      }],
      reasoningEffort: "high",
      tools,
    })).rejects.toThrow(/关闭 thinking.*新建会话/);
  });

  it("extraBody 关闭思考 ⇒ 即使原档位为 high 也不回传", async () => {
    const { body } = await run({
      messages: toolHistory(reasoningSource(STANDARD)),
      reasoningEffort: "high",
      tools,
      extraBody: { thinking: { type: "disabled" } },
    });
    expect(body.thinking).toEqual({ type: "disabled" });
    expect(JSON.stringify(body.messages)).not.toContain("reasoning_content");
  });

  it("extraBody 关闭思考 ⇒ 旧工具历史不再误报缺少 reasoning_content", async () => {
    await expect(run({
      messages: [{
        role: "assistant",
        content: null,
        tool_calls: [{ id: "old-call", type: "function", function: { name: "read_probe", arguments: "{}" } }],
      }],
      reasoningEffort: "high",
      tools,
      extraBody: { thinking: { type: "disabled" } },
    })).resolves.toBeDefined();
  });

  it("extraBody 开启思考 ⇒ 即使原档位为 off 也回传", async () => {
    const { body } = await run({
      messages: history(reasoningSource(STANDARD)),
      reasoningEffort: "off",
      tools,
      extraBody: { thinking: { type: "enabled" } },
    });
    const msgs = body.messages as Record<string, unknown>[];
    expect(body.thinking).toEqual({ type: "enabled" });
    expect(msgs.find((m) => m.role === "assistant")?.reasoning_content).toBe("上一次的思考");
  });

  it("extraBody 注入非空 tools ⇒ 按最终工具面回传", async () => {
    const injectedTools = [{
      type: "function",
      function: { name: "read_probe", parameters: { type: "object", properties: {} } },
    }];
    const { body } = await run({
      messages: history(reasoningSource(STANDARD)),
      reasoningEffort: "high",
      extraBody: { tools: injectedTools },
    });
    const msgs = body.messages as Record<string, unknown>[];
    expect(body.tools).toEqual(injectedTools);
    expect(msgs.find((m) => m.role === "assistant")?.reasoning_content).toBe("上一次的思考");
  });

  it("extraBody 注入空 tools ⇒ 按最终工具面不回传", async () => {
    const { body } = await run({
      messages: history(reasoningSource(STANDARD)),
      reasoningEffort: "high",
      extraBody: { tools: [] },
    });
    expect(body.tools).toEqual([]);
    expect(JSON.stringify(body.messages)).not.toContain("reasoning_content");
  });
});

describe("流式与计量", () => {
  it("reasoning_content 增量进 thinking_delta，正文不混；缓存读数照收", async () => {
    const sse =
      'data: {"choices":[{"delta":{"reasoning_content":"先想一步"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"结论"}}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":10,"prompt_cache_hit_tokens":80}}\n\n' +
      "data: [DONE]\n\n";
    const { events } = await run({ sse });
    expect(events.filter((e) => e.type === "thinking_delta").map((e) => e.text)).toEqual(["先想一步"]);
    expect(events.filter((e) => e.type === "assistant_delta").map((e) => e.text)).toEqual(["结论"]);
    const usage = events.find((e) => e.type === "usage");
    // 事件层约定（pricing.ts）：inputTokens **含**缓存读，cacheRead 是其中一部分；
    // costUsd 定价时先剥出未命中段——这里照契约钉，别把「含缓存」误记成「加上缓存」。
    expect(usage).toMatchObject({ inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 80 });
  });

  it("图像 parts 走 OpenAI image_url 形状（deepseek-flash 收图）", async () => {
    const msg = {
      role: "user",
      content: "看图",
      contentParts: [{ type: "image", dataUrl: "data:image/png;base64,AAAA" }],
    } as unknown as ProviderMessage;
    const { body } = await run({ messages: [msg] });
    const wire = (body.messages as Record<string, unknown>[])[0]!;
    expect(wire.content).toEqual([
      { type: "text", text: "看图" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
    ]);
  });
});
