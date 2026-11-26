import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as distillModule from "../src/agent/memory/distill";
import * as consolidateModule from "../src/agent/memory/consolidate";
import {
  DISTILL_INSTRUCTION,
  distillInstructionFor,
  runSessionEndDistill,
  type DistillOptions,
} from "../src/agent/memory/distill";
import {
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  MemoryIdentityError,
  withMemberMemoryLock,
  type MemoryAuthority,
  type MemoryPrincipal,
} from "../src/agent/memory/principal";
import { memberMemoryDir } from "../src/agent/memory/scope";
import { MEMORY_STATS_FILE } from "../src/agent/memory/store";
import { buildMemoryInjection, flushRecallHits } from "../src/agent/memory/inject";
import { closeAllEventLogs, createEventLog, type AgentEvent } from "../src/events";
import { runAgent, waitForSessionTailWork } from "../src/main/agent-runner";
import { initSettingsStore } from "../src/main/settings-handlers";
import type { ModelOutput, Provider } from "../src/providers";
import { remember } from "../src/tools/remember";
import type { Tool, ToolContext } from "../src/tools/base";

const GENERATION = "11111111-1111-4111-8111-111111111111";
const OLD_GENERATION = "22222222-2222-4222-8222-222222222222";
const roots: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await flushRecallHits();
  await closeAllEventLogs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(prefix: string): Promise<{ workspace: string; home: string; logPath: string }> {
  const workspace = await mkdtemp(join(tmpdir(), prefix + "-ws-"));
  const home = await mkdtemp(join(tmpdir(), prefix + "-home-"));
  roots.push(workspace, home);
  vi.stubEnv("M2D_MEMORY_HOME", home);
  const logPath = join(workspace, "session.jsonl");
  const log = createEventLog(logPath);
  await log.append({ type: "user_message", content: "remember this" });
  await log.append({ type: "assistant_message", content: "ok" });
  return { workspace, home, logPath };
}

function authorityFor(principal: MemoryPrincipal, overrides: Partial<MemoryAuthority> = {}): MemoryAuthority {
  return {
    resolveSession: async () => principal,
    resolveAgent: async () => principal,
    assertCurrent: async () => {},
    withMemberLock: async (_memberId, fn) => fn(),
    ...overrides,
  };
}

function scripted(outputs: ModelOutput[]): Provider {
  return {
    async *stream(): AsyncIterable<ModelOutput> {
      for (const output of outputs) yield output;
    },
  };
}

function memberCall(id = "member-1", topic = "member-note"): ModelOutput {
  return {
    type: "tool_call",
    id,
    name: "remember",
    args: { scope: "member", kind: "memory", type: "user", topic, content: "member note" },
  };
}

function baseOptions(fixtureValue: Awaited<ReturnType<typeof fixture>>, provider: Provider): DistillOptions {
  return {
    enabled: true,
    logPath: fixtureValue.logPath,
    workspace: fixtureValue.workspace,
    provider,
    rememberTool: remember,
    emit: async () => {},
  };
}

