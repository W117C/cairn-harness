import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildMemoryInjection, buildMemoryInjectionSafe, flushRecallHits } from "../src/agent/memory/inject";
import {
  memberMemoryPrincipal,
  withMemberMemoryLock,
  type MemoryAuthority,
} from "../src/agent/memory/principal";
import { memberMemoryDir } from "../src/agent/memory/scope";
import {
  MEMORY_INDEX,
  MEMORY_STATS_FILE,
  appendTopic,
  globalMemoryDir,
  memberMemoryGuard,
} from "../src/agent/memory/store";
import { runSessionEndDistill } from "../src/agent/memory/distill";
import { closeAllEventLogs, createEventLog, type AgentEvent } from "../src/events";
import { remember } from "../src/tools/remember";

const GENERATION = "11111111-1111-4111-8111-111111111111";
const OLD_GENERATION = "22222222-2222-4222-8222-222222222222";
const CANARY = "alpha member symlink canary MEMBER_SYMLINK_CANARY";
const roots: string[] = [];

let workspace: string;
let home: string;
let current: string;
let old: string;
let principal: ReturnType<typeof memberMemoryPrincipal>;
let authority: MemoryAuthority;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), "memory-symlink-ws-"));
  home = await mkdtemp(join(tmpdir(), "memory-symlink-home-"));
  roots.push(workspace, home);
  vi.stubEnv("M2D_MEMORY_HOME", home);
  current = memberMemoryDir(home, "m1", GENERATION);
  old = memberMemoryDir(home, "m1", OLD_GENERATION);
  await mkdir(current, { recursive: true });
  await mkdir(old, { recursive: true });
  principal = memberMemoryPrincipal("m1", GENERATION, "session");
  authority = {
    resolveSession: async () => principal,
    resolveAgent: async () => principal,
    assertCurrent: async () => {},
    withMemberLock: (memberId, fn) => withMemberMemoryLock(home, memberId, fn),
  };
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await flushRecallHits();
  await closeAllEventLogs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function seed(dir: string): Promise<void> {
  await writeFile(join(dir, MEMORY_INDEX), "- alpha · user · 2026-01-01 · " + CANARY + "\n");
  await writeFile(join(dir, "alpha.md"), CANARY);
  await writeFile(join(dir, MEMORY_STATS_FILE), JSON.stringify({ version: 1, entries: {} }));
}

async function distill(): Promise<{ outcome: Awaited<ReturnType<typeof runSessionEndDistill>>; emitted: AgentEvent[] }> {
  const logPath = join(workspace, "session.jsonl");
  const log = createEventLog(logPath);
  await log.append({ type: "user_message", content: "remember alpha" });
  await log.append({ type: "assistant_message", content: "ok" });
  const emitted: AgentEvent[] = [];
  const outcome = await runSessionEndDistill({
    enabled: true,
    logPath,
    workspace,
    provider: { async *stream() { yield { type: "assistant_message", content: "无" }; } },
    rememberTool: remember,
    memoryPrincipal: principal,
    memoryAuthority: authority,
    emit: async (event) => { emitted.push(event); },
  });
  return { outcome, emitted };
}

describe("member memory symlink containment", () => {
  test("a symlinked current generation is rejected before index or body reads", async () => {
    await seed(old);
    await rm(current, { recursive: true });
    await symlink(old, current, "dir");

    await expect(buildMemoryInjection({
      workspace,
      globalRoot: home,
      principal,
      authority,
      queryText: CANARY,
      refState: { approved: [], declined: [] },
    })).rejects.toMatchObject({ name: "MemoryContainmentError", code: "call_failed" });
  });

  test.each([
    ["index", MEMORY_INDEX],
    ["stats", MEMORY_STATS_FILE],
    ["topic", "alpha.md"],
  ])("a symlinked member %s is rejected instead of read", async (_kind, file) => {
    await seed(old);
    await seed(current);
    await rm(join(current, file));
    await symlink(join(old, file), join(current, file));

    await expect(buildMemoryInjection({
      workspace,
      globalRoot: home,
      principal,
      authority,
      queryText: CANARY,
      refState: { approved: [], declined: [] },
    })).rejects.toMatchObject({ name: "MemoryContainmentError", code: "call_failed" });
  });

  test.each([
    ["topic", "alpha.md"],
    ["stats", MEMORY_STATS_FILE],
  ])("consolidation rejects a symlinked member %s without replacing it", async (_kind, file) => {
    await seed(old);
    await symlink(join(old, file), join(current, file));

    const { outcome, emitted } = await distill();

    expect(outcome.kind).toBe("no_content");
    expect(emitted).toContainEqual(expect.objectContaining({
      type: "tool_result",
      ok: false,
      output: expect.stringContaining("成员私有层记忆巩固失败"),
    }));
    expect(existsSync(join(current, MEMORY_STATS_FILE))).toBe(file === MEMORY_STATS_FILE);
    expect(await readFile(join(old, file), "utf8")).toBe(file === MEMORY_STATS_FILE
      ? JSON.stringify({ version: 1, entries: {} })
      : CANARY);
  });

  test("member permission failures do not leak the private generation path into model context", async () => {
    await seed(current);
    const index = join(current, MEMORY_INDEX);
    await chmod(index, 0);
    try {
      const outcome = await buildMemoryInjectionSafe({
        workspace,
        globalRoot: home,
        principal,
        authority,
        queryText: CANARY,
        refState: { approved: [], declined: [] },
      });
      expect(outcome.injection.recall).toEqual([]);
      expect(outcome.unavailable).toContain("本次记忆注入不可用");
      expect(outcome.unavailable).not.toContain(current);
      expect(outcome.unavailable).not.toContain(MEMORY_INDEX);
    } finally {
      await chmod(index, 0o600);
    }
  });

  test("member guard rejects a generation directory swapped to an archived generation", async () => {
    const guard = memberMemoryGuard(home, "m1", GENERATION);
    const held = current + "-held";
    await rename(current, held);
    await symlink(old, current, "dir");

    await expect(guard()).rejects.toMatchObject({ name: "MemoryContainmentError", code: "call_failed" });
  });

  test("member topic and index writes revalidate containment at both atomic windows", async () => {
    const guard = vi.fn(async () => {});
    await appendTopic(current, "alpha", "user", "safe", new Date().toISOString(), { guard, noFollow: true });
    expect(guard).toHaveBeenCalledTimes(6);

    let calls = 0;
    await expect(appendTopic(current, "beta", "user", "must not land", new Date().toISOString(), {
      noFollow: true,
      guard: async () => {
        calls += 1;
        if (calls === 3) throw new Error("containment changed before rename");
      },
    })).rejects.toMatchObject({ name: "MemoryContainmentError", code: "call_failed" });
    expect(calls).toBe(3);
    expect(existsSync(join(current, "beta.md"))).toBe(false);
    expect(existsSync(join(current, MEMORY_INDEX))).toBe(true);
  });

  test.each([
    ["topic", "alpha.md"],
    ["index", MEMORY_INDEX],
  ])("member append rejects a symlinked %s before using its contents", async (_kind, file) => {
    await seed(old);
    await symlink(join(old, file), join(current, file));
    const before = await readFile(join(old, file), "utf8");

    await expect(remember.run({
      scope: "member", kind: "memory", type: "user", topic: "alpha", content: "new text",
    }, { workspace, memoryPrincipal: principal, memoryAuthority: authority }))
      .rejects.toMatchObject({ name: "MemoryContainmentError", code: "call_failed" });

    expect(await readFile(join(old, file), "utf8")).toBe(before);
    expect(globalMemoryDir()).toBe(home);
  });
});
