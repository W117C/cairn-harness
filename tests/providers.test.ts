import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeAssistantDeltas, type AgentEvent, type AssistantDeltaEvent, type ToolCallEvent, type UsageEvent } from "../src/events";
import type { ProviderMessage, ProviderToolSpec } from "../src/providers";
import { chatCompletionsEndpoint, streamOpenAI } from "../src/providers/openai";
import { normalizeStopReason, truncationOf } from "../src/providers/stop-reason";
import { streamAnthropic } from "../src/providers/anthropic";
import { streamGemini } from "../src/providers/gemini";
import {
  DEFAULT_MODEL_TABLE,
  PROVIDER_IDS,
  lookupModel,
  findSpecByNameOrId,
  resolveModel,
  specsByTier,
} from "../src/providers/registry";
import { toWorkerModel } from "../src/providers/worker-adapters";
import { ENV_KEYED_PROVIDERS, envKeyOf } from "../src/providers/env-keys";
import { assertProviderKeyConfigured, providerKeyConfigured } from "../src/main/provider-runtime";
import { byokGapsOf, sameSet } from "../src/providers/byok";

const ROOT = join(import.meta.dirname, "..");
const FIX = (p: string) => join(ROOT, "fixtures", "providers", p);
const SPEC: ProviderToolSpec = {
  name: "read_file",
  description: "读取",
  parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
};
const USER: ProviderMessage[] = [{ role: "user", content: "hi" }];

async function loadLines(rel: string): Promise<string[]> {
  const raw = await readFile(FIX(rel), "utf8");
  return raw.split("\n").filter((l) => l.trim().length > 0);
}

function stubFetch(lines: string[]): typeof fetch {
  const encoder = new TextEncoder();
  // 每次调用现造一条流与一个 Response：Response.body 是一次性的，
  // 复用同一个实例在重试路径上会抛 "body object should not be disturbed or locked"。
  return (async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const l of lines) controller.enqueue(encoder.encode(l + "\n"));
      controller.close();
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
}

async function collect(iter: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of iter) out.push(e);
  return out;
}

function deltasOf(events: AgentEvent[]): AssistantDeltaEvent[] {
  return events.filter((e): e is AssistantDeltaEvent => e.type === "assistant_delta");
}
function callsOf(events: AgentEvent[]): ToolCallEvent[] {
  return events.filter((e): e is ToolCallEvent => e.type === "tool_call");
}
function usageOf(events: AgentEvent[]): UsageEvent | undefined {
  return events.find((e): e is UsageEvent => e.type === "usage");
}

/** 捕获拨号 URL 的假 fetch（端点归一判卷用）：转发给 stubFetch 回放。 */
function urlCapturingFetch(seen: { url: string }, lines: string[]): typeof fetch {
  const base = stubFetch(lines);
  return (async (url: unknown, init?: RequestInit) => {
    seen.url = String(url);
    return base(url as string, init);
  }) as unknown as typeof fetch;
}

describe.each([
  { key: "openai", dir: "openai", stream: streamOpenAI },
  { key: "anthropic", dir: "anthropic", stream: streamAnthropic },
  { key: "gemini", dir: "gemini", stream: streamGemini },
])("$key 适配器 fixture 回放（任务2/3/4/5 验收）", ({ dir, stream }) => {
  it("①文本流：fixture 回放产出「你好，世界」+ usage > 0（测试直接消费各家原始字段）", async () => {
    const events = await collect(stream(USER, { apiKey: "test", fetchImpl: stubFetch(await loadLines(join(dir, "text-stream.sse"))) }, [SPEC]));
    expect(mergeAssistantDeltas(deltasOf(events))).toBe("你好，世界");
    const usage = usageOf(events);
    expect(usage).toBeDefined();
    expect(usage!.inputTokens).toBe(11);
    expect(usage!.outputTokens).toBe(7);
  });

  it("②工具调用：fixture 回放产出两条 read_file，参数为完整 JSON（分片拼接/并行调用）", async () => {
    const events = await collect(stream(USER, { apiKey: "test", fetchImpl: stubFetch(await loadLines(join(dir, "tool-call.sse"))) }, [SPEC]));
    expect(callsOf(events)).toEqual([
      { type: "tool_call", id: expect.any(String), name: "read_file", args: { path: "a.ts" } },
      { type: "tool_call", id: expect.any(String), name: "read_file", args: { path: "b.ts" } },
    ]);
  });

  it("③错误事件：fixture 回放抛可读错误", async () => {
    await expect(async () => {
      await collect(stream(USER, { apiKey: "test", fetchImpl: stubFetch(await loadLines(join(dir, "error.sse"))) }, [SPEC]));
    }).rejects.toThrow(/流错误/);
  });

  it("④未知事件：fixture 回放优雅跳过不抛错，正常文本继续", async () => {
    const events = await collect(stream(USER, { apiKey: "test", fetchImpl: stubFetch(await loadLines(join(dir, "unknown.sse"))) }, [SPEC]));
    expect(mergeAssistantDeltas(deltasOf(events))).toBe("你好，世界");
  });

  // 审查 S1-6（修复任务书 1.6）：C7 的逐行容错只对「不是帧的行」成立。以 { 开头的真帧被
  // 上游截断时旧实现静默 continue —— 流随后正常收尾，本轮会以「少一截正文 / 少一个
  // tool_call」的残缺输出被 loop 当成成功收束（同文件 parseArgs 的 fail-loud 口径相反）。
  it("⑤真帧截断（以 { 开头的坏 JSON）必须抛出，不静默丢字", async () => {
    const base = await loadLines(join(dir, "text-stream.sse"));
    const broken = [...base.slice(0, 1), 'data: {"choices":[{"delta":{"content":"截断', ...base.slice(1)];
    await expect(async () => {
      await collect(stream(USER, { apiKey: "test", fetchImpl: stubFetch(broken) }, [SPEC]));
    }).rejects.toThrow(/SSE \u5e27\u635f\u574f/);
  });

  it("⑥非 JSON 心跳/注释行仍容忍（C7 原始意图不回退）", async () => {
    const base = await loadLines(join(dir, "text-stream.sse"));
    const withNoise = [...base.slice(0, 1), "data: ping", ": keep-alive", ...base.slice(1)];
    const events = await collect(stream(USER, { apiKey: "test", fetchImpl: stubFetch(withNoise) }, [SPEC]));
    expect(mergeAssistantDeltas(deltasOf(events))).toBe("你好，世界");
  });
});

