import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleAgentDecide, handleAgentRun, runAgent, setAppHooks } from "../src/main/agent-runner";
import * as providerAssembly from "../src/main/provider-assembly";
import { resolveMainModel } from "../src/main/provider-runtime";
import { initSettingsStore, store } from "../src/main/settings-handlers";
import {
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  MemoryIdentityError,
  type MemoryAuthority,
  type MemoryPrincipal,
} from "../src/agent/memory/principal";
import type { MemoryScopeName } from "../src/agent/memory/scope";
import { closeAllEventLogs, createEventLog, replay } from "../src/events";
import { TOOLS, type ToolContext } from "../src/tools";

const GENERATION = "11111111-1111-4111-8111-111111111111";
let dir = "";
let logPath = "";
let scriptPath = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "memory-main-principal-"));
  logPath = join(dir, "events.jsonl");
  scriptPath = join(dir, "main.jsonl");
  await writeFile(scriptPath, [
    { type: "tool_call", id: "read-1", name: "read_file", args: { path: "input.txt" } },
    { type: "round_end" },
    { type: "assistant_message", content: "done" },
  ].map((event) => JSON.stringify(event)).join("\n") + "\n", "utf8");
  await writeFile(join(dir, "input.txt"), "ok", "utf8");
  await writeFile(join(dir, "settings.json"), JSON.stringify({ autoMemory: false, subagentTools: false }), "utf8");
  initSettingsStore(join(dir, "settings.json"));
  vi.stubEnv("M3A_MAIN_SCRIPT", scriptPath);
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
    resolveAgent: vi.fn(async () => anonymousMemoryPrincipal("worker")),
    assertCurrent: vi.fn(async () => {}),
    withMemberLock: async (_memberId, fn) => fn(),
    ...overrides,
  };
}

function run(overrides: Partial<Parameters<typeof runAgent>[0]> = {}) {
  return runAgent({
    workspace: dir,
    message: "read input.txt",
    mode: "read-only",
    logPath,
    unattended: true,
    ...overrides,
  });
}

