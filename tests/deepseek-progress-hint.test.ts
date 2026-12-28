// 走真实会话投影和 DeepSeek 序列化，只在 fetch 边界返回本地脚本响应。
// 比较的是实际待发消息，而非把相同字符数当成服务端缓存命中量。
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { estimateContextTextTokens } from "../src/agent/compaction";
import { projectContext } from "../src/agent/context";
import { runLoop } from "../src/agent/loop";
import { createSessionProvider, gateToolSpecs } from "../src/agent/session-provider";
import { estimateTextTokens } from "../src/agent/text-budget";
import { createEventLog, replay } from "../src/events";
import { streamDeepSeek } from "../src/providers/deepseek";

vi.mock("../src/agent/memory/inject", async () =>
  (await import("./helpers/memory-inject-mock")).memoryInjectMock({ project: null, global: null }));

const system = "只读查找，不改文件。";
const tools = gateToolSpecs().filter(s => ["grep", "read_file"].includes(s.function.name));
type RequestBody = {
  tools: unknown[];
  messages: { role: string; content: string | null; tool_call_id?: string; reasoning_content?: string }[];
};

async function capture(
  stuckNudge: boolean, effort: "off" | "high",
  { inputLimit = 128_000, changing = false }: { inputLimit?: number; changing?: boolean } = {},
) {
  const dir = await mkdtemp(join(process.cwd(), ".test-ds-progress-"));
  const path = join(dir, "events.jsonl");
  const log = createEventLog(path);
  const requests: RequestBody[] = [];
  let summaries = 0;
  let reads = 0;
  const fetchImpl: typeof fetch = async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    const i = requests.length;
    const name = i % 2 ? "grep" : "read_file";
    const args = i % 2 ? { pattern: "needle" } : { path: "unit.ts" };
    const delta = i <= 6 ? {
      ...(effort === "high" ? { reasoning_content: `fixture-${i}` } : {}),
      tool_calls: [{ index: 0, id: `r${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } }],
    } : { content: "完成" };
    const chunk = { id: `m${i}`, choices: [{ delta, finish_reason: i <= 6 ? "tool_calls" : "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  };
  try {
    const provider = createSessionProvider(path, {
      system, tools, workspace: dir, map: false, model: "deepseek-flash",
      emit: event => log.append(event),
      compaction: {
        config: { inputLimit, maxOutputReserve: 256, ratio: 0.5, tailMinTokens: 100, tailMaxTokens: 500 },
        summarizer: async () => { summaries++; return { text: "已查过 needle 和 unit.ts。" }; },
      },
      transport: (messages, _opts, specs, call) => streamDeepSeek(messages, {
        endpoint: "https://fixture.invalid/chat/completions", model: "deepseek-flash", apiKey: "unused",
        reasoningEffort: effort, fetchImpl,
      }, specs, call),
    });
    await runLoop({
      events: log, provider, workspace: dir, userMessage: "查找 needle", stuckNudge,
      tools: {
        grep: { name: "grep", async run() { return { ok: true, output: "unit.ts:1" }; } },
        read_file: {
          name: "read_file",
          async run() {
            return { ok: true, output: "needle".repeat(300) + (changing ? String(++reads) : "") };
          },
        },
      },
    });
    await log.close?.();
    const events = await replay(path);
    const lines = (await readFile(path, "utf8")).trimEnd().split("\n");
    expect(events).toEqual(lines.map(line => JSON.parse(line)));
    const row = events.findIndex(e => e.type === "tool_result" && e.callId === "r6");
    expect(row).toBeGreaterThan(0);
    expect(await replay(path, String(row + 1))).toEqual(events.slice(0, row + 1));
    return { requests, events, summaries };
  } finally {
    await log.close?.();
    await rm(dir, { recursive: true, force: true });
  }
}

it("查找结果末尾变化时，开启检测不改变任何一轮 DeepSeek 请求", async () => {
  const base = await capture(false, "off", { changing: true });
  const live = await capture(true, "off", { changing: true });
  expect(base.requests).toHaveLength(7);
  expect(JSON.stringify(live.requests)).toBe(JSON.stringify(base.requests));
  expect(live.events.some(e => e.type === "tool_result" && e.progressHint)).toBe(false);
});

it.each(["off", "high"] as const)("DeepSeek %s：前六次请求相同，第七次只增最后一个工具回执的短提示", async effort => {
  const base = await capture(false, effort);
  const live = await capture(true, effort);
  expect(base.requests).toHaveLength(7);
  expect(live.requests).toHaveLength(7);
  expect([base.summaries, live.summaries]).toEqual([0, 0]);
  expect(live.events.map(e => e.type)).toEqual(base.events.map(e => e.type));
  const hints = live.events.filter(e => e.type === "tool_result" && e.progressHint);
  expect(hints).toMatchObject([{ callId: "r6", progressHint: { kind: "alternating_thrash", cycles: 3 } }]);
  expect(base.events.some(e => e.type === "tool_result" && "progressHint" in e)).toBe(false);
  expect(JSON.stringify(live.requests.slice(0, 6))).toBe(JSON.stringify(base.requests.slice(0, 6)));
  const last = live.requests[6]!;
  expect(last.tools).toHaveLength(2);
  for (const [i, prev] of live.requests.slice(0, 6).entries()) {
    const next = live.requests[i + 1]!;
    expect(JSON.stringify(next.tools)).toBe(JSON.stringify(prev.tools));
    expect(JSON.stringify(next.messages.slice(0, prev.messages.length))).toBe(JSON.stringify(prev.messages));
  }
  if (effort === "high") {
    expect(last.messages.filter(m => m.role === "assistant").map(m => m.reasoning_content))
      .toEqual(["fixture-1", "fixture-2", "fixture-3", "fixture-4", "fixture-5", "fixture-6"]);
  }
  const result = last.messages.at(-1)!;
  expect(result).toMatchObject({ role: "tool", tool_call_id: "r6" });
  const original = base.requests[6]!.messages.at(-1)!.content!;
  const suffix = result.content!.slice(original.length);
  expect(suffix).toMatch(/^\n\[no-progress\]/u);
  expect(estimateTextTokens(suffix)).toBeLessThanOrEqual(32);
  expect(result.content).toBe(original + suffix);
  const withoutHint = { ...last, messages: [...last.messages.slice(0, -1), { ...result, content: original }] };
  expect(JSON.stringify(withoutHint)).toBe(JSON.stringify(base.requests[6]));
});

it("临界预算：短提示允许触发现有压缩，不新增反馈请求也不绕过压缩", async () => {
  const base = await capture(false, "off");
  const end = base.events.findIndex(e => e.type === "tool_result" && e.callId === "r6");
  expect(end).toBeGreaterThan(0);
  const estimate = estimateContextTextTokens(projectContext(base.events.slice(0, end + 1)), {
    systemChars: system.length, toolSchemaChars: JSON.stringify(tools).length,
  });
  // 阈值设在无提示的第七次请求上方 1 token，给最终装配硬闸留出足够余量。
  const limit = 256 + 2 * (estimate + 1);
  const control = await capture(false, "off", { inputLimit: limit });
  const live = await capture(true, "off", { inputLimit: limit });
  expect([control.requests.length, live.requests.length]).toEqual([7, 7]);
  expect([control.summaries, live.summaries]).toEqual([0, 1]);
  expect(control.events.filter(e => e.type === "compaction")).toEqual([]);
  expect(live.events.filter(e => e.type === "compaction")).toMatchObject([{ trigger: "auto", reason: "threshold" }]);
});