describe("member-bound session-end distillation", () => {
  test("member distill writes only the trusted current generation", async () => {
    const f = await fixture("member-distill");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    const authority = authorityFor(principal);

    const outcome = await runSessionEndDistill({
      ...baseOptions(f, scripted([memberCall()])),
      memoryPrincipal: principal,
      memoryAuthority: authority,
    });

    expect(outcome).toEqual({ kind: "saved", writes: 1, asks: 0 });
    const current = memberMemoryDir(f.home, "m1", GENERATION);
    const old = memberMemoryDir(f.home, "m1", OLD_GENERATION);
    expect(await readFile(join(current, "member-note.md"), "utf8")).toContain("member note");
    expect(existsSync(join(old, "member-note.md"))).toBe(false);
  });

  test("anonymous member request fails visibly, emits a paired result, and stops provider consumption", async () => {
    const f = await fixture("anonymous-member-distill");
    const emitted: AgentEvent[] = [];
    let pulledAgain = false;
    let closed = false;
    const provider: Provider = {
      async *stream(): AsyncIterable<ModelOutput> {
        try {
          yield memberCall("anonymous-member", "anon");
          pulledAgain = true;
          yield memberCall("must-not-run", "later");
        } finally {
          closed = true;
        }
      },
    };

    const outcome = await runSessionEndDistill({
      ...baseOptions(f, provider),
      emit: async (event) => { emitted.push(event); },
    });

    expect(outcome.kind).toBe("failed");
    expect(pulledAgain).toBe(false);
    expect(closed).toBe(true);
    expect(emitted.filter((event) => event.type === "tool_call")).toMatchObject([
      { id: "anonymous-member", name: "remember" },
    ]);
    expect(emitted.filter((event) => event.type === "tool_result")).toMatchObject([
      { callId: "anonymous-member", ok: false, gate: { layer: "X-distill", verdict: "auto-approved" } },
    ]);
    await expect(readFile(join(f.home, "members", "m1", "generations", GENERATION, "anon.md"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(f.home, "members", "m1", "generations", GENERATION, "later.md"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  test("member principal without authority throws invalid_principal before replay or provider work", async () => {
    const f = await fixture("member-distill-no-authority");
    const providerFor = vi.fn(() => scripted([]));
    const stream = vi.fn(async function* (): AsyncIterable<ModelOutput> {});
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");

    await expect(runSessionEndDistill({
      ...baseOptions(f, { stream }),
      providerFor,
      memoryPrincipal: principal,
    })).rejects.toMatchObject({ name: "MemoryIdentityError", code: "invalid_principal" });
    expect(providerFor).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });

  test("instructions list only scopes writable by the principal", () => {
    const anonymous = anonymousMemoryPrincipal("session");
    const member = memberMemoryPrincipal("m1", GENERATION, "session");

    expect(distillInstructionFor(anonymous)).toBe(DISTILL_INSTRUCTION);
    expect(distillInstructionFor(anonymous)).toContain("project|global");
    expect(distillInstructionFor(anonymous)).not.toContain("project|global|member");
    expect(distillInstructionFor(member)).toContain("project|global|member");
    expect(distillInstructionFor(member)).toContain("当前成员的私有世代");
    expect(distillInstructionFor(member)).toContain("禁止把密钥/API key/凭据写入记忆");
    expect(distillInstructionFor(member)).toContain("没有值得沉淀的内容就只回答「无」");
  });

  test("project and member writes are auto-approved while global merged approval is unchanged", async () => {
    const f = await fixture("member-distill-gates");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    const authority = authorityFor(principal);
    const contexts: ToolContext[] = [];
    const emitted: AgentEvent[] = [];
    const asks = vi.fn(async () => true);
    const tool: Tool = {
      name: "remember",
      async run(_args, ctx) {
        contexts.push(ctx);
        return { ok: true, output: "saved" };
      },
    };
    const outputs: ModelOutput[] = [
      memberCall("m", "member"),
      { type: "tool_call", id: "p", name: "remember", args: { scope: "project", kind: "memory", type: "project", topic: "p", content: "project" } },
      { type: "tool_call", id: "g1", name: "remember", args: { scope: "global", kind: "memory", type: "user", topic: "g1", content: "global" } },
      { type: "tool_call", id: "g2", name: "remember", args: { scope: "global", kind: "memory", type: "user", topic: "g2", content: "global" } },
    ];

    const outcome = await runSessionEndDistill({
      ...baseOptions(f, scripted(outputs)),
      rememberTool: tool,
      memoryPrincipal: principal,
      memoryAuthority: authority,
      mergedApproval: asks,
      emit: async (event) => { emitted.push(event); },
    });

    expect(outcome).toEqual({ kind: "saved", writes: 4, asks: 1 });
    expect(asks).toHaveBeenCalledTimes(1);
    expect(contexts).toHaveLength(4);
    for (const ctx of contexts) {
      expect(ctx.memoryPrincipal).toMatchObject({ kind: "member", memberId: "m1", memoryGeneration: GENERATION });
      expect(ctx.memoryAuthority).toBe(authority);
    }
    expect(emitted.filter((event) => event.type === "tool_result").map((event) =>
      event.type === "tool_result" ? event.gate?.verdict : undefined))
      .toEqual(["auto-approved", "auto-approved", "approved", "approved"]);
  });

  test("revocation before replay prevents deterministic writes and provider construction", async () => {
    const f = await fixture("member-distill-revoked-before-replay");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    const authority = authorityFor(principal, {
      assertCurrent: async () => { throw new MemoryIdentityError("member_removed"); },
    });
    const providerFor = vi.fn(() => scripted([]));

    await expect(runSessionEndDistill({
      ...baseOptions(f, scripted([])),
      providerFor,
      memoryPrincipal: principal,
      memoryAuthority: authority,
    })).rejects.toBeInstanceOf(MemoryIdentityError);
    expect(providerFor).not.toHaveBeenCalled();
    expect(existsSync(join(f.workspace, ".agent", "memory"))).toBe(false);
  });

  test("revocation between deterministic lesson writes blocks the later lesson", async () => {
    const f = await fixture("member-distill-revoked-between-lessons");
    const log = createEventLog(f.logPath);
    for (const name of ["alpha", "beta"]) {
      for (let i = 0; i < 2; i++) {
        const id = `${name}-${String(i)}`;
        await log.append({ type: "tool_call", id, name, args: {} });
        await log.append({ type: "tool_result", callId: id, ok: false, output: `${name} failed` });
      }
    }
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let revoked = false;
    let lockCalls = 0;
    const authority = authorityFor(principal, {
      assertCurrent: async () => { if (revoked) throw new MemoryIdentityError("member_removed"); },
      withMemberLock: async (_memberId, fn) => {
        lockCalls += 1;
        const result = await fn();
        revoked = true;
        return result;
      },
    });
    const providerFor = vi.fn(() => scripted([{ type: "assistant_message", content: "无" }]));

    await expect(runSessionEndDistill({
      ...baseOptions(f, scripted([])),
      providerFor,
      memoryPrincipal: principal,
      memoryAuthority: authority,
    })).rejects.toMatchObject({ code: "member_removed" });
    expect(providerFor).not.toHaveBeenCalled();
    expect(lockCalls).toBe(2);
    expect(existsSync(join(f.workspace, ".agent", "memory", "lesson-tool-streak-alpha.md"))).toBe(true);
    expect(existsSync(join(f.workspace, ".agent", "memory", "lesson-tool-streak-beta.md"))).toBe(false);
  });

  test("revocation after a provider tool call prevents remember and emits a paired failure", async () => {
    const f = await fixture("member-distill-revoked-after-call");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let revoked = false;
    const authority = authorityFor(principal, {
      assertCurrent: async () => { if (revoked) throw new MemoryIdentityError("member_removed"); },
    });
    const write = vi.fn(async () => ({ ok: true, output: "saved" }));
    const emitted: AgentEvent[] = [];
    const provider: Provider = {
      async *stream(): AsyncIterable<ModelOutput> {
        revoked = true;
        yield memberCall();
      },
    };

    const outcome = await runSessionEndDistill({
      ...baseOptions(f, provider),
      rememberTool: { name: "remember", run: write },
      memoryPrincipal: principal,
      memoryAuthority: authority,
      emit: async (event) => { emitted.push(event); },
    });

    expect(outcome.kind).toBe("failed");
    expect(write).not.toHaveBeenCalled();
    expect(emitted.filter((event) => event.type === "tool_result")).toMatchObject([
      { callId: "member-1", ok: false },
    ]);
  });

  test("identity is revalidated after approval and immediately before remember", async () => {
    const f = await fixture("member-distill-revoked-before-write");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let revoked = false;
    const authority = authorityFor(principal, {
      assertCurrent: async () => { if (revoked) throw new MemoryIdentityError("generation_mismatch"); },
    });
    const write = vi.fn(async () => ({ ok: true, output: "saved" }));
    const emitted: AgentEvent[] = [];

    const outcome = await runSessionEndDistill({
      ...baseOptions(f, scripted([{
        type: "tool_call", id: "global", name: "remember",
        args: { scope: "global", kind: "memory", type: "user", topic: "global", content: "global" },
      }])),
      rememberTool: { name: "remember", run: write },
      memoryPrincipal: principal,
      memoryAuthority: authority,
      mergedApproval: async () => { revoked = true; return true; },
      emit: async (event) => { emitted.push(event); },
    });

    expect(outcome.kind).toBe("failed");
    expect(write).not.toHaveBeenCalled();
    expect(emitted.filter((event) => event.type === "tool_result")).toMatchObject([
      { callId: "global", ok: false, gate: { layer: "X-distill", verdict: "approved" } },
    ]);
  });

  test("revoked pending RECALL hit is discarded before stats write", async () => {
    const f = await fixture("member-recall-revoked-before-stats");
    const member = memberMemoryDir(f.home, "m1", GENERATION);
    await mkdir(member, { recursive: true });
    await writeFile(join(member, "MEMORY.md"), "- member-topic · user · 2026-01-01 · alpha beta gamma\n");
    await writeFile(join(member, "member-topic.md"), "alpha beta gamma");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let removed = false;
    const authority = authorityFor(principal, {
      assertCurrent: async () => { if (removed) throw new MemoryIdentityError("member_removed"); },
      withMemberLock: (memberId, fn) => withMemberMemoryLock(f.home, memberId, fn),
    });

    const injected = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.home,
      queryText: "alpha beta gamma",
      principal,
      authority,
      refState: { approved: [], declined: [] },
    });
    expect(injected.recall).toEqual(["member-topic"]);

    let releaseHolder!: () => void;
    let notifyHolder!: () => void;
    const holderEntered = new Promise<void>((resolve) => { notifyHolder = resolve; });
    const holderGate = new Promise<void>((resolve) => { releaseHolder = resolve; });
    const holder = withMemberMemoryLock(f.home, "m1", async () => {
      notifyHolder();
      await holderGate;
    });
    await holderEntered;
    const flushing = flushRecallHits();
    removed = true;
    releaseHolder();
    await holder;
    await flushing;

    await expect(readFile(join(member, "memory-stats.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("only the current member generation is consolidated, entirely inside the member lock", async () => {
    const f = await fixture("member-consolidate");
    const current = memberMemoryDir(f.home, "m1", GENERATION);
    const old = memberMemoryDir(f.home, "m1", OLD_GENERATION);
    await mkdir(current, { recursive: true });
    await mkdir(old, { recursive: true });
    await writeFile(join(current, "current.md"), "current");
    await writeFile(join(old, "old.md"), "old");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let lockHeld = false;
    let assertedInsideLock = false;
    let statsVisibleAtLockRelease = false;
    const authority = authorityFor(principal, {
      assertCurrent: async () => { if (lockHeld) assertedInsideLock = true; },
      withMemberLock: async (memberId, fn) => withMemberMemoryLock(f.home, memberId, async () => {
        lockHeld = true;
        try {
          return await fn();
        } finally {
          statsVisibleAtLockRelease = existsSync(join(current, "memory-stats.json"));
          lockHeld = false;
        }
      }),
    });

    const outcome = await runSessionEndDistill({
      ...baseOptions(f, scripted([{ type: "assistant_message", content: "无" }])),
      memoryPrincipal: principal,
      memoryAuthority: authority,
    });

    expect(outcome.kind).toBe("no_content");
    expect(assertedInsideLock).toBe(true);
    expect(statsVisibleAtLockRelease).toBe(true);
    expect(await readFile(join(current, "memory-stats.json"), "utf8")).toContain("current");
    await expect(readFile(join(old, "memory-stats.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("member shared-scope consolidation stays inside the lifecycle lock", async () => {
    const f = await fixture("member-shared-consolidate-lock");
    const member = memberMemoryDir(f.home, "m1", GENERATION);
    await mkdir(member, { recursive: true });
    await writeFile(join(member, "current.md"), "current");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let lockHeld = false;
    let assertionsInsideLock = 0;
    const sharedCalls: { dir: string; lockHeld: boolean }[] = [];
    const authority = authorityFor(principal, {
      assertCurrent: async () => { if (lockHeld) assertionsInsideLock += 1; },
      withMemberLock: async (_memberId, fn) => {
        lockHeld = true;
        try {
          return await fn();
        } finally {
          lockHeld = false;
        }
      },
    });
    const consolidate = consolidateModule.consolidateMemoryDir;
    vi.spyOn(consolidateModule, "consolidateMemoryDir").mockImplementation(async (opts) => {
      if (opts.dir !== member) sharedCalls.push({ dir: opts.dir, lockHeld });
      return consolidate(opts);
    });

    const outcome = await runSessionEndDistill({
      ...baseOptions(f, scripted([{ type: "assistant_message", content: "无" }])),
      memoryPrincipal: principal,
      memoryAuthority: authority,
    });

    expect(outcome.kind).toBe("no_content");
    expect(sharedCalls).toHaveLength(2);
    expect(sharedCalls.every((call) => call.lockHeld)).toBe(true);
    expect(assertionsInsideLock).toBeGreaterThanOrEqual(3);
  });

  test("member consolidation failure does not leak the private generation path", async () => {
    const f = await fixture("member-consolidate-redact");
    const member = memberMemoryDir(f.home, "m1", GENERATION);
    await mkdir(member, { recursive: true });
    await writeFile(join(member, "private.md"), "private");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    const emitted: AgentEvent[] = [];
    const consolidate = consolidateModule.consolidateMemoryDir;
    vi.spyOn(consolidateModule, "consolidateMemoryDir").mockImplementation(async (opts) => {
      if (opts.dir === member) throw new Error("EACCES " + join(member, MEMORY_STATS_FILE));
      return consolidate(opts);
    });

    await runSessionEndDistill({
      ...baseOptions(f, scripted([{ type: "assistant_message", content: "无" }])),
      memoryPrincipal: principal,
      memoryAuthority: authorityFor(principal),
      emit: async (event) => { emitted.push(event); },
    });

    const failure = emitted.find((event) => event.type === "tool_result"
      && event.output.includes("成员私有层记忆巩固失败"));
    expect(failure).toBeDefined();
    expect(failure?.type === "tool_result" ? failure.output : "").not.toContain(member);
    expect(failure?.type === "tool_result" ? failure.output : "").not.toContain(MEMORY_STATS_FILE);
  });

  test("project and global consolidation failures retain their diagnostics", async () => {
    const f = await fixture("ordinary-consolidate-diagnostics");
    const emitted: AgentEvent[] = [];
    const consolidate = consolidateModule.consolidateMemoryDir;
    vi.spyOn(consolidateModule, "consolidateMemoryDir").mockImplementation(async (opts) => {
      if (opts.dir !== f.home && opts.dir.includes(".agent")) throw new Error("PROJECT_CONSOLIDATION_REASON");
      if (opts.dir === f.home) throw new Error("GLOBAL_CONSOLIDATION_REASON");
      return consolidate(opts);
    });

    await runSessionEndDistill({
      ...baseOptions(f, scripted([{ type: "assistant_message", content: "无" }])),
      emit: async (event) => { emitted.push(event); },
    });

    const failures = emitted.filter((event) => event.type === "tool_result"
      && event.output.includes("记忆巩固失败"));
    expect(failures).toHaveLength(2);
    expect(failures[0]?.type === "tool_result" ? failures[0].output : "").toContain("PROJECT_CONSOLIDATION_REASON");
    expect(failures[1]?.type === "tool_result" ? failures[1].output : "").toContain("GLOBAL_CONSOLIDATION_REASON");
  });

  test("anonymous consolidation never touches a member generation", async () => {
    const f = await fixture("anonymous-consolidate");
    const member = memberMemoryDir(f.home, "m1", GENERATION);
    await mkdir(member, { recursive: true });
    await writeFile(join(member, "private.md"), "private");

    const outcome = await runSessionEndDistill({
      ...baseOptions(f, scripted([{ type: "assistant_message", content: "无" }])),
    });

    expect(outcome.kind).toBe("no_content");
    await expect(readFile(join(member, "memory-stats.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("agent runner forwards the normalized principal and authority into session-end distill", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "member-runner-distill-"));
    roots.push(workspace);
    const logPath = join(workspace, "session.jsonl");
    const scriptPath = join(workspace, "main.jsonl");
    await writeFile(scriptPath, JSON.stringify({ type: "assistant_message", content: "TASK_COMPLETED" }) + "\n", "utf8");
    await writeFile(join(workspace, "settings.json"), JSON.stringify({ autoMemory: true, subagentTools: false }), "utf8");
    initSettingsStore(join(workspace, "settings.json"));
    vi.stubEnv("M3A_MAIN_SCRIPT", scriptPath);
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    const authority = authorityFor(principal);
    vi.spyOn(console, "warn").mockImplementation(() => {}); // mock provider 没有 usage，成本读数按设计告警
    const distill = vi.spyOn(distillModule, "runSessionEndDistill").mockResolvedValue({ kind: "disabled" });

    await runAgent({
      workspace,
      message: "read only",
      mode: "read-only",
      logPath,
      unattended: true,
      memoryPrincipal: principal,
      memoryAuthority: authority,
    });
    await waitForSessionTailWork(logPath);

    expect(distill).toHaveBeenCalledWith(expect.objectContaining({
      memoryPrincipal: expect.objectContaining({ kind: "member", memberId: "m1", memoryGeneration: GENERATION }),
      memoryAuthority: authority,
    }));
  });
});
