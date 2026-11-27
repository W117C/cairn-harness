// worker 模型的取消信号必须真的进到适配器。
//
// 旧实现只在生成前后检查 `opts.signal.aborted`，而 `model(msgs, tools)` 的两参签名把这层
// 信息整个丢掉 ⇒ cancelAgent 只能拦住「还没开始」的调用，正在等上游 SSE 的那一轮仍占着
// 连接与 token。判据直接钉住第三参的 `call.signal`（与 RegistryWorkerModel 同形）。
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/events";
import { createWorkerProvider } from "../src/agent/orchestrator";
import { DEFAULT_COMPACTION_CONFIG } from "../src/agent/compaction";
import type { WorkerModel } from "../src/agent/worker-model";

describe("worker 模型调用携带 AbortSignal", () => {
  it("有 signal ⇒ 第三参 call.signal 原样透传", async () => {
    const seen: unknown[] = [];
    const model: WorkerModel = async function* (_messages, _tools, options) {
      seen.push(options);
    };
    const controller = new AbortController();
    const provider = createWorkerProvider({
      readEvents: () => [],
      system: [],
      model,
      signal: controller.signal,
    });
    for await (const _ of provider.stream([], [])) { /* 空剧本 */ }
    expect(seen).toHaveLength(1);
    expect((seen[0] as { call?: { signal?: AbortSignal } }).call?.signal).toBe(controller.signal);
  });

  it("没有 signal ⇒ 第三参缺席（旧的两参调用面不因本修多出一个空对象）", async () => {
    const seen: unknown[] = [];
    const model: WorkerModel = async function* (_messages, _tools, options) {
      seen.push(options);
    };
    const provider = createWorkerProvider({ readEvents: () => [], system: [], model });
    for await (const _ of provider.stream([], [])) { /* 空剧本 */ }
    expect(seen).toEqual([undefined]);
  });

  it("worker 压缩摘要收到取消信号，取消后不落压缩、usage 或模型调用", async () => {
    const big = "结果".repeat(6000);
    const events: AgentEvent[] = [
      { type: "user_message", content: "长任务" },
      { type: "assistant_message", content: big },
      { type: "assistant_message", content: big },
    ];
    const perMessageTokens = Math.ceil(JSON.stringify({ role: "assistant", content: big }).length / 4);
    const controller = new AbortController();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let seenSignal: AbortSignal | undefined;
    let modelCalls = 0;
    let usageCalls = 0;
    const emitted: AgentEvent[] = [];
    const provider = createWorkerProvider({
      readEvents: () => events,
      system: [],
      signal: controller.signal,
      model: async function* () { modelCalls++; },
      compaction: {
        agentId: "worker-compaction-cancel",
        config: {
          ...DEFAULT_COMPACTION_CONFIG,
          inputLimit: 2 * perMessageTokens + 400,
          maxOutputReserve: 100,
          ratio: 0.95,
          tailRatio: 0.1,
          tailMinTokens: 20,
          tailMaxTokens: 300,
          minProgress: 0.05,
          summaryCapTokens: 500,
          retryBackoffMs: 1,
        },
        summarizer: async (input) => {
          seenSignal = input.signal;
          markStarted();
          await new Promise<void>((resolve, reject) => {
            if (input.signal?.aborted) reject(new Error("aborted"));
            else input.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            void released.then(resolve);
          });
          return {
            text: "## Objective\n长任务\n## Work State\n### Active\n摘要",
            usage: { inputTokens: 33, outputTokens: 7 },
            model: "mock-sum",
          };
        },
        toolsSchemaChars: 0,
        onCompaction: async (event) => { emitted.push(event); },
        onUsage: () => { usageCalls++; },
      },
    });
    const consuming = (async () => {
      for await (const _ of provider.stream([], [])) { /* 取消后不应有模型输出 */ }
    })();
    await started;
    controller.abort();
    release();
    await expect(consuming).rejects.toThrow();
    expect(seenSignal).toBe(controller.signal);
    expect(emitted).toEqual([]);
    expect(usageCalls).toBe(0);
    expect(modelCalls).toBe(0);
    expect(events).toHaveLength(3);
  });
});
