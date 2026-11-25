import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Orchestrator, scriptedWorkerModel, type SpawnArgs } from "../src/agent/orchestrator";
import {
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  MemoryIdentityError,
  type MemoryAuthority,
  type MemoryPrincipal,
} from "../src/agent/memory/principal";
import type { MemoryScopeName } from "../src/agent/memory/scope";
import { buildWorkerSystemMessages } from "../src/agent/worker-prompt";
import { closeAllEventLogs, createEventLog, type AgentEvent } from "../src/events";
import { TOOLS, type ToolContext } from "../src/tools";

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
});
