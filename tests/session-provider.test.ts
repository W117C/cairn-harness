import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionProvider, gateToolSpecs } from "../src/agent/session-provider";
import { DEFAULT_COMPACTION_CONFIG } from "../src/agent/compaction";
import { createEventLog, type AgentEvent, type EventLog } from "../src/events";
import {
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  MemoryIdentityError,
  type MemoryAuthority,
  type MemoryPrincipal,
} from "../src/agent/memory/principal";
import type { MemoryScopeName } from "../src/agent/memory/scope";
import type { ModelOutput } from "../src/providers";
import type { GlmMessage } from "../src/providers/glm";

const memoryInjection = vi.hoisted(() => vi.fn(async (_opts: unknown) => ({
  injection: { project: null, global: null }, unavailable: null,
})));
vi.mock("../src/agent/memory/inject", async () => ({
  buildMemoryInjection: async () => ({ project: null, global: null }),
  buildMemoryInjectionSafe: memoryInjection,
}));

let dir: string;
let log: EventLog;
async function setup() {
  dir = await mkdtemp(join(tmpdir(), "session-provider-"));
  const path = join(dir, "events.jsonl");
  log = createEventLog(path);
  await log.append({ type: "user_message", content: "TASK" });
  return path;
}
afterEach(async () => {
  memoryInjection.mockClear();
  await log?.close?.();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("session provider transport", () => {
  it("yields the first delta before pulling the rest of the transport", async () => {
    const path = await setup();
    let resumed = false;
    let closed = false;
    const provider = createSessionProvider(path, {
      map: false, workspace: dir,
      transport: async function* () {
        try {
          yield { type: "assistant_delta", callId: "a1", text: "first" };
          resumed = true;
          yield { type: "assistant_delta", callId: "a1", text: "second" };
        } finally { closed = true; }
      },
    });
    const iterator = provider.stream([])[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toEqual({ type: "assistant_delta", callId: "a1", text: "first" });
    expect(resumed).toBe(false);
    await iterator.return?.();
    expect(closed).toBe(true);
  });

  it("toolNote 进稳定段（历史之前）：按需工具面的说明每轮都在、且不破坏前缀", async () => {
    const path = await setup();
    const requests: GlmMessage[][] = [];
    const provider = createSessionProvider(path, {
      map: false, workspace: dir, system: "SYSTEM", toolNote: "TOOL-NOTE",
      transport: async function* (messages) {
        requests.push(messages);
        yield { type: "assistant_message", content: "ok" };
      },
    });
    for await (const _ of provider.stream([])) void _;
    const texts = requests[0]!.map((m) => (typeof m.content === "string" ? m.content : ""));
    const noteAt = texts.findIndex((t) => t.includes("TOOL-NOTE"));
    const historyAt = texts.findIndex((t) => t === "TASK");
    expect(noteAt).toBeGreaterThan(0);
    expect(noteAt).toBeLessThan(historyAt);
  });

  it("reassembles log history and forwards tools and cancellation on every request", async () => {    const path = await setup();
    const abort = new AbortController();
    const requests: GlmMessage[][] = [];
    const tools = gateToolSpecs("read-only");
    const provider = createSessionProvider(path, {
      map: false, workspace: dir, tools, system: "SYSTEM",
      transport: async function* (messages, _options, specs, call) {
        expect(call?.signal).toBe(abort.signal);
        expect(specs).toEqual(tools);
        requests.push(messages);
        yield { type: "assistant_message", content: "response" };
      },
    });
    for await (const _ of provider.stream([], undefined, { signal: abort.signal })) { /* drain */ }
    await log.append({ type: "tool_call", id: "c1", name: "read_file", args: {} });
    await log.append({ type: "tool_result", callId: "c1", ok: true, output: "FEEDBACK" });
    for await (const _ of provider.stream([], undefined, { signal: abort.signal })) { /* drain */ }
    expect(requests).toHaveLength(2);
    expect(requests[0]?.[0]).toEqual({ role: "system", content: "SYSTEM" });
    expect(requests[1]?.at(-1)).toEqual({ role: "tool", tool_call_id: "c1", content: "FEEDBACK" });
    abort.abort();
    await expect(async () => {
      for await (const _ of provider.stream([], undefined, { signal: abort.signal })) { /* drain */ }
    }).rejects.toThrow();
    expect(requests).toHaveLength(2);
  });
});

/* 可信主体在 provider 边界定形、冻结，并在每次传输前重新复核。 */
describe("session provider memory principal", () => {
  const GENERATION = "11111111-1111-4111-8111-111111111111";
  const authority = (assertCurrent: MemoryAuthority["assertCurrent"]): MemoryAuthority => ({
    resolveSession: async () => anonymousMemoryPrincipal("session"),
    resolveAgent: async () => anonymousMemoryPrincipal("worker"),
    assertCurrent,
    withMemberLock: async (_memberId, fn) => fn(),
  });

  it("rejects a member principal without an authority at the trusted boundary", async () => {
    await setup();
    expect(() => createSessionProvider(join(dir, "events.jsonl"), {
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "session"),
    })).toThrowError(expect.objectContaining({ name: "MemoryIdentityError", code: "invalid_principal" }));
  });

  it("normalizes and freezes a copy before memory injection", async () => {
    const path = await setup();
    const callerScopes: MemoryScopeName[] = [];
    const caller: MemoryPrincipal = {
      kind: "member", source: "session", memberId: "m1", memoryGeneration: GENERATION, scopes: callerScopes,
    };
    const memoryAuthority = authority(vi.fn(async () => {}));
    const provider = createSessionProvider(path, {
      map: false, workspace: dir, memoryPrincipal: caller, memoryAuthority,
      transport: async function* (): AsyncGenerator<ModelOutput> {
        yield { type: "assistant_message", content: "ok" };
      },
    });

    for await (const _ of provider.stream([])) { /* drain */ }

    const opts = memoryInjection.mock.calls[0]?.[0] as { principal?: MemoryPrincipal; authority?: MemoryAuthority } | undefined;
    expect(opts?.principal).toMatchObject({
      kind: "member", source: "session", memberId: "m1", memoryGeneration: GENERATION,
      scopes: ["project", "team", "member"],
    });
    expect(opts?.principal).not.toBe(caller);
    expect(Object.isFrozen(opts?.principal)).toBe(true);
    expect(Object.isFrozen(opts?.principal?.scopes)).toBe(true);
    expect(opts?.authority).toBe(memoryAuthority);
    expect(callerScopes).toEqual([]);
    expect(Object.isFrozen(caller)).toBe(false);
    expect(Object.isFrozen(callerScopes)).toBe(false);
  });

  it("revalidates every request and never calls transport after revocation", async () => {
    const path = await setup();
    let revoked = false;
    const assertCurrent = vi.fn(async () => {
      if (revoked) throw new MemoryIdentityError("member_removed");
    });
    let transports = 0;
    const provider = createSessionProvider(path, {
      map: false, workspace: dir,
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "session"),
      memoryAuthority: authority(assertCurrent),
      transport: async function* (): AsyncGenerator<ModelOutput> {
        transports++;
        yield { type: "assistant_message", content: "ok" };
      },
    });

    for await (const _ of provider.stream([])) { /* first request */ }
    revoked = true;
    await expect(async () => {
      for await (const _ of provider.stream([])) { /* revoked request */ }
    }).rejects.toBeInstanceOf(MemoryIdentityError);

    expect(transports).toBe(1);
    expect(assertCurrent.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("revalidates after assembly waits and before the final transport call", async () => {
    const path = await setup();
    let mapBuilt = false;
    let checkedAfterMap = false;
    let transports = 0;
    const assertCurrent = vi.fn(async () => {
      if (mapBuilt) checkedAfterMap = true;
      if (mapBuilt) throw new MemoryIdentityError("member_removed");
    });
    const provider = createSessionProvider(path, {
      map: true,
      workspace: dir,
      mapBuilder: {
        async build() {
          mapBuilt = true;
          return {
            text: "", tokens: 0, ok: true, fromTagsCache: 0, parsed: 0,
            fromRenderCache: false, fingerprint: "revoke", cap: 0,
            graphFiles: 0, candidates: 0, retrievedFiles: 0,
          };
        },
      },
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "session"),
      memoryAuthority: authority(assertCurrent),
      transport: async function* (): AsyncGenerator<ModelOutput> {
        transports++;
        yield { type: "assistant_message", content: "must not send" };
      },
    });

    await expect(async () => {
      for await (const _output of provider.stream([])) { /* revoked during map assembly */ }
    }).rejects.toBeInstanceOf(MemoryIdentityError);
    expect(checkedAfterMap).toBe(true);
    expect(transports).toBe(0);
  });

  it.each([
    { mode: "synchronous", grow: true },
    { mode: "predictive", grow: false },
  ])("revalidates before a $mode compaction summarizer can send history", async ({ grow }) => {
    const path = await setup();
    await log.append({ type: "assistant_message", content: "a".repeat(800) });
    await log.append({ type: "assistant_message", content: "b".repeat(800) });
    await log.append({ type: "assistant_message", content: "c".repeat(300) });
    if (grow) await log.append({ type: "assistant_message", content: "d".repeat(600) });
    let revoked = false;
    const summarizer = vi.fn(async () => ({
      text: "## Objective\n- keep the task\n## Work State\n### Active\n- continue",
      usage: { inputTokens: 40, outputTokens: 9 },
    }));
    const transport = vi.fn(async function* (): AsyncGenerator<ModelOutput> {
      yield { type: "assistant_message", content: "must not send" };
    });
    const provider = createSessionProvider(path, {
      map: false,
      workspace: dir,
      requestFace: () => {
        revoked = true;
        return { tools: [], note: "" };
      },
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "session"),
      memoryAuthority: authority(async () => {
        if (revoked) throw new MemoryIdentityError("member_removed");
      }),
      transport,
      compaction: {
        summarizer,
        config: {
          ...DEFAULT_COMPACTION_CONFIG,
          inputLimit: 1_000,
          maxOutputReserve: 100,
          ratio: 0.7,
          tailMinTokens: 1,
          tailMaxTokens: 50,
          summaryCapTokens: 500,
          retryBackoffMs: 1,
        },
        prediction: { enabled: true, startRatio: 0.8, maxAgeMs: 60_000 },
      },
    });

    await expect(async () => {
      for await (const _output of provider.stream([])) { /* revoked before summary */ }
    }).rejects.toBeInstanceOf(MemoryIdentityError);
    expect(summarizer).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    { mode: "synchronous", grow: true },
    { mode: "predictive", grow: false },
  ])("discards $mode compaction side effects when revoked during the summary", async ({ grow }) => {
    const path = await setup();
    await log.append({ type: "assistant_message", content: "a".repeat(800) });
    await log.append({ type: "assistant_message", content: "b".repeat(800) });
    await log.append({ type: "assistant_message", content: "c".repeat(300) });
    if (grow) await log.append({ type: "assistant_message", content: "d".repeat(600) });
    let revoked = false;
    const emitted: AgentEvent[] = [];
    const summarizer = vi.fn(async () => {
      revoked = true;
      return {
        text: "## Objective\n- keep the task\n## Work State\n### Active\n- continue",
        usage: { inputTokens: 40, outputTokens: 9 },
      };
    });
    const transport = vi.fn(async function* (): AsyncGenerator<ModelOutput> {
      yield { type: "assistant_message", content: "must not send" };
    });
    const provider = createSessionProvider(path, {
      map: false,
      workspace: dir,
      emit: async (event) => { emitted.push(event); },
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "session"),
      memoryAuthority: authority(async () => {
        if (revoked) throw new MemoryIdentityError("member_removed");
      }),
      transport,
      compaction: {
        summarizer,
        config: {
          ...DEFAULT_COMPACTION_CONFIG,
          inputLimit: 1_000,
          maxOutputReserve: 100,
          ratio: 0.7,
          tailMinTokens: 1,
          tailMaxTokens: 50,
          summaryCapTokens: 500,
          retryBackoffMs: 1,
        },
        prediction: { enabled: true, startRatio: 0.8, maxAgeMs: 60_000 },
      },
    });

    await expect(async () => {
      for await (const _output of provider.stream([])) { /* revoked during summary */ }
    }).rejects.toBeInstanceOf(MemoryIdentityError);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(summarizer).toHaveBeenCalledTimes(1);
    expect(emitted.filter((event) => event.type === "compaction"
      || (event.type === "usage" && event.source === "compaction_prediction"))).toEqual([]);
    expect(transport).not.toHaveBeenCalled();
  });
});

/* 注入面与逐请求工具面到模型眼前：此前"每轮组装注入了什么"只在装载侧有判据，没有任何一条测
   看过模型那一端 ⇒ provider 少拼一段、或多留一份过期说明都不会红。 */
describe("注入面与逐请求工具面到模型眼前", () => {
  type Observation = { system: string; tools: string[] };

  async function rounds(opts: Parameters<typeof createSessionProvider>[1], between?: () => void): Promise<Observation[]> {
    const path = await setup();
    const seen: Observation[] = [];
    const provider = createSessionProvider(path, {
      map: false, workspace: dir, ...opts,
      transport: async function* (messages, _o, specs): AsyncGenerator<ModelOutput> {
        seen.push({
          system: messages.filter((m) => m.role === "system").map((m) => String(m.content)).join("\n"),
          tools: (specs ?? []).map((s) => s.function.name),
        });
        yield { type: "assistant_message", content: "ok" };
      },
    });
    for await (const _ of provider.stream([])) { /* 第一轮 */ }
    between?.(); // 两轮之间发生的事（模型点起一条带申报的 skill 就在这个位置）
    await log.append({ type: "assistant_message", content: "r1" });
    for await (const _ of provider.stream([])) { /* 第二轮 */ }
    return seen;
  }

  it("路由清单 / hook 上下文 / 摘除说明三段都到位，两轮都在（少一段即红）", async () => {
    const seen = await rounds({
      plugins: { skillsRouting: "ROUTING-LIST", hookContext: "HOOK-CONTEXT" },
      requestFace: () => ({ tools: gateToolSpecs("default"), note: "[skill 工具面] grep 已由 /pol:sec 摘除" }),
    });
    expect(seen).toHaveLength(2);
    for (const one of seen) {
      expect(one.system).toContain("ROUTING-LIST");
      expect(one.system).toContain("HOOK-CONTEXT");
      expect(one.system).toContain("/pol:sec");
    }
  });

  it("run 中途激活的 skill：下一轮清单里就没有那把、说明同刻出现（不必再靠 loop 白拒一次）", async () => {
    const denied = new Set<string>();
    const seen = await rounds({
      plugins: { skillsRouting: "ROUTING" },
      requestFace: () => ({
        tools: gateToolSpecs("default").filter((s) => !denied.has(s.function.name)),
        ...(denied.has("grep") ? { note: "[skill 工具面] grep 已由 /pol:sec 摘除" } : {}),
      }),
    }, () => { denied.add("grep"); }); // 模型在第一轮里点起了那条 skill
    expect(seen[0]?.tools).toContain("grep");
    expect(seen[0]?.system).not.toContain("skill 工具面"); // 第一轮没人申报 ⇒ 不凭空解释
    expect(seen[1]?.tools).not.toContain("grep");
    expect(seen[1]?.system).toContain("/pol:sec");
    expect(seen[1]?.tools.length).toBe((seen[0]?.tools.length ?? 0) - 1); // 只摘申报的那一把
  });

  it("没给 requestFace ⇒ 用构造时那份 tools，也不注摘除说明（既有会话零回归）", async () => {
    const seen = await rounds({ tools: gateToolSpecs("read-only") });
    expect(seen[0]?.tools).toEqual(gateToolSpecs("read-only").map((s) => s.function.name));
    expect(seen[1]?.tools).toEqual(seen[0]?.tools);
    expect(seen[1]?.system).toBe("");
  });
});

/* 上下文预算认模型（A-2）：registry.ModelSpec.ctxWindow 此前在 src/ 零消费者，主会话无论路由到
   哪个模型都吃硬编码 128_000 ⇒ 256k/200k/1M 档上提前压缩或误拒（多烧一次摘要 + 白丢冷细节）。 */
describe("主会话预算随模型窗口（128k 帽不再一刀切）", () => {
  /** 无 usage 事件 ⇒ 校准 factor 缺省 4 chars/token：600k chars ≈ 150k token，
   *  落在 128k 帽（可用 119.8k）之上、1M 窗（可用 997.8k）之下。 */
  const BIG = "x".repeat(600_000);

  const drain = async (path: string, opts: Parameters<typeof createSessionProvider>[1]) => {
    const provider = createSessionProvider(path, {
      map: false, workspace: dir,
      ...opts,
      transport: async function* (): AsyncGenerator<ModelOutput> {
        yield { type: "assistant_message", content: "ok" };
      },
    });
    for await (const _ of provider.stream([])) { /* drain */ }
  };

  it("同一份历史：缺省 128k 帽下 fail-closed 拒发，换 1M 窗口模型后照常发出", async () => {
    const path = await setup();
    await log.append({ type: "assistant_message", content: BIG });
    await expect(drain(path, {})).rejects.toThrow("context_budget_exceeded");
    await drain(path, { model: "glm-standard" }); // 不抛 ⇒ 预算真认模型（同一份历史、同一条代码路径）
  });

  it("显式 config 只能往下调，不许越过模型真实窗口", async () => {
    const path = await setup();
    // Use protected input so overflow recovery cannot change the size under test.
    await log.append({ type: "user_message", content: BIG });
    // 128k 窗口的模型（gpt-4o-mini）上把 inputLimit 写成 900k：本地必须钳回 128k
    // （超窗 = 远端 400，不留给远端）。原先这条用 glm-standard 当 128k 样板——
    // 2026-09-19 按官方页把它的窗口校准成 1M 后，样板必须换成真·128k 的档位。
    await expect(drain(path, {
      model: "gpt-4o-mini",
      compaction: { config: { inputLimit: 900_000 } },
    })).rejects.toThrow("context_budget_exceeded");
    // 同一条显式值在 1M 窗口的模型上仍被钳到 1M ⇒ 150k 历史放行
    await drain(path, { model: "glm-standard", compaction: { config: { inputLimit: 900_000 } } });
    // 1M 窗口的 glm-standard 放行同一份历史 ⇒ 窗口校准确实落到预算面（不是只改了个数）
    await drain(path, { model: "glm-standard", compaction: { config: { inputLimit: 900_000 } } });
  });
});

/* M-1：`--model` 自由档位的模型名按定义**不在档位表里**，所以 `budgetConfig()` 那条
   `findSpecByNameOrId(DEFAULT_MODEL_TABLE, opts.model)` 查表恒为 undefined ⇒ 这一路的预算
   只能吃硬编码 128k。硬编码值对**更小**的模型是高估，而高估那一侧正是「撞远端 400」。
   这一组量的是「窗口真的落到预算面」——不是 spec 上那个字段改了没有（那只是声明）。 */
describe("自由档位的窗口申报落到预算面（M-1）", () => {
  /** 80k token：落在申报的 32k **之上**、128k 缺省**之下**——只有真认了窗口才会拒。
   *  （拿 150k 那份来试是无效的：它在 128k 缺省之上，认不认窗口都拒，测不出接线。） */
  const MID = "x".repeat(320_000);
  /** 150k token：落在 128k 缺省之上、申报的 256k 之下——反方向的那一格。 */
  const BIG = "x".repeat(600_000);
  /** 表外名字：自由档位按定义没有登记，查表那条对它必然 undefined。 */
  const FREEFORM = "stealth/small-window-model";

  const drain = async (path: string, opts: Parameters<typeof createSessionProvider>[1]) => {
    const provider = createSessionProvider(path, {
      map: false, workspace: dir,
      ...opts,
      transport: async function* (): AsyncGenerator<ModelOutput> {
        yield { type: "assistant_message", content: "ok" };
      },
    });
    for await (const _ of provider.stream([])) { /* drain */ }
  };

  it("申报 32k ⇒ 80k 历史本地 fail-closed 拒发（不送到远端吃 400）", async () => {
    const path = await setup();
    await log.append({ type: "assistant_message", content: MID });
    await expect(drain(path, { model: FREEFORM, ctxWindow: 32_000 }))
      .rejects.toThrow("context_budget_exceeded");
  });

  it("反向对照：同一个表外名字、窗口报 256k ⇒ 150k 历史照常发出（认的是窗口，不是名字）", async () => {
    const path = await setup();
    await log.append({ type: "assistant_message", content: BIG });
    await drain(path, { model: FREEFORM, ctxWindow: 256_000 });
  });

  it("缺申报的表外模型仍按 128k 缺省判：80k 放行、150k 拒（这组修的是洞，不是把默认改严了）", async () => {
    const ok = await setup();
    await log.append({ type: "assistant_message", content: MID });
    await drain(ok, { model: FREEFORM }); // 80k < 128k 缺省 ⇒ 放行
    const over = await setup();
    await log.append({ type: "assistant_message", content: BIG });
    await expect(drain(over, { model: FREEFORM })).rejects.toThrow("context_budget_exceeded"); // 150k > 128k ⇒ 拒
  });
});

/* 识图的两条时机（imageChannel 活盒子 / ephemeralImages 一次性块）在 provider-assembly 是
   两条都透传的并列口（注释明言「两条不同的时机」）；装配点旧形状是同键 spread——后者静默
   吃掉前者。今天还没有生产者同时用两条，但形状一留，第一个同时用的调用方就会无声丢图。 */
describe("识图两条时机合并进同一请求", () => {
  it("imageChannel 的活盒图与一次性 ephemeralImages 同给时都进请求（后者不再吃掉前者）", async () => {
    const path = await setup();
    const requests: GlmMessage[][] = [];
    const provider = createSessionProvider(path, {
      map: false, workspace: dir,
      imageChannel: {
        peek: () => [{ type: "image", dataUrl: "data:image/png;base64,CHAN" }],
        take: () => [],
      },
      ephemeralImages: [{ type: "image", dataUrl: "data:image/png;base64,ONESHOT" }],
      transport: async function* (messages) {
        requests.push(messages);
        yield { type: "assistant_message", content: "ok" };
      },
    });
    for await (const _ of provider.stream([], undefined, {})) { /* drain */ }
    const last = requests[0]?.at(-1);
    expect(last).toMatchObject({ role: "user", content: "[read_image] 以下是你要的图片内容：" });
    const parts = (last as { contentParts?: { dataUrl: string }[] }).contentParts ?? [];
    expect(parts.map((p) => p.dataUrl)).toEqual(["data:image/png;base64,CHAN", "data:image/png;base64,ONESHOT"]);
  });
});