describe("OpenAI 兼容网关的 baseURL 归一", () => {
  it("给到 /v1 一层的 base 会补 /chat/completions（README 那条 recipe 原本照抄必然 404）", () => {
    expect(chatCompletionsEndpoint("https://api.deepseek.com/v1")).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(chatCompletionsEndpoint("https://openrouter.ai/api/v1")).toBe("https://openrouter.ai/api/v1/chat/completions");
  });

  it("已经带全的 endpoint 原样用（GLM_ENDPOINT 那种写法零破坏），尾斜杠不产生双斜杠", () => {
    expect(chatCompletionsEndpoint("https://open.bigmodel.cn/api/paas/v4/chat/completions"))
      .toBe("https://open.bigmodel.cn/api/paas/v4/chat/completions");
    expect(chatCompletionsEndpoint("https://api.deepseek.com/v1/")).toBe("https://api.deepseek.com/v1/chat/completions");
  });

  it("拨号用的就是归一后的地址：base 写法打到补全后的路径上", async () => {
    let seen = "";
    const stubFetch = async (url: string): Promise<Response> => {
      seen = String(url);
      return new Response("data: [DONE]\n\n", { status: 200 });
    };
    await collect(streamOpenAI(USER, { apiKey: "test", baseURL: "https://example.test/v1", fetchImpl: stubFetch as unknown as typeof fetch }, [SPEC]));
    expect(seen).toBe("https://example.test/v1/chat/completions");
  });
});

describe("端点归一：带版本尾缀的 baseURL 不再拼出 /v1/v1（配置示例那样填的必然翻车形状）", () => {
  it("openai：带 query 的完整端点原样返回，/chat/completions 只拼到 pathname、query 不动", () => {
    expect(chatCompletionsEndpoint("https://host/openai/deployments/x/chat/completions?api-version=2024-02-01"))
      .toBe("https://host/openai/deployments/x/chat/completions?api-version=2024-02-01");
    expect(chatCompletionsEndpoint("https://host/v1?api-version=1"))
      .toBe("https://host/v1/chat/completions?api-version=1");
    expect(chatCompletionsEndpoint("https://host/v1/?api-version=1"))
      .toBe("https://host/v1/chat/completions?api-version=1");
  });

  it("anthropic：baseURL 已带 /v1 时只补 /messages；尾斜杠不拼出双斜杠；完整端点原样；缺省值不变", async () => {
    const lines = await loadLines("anthropic/text-stream.sse");
    const seen = { url: "" };
    await collect(streamAnthropic(USER, { apiKey: "test", baseURL: "https://api.example.com/v1", fetchImpl: urlCapturingFetch(seen, lines) }));
    expect(seen.url).toBe("https://api.example.com/v1/messages");
    await collect(streamAnthropic(USER, { apiKey: "test", baseURL: "https://api.example.com/", fetchImpl: urlCapturingFetch(seen, lines) }));
    expect(seen.url).toBe("https://api.example.com/v1/messages");
    await collect(streamAnthropic(USER, { apiKey: "test", baseURL: "https://api.example.com/v1///", fetchImpl: urlCapturingFetch(seen, lines) }));
    expect(seen.url).toBe("https://api.example.com/v1/messages");
    await collect(streamAnthropic(USER, { apiKey: "test", baseURL: "https://api.example.com/v1/messages", fetchImpl: urlCapturingFetch(seen, lines) }));
    expect(seen.url).toBe("https://api.example.com/v1/messages");
    await collect(streamAnthropic(USER, { apiKey: "test", fetchImpl: urlCapturingFetch(seen, lines) }));
    expect(seen.url).toBe("https://api.anthropic.com/v1/messages");
  });

  it("gemini：baseURL 已带 /v1beta 时只补 /models/…；尾斜杠不拼双斜杠；完整端点原样；缺省值不变", async () => {
    const lines = await loadLines("gemini/text-stream.sse");
    const seen = { url: "" };
    const tail = "/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse";
    await collect(streamGemini(USER, { apiKey: "test", baseURL: "https://api.example.com/v1beta", fetchImpl: urlCapturingFetch(seen, lines) }));
    expect(seen.url).toBe(`https://api.example.com${tail}`);
    await collect(streamGemini(USER, { apiKey: "test", baseURL: "https://api.example.com/", fetchImpl: urlCapturingFetch(seen, lines) }));
    expect(seen.url).toBe(`https://api.example.com${tail}`);
    await collect(streamGemini(USER, { apiKey: "test", baseURL: "https://api.example.com/v1beta///", fetchImpl: urlCapturingFetch(seen, lines) }));
    expect(seen.url).toBe(`https://api.example.com${tail}`);
    await collect(streamGemini(USER, { apiKey: "test", baseURL: `https://api.example.com${tail}`, model: "custom-model", fetchImpl: urlCapturingFetch(seen, lines) }));
    expect(seen.url).toBe(`https://api.example.com${tail}`);
    await collect(streamGemini(USER, { apiKey: "test", fetchImpl: urlCapturingFetch(seen, lines) }));
    expect(seen.url).toBe(`https://generativelanguage.googleapis.com${tail}`);
  });
});

