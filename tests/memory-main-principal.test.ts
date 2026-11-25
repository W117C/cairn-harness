import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAgent } from "../src/main/agent-runner";
import { initSettingsStore, store } from "../src/main/settings-handlers";
import {
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  MemoryIdentityError,
  type MemoryAuthority,
  type MemoryPrincipal,
} from "../src/agent/memory/principal";
import type { MemoryScopeName } from "../src/agent/memory/scope";
import { closeAllEventLogs } from "../src/events";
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
  it("rejects a member principal without authority before settings, provider, or log work", async () => {
    await writeFile(logPath, "UNCHANGED", "utf8");
    const get = vi.spyOn(store(), "get");
    await expect(run({
      memoryPrincipal: memberMemoryPrincipal("m1", GENERATION, "session"),
    })).rejects.toBeInstanceOf(MemoryIdentityError);
    expect(get).not.toHaveBeenCalled();
    expect(await readFile(logPath, "utf8")).toBe("UNCHANGED");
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

  it("rejects a member session patch when no trusted authority is available", async () => {
    await writeFile(logPath, JSON.stringify({ type: "session_meta_update", patch: { member: "m1" } }) + "\n", "utf8");
    await expect(run({ sessionId: "session" })).rejects.toMatchObject({
      name: "MemoryIdentityError",
      code: "invalid_principal",
    });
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
});
