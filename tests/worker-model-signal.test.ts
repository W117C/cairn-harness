// worker 模型的取消信号必须真的进到适配器。
//
// 旧实现只在生成前后检查 `opts.signal.aborted`，而 `model(msgs, tools)` 的两参签名把这层
// 信息整个丢掉 ⇒ cancelAgent 只能拦住「还没开始」的调用，正在等上游 SSE 的那一轮仍占着
// 连接与 token。判据直接钉住第三参的 `call.signal`（与 RegistryWorkerModel 同形）。
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../src/events";
import { createWorkerProvider } from "../src/agent/orchestrator";
import { DEFAULT_COMPACTION_CONFIG, type CompactionConfig } from "../src/agent/compaction";
import {
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  type MemoryAuthority,
} from "../src/agent/memory/principal";
import type { WorkerModel } from "../src/agent/worker-model";

const GENERATION = "11111111-1111-4111-8111-111111111111";

function compactionEvents(): AgentEvent[] {
  const big = "结果".repeat(6000);
  return [
    { type: "user_message", content: "长任务" },
    { type: "assistant_message", content: big },
    { type: "assistant_message", content: big },
  ];
}

function compactionConfig(): CompactionConfig {
  const big = "结果".repeat(6000);
  const perMessageTokens = Math.ceil(JSON.stringify({ role: "assistant", content: big }).length / 4);
  return {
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
  };
}

function authorityWith(assertCurrent: MemoryAuthority["assertCurrent"]): MemoryAuthority {
  return {
    resolveSession: async () => anonymousMemoryPrincipal("session"),
    resolveAgent: async () => memberMemoryPrincipal("m1", GENERATION, "worker"),
    assertCurrent,
    withMemberLock: async (_id, fn) => fn(),
  };
}

async function expectPromptRejection(consuming: Promise<void>, release: () => void): Promise<void> {
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), 500);
  });
  try {
    await expect(Promise.race([
      consuming.then(() => "resolved" as const, () => "rejected" as const),
      timeout,
    ])).resolves.toBe("rejected");
  } finally {
    clearTimeout(timer);
    release();
  }
}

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
    const events = compactionEvents();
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
        config: compactionConfig(),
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

  it("身份复核挂起时取消立即拒绝，且不调用摘要或模型", async () => {
    const events = compactionEvents();
    const controller = new AbortController();
    let authorityCalls = 0;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const summarizer = vi.fn(async () => ({
      text: "## Objective\n长任务\n## Work State\n### Active\n摘要",
      usage: { inputTokens: 33, outputTokens: 7 },
      model: "mock-sum",
    }));
    const model = vi.fn(async function* () {});
    const onCompaction = vi.fn(async () => {});
    const onUsage = vi.fn();
    const provider = createWorkerProvider({
      readEvents: () => events,
      system: [],
      signal: controller.signal,
      model,
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "worker"),
      memoryAuthority: authorityWith(async () => {
        authorityCalls++;
        if (authorityCalls === 2) {
          markStarted();
          await released;
        }
      }),
      compaction: {
        agentId: "worker-compaction-cancel",
        config: compactionConfig(),
        summarizer,
        toolsSchemaChars: 0,
        onCompaction,
        onUsage,
      },
    });
    const consuming = (async () => {
      for await (const _ of provider.stream([], [])) { /* drain */ }
    })();
    await started;
    controller.abort();
    await expectPromptRejection(consuming, release);
    expect(summarizer).not.toHaveBeenCalled();
    expect(onCompaction).not.toHaveBeenCalled();
    expect(onUsage).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();
    expect(events).toHaveLength(3);
  });

  it("压缩完成后身份复核挂起时取消不落压缩、usage 或模型调用", async () => {
    const events = compactionEvents();
    const controller = new AbortController();
    let authorityCalls = 0;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const model = vi.fn(async function* () {});
    const onCompaction = vi.fn(async () => {});
    const onUsage = vi.fn();
    const provider = createWorkerProvider({
      readEvents: () => events,
      system: [],
      signal: controller.signal,
      model,
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "worker"),
      memoryAuthority: authorityWith(async () => {
        authorityCalls++;
        if (authorityCalls === 3) {
          markStarted();
          await released;
        }
      }),
      compaction: {
        agentId: "worker-compaction-cancel",
        config: compactionConfig(),
        summarizer: async () => ({
          text: "## Objective\n长任务\n## Work State\n### Active\n摘要",
          usage: { inputTokens: 33, outputTokens: 7 },
          model: "mock-sum",
        }),
        toolsSchemaChars: 0,
        onCompaction,
        onUsage,
      },
    });
    const consuming = (async () => {
      for await (const _ of provider.stream([], [])) { /* drain */ }
    })();
    await started;
    controller.abort();
    await expectPromptRejection(consuming, release);
    expect(onCompaction).not.toHaveBeenCalled();
    expect(onUsage).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();
    expect(events).toHaveLength(3);
  });

  it("压缩落流挂起时取消不落 usage 或模型调用", async () => {
    const events = compactionEvents();
    const controller = new AbortController();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const model = vi.fn(async function* () {});
    const emitted: AgentEvent[] = [];
    let usageCalls = 0;
    const provider = createWorkerProvider({
      readEvents: () => events,
      system: [],
      signal: controller.signal,
      model,
      compaction: {
        agentId: "worker-compaction-cancel",
        config: compactionConfig(),
        summarizer: async () => ({
          text: "## Objective\n长任务\n## Work State\n### Active\n摘要",
          usage: { inputTokens: 33, outputTokens: 7 },
          model: "mock-sum",
        }),
        toolsSchemaChars: 0,
        onCompaction: async (event) => {
          emitted.push(event);
          if (event.type === "compaction") {
            markStarted();
            await released;
          }
        },
        onUsage: () => { usageCalls++; },
      },
    });
    const consuming = (async () => {
      for await (const _ of provider.stream([], [])) { /* drain */ }
    })();
    await started;
    controller.abort();
    await expectPromptRejection(consuming, release);
    expect(emitted.map((event) => event.type)).toEqual(["compaction"]);
    expect(usageCalls).toBe(0);
    expect(model).not.toHaveBeenCalled();
  });
});