describe("anthropic 协议细节（任务3 验收）", () => {
  it("message_delta 的 usage 是累计值：多次出现不重复累加", async () => {
    const base = await loadLines("anthropic/text-stream.sse");
    const withTwoDeltas = [
      ...base.slice(0, base.findIndex((l) => l.includes("message_delta"))),
      'data: {"type":"message_delta","delta":{"stop_reason":null},"usage":{"input_tokens":11,"output_tokens":3}}',
      base[base.findIndex((l) => l.includes("message_delta"))],
      ...base.slice(base.findIndex((l) => l.includes("message_delta")) + 1),
    ];
    const events = await collect(streamAnthropic(USER, { apiKey: "test", fetchImpl: stubFetch(withTwoDeltas) }));
    expect(usageOf(events)).toEqual({ type: "usage", inputTokens: 11, outputTokens: 7 }); // 取最后累计值，不 3+7
  });

  it("input_json_delta 分片拼接：逐片累积后解析完整 JSON（不取首片）", async () => {
    const events = await collect(streamAnthropic(USER, { apiKey: "test", fetchImpl: stubFetch(await loadLines("anthropic/tool-call.sse")) }));
    expect(callsOf(events)[0].args).toEqual({ path: "a.ts" }); // '{"pa' + 'th":"a.ts"}' 两片拼接
  });

  it("key 缺失直接报错（不静默降级）", async () => {
    await expect(async () => {
      for await (const _e of streamAnthropic(USER, { apiKey: "" })) void _e;
    }).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe("gemini 协议细节（任务4 验收）", () => {
  it("一个 chunk 多个并行 functionCall 全部解析（fixture 已含 2 个；再构造 3 个）", async () => {
    const lines = [
      'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"t1","args":{"a":1}}},{"functionCall":{"name":"t2","args":{"b":2}}},{"functionCall":{"name":"t3"}}],"role":"model"},"finishReason":"STOP","index":0}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":9,"thoughtsTokenCount":2,"totalTokenCount":16}}',
    ];
    const events = await collect(streamGemini(USER, { apiKey: "test", fetchImpl: stubFetch(lines) }));
    expect(callsOf(events).map((c) => c.name)).toEqual(["t1", "t2", "t3"]);
    expect(callsOf(events)[0].args).toEqual({ a: 1 });
    // thoughtsTokenCount 计入 outputTokens（candidatesTokenCount + thoughtsTokenCount）
    expect(usageOf(events)).toEqual({ type: "usage", inputTokens: 5, outputTokens: 11 });
  });

  it("functionResponse 回传格式正确（name 从配对 tool_call 反查，response 为对象）", async () => {
    const { toGeminiBody } = await import("../src/providers/gemini");
    const body = toGeminiBody([
      { role: "user", content: "hi" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"a.ts"}' } }] },
      { role: "tool", tool_call_id: "c1", content: "{\"ok\":true}" },
    ]);
    expect(body.contents).toEqual([
      { role: "user", parts: [{ text: "hi" }] },
      { role: "model", parts: [{ functionCall: { name: "read_file", args: { path: "a.ts" } } }] },
      { role: "user", parts: [{ functionResponse: { name: "read_file", response: { ok: true } } }] },
    ]);
  });

  it("key 缺失直接报错（不静默降级）", async () => {
    await expect(async () => {
      for await (const _e of streamGemini(USER, { apiKey: "" })) void _e;
    }).rejects.toThrow(/GEMINI_API_KEY/);
  });
});

describe("跨 provider 契约（任务6：同一逻辑对话三家等价）", () => {
  it("三家文本逐字相同 + tool_call 名与参数相同 + usage 均 > 0", async () => {
    const turns = await Promise.all(
      [
        { dir: "openai", stream: streamOpenAI },
        { dir: "anthropic", stream: streamAnthropic },
        { dir: "gemini", stream: streamGemini },
      ].map(async (a) => {
        const events = await collect(
          a.stream(USER, { apiKey: "test", fetchImpl: stubFetch(await loadLines(join(a.dir, "tool-call.sse"))) }, [SPEC]),
        );
        return {
          text: mergeAssistantDeltas(deltasOf(events)),
          calls: callsOf(events).map((c) => ({ name: c.name, args: c.args })),
          usage: usageOf(events),
        };
      }),
    );
    const texts = new Set(turns.map((t) => t.text));
    expect(texts.size).toBe(1); // anthropic tool-call fixture 无文本 → 三家同为空串
    const serialized = turns.map((t) => JSON.stringify(t.calls));
    expect(new Set(serialized).size).toBe(1);
    expect(turns[0].calls).toEqual([
      { name: "read_file", args: { path: "a.ts" } },
      { name: "read_file", args: { path: "b.ts" } },
    ]);
    for (const t of turns) {
      expect(t.usage && t.usage.inputTokens > 0 && t.usage.outputTokens > 0).toBe(true);
    }
  });
});

describe("M5b/M6 provider 档位表", () => {
  it("白名单：PROVIDER_IDS = glm/openai/anthropic/gemini + deepseek（2026-10-25 升一等家，追加在尾）", () => {
    expect(PROVIDER_IDS).toEqual(["glm", "openai", "anthropic", "gemini", "deepseek"]);
  });

  it("档位表 spec 解析往返：五家、字段完整、id 唯一；DeepSeek 只登官方现行的两档", () => {
    const tiers = new Set(DEFAULT_MODEL_TABLE.map((s) => s.tier));
    expect(tiers).toEqual(new Set(["cheap", "standard", "strong"]));
    const providers = new Set(DEFAULT_MODEL_TABLE.map((s) => s.provider));
    expect(providers).toEqual(new Set(["glm", "openai", "anthropic", "gemini", "deepseek"]));
    const ids = new Set(DEFAULT_MODEL_TABLE.map((s) => s.id));
    expect(ids.size).toBe(DEFAULT_MODEL_TABLE.length); // id 唯一
    for (const s of DEFAULT_MODEL_TABLE) {
      expect(typeof s.model).toBe("string");
      expect(s.ctxWindow).toBeGreaterThan(0);
      expect(lookupModel(DEFAULT_MODEL_TABLE, s.id)).toBe(s); // 往返一致
    }
    // DeepSeek 现行只有 deepseek-flash / deepseek-v4-pro 两个调用名（官方 docs 2026-10-25）——
    // 没有 standard 可登，不造占位行；缺档由 defaultModelFor / preferCheapSelection 的缺省兜底走。
    const ds = DEFAULT_MODEL_TABLE.filter((s) => s.provider === "deepseek");
    expect(ds.map((s) => [s.id, s.model, s.tier])).toEqual([
      ["deepseek-cheap", "deepseek-flash", "cheap"],
      ["deepseek-strong", "deepseek-v4-pro", "strong"],
    ]);
  });

  it("未知 id fail-visible 报错，不静默回落", () => {
    expect(() => resolveModel(DEFAULT_MODEL_TABLE, "glm-nonexistent")).toThrow(/未知 model id/);
    expect(lookupModel(DEFAULT_MODEL_TABLE, "glm-nonexistent")).toBeUndefined();
  });

  it("specsByTier 按档位分组：前四家三档齐备；deepseek 两档（cheap/strong）", () => {
    for (const t of ["cheap", "standard", "strong"] as const) {
      expect(specsByTier(DEFAULT_MODEL_TABLE, t).length).toBe(t === "standard" ? 4 : 5);
    }
  });

  it("toWorkerModel 构造不拨号；glm 无 key 时调用才失败（fail-closed）", async () => {
    const wm = toWorkerModel(resolveModel(DEFAULT_MODEL_TABLE, "glm-standard"));
    // 构造本身零副作用：不会因为缺少 CAIRN_API_KEY 而抛
    expect(typeof wm).toBe("function");
    // 调用（消费流）时缺 key → 同步抛错（streamOpenAI 在 fetch 前校验 key），不静默降级
    await expect(async () => {
      for await (const _e of wm(USER, [])) void _e;
    }).rejects.toThrow(/CAIRN_API_KEY/);
  });

  it("toWorkerModel 按 provider 路由：anthropic 格式 SSE 只被 anthropic 适配器消化（路由判别）", async () => {
    // 环境变量按 provider 注入（缺 key 同步抛错，路由面先于 key 面）
    const oldA = process.env.ANTHROPIC_API_KEY;
    const oldG = process.env.GEMINI_API_KEY;
    process.env.ANTHROPIC_API_KEY = "test";
    process.env.GEMINI_API_KEY = "test";
    try {
      const lines = await loadLines("anthropic/text-stream.sse");
      const wmA = toWorkerModel(resolveModel(DEFAULT_MODEL_TABLE, "anthropic-cheap"), { fetchImpl: stubFetch(lines) });
      const evA = await collect(wmA(USER, []));
      expect(mergeAssistantDeltas(deltasOf(evA))).toBe("你好，世界"); // anthropic 格式被正确消化 → 路由到 anthropic
      // 同格式喂 gemini 适配器 → 不产出同一文本（证明路由不是恒真；适配器对陌生事件优雅跳过）
      const wmG = toWorkerModel(resolveModel(DEFAULT_MODEL_TABLE, "gemini-cheap"), { fetchImpl: stubFetch(lines) });
      const evG = await collect(wmG(USER, []));
      expect(mergeAssistantDeltas(deltasOf(evG))).not.toBe("你好，世界");
    } finally {
      if (oldA === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = oldA;
      if (oldG === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = oldG;
    }
  });
});

/* DeepSeek 预设（2026-10-25 升一等家）：钉的是「这家与别家不一样」的三件事——
   ① 永远显式 thinking 开关（V4.1 服务端默认开，不表态＝开）；
   ② effort 使用顶层 reasoning_effort；
   ③ usage 缓存命中读数认 prompt_cache_hit_tokens 旧字段兜底（官方文档：与 cached_tokens 同值）。 */
describe("DeepSeek 预设 wire 形状", () => {
  const capture = async (opts: {
    reasoningEffort?: string;
    sseLines?: string[];
    env?: Record<string, string | undefined>;
  }): Promise<{ bodies: Record<string, unknown>[]; url: string; events: AgentEvent[] }> => {
    const bodies: Record<string, unknown>[] = [];
    let url = "";
    const fetchImpl = (async (u: unknown, init: unknown) => {
      url = String(u);
      bodies.push(JSON.parse(String((init as RequestInit).body)));
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            const encoder = new TextEncoder();
            for (const l of opts.sseLines ?? ['data: {"choices":[{"delta":{"content":"hi"}}]}', "data: [DONE]", ""])
              controller.enqueue(encoder.encode(l + "\n"));
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    }) as unknown as typeof fetch;
    const oldKey = process.env.DEEPSEEK_API_KEY;
    const oldModel = process.env.DEEPSEEK_MODEL;
    process.env.DEEPSEEK_API_KEY = "test";
    delete process.env.DEEPSEEK_MODEL;
    for (const [k, v] of Object.entries(opts.env ?? {})) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      const wm = toWorkerModel(resolveModel(DEFAULT_MODEL_TABLE, "deepseek-cheap"), {
        fetchImpl,
        ...(opts.reasoningEffort !== undefined ? { reasoningEffort: opts.reasoningEffort as "off" } : {}),
      });
      const events = await collect(wm(USER, []));
      return { bodies, url, events };
    } finally {
      if (oldKey === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = oldKey;
      if (oldModel === undefined) delete process.env.DEEPSEEK_MODEL;
      else process.env.DEEPSEEK_MODEL = oldModel;
      for (const k of Object.keys(opts.env ?? {})) delete process.env[k];
    }
  };

  it("① 未表态 ⇒ 显式 thinking disabled（V4.1 默认开思考，「不发字段」在这家等于「表态开」）", async () => {
    const r = await capture({});
    expect(r.url).toBe("https://api.deepseek.com/chat/completions");
    expect(r.bodies[0]!.thinking).toEqual({ type: "disabled" });
    expect("reasoning_effort" in r.bodies[0]!).toBe(false);
    expect(r.bodies[0]!.stream_options).toEqual({ include_usage: true }); // 流式计量不丢
    expect(r.bodies[0]!.model).toBe("deepseek-flash");
    // 官方文档点名的雷区字段一个都不发：tool_choice 的 required/具名在 thinking 模式 400；
    // frequency_penalty / presence_penalty 官方已弃用（"no longer supported"）
    expect("tool_choice" in r.bodies[0]!).toBe(false);
    expect("frequency_penalty" in r.bodies[0]!).toBe(false);
    expect("presence_penalty" in r.bodies[0]!).toBe(false);
  });

  it("② 档位在场 ⇒ thinking enabled 且顶层 reasoning_effort 生效", async () => {
    const r = await capture({ reasoningEffort: "low" });
    expect(r.bodies[0]!.thinking).toEqual({ type: "enabled" });
    expect(r.bodies[0]!.reasoning_effort).toBe("low");
  });

  it("③ usage 缓存命中：prompt_cache_hit_tokens（旧字段）与 cached_tokens 同样被读到", async () => {
    // DeepSeek 实测形状：usage 里两个口径都给（官方文档写明同值）；这里各喂一个只含其一的帧，
    // 证明任一口径单独在场都不丢缓存命中读数（缺报仍是缺报，不折 0）。
    const oldStyle = await capture({
      sseLines: [
        'data: {"choices":[{"delta":{"content":"hi"}}]}',
        'data: {"usage":{"prompt_tokens":100,"completion_tokens":5,"prompt_cache_hit_tokens":64,"prompt_cache_miss_tokens":36}}',
        "data: [DONE]",
        "",
      ],
    });
    const oldUsage = usageOf(oldStyle.events);
    expect(oldUsage?.cacheReadInputTokens).toBe(64);
    const newStyle = await capture({
      sseLines: [
        'data: {"choices":[{"delta":{"content":"hi"}}]}',
        'data: {"usage":{"prompt_tokens":100,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":64}}}',
        "data: [DONE]",
        "",
      ],
    });
    expect(usageOf(newStyle.events)?.cacheReadInputTokens).toBe(64);
    const none = await capture({
      sseLines: [
        'data: {"choices":[{"delta":{"content":"hi"}}]}',
        'data: {"usage":{"prompt_tokens":100,"completion_tokens":5}}',
        "data: [DONE]",
        "",
      ],
    });
    expect(none.events.find((e): e is UsageEvent => e.type === "usage")?.cacheReadInputTokens).toBeUndefined();
  });

  it("④ reasoning_content 增量走独立 thinking_delta（正文不被思考污染），端点可被 DEEPSEEK_ENDPOINT 覆盖", async () => {
    const r = await capture({
      env: { DEEPSEEK_ENDPOINT: "https://ds-relay.example.com/v1" },
      sseLines: [
        'data: {"choices":[{"delta":{"reasoning_content":"先想想"}}]}',
        'data: {"choices":[{"delta":{"content":"答案是 42"}}]}',
        "data: [DONE]",
        "",
      ],
    });
    expect(r.url).toBe("https://ds-relay.example.com/v1/chat/completions");
    expect(mergeAssistantDeltas(deltasOf(r.events))).toBe("答案是 42");
    const thinking = r.events.find((e): e is Extract<AgentEvent, { type: "thinking_delta" }> => e.type === "thinking_delta");
    expect(thinking?.text).toBe("先想想");
    // 覆盖端点后 wire 形状仍是 DeepSeek 官方形状（预设身份自述，不靠 hostname 猜）
    expect(r.bodies[0]!.thinking).toEqual({ type: "disabled" });
  });
});

/* 预算侧的模型解析（双态 + 保守）：路由用 resolveModel（未知即抛），预算用 findSpecByNameOrId
   （查不到就走缺省帽），两者用途不同故行为不同。 */
describe("空 tool_calls 帧不得关掉流内重试", () => {
  // 实测：首帧带 `tool_calls: []`、随后连接中断 ⇒ 旧写法 `if (delta?.tool_calls) emitted = true`
  // （空数组是 truthy）把 emitted 置真，流内重试门 `if (emitted || ...) throw err` 于是**永久关掉**
  // 这一轮的重放机会。空帧什么都没产出，不该算「已经吐过东西」。
  it("首帧空 tool_calls + 随后断流 ⇒ 仍然重放一次并成功", async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits += 1;
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (hits === 1) {
        res.write("data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [] } }] }) + "\n\n");
        setTimeout(() => res.destroy(), 20);
        return;
      }
      res.write("data: " + JSON.stringify({ choices: [{ delta: { content: "重放成功" } }] }) + "\n\n");
      res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
      res.write("data: [DONE]\n\n");
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    try {
      const evs = await collect(streamOpenAI(USER, {
        apiKey: "k",
        baseURL: "http://127.0.0.1:" + String(port),
      }, []));
      expect(hits, "断流后没有重放（空 tool_calls 帧把重试门关了）").toBe(2);
      const text = evs.filter((e): e is AssistantDeltaEvent => e.type === "assistant_delta").map((e) => e.text).join("");
      expect(text, "重放那一轮的内容没出来").toContain("重放成功");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("Gemini usage：candidates 与 thoughts 两路各自累计", () => {
  // 实测形状：帧 A {candidates:10, thoughts:5} → output 应为 15；帧 B（末帧）只带 {candidates:20}，
  // thoughts 缺席。旧写法 `(candidates ?? 0) + (thoughts ?? 0) || output` 把「没上报」当成 0
  // ⇒ 20 覆盖掉累计好的 15，思考量被抹。两路必须各自记住最近一次上报的累计值。
  it("末帧缺 thoughtsTokenCount 时不得抹掉已累计的思考量", async () => {
    const usageOf = (events: AgentEvent[]): UsageEvent | undefined =>
      events.find((e): e is UsageEvent => e.type === "usage");
    const frame = (u: Record<string, number>, text?: string): string =>
      "data: " + JSON.stringify({
        candidates: [{ content: { parts: text === undefined ? [] : [{ text }] }, ...(text === undefined ? { finishReason: "STOP" } : {}) }],
        usageMetadata: u,
      });
    const events = await collect(streamGemini(USER, {
      apiKey: "test",
      fetchImpl: stubFetch([
        frame({ promptTokenCount: 7, candidatesTokenCount: 10, thoughtsTokenCount: 5 }, "ok"),
        frame({ promptTokenCount: 7, candidatesTokenCount: 20 }),
        "data: [DONE]",
        "",
      ]),
    }, []));
    const usage = usageOf(events);
    expect(usage, "没有 usage 事件").toBeDefined();
    expect(usage?.outputTokens, "思考量被末帧抹掉了").toBe(25);
  });
});

describe("OpenAI usage 缺报：没上报不折成 0（与 anthropic/gemini 同口径）", () => {
  // PROGRESS 2026-12-11 第 1393 页第 11 条：usage 把「没上报」折成 0，按 0 计价。
  // 兼容网关只报 total_tokens、不报 prompt/completion 时，旧写法得到 {input:0, output:0}
  // 的假零事件——消费方（loop/orchestrator/budget）按真实零累加、按零计价。
  // anthropic/gemini 早已是「两路主分块都缺报 ⇒ 不发 usage 事件」；这里钉 openai 对齐同一口径：
  // 双路缺报 ⇒ 无 usage 事件；任一路在场 ⇒ 发事件，缺报路不落 0（字段缺席）。只报 total 时两路都不编造拆分。
  const streamOnce = (usageJson: string): Promise<AgentEvent[]> =>
    collect(streamOpenAI(USER, { apiKey: "test", fetchImpl: stubFetch([
      'data: {"choices":[{"delta":{"content":"hi"}}]}',
      `data: {"usage":${usageJson}}`,
      "data: [DONE]",
      "",
    ]) }, []));

  it("只报 total_tokens（prompt/completion 全缺）⇒ 不发 usage 事件（不出现 input=0&output=0 假零）", async () => {
    const events = await streamOnce('{"total_tokens":42}');
    expect(usageOf(events), "双路缺报却发出了 usage 事件（假零）").toBeUndefined();
  });

  it("usage 对象在场但两路皆空 ⇒ 不发 usage 事件", async () => {
    const events = await streamOnce("{}");
    expect(usageOf(events), "空 usage 对象却发出了 usage 事件").toBeUndefined();
  });

  it("anthropic/Gemini 任一路缺报同样不发事件（同形缺报折 0 一并修）", async () => {
    // anthropic：message_start 只带 input_tokens、流里从不带 output_tokens —— 旧写法发 {input:11, output:0}。
    const anthro = await collect(streamAnthropic(USER, { apiKey: "test", fetchImpl: stubFetch([
      'data: {"type":"message_start","message":{"id":"msg_x","usage":{"input_tokens":11}}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
      'data: {"type":"message_stop"}',
      "",
    ]) }));
    expect(usageOf(anthro), "anthropic output 缺报却发出了 usage 事件（旧写法的假零输出）").toBeUndefined();
    // gemini：usageMetadata 只带 promptTokenCount、从不带 candidates/thoughts —— 旧写法发 {input:9, output:0}。
    const gem = await collect(streamGemini(USER, { apiKey: "test", fetchImpl: stubFetch([
      "data: " + JSON.stringify({ candidates: [{ content: { parts: [{ text: "hi" }] } }], usageMetadata: { promptTokenCount: 9 } }),
      "data: " + JSON.stringify({ candidates: [{ content: { parts: [] }, finishReason: "STOP" }] }),
      "data: [DONE]",
      "",
    ]) }));
    expect(usageOf(gem), "gemini output 缺报却发出了 usage 事件（旧写法的假零输出）").toBeUndefined();
  });

  it("双报的正常帧逐字不变（input/output 原样，旧行为护栏）", async () => {
    const events = await streamOnce('{"prompt_tokens":100,"completion_tokens":5,"total_tokens":105}');
    const usage = usageOf(events);
    expect(usage?.inputTokens).toBe(100);
    expect(usage?.outputTokens).toBe(5);
  });

  it("只报 prompt 不报 completion ⇒ 不发 usage 事件（缺报不折 0、也不发半截事件）", async () => {
    // 半截事件会被消费方裸算术（usage += e.inputTokens）读成 undefined 毒成 NaN，
    // 所以与 anthropic/gemini 同口径：双路齐备才发，缺一不发。
    const events = await streamOnce('{"prompt_tokens":100}');
    expect(usageOf(events), "completion 缺报却发出了 usage 事件").toBeUndefined();
  });

  it("只报 completion 不报 prompt ⇒ 不发 usage 事件（缺报不折 0、也不发半截事件）", async () => {
    const events = await streamOnce('{"completion_tokens":7}');
    expect(usageOf(events), "prompt 缺报却发出了 usage 事件").toBeUndefined();
  });

  it("真零上报不被误杀：prompt_tokens/completion_tokens 显式 0 ⇒ 仍发事件且为 0", async () => {
    const events = await streamOnce('{"prompt_tokens":0,"completion_tokens":0}');
    const usage = usageOf(events);
    expect(usage, "显式上报 0 是真零，不是缺报").toBeDefined();
    expect(usage?.inputTokens).toBe(0);
    expect(usage?.outputTokens).toBe(0);
  });
});


describe("停止原因词表：Gemini 官方枚举必须认得", () => {
  // 2026-12-10 实测：表里把 `SPII` 写成 `spi`，而归一会先小写 ⇒ `"SPII"`→`"spii"` 与 `"spi"`
  // 永远不相等 ⇒ 这条键没有任何上游能命中，被内容策略拦下的一轮退化成 unknown（零证据）。
  it("SPII / IMAGE_SAFETY / LANGUAGE 判为内容拦停（不再退化成 unknown）", () => {
    for (const raw of ["SPII", "IMAGE_SAFETY", "LANGUAGE"]) {
      expect(normalizeStopReason(raw), raw + " 必须是 content_blocked").toBe("content_blocked");
      expect(truncationOf(raw), raw + " 必须产出截断证据").toBe("content_blocked");
    }
  });

  it("大小写不敏感：spii / Spii 同样命中", () => {
    for (const raw of ["spii", "Spii", "  SPII  "]) {
      expect(normalizeStopReason(raw)).toBe("content_blocked");
    }
  });

  it("词表里不该再有命不中的死键：`spi` 不再被认（那是拼写错误的残余）", () => {
    expect(normalizeStopReason("spi")).toBe("unknown");
  });

  it("既有映射逐字不变（回归护栏）", () => {
    expect(normalizeStopReason("MAX_TOKENS")).toBe("output_budget");
    expect(normalizeStopReason("STOP")).toBe("completed");
    expect(normalizeStopReason("SAFETY")).toBe("content_blocked");
    expect(normalizeStopReason("tool_use")).toBe("tool_use");
    // 未分类的两种：故意仍是 unknown（不把一种坏说成另一种坏）
    expect(normalizeStopReason("MALFORMED_FUNCTION_CALL")).toBe("unknown");
    expect(normalizeStopReason("OTHER")).toBe("unknown");
  });
});

describe("非流式请求也走静默窗口（不是总时长死线）", () => {
  // 2026-12-10 实测动因：`res.json()` 一次性吃掉整个正文，期间从不 `guard.bump()` ⇒ 停滞看门狗
  // 在这个分支上退化成总时长死线。实测（头立刻回、正文每 100ms 滴一滴共约 1s、stallTimeoutMs=300）：
  // 流式 836ms 正常收完，非流式 311ms 抛「300ms 内无任何数据」——字节一直在流。
  // 默认窗口 60s，而真调用者是压缩摘要器（长任务唯一的存活通道）。
  it("慢但持续有数据：非流式不得判停滞", async () => {
    const body = JSON.stringify({ id: "x", choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      let i = 0;
      const timer = setInterval(() => {
        if (i >= body.length) { clearInterval(timer); res.end(); return; }
        res.write(body.slice(i, i + 20));
        i += 20;
      }, 30);
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      const port = (server.address() as { port: number }).port;
      const events = await collect(streamOpenAI(USER, {
        apiKey: "k",
        baseURL: "http://127.0.0.1:" + String(port),
        stream: false,
        stallTimeoutMs: 150,
      }, []));
      // 正文约 130 字节 / 每滴 20 字节 / 每 30ms 一滴 ⇒ 总时长 > 150ms，但任何单次静默都 < 150ms。
      expect(deltasOf(events).map((d) => d.text).join("")).toBe("ok");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("OpenAI 兼容：tool_calls 增量缺 index（第三方网关实测形状）", () => {
  // 2026-12-10 实测复现：规范要求 tool_call 增量必须带 index，但第三方 OpenAI 兼容网关会省掉它。
  // 旧写法 `pending2.get(tc.index)` 让两个并发调用同落进 `undefined` 这个键 ⇒ 参数互相拼接
  // ⇒ parseArgs 抛「Unexpected non-whitespace character after JSON」⇒ 整轮工具调用全丢。
  // 这里钉的是**协议容错**，不是某个网关的私有形状：缺 index 时仍须按 id 分槽。
  const payload = (id: string, path: string): string =>
    "data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [{ id, function: { name: "read_file", arguments: JSON.stringify({ path }) } }] } }] });

  it("两个并发调用各成一帧、都没有 index：必须产出两条、参数不串", async () => {
    const events = await collect(streamOpenAI(USER, {
      apiKey: "test",
      fetchImpl: stubFetch([
        payload("c1", "a.ts"),
        payload("c2", "b.ts"),
        "data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
        "data: [DONE]",
        "",
      ]),
    }, [SPEC]));
    const calls = callsOf(events);
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.args)).toEqual([{ path: "a.ts" }, { path: "b.ts" }]);
    expect(calls.map((c) => c.id)).toEqual(["c1", "c2"]);
  });

  it("同一次调用的参数分多帧、只有首帧带 id：仍须拼成一条完整的工具调用", async () => {
    const events = await collect(streamOpenAI(USER, {
      apiKey: "test",
      fetchImpl: stubFetch([
        "data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [{ id: "c1", function: { name: "read_file", arguments: '{"pa' } }] } }] }),
        "data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [{ function: { arguments: 'th":"a.ts"}' } }] } }] }),
        "data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
        "data: [DONE]",
        "",
      ]),
    }, [SPEC]));
    const calls = callsOf(events);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual({ path: "a.ts" });
  });

  it("带 index 的规范形状逐字不变（顺序与参数都不受影响）", async () => {
    const framed = (index: number, id: string, path: string): string =>
      "data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index, id, function: { name: "read_file", arguments: JSON.stringify({ path }) } }] } }] });
    const events = await collect(streamOpenAI(USER, {
      apiKey: "test",
      fetchImpl: stubFetch([
        framed(1, "c2", "b.ts"),
        framed(0, "c1", "a.ts"),
        "data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
        "data: [DONE]",
        "",
      ]),
    }, [SPEC]));
    // 按 index 升序吐出：0 在前（既有契约）
    expect(callsOf(events).map((c) => c.id)).toEqual(["c1", "c2"]);
  });
});

describe("findSpecByNameOrId（档位 id 与 provider 模型名双态，重复取最小窗口）", () => {
  it("id 与 model 名都认；未知 / 空 → undefined", () => {
    expect(findSpecByNameOrId(DEFAULT_MODEL_TABLE, "glm-strong")?.ctxWindow).toBe(1_000_000);
    expect(findSpecByNameOrId(DEFAULT_MODEL_TABLE, "glm-5.3")?.ctxWindow).toBe(1_000_000);
    // 反向哨兵：不存在的 -pro 后缀不许再被解析成一条真模型
    expect(findSpecByNameOrId(DEFAULT_MODEL_TABLE, "glm-5.2-pro")).toBeUndefined();
    expect(findSpecByNameOrId(DEFAULT_MODEL_TABLE, "gpt-4o")?.id).toBe("openai-standard");
    expect(findSpecByNameOrId(DEFAULT_MODEL_TABLE, "no-such-model")).toBeUndefined();
    expect(findSpecByNameOrId(DEFAULT_MODEL_TABLE, "")).toBeUndefined();
    expect(findSpecByNameOrId(DEFAULT_MODEL_TABLE, undefined)).toBeUndefined();
  });
  it("同名多条 → 取 ctxWindow 最小者（表内重复绝不放大预算）", () => {
    const dup = [
      { id: "big", provider: "glm", model: "shared", tier: "strong" as const, ctxWindow: 1_000_000 },
      { id: "small", provider: "glm", model: "shared", tier: "cheap" as const, ctxWindow: 8_000 },
    ];
    expect(findSpecByNameOrId(dup, "shared")?.id).toBe("small");
  });
});

/* BYOK 可达性对账（providers-check ⑦⑧ 的纯函数一侧）。判据的位置写在**缺口格子**上：
   每破坏一支取料面，只有对应那一格非空——四格各测一次，才不会某支静默失效而整段仍绿。 */
describe("BYOK 可达性（env 名映射 + byokGapsOf 逐格）", () => {
  const cleanFacts = {
    routable: ["glm", "openai", "anthropic", "gemini"],
    storable: ["glm", "openai", "anthropic", "gemini"],
    envKeyed: ENV_KEYED_PROVIDERS,
    injected: ENV_KEYED_PROVIDERS,
    offered: ["demo", "glm", "openai", "anthropic", "gemini"],
  };

  it("env 名映射恰好覆盖路由白名单（两张表各抄一份迟早漂）", () => {
    for (const p of PROVIDER_IDS) expect(envKeyOf(p)).toBeTruthy();
    expect(envKeyOf("no-such-provider")).toBeNull();
    expect([...ENV_KEYED_PROVIDERS].sort()).toEqual([...PROVIDER_IDS].sort());
  });

  it("四家 key 存储/注入/settings 均接通 ⇒ 四格全空", () => {
    const g = byokGapsOf(cleanFacts);
    expect(g.routableWithoutEnvKey).toEqual([]);
    expect(g.storableNotInjected).toEqual([]);
    expect(g.offeredNotStorable).toEqual([]);
    expect(g.routableNotStorable).toEqual([]);
  });

  it("逐格破坏：每支取料面失效只点亮它自己那一格", () => {
    // 路由开了一家但没有 env 名映射
    expect(byokGapsOf({ ...cleanFacts, routable: [...cleanFacts.routable, "mistral"] }).routableWithoutEnvKey).toEqual(["mistral"]);
    // 存进 key 了，注入面漏它（白名单扩到 anthropic 而注入面仍只跑 glm 就是这个形态）
    expect(byokGapsOf({ ...cleanFacts, storable: ["glm", "anthropic"], injected: ["glm"] }).storableNotInjected).toEqual(["anthropic"]);
    // 当前白名单四家时，注入面只写 glm 会点名其余三家。
    expect(byokGapsOf({ ...cleanFacts, injected: ["glm"] }).storableNotInjected).toEqual(["openai", "anthropic", "gemini"]);
    // 注入面返回乱序/含重复 ⇒ sameSet 必须认（否则扩家顺序一变就假红）
    expect(sameSet(["b", "a", "a"], ["a", "b"])).toBe(true);
    expect(sameSet(["a"], ["a", "b"])).toBe(false);
    // UI 给了 openai 但存储白名单不收
    expect(byokGapsOf({ ...cleanFacts, storable: ["glm"], offered: ["demo", "glm", "openai"] }).offeredNotStorable).toEqual(["openai"]);
    // demo 是冻结剧本通道、不需要 key，故不占 offeredNotStorable
    expect(byokGapsOf({ ...cleanFacts, offered: ["demo"] }).offeredNotStorable).toEqual([]);
  });
});

// 第 320 页：`assertProviderKeyConfigured` 此前**全仓零测试引用**，而它是真实通道唯一的
// "缺凭据就停"闸门——那句「不会静默回落其他 provider/demo」是这个动作对模型/操作者的说明。
// 三格各钉一次：缺 key 抛并点名变量名、有 key 放行（反向：不许一律拒）、抛出的文本里只有名没有值。
describe("缺凭据时 fail-closed：点名要配哪一个环境变量，且不把 key 值带进错误文本", () => {
  it("每一家 env-keyed provider 缺 key 都抛，报错里有 env 变量名与「不会静默回落其他」", () => {
    for (const kind of ENV_KEYED_PROVIDERS) {
      const name = envKeyOf(kind);
      expect(name, `${kind} 该有 env 名映射`).toBeTruthy();
      let message = "";
      try {
        assertProviderKeyConfigured(kind, {});
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message, kind + " 缺 key 必须抛（静默换一家＝用户以为在跑 A 实际在跑 B）").toContain(name!);
      expect(message).toContain("不会静默回落其他");
    }
  });

  it("反向：key 在场就放行——只有全空/纯空白算缺（一律拒会把这条闸变成装饰）", () => {
    for (const kind of ENV_KEYED_PROVIDERS) {
      const name = envKeyOf(kind)!;
      expect(() => assertProviderKeyConfigured(kind, { [name]: "sk-real-looking-value" })).not.toThrow();
      expect(providerKeyConfigured(kind, { [name]: "   " }), `${kind} 的空白串不能当已配置`).toBe(false);
      expect(() => assertProviderKeyConfigured(kind, { [name]: "   " })).toThrow();
    }
  });

  it("抛出的那句里只有变量名，没有另一家的 key 值（错误文本会进日志、也会给模型看）", () => {
    const [first, second] = ENV_KEYED_PROVIDERS;
    const secret = "sk-DO-NOT-LEAK-1234567890";
    const env: Record<string, string> = { [envKeyOf(first) as string]: secret };
    let message = "";
    try {
      assertProviderKeyConfigured(second, env as NodeJS.ProcessEnv);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain(envKeyOf(second));
    expect(message, "报错文本里出现任何一家的 key 值就是泄漏").not.toContain(secret);
  });
});


/* 流内 5xx 的重试（2026-09-30 实测动因）。
 *
 * 现象：OpenRouter 把上游失败**塞进 SSE 体**（HTTP 200 + 一帧 `{"error":{"type":"502",…}}`），
 * 而 `establishStream` 只覆盖「响应体尚未被消费」那一段 ⇒ 这种错误直接打死整轮任务。
 * 实测代价：连续 7 次真模型跑，全部在第 3~9 轮挂在这个 502 上（简单请求 200，多轮工具调用必挂）。
 *
 * 安全边界（本组要钉的核心）：**只有在本次尝试一个输出都没吐出去时**才允许重放。
 * 吐过 delta/tool_call 再重放会把同一轮内容吐两遍——那比失败更糟（模型看到重复内容），
 * 建连段那条不变量（openai.ts 里写着「绝不重放」）正是为这个立的。
 */
describe("streamOpenAI：流内失败的重试边界", () => {
  const enc = new TextEncoder();
  // 每次调用都要**新造**一个 Response：Response 的 body 是一次性的（读过即 locked），
  // 重试路径上复用同一个实例会拿到 "body object should not be disturbed or locked"
  // —— 那条错会盖住真正要验的重试语义。
  const sse = (frames: string[]): Response =>
    new Response(new ReadableStream<Uint8Array>({
      start(c) { for (const f of frames) c.enqueue(enc.encode(f + "\n")); c.close(); },
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
  const delta = (text: string): string => "data: " + JSON.stringify({ choices: [{ delta: { content: text } }] });
  const errFrame = (type: string, msg: string): string => "data: " + JSON.stringify({ error: { type, message: msg } });
  const DONE = "data: [DONE]";

  it("首帧就是流内 502（一个输出都没吐）⇒ 重试一次并把这一轮正常跑完", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return calls === 1
        ? sse([errFrame("502", "Provider returned an empty response")])
        : sse([delta("ok"), DONE]);
    }) as unknown as typeof fetch;
    const events = await collect(streamOpenAI(USER, { apiKey: "test", baseURL: "https://x.test/v1", fetchImpl }, [SPEC]));
    expect(calls).toBe(2); // 真的重试了
    expect(mergeAssistantDeltas(deltasOf(events))).toBe("ok"); // 且拿到的是第二次的内容
  });

  it("★ 反向哨兵：已经吐过 delta 之后再失败 ⇒ **不许重放**（重放会把同一轮吐两遍）", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      // 第一次：先吐半句正文，再报 502 —— 这时已经有输出出去了
      return sse([delta("半"), errFrame("502", "boom")]);
    }) as unknown as typeof fetch;
    await expect(collect(streamOpenAI(USER, { apiKey: "test", baseURL: "https://x.test/v1", fetchImpl }, [SPEC])))
      .rejects.toThrow(/流错误 502/);
    expect(calls).toBe(1); // 一次就够：没有重放
  });

  it("非 5xx 的流内错误不重试（协议级异常重放只会再错一次并白烧预算）", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return sse([errFrame("invalid_request_error", "bad tool schema")]);
    }) as unknown as typeof fetch;
    await expect(collect(streamOpenAI(USER, { apiKey: "test", baseURL: "https://x.test/v1", fetchImpl }, [SPEC])))
      .rejects.toThrow(/流错误/);
    expect(calls).toBe(1);
  });

  it("重试次数有上限：连续失败不会无限打转", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return sse([errFrame("502", "always down")]);
    }) as unknown as typeof fetch;
    await expect(collect(streamOpenAI(USER, { apiKey: "test", baseURL: "https://x.test/v1", fetchImpl }, [SPEC])))
      .rejects.toThrow(/流错误 502/);
    expect(calls).toBeGreaterThan(1); // 确实重试过
    expect(calls).toBeLessThanOrEqual(3); // 但没有无限重试
  });
});
