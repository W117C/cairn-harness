import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkerProvider, Orchestrator, scriptedWorkerModel, type SpawnArgs } from "../src/agent/orchestrator";
import {
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  MemoryIdentityError,
  type MemoryAuthority,
  type MemoryPrincipal,
} from "../src/agent/memory/principal";
import type { MemoryScopeName } from "../src/agent/memory/scope";
import { buildWorkerSystemMessages } from "../src/agent/worker-prompt";
import { DEFAULT_COMPACTION_CONFIG, type CompactionConfig } from "../src/agent/compaction";
import { closeAllEventLogs, createEventLog, replay, type AgentEvent } from "../src/events";
import { TOOLS, type ToolContext } from "../src/tools";
import { HookEngine } from "../src/agent/plugins";
import type { LoadedHookDef } from "../src/agent/plugins/types";
import { respawnArgsFrom } from "../src/agent/recovery";

const GENERATION = "11111111-1111-4111-8111-111111111111";
let dir = "";
let workspace = "";
let logPath = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "worker-memory-principal-"));
  workspace = join(dir, "workspace");
  logPath = join(dir, "events.jsonl");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "input.txt"), "ok", "utf8");
  await writeFile(logPath, "", "utf8");
  vi.stubEnv("M2D_MEMORY_HOME", join(dir, "memory-home"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await closeAllEventLogs();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function authority(overrides: Partial<MemoryAuthority> = {}): MemoryAuthority {
  return {
    resolveSession: vi.fn(async () => anonymousMemoryPrincipal("session")),
    resolveAgent: vi.fn(async () => memberMemoryPrincipal("m1", GENERATION, "worker")),
    assertCurrent: vi.fn(async () => {}),
    withMemberLock: async (_id, fn) => fn(),
    ...overrides,
  };
}

function spawnMember(orch: Orchestrator, task: string) {
  // The public model surface currently rejects `member`; this is the same internal gate used by
  // approved team-thread spawning, and keeps the test on the real worker identity/runtime path.
  return (orch as unknown as {
    spawnInternal(args: SpawnArgs & { member: string }, ctx: { callId: string }, task: string):
      ReturnType<Orchestrator["spawn"]>;
  }).spawnInternal({ mode: "read", task, member: "m1" }, { callId: "member-memory" }, task);
}

function makeOrchestrator(memoryAuthority?: MemoryAuthority): Orchestrator {
  return new Orchestrator({
    logPath,
    workspace,
    parentMode: "default",
    emit: async (event: AgentEvent) => { await createEventLog(logPath).append(event); },
    modelFor: (_args: SpawnArgs) => scriptedWorkerModel([
      { type: "tool_call", id: "read-1", name: "read_file", args: { path: "input.txt" } },
      { type: "assistant_message", content: "结论：已读取。证据：input.txt:1。风险：无。" },
    ] as never),
    ...(memoryAuthority ? { memoryAuthority } : {}),
  });
}

describe("worker memory principal", () => {
  it("member worker prompt without authority fails closed", async () => {
    await expect(buildWorkerSystemMessages(
      { task: "t", context: {}, mode: "read" }, workspace, "", "",
      { principal: memberMemoryPrincipal("m1", GENERATION, "worker") },
    )).rejects.toBeInstanceOf(MemoryIdentityError);
  });

  it("member worker provider without authority fails closed at construction", () => {
    expect(() => createWorkerProvider({
      readEvents: () => [],
      system: [],
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "worker"),
    })).toThrowError(expect.objectContaining({ name: "MemoryIdentityError", code: "invalid_principal" }));
  });

  it("closes a member worker when no trusted authority is available", async () => {
    const orch = makeOrchestrator();
    const spawned = await spawnMember(orch, "read input");
    expect(spawned.ok, spawned.output).toBe(true);
    await orch.waitAll(500);
    expect(orch.activeCount()).toBe(0);
  });

  it("rejects a session principal at the worker provider boundary", () => {
    expect(() => createWorkerProvider({
      readEvents: () => [],
      system: [],
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "session"),
      memoryAuthority: authority(),
    })).toThrowError(expect.objectContaining({ name: "MemoryIdentityError", code: "invalid_principal" }));
  });

  it("revalidates the worker principal before a SubagentStart prompt hook transport", async () => {
    const modelCall = vi.fn(async () => ({ ok: true, text: "hook context" }));
    const hook: LoadedHookDef = {
      plugin: "identity-hook",
      pluginRoot: workspace,
      event: "SubagentStart",
      handler: { type: "prompt", prompt: "Return worker context" },
      loaded: true,
    };
    const hooks = new HookEngine({
      hooks: [hook], workspace, pluginDataRoot: dir, mode: "default", modelCall,
    });
    const memoryAuthority = authority({ assertCurrent: async () => { throw new MemoryIdentityError("member_removed"); } });
    const orch = new Orchestrator({
      logPath,
      workspace,
      parentMode: "default",
      emit: async (event: AgentEvent) => { await createEventLog(logPath).append(event); },
      modelFor: () => scriptedWorkerModel([{ type: "assistant_message", content: "must not run" }] as never),
      memoryAuthority,
      workerHooks: () => hooks,
    });

    await spawnMember(orch, "read input");
    await orch.waitAll(10_000);

    expect(modelCall).not.toHaveBeenCalled();
  });

  it("does not run a tool after its PreToolUse prompt hook loses authority", async () => {
    let revoked = false;
    const modelCall = vi.fn(async () => ({ ok: true, text: "allow" }));
    const hook: LoadedHookDef = {
      plugin: "pre-tool-identity-hook",
      pluginRoot: workspace,
      event: "PreToolUse",
      handler: { type: "prompt", prompt: "Check tool use" },
      loaded: true,
    };
    const hooks = new HookEngine({
      hooks: [hook], workspace, pluginDataRoot: dir, mode: "default", modelCall,
    });
    const memoryAuthority = authority({ assertCurrent: async () => {
      if (revoked) throw new MemoryIdentityError("member_removed");
    } });
    const tool = vi.spyOn(TOOLS.read_file, "run");
    const model = vi.fn(async function* () {
      revoked = true;
      yield { type: "tool_call" as const, id: "read-1", name: "read_file", args: { path: "input.txt" } };
    });
    const orch = new Orchestrator({
      logPath,
      workspace,
      parentMode: "default",
      emit: async (event: AgentEvent) => { await createEventLog(logPath).append(event); },
      modelFor: () => model,
      memoryAuthority,
      workerHooks: () => hooks,
    });

    await spawnMember(orch, "read input");
    await orch.waitAll(10_000);

    expect(modelCall).not.toHaveBeenCalled();
    expect(tool).not.toHaveBeenCalled();
    const result = (await replay(logPath)).find((event) => event.type === "agent_result");
    expect(result?.status, "身份撤销必须让 worker 失败，不能被折成一条 hook 阻断后继续跑").toBe("failed");
    expect((await replay(logPath)).some((event) =>
      event.type === "tool_result" && String(event.output).startsWith("[hook error blocked] PreToolUse")),
    "身份撤销不能被折成一条 hook 阻断回执（那会把「身份失效」伪装成「钩子故障」）").toBe(false);
  });

  it("anonymous worker prompt stays anonymous even when authority could resolve a member", async () => {
    const memoryAuthority = authority();
    const messages = await buildWorkerSystemMessages(
      { task: "t", context: {}, mode: "read" }, workspace, "", "",
      { principal: anonymousMemoryPrincipal("worker"), authority: memoryAuthority },
    );
    expect(messages.length).toBeGreaterThan(0);
    expect(memoryAuthority.resolveAgent).not.toHaveBeenCalled();
    expect(memoryAuthority.assertCurrent).toHaveBeenCalledWith(anonymousMemoryPrincipal("worker"));
  });

  it("orchestrator normalizes and freezes the authority-resolved member before prompt and runLoop", async () => {
    const callerScopes: MemoryScopeName[] = [];
    const resolved: MemoryPrincipal = {
      kind: "member", source: "worker", memberId: "m1", memoryGeneration: GENERATION, scopes: callerScopes,
    };
    const memoryAuthority = authority({ resolveAgent: vi.fn(async () => resolved) });
    let seen: ToolContext | undefined;
    vi.spyOn(TOOLS.read_file, "run").mockImplementation(async (_args, ctx) => {
      seen = ctx;
      return { ok: true, output: "ok" };
    });
    const orch = makeOrchestrator(memoryAuthority);

    const spawned = await spawnMember(orch, "read input");
    expect(spawned.ok, spawned.output).toBe(true);
    await orch.waitAll(10_000);

    expect(memoryAuthority.resolveAgent).toHaveBeenCalledWith("member:m1");
    expect(seen?.memoryPrincipal).toMatchObject({
      kind: "member", source: "worker", memberId: "m1", memoryGeneration: GENERATION,
      scopes: ["project", "team", "member"],
    });
    expect(seen?.memoryPrincipal).not.toBe(resolved);
    expect(Object.isFrozen(seen?.memoryPrincipal)).toBe(true);
    expect(Object.isFrozen(seen?.memoryPrincipal?.scopes)).toBe(true);
    expect(seen?.memoryAuthority).toBe(memoryAuthority);
    expect(callerScopes).toEqual([]);
    expect(Object.isFrozen(resolved)).toBe(false);
    expect(Object.isFrozen(callerScopes)).toBe(false);
  });

  it("crash respawn preserves trusted member identity", async () => {
    const memoryAuthority = authority();
    const orch = makeOrchestrator(memoryAuthority);
    const spawned = {
      type: "agent_spawned",
      agent_id: "member:m1",
      parent_event_id: 1,
      mode: "read",
      task: "read input",
      max_turns: 8,
      permission_mode: "read-only",
    } as Extract<AgentEvent, { type: "agent_spawned" }>;

    const respawned = await orch.respawn(respawnArgsFrom(spawned), { callId: "respawn-member" });
    expect(respawned.ok, respawned.output).toBe(true);
    await orch.waitAll(10_000);

    expect(memoryAuthority.resolveAgent).toHaveBeenCalledWith("member:m1");
  });

  it("orchestrator never resolves attribution-only anonymous worker ids as members", async () => {
    const memoryAuthority = authority();
    let seen: ToolContext | undefined;
    vi.spyOn(TOOLS.read_file, "run").mockImplementation(async (_args, ctx) => {
      seen = ctx;
      return { ok: true, output: "ok" };
    });
    const orch = makeOrchestrator(memoryAuthority);

    const spawned = await orch.spawn({ mode: "read", task: "read input" }, {});
    expect(spawned.ok, spawned.output).toBe(true);
    await orch.waitAll(10_000);

    expect(memoryAuthority.resolveAgent).not.toHaveBeenCalled();
    expect(seen?.memoryPrincipal).toEqual(anonymousMemoryPrincipal("worker"));
    expect(Object.isFrozen(seen?.memoryPrincipal)).toBe(true);
    expect(seen?.memoryAuthority).toBe(memoryAuthority);
  });

  it("revalidates a member worker before every transport and stops after revocation", async () => {
    let revoked = false;
    const assertCurrent = vi.fn(async () => {
      if (revoked) throw new MemoryIdentityError("member_removed");
    });
    const model = vi.fn(async function* () {
      revoked = true;
      yield { type: "assistant_message" as const, content: "first round" };
    });
    const provider = createWorkerProvider({
      readEvents: () => [],
      system: [],
      model,
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "worker"),
      memoryAuthority: authority({ assertCurrent }),
    });
    const drain = async () => {
      for await (const _output of provider.stream([])) { /* drain one worker round */ }
    };

    await drain();
    await expect(drain()).rejects.toBeInstanceOf(MemoryIdentityError);
    expect(model).toHaveBeenCalledTimes(1);
    expect(assertCurrent.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("revalidates before a worker compaction summarizer can send history", async () => {
    let revoked = false;
    const events: AgentEvent[] = [
      { type: "user_message", content: "keep the task" },
      { type: "assistant_message", content: "private history ".repeat(200) },
    ];
    const config: CompactionConfig = {
      ...DEFAULT_COMPACTION_CONFIG,
      inputLimit: 1_000,
      maxOutputReserve: 100,
      ratio: 0.7,
      tailMinTokens: 1,
      tailMaxTokens: 50,
      retryBackoffMs: 1,
    };
    const summarizer = vi.fn(async () => ({ text: "## Objective\n- keep the task" }));
    const model = vi.fn(async function* () {
      yield { type: "assistant_message" as const, content: "must not run" };
    });
    const provider = createWorkerProvider({
      readEvents: () => {
        revoked = true;
        return events;
      },
      system: [],
      model,
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "worker"),
      memoryAuthority: authority({ assertCurrent: async () => {
        if (revoked) throw new MemoryIdentityError("member_removed");
      } }),
      compaction: {
        agentId: "member:m1",
        config,
        summarizer,
        toolsSchemaChars: 0,
        onCompaction: async () => {},
        onUsage: () => {},
      },
    });

    await expect(async () => {
      for await (const _output of provider.stream([])) { /* revoked before compaction */ }
    }).rejects.toBeInstanceOf(MemoryIdentityError);
    expect(summarizer).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();
  });

  it("discards worker compaction side effects when revoked during the summary", async () => {
    let revoked = false;
    const events: AgentEvent[] = [
      { type: "user_message", content: "keep the task" },
      { type: "assistant_message", content: "private history ".repeat(200) },
    ];
    const onCompaction = vi.fn(async () => {});
    const model = vi.fn(async function* () {
      yield { type: "assistant_message" as const, content: "must not run" };
    });
    const provider = createWorkerProvider({
      readEvents: () => events,
      system: [],
      model,
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "worker"),
      memoryAuthority: authority({ assertCurrent: async () => {
        if (revoked) throw new MemoryIdentityError("member_removed");
      } }),
      compaction: {
        agentId: "member:m1",
        config: {
          ...DEFAULT_COMPACTION_CONFIG,
          inputLimit: 1_000,
          maxOutputReserve: 100,
          ratio: 0.7,
          tailMinTokens: 1,
          tailMaxTokens: 50,
          retryBackoffMs: 1,
        },
        summarizer: async () => {
          revoked = true;
          return { text: "## Objective\n- keep the task" };
        },
        toolsSchemaChars: 0,
        onCompaction,
        onUsage: () => {},
      },
    });

    await expect(async () => {
      for await (const _output of provider.stream([])) { /* revoked during summary */ }
    }).rejects.toBeInstanceOf(MemoryIdentityError);
    expect(onCompaction).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "compaction")).toBe(false);
    expect(model).not.toHaveBeenCalled();
  });
});