describe("run memory principal", () => {
  it("rejects a worker principal at the main-session boundary before settings or log work", async () => {
    await writeFile(logPath, "UNCHANGED", "utf8");
    const get = vi.spyOn(store(), "get");
    await expect(run({
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "worker"),
      memoryAuthority: authority(),
    })).rejects.toMatchObject({ name: "MemoryIdentityError", code: "invalid_principal" });
    expect(get).not.toHaveBeenCalled();
    expect(await readFile(logPath, "utf8")).toBe("UNCHANGED");
  });

  it("rejects a member principal without authority before settings, provider, or log work", async () => {
    await writeFile(logPath, "UNCHANGED", "utf8");
    const get = vi.spyOn(store(), "get");
    await expect(run({
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "session"),
    })).rejects.toBeInstanceOf(MemoryIdentityError);
    expect(get).not.toHaveBeenCalled();
    expect(await readFile(logPath, "utf8")).toBe("UNCHANGED");
  });

  it("early authority revocation prevents settings, provider, tool, and log side effects", async () => {
    await writeFile(logPath, "UNCHANGED", "utf8");
    const get = vi.spyOn(store(), "get");
    const createProvider = vi.spyOn(providerAssembly, "createProvider");
    const tool = vi.spyOn(TOOLS.read_file, "run");
    const memoryAuthority = authority({
      assertCurrent: async () => { throw new MemoryIdentityError("member_removed"); },
    });

    await expect(run({
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "session"),
      memoryAuthority,
    })).rejects.toMatchObject({ name: "MemoryIdentityError", code: "member_removed" });
    expect(get).not.toHaveBeenCalled();
    expect(createProvider).not.toHaveBeenCalled();
    expect(tool).not.toHaveBeenCalled();
    expect(await readFile(logPath, "utf8")).toBe("UNCHANGED");
  });

  it("multi-turn goal continuation carries the same normalized principal and authority", async () => {
    await writeFile(scriptPath, [
      { type: "tool_call", id: "write-1", name: "write_file", args: { path: "goal-proof.txt", content: "proof" } },
      { type: "round_end" },
      { type: "assistant_message", content: "done" },
    ].map((event) => JSON.stringify(event)).join("\n") + "\n", "utf8");
    const goalLog = createEventLog(logPath);
    await goalLog.append({ type: "goal_set", objective: "write proof", max_turns: 2, max_usd: 0 });
    await goalLog.close?.();
    const callerScopes: MemoryScopeName[] = [];
    const caller: MemoryPrincipal = {
      kind: "member", source: "session", memberId: "m1", memoryGeneration: GENERATION, scopes: callerScopes,
    };
    const memoryAuthority = authority();
    const contexts: ToolContext[] = [];
    vi.spyOn(TOOLS.write_file, "run").mockImplementation(async (_args, ctx) => {
      contexts.push(ctx);
      return { ok: true, output: "written" };
    });
    setAppHooks({ onAsk: (request) => { handleAgentDecide(request.askId, true); } });
    let result: Awaited<ReturnType<typeof handleAgentRun>>;
    try {
      result = await handleAgentRun(
        { message: "start", mode: "auto", sessionId: "goal" },
        { workspace: dir, sessionId: "goal", logPath, memoryPrincipal: caller, memoryAuthority, unattended: false },
      );
    } finally {
      setAppHooks({ onAsk: undefined });
    }

    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(contexts, JSON.stringify(await replay(logPath))).toHaveLength(2);
    for (const ctx of contexts) {
      expect(ctx.memoryPrincipal).toEqual({
        kind: "member", source: "session", memberId: "m1", memoryGeneration: GENERATION,
        scopes: ["project", "team", "member"],
      });
      expect(ctx.memoryPrincipal).not.toBe(caller);
      expect(Object.isFrozen(ctx.memoryPrincipal)).toBe(true);
      expect(Object.isFrozen(ctx.memoryPrincipal?.scopes)).toBe(true);
      expect(ctx.memoryAuthority).toBe(memoryAuthority);
      expect(memoryAuthority.assertCurrent).toHaveBeenCalledWith(ctx.memoryPrincipal);
    }
    expect(callerScopes).toEqual([]);
    const events = await replay(logPath);
    expect(events.filter((event) => event.type === "user_message" && event.origin?.kind === "goal")).toHaveLength(1);
  });

  it("keeps the anonymous session default closed to project and team scopes", () => {
    expect(anonymousMemoryPrincipal("session").scopes).toEqual(["project", "team"]);
  });

  it("rejects a malformed tail instead of resolving the session as anonymous", async () => {
    await writeFile(logPath, '{"type":"session_meta_update","patch":{}}\n{"type":"user_mes', "utf8");
    await expect(run({ sessionId: "session" })).rejects.toThrow("不是合法 JSON");
  });

  it("rejects valid JSON that is not an event instead of resolving the session as anonymous", async () => {
    await writeFile(logPath, '{"type":"session_meta_update","patch":{}}\n42\n', "utf8");
    await expect(run({ sessionId: "session" })).rejects.toThrow("不是事件记录");
  });

  it("rejects an empty member patch when no trusted authority is available", async () => {
    await writeFile(logPath, JSON.stringify({ type: "session_meta_update", patch: { member: "" } }) + "\n", "utf8");
    const get = vi.spyOn(store(), "get");
    await expect(run({ sessionId: "session" })).rejects.toMatchObject({
      name: "MemoryIdentityError",
      code: "invalid_principal",
    });
    expect(get).not.toHaveBeenCalled();
  });

  it("rejects a nonempty member patch when no trusted authority is available", async () => {
    await writeFile(logPath, JSON.stringify({ type: "session_meta_update", patch: { member: "m1" } }) + "\n", "utf8");
    const get = vi.spyOn(store(), "get");
    await expect(run({ sessionId: "session" })).rejects.toMatchObject({
      name: "MemoryIdentityError",
      code: "invalid_principal",
    });
    expect(get).not.toHaveBeenCalled();
  });

  it("normalizes and freezes a copy of the caller principal before forwarding it to tools", async () => {
    const callerScopes: MemoryScopeName[] = [];
    const caller: MemoryPrincipal = {
      kind: "member", source: "session", memberId: "m1", memoryGeneration: GENERATION, scopes: callerScopes,
    };
    const memoryAuthority = authority();
    let seen: ToolContext | undefined;
    vi.spyOn(TOOLS.read_file, "run").mockImplementation(async (_args, ctx) => {
      seen = ctx;
      return { ok: true, output: "ok" };
    });

    await run({ memoryPrincipal: caller, memoryAuthority });

    expect(callerScopes).toEqual([]);
    expect(Object.isFrozen(caller)).toBe(false);
    expect(Object.isFrozen(callerScopes)).toBe(false);
    expect(seen?.memoryPrincipal).toMatchObject({
      kind: "member", source: "session", memberId: "m1", memoryGeneration: GENERATION,
      scopes: ["project", "team", "member"],
    });
    expect(seen?.memoryPrincipal).not.toBe(caller);
    expect(Object.isFrozen(seen?.memoryPrincipal)).toBe(true);
    expect(Object.isFrozen(seen?.memoryPrincipal?.scopes)).toBe(true);
    expect(seen?.memoryAuthority).toBe(memoryAuthority);
    expect(memoryAuthority.assertCurrent).toHaveBeenCalledWith(seen?.memoryPrincipal);
  });

  it("strictly reads and resolves a member session before forwarding its normalized principal", async () => {
    const patch = { type: "session_meta_update", patch: { member: "m1" } };
    await writeFile(logPath, JSON.stringify(patch) + "\n", "utf8");
    const resolvedScopes: MemoryScopeName[] = [];
    const resolved: MemoryPrincipal = {
      kind: "member", source: "session", memberId: "m1", memoryGeneration: GENERATION, scopes: resolvedScopes,
    };
    const resolveSession = vi.fn(async () => resolved);
    const memoryAuthority = authority({ resolveSession });
    let seen: ToolContext | undefined;
    vi.spyOn(TOOLS.read_file, "run").mockImplementation(async (_args, ctx) => {
      seen = ctx;
      return { ok: true, output: "ok" };
    });

    await run({ sessionId: "session", memoryAuthority });

    expect(resolveSession).toHaveBeenCalledWith([patch]);
    expect(seen?.memoryPrincipal).toMatchObject({ kind: "member", memberId: "m1", scopes: ["project", "team", "member"] });
    expect(Object.isFrozen(seen?.memoryPrincipal)).toBe(true);
    expect(Object.isFrozen(seen?.memoryPrincipal?.scopes)).toBe(true);
    expect(resolvedScopes).toEqual([]);
    expect(Object.isFrozen(resolved)).toBe(false);
  });

  it("treats only a missing session log as empty and keeps the anonymous default", async () => {
    const events = await run({ sessionId: "session" });
    expect(events.some((event) => event.type === "assistant_message" && event.content === "done")).toBe(true);
  });

  it("revalidates a prompt hook before its model transport", async () => {
    vi.stubEnv("M3A_MAIN_SCRIPT", "");
    vi.stubEnv("OPENAI_API_KEY", "offline-test-key");
    const fetchImpl = vi.fn(async () => new Response(
      JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
      { headers: { "content-type": "application/json" } },
    ));
    const selection = resolveMainModel({
      forcedKind: "openai",
      configuredKind: "openai",
      settingsModel: "",
      legacyEnvModel: "",
    });
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    const memoryAuthority = authority({ assertCurrent: async () => { throw new MemoryIdentityError("member_removed"); } });
    const hook = providerAssembly.hookModelCallFor(selection, { fetchImpl }, { principal, memoryAuthority });
    expect(hook).not.toBeNull();

    await expect(hook!("system", "private session payload", 100)).rejects.toBeInstanceOf(MemoryIdentityError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
