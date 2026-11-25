import { access, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  appendTeamPatch,
  memberLifecyclePatch,
  teamLogPath,
} from "../apps/desktop/src/main/team-store";
import { createMemoryAuthority } from "../apps/desktop/src/main/memory-authority";
import { anonymousMemoryPrincipal, type MemoryPrincipal } from "../src/agent/memory/principal";
import { flushRecallHits } from "../src/agent/memory/inject";
import { memberMemoryDir } from "../src/agent/memory/scope";
import { appendTopic } from "../src/agent/memory/store";
import { createSessionProvider, type SessionTransport } from "../src/agent/session-provider";
import { closeAllEventLogs, createEventLog, replay } from "../src/events";
import { remember } from "../src/tools/remember";

const roots: string[] = [];

afterEach(async () => {
  const removedRoots = roots.splice(0);
  const fakeTimers = vi.isFakeTimers();
  try {
    vi.unstubAllEnvs();
    await flushRecallHits();
    await closeAllEventLogs();
    await Promise.all(removedRoots.map((root) => rm(root, { recursive: true, force: true })));
    if (fakeTimers) {
      await vi.advanceTimersByTimeAsync(3_000);
      await Promise.all(removedRoots.map(async (root) => {
        await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
      }));
    }
  } finally {
    if (fakeTimers) vi.useRealTimers();
  }
});

async function fixture(): Promise<{ workspace: string; home: string; teamPath: string }> {
  const userData = await mkdtemp(join(tmpdir(), "member-lifecycle-"));
  roots.push(userData);
  const workspace = join(userData, "workspace");
  const home = join(userData, "memory");
  const teamPath = teamLogPath(userData);
  await mkdir(home, { recursive: true });
  vi.stubEnv("M2D_MEMORY_HOME", home);
  return { workspace, home, teamPath };
}

async function writeMember(
  workspace: string,
  principal: MemoryPrincipal,
  authority: ReturnType<typeof createMemoryAuthority>,
  topic: string,
  content: string,
): Promise<void> {
  const result = await remember.run(
    { scope: "member", kind: "memory", type: "user", topic, content },
    { workspace, memoryPrincipal: principal, memoryAuthority: authority },
  );
  expect(result.ok, result.output).toBe(true);
}

describe("member memory lifecycle on real files", () => {
  test("remove preserves memory and two restores mint distinct empty generations", async () => {
    const { workspace, home, teamPath } = await fixture();
    await appendTeamPatch(teamPath, memberLifecyclePatch({
      id: "m1", mode: "create", fields: { name: "M", role: "R" },
    }));
    const authority = createMemoryAuthority({ teamLogPath: teamPath, memoryHome: home });
    const first = await authority.resolveAgent("member:m1");
    if (first.kind !== "member") throw new Error("expected member");
    await writeMember(workspace, first, authority, "old", "keep");

    await appendTeamPatch(teamPath, memberLifecyclePatch({ id: "m1", mode: "remove" }));
    await appendTeamPatch(teamPath, memberLifecyclePatch({ id: "m1", mode: "restore" }));
    const restored = await authority.resolveAgent("member:m1");
    if (restored.kind !== "member") throw new Error("expected restored member");
    expect(restored.memoryGeneration).not.toBe(first.memoryGeneration);
    await writeMember(workspace, restored, authority, "middle", "first restore only");

    await appendTeamPatch(teamPath, memberLifecyclePatch({ id: "m1", mode: "remove" }));
    await appendTeamPatch(teamPath, memberLifecyclePatch({ id: "m1", mode: "restore" }));
    const restoredAgain = await authority.resolveAgent("member:m1");
    if (restoredAgain.kind !== "member") throw new Error("expected second restored member");
    expect(new Set([
      first.memoryGeneration,
      restored.memoryGeneration,
      restoredAgain.memoryGeneration,
    ]).size).toBe(3);

    const firstDir = memberMemoryDir(home, "m1", first.memoryGeneration);
    const restoredDir = memberMemoryDir(home, "m1", restored.memoryGeneration);
    const restoredAgainDir = memberMemoryDir(home, "m1", restoredAgain.memoryGeneration);
    expect(await readFile(join(firstDir, "old.md"), "utf8")).toContain("keep");
    expect(await readFile(join(restoredDir, "middle.md"), "utf8")).toContain("first restore only");
    await expect(readFile(join(restoredDir, "old.md"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(restoredAgainDir, "old.md"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(restoredAgainDir, "middle.md"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readdir(restoredAgainDir)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("member memory provider wire", () => {
  test("current-generation canary reaches member wire but not anonymous wire", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { workspace, home, teamPath } = await fixture();
    await appendTeamPatch(teamPath, memberLifecyclePatch({
      id: "m1", mode: "create", fields: { name: "M", role: "R" },
    }));
    const authority = createMemoryAuthority({ teamLogPath: teamPath, memoryHome: home });

    const sessions = join(workspace, ".agent", "sessions");
    await mkdir(sessions, { recursive: true });
    const logPath = join(sessions, "wire.jsonl");
    const log = createEventLog(logPath);
    await log.append({ type: "session_meta_update", patch: { member: "m1" } });
    await log.append({ type: "user_message", content: "alpha" });
    await log.close?.();
    const principal = await authority.resolveSession(await replay(logPath));
    if (principal.kind !== "member") throw new Error("expected session member");
    await appendTopic(
      memberMemoryDir(home, "m1", principal.memoryGeneration),
      "wire",
      "user",
      "alpha MEMBER_WIRE_CANARY",
      new Date().toISOString(),
    );

    const capture = async (identity: MemoryPrincipal): Promise<string> => {
      const wire: string[] = [];
      const transport: SessionTransport = async function* (messages) {
        wire.push(messages.map((message) => typeof message.content === "string" ? message.content : "").join("\n"));
        yield { type: "assistant_message", content: "ok" };
      };
      const provider = createSessionProvider(logPath, {
        workspace,
        map: false,
        transport,
        memoryPrincipal: identity,
        memoryAuthority: authority,
      });
      for await (const _output of provider.stream([{ role: "user", content: "alpha" }], [])) {
        // Drain the real session-provider path so its transport sees the assembled wire.
      }
      return wire.join("\n");
    };

    expect(await capture(principal)).toContain("MEMBER_WIRE_CANARY");
    expect(await capture(anonymousMemoryPrincipal("session"))).not.toContain("MEMBER_WIRE_CANARY");
  });
});
