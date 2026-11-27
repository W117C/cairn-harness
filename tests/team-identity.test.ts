// 成员线程的身份判卷（ADR 0015 §四 第二件：成员会话归属）。
//
// 判的是什么：
//   ① 点了成员 ⇒ `agent_id = member:<id>`；没点 ⇒ 老路径 `worker-N`（逐字不变）；
//   ② id 不合法 ⇒ 拒，**不**悄悄退回匿名 worker；
//   ③ 反向解析：只有 `member:<合法 id>` 才算成员身份；
//   ④ 归因解析仍同答案，但 `agent_id` 字符串本身不再授权成员私有记忆。
import { afterEach, describe, expect, it, vi } from "vitest";
import { memberOfAgentId, spawnIdentity } from "../src/agent/team/identity";
import { memberIdOf, memberMemoryDir, scopesForAgent } from "../src/agent/memory/scope";
import {
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  type MemoryAuthority,
} from "../src/agent/memory/principal";

afterEach(() => vi.unstubAllEnvs());

describe("成员线程身份", () => {
  it("没点成员 ⇒ 老路径 worker-N", () => {
    const id = spawnIdentity(undefined, () => "worker-7");
    expect(id).toEqual({ ok: true, agentId: "worker-7", memberId: null });
  });

  it("点了成员 ⇒ member:<id>", () => {
    const id = spawnIdentity("m1", () => "worker-7");
    expect(id).toEqual({ ok: true, agentId: "member:m1", memberId: "m1" });
  });

  it("an empty member id rejects instead of falling back", () => {
    const id = spawnIdentity("", () => "worker-7");
    expect(id.ok).toBe(false);
    if (!id.ok) expect(id.error).toContain("成员 id");
  });

  it.each(["a.b", "a/b", "x".repeat(65), "成员", 123, null])("present invalid id %j rejects instead of falling back", (bad) => {
    const id = spawnIdentity(bad, () => "worker-7");
    expect(id.ok).toBe(false);
    if (!id.ok) expect(id.error).toContain("成员 id");
  });

  it("反向解析与记忆作用域同一答案", () => {
    expect(memberOfAgentId("member:m1")).toBe("m1");
    expect(memberOfAgentId("member:.bad")).toBeNull();
    expect(memberOfAgentId("worker-1")).toBeNull();
    expect(memberOfAgentId(undefined)).toBeNull();
    expect(memberIdOf("member:m1")).toBe("m1");
    expect(scopesForAgent("member:m1")).toEqual(["project", "team", "member"]);
  });
});

describe("归因身份 → 记忆读取边界", () => {
  it("explicit trusted member principals read their generation while anonymous workers stay isolated", async () => {
    const { mkdtemp, mkdir, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { initMemoryHome, globalMemoryDir } = await import("../src/agent/memory/store");
    const { writeTopic } = await import("../src/agent/memory/store");
    const { buildWorkerSystemMessages } = await import("../src/agent/worker-prompt");

    const root = await mkdtemp(join(tmpdir(), "cairn-member-identity-"));
    const home = join(root, "memory-home");
    const ws = join(root, "ws");
    try {
      await mkdir(home, { recursive: true });
      await mkdir(ws, { recursive: true });
      vi.stubEnv("M2D_MEMORY_HOME", home);
      initMemoryHome(home);
      const generation = "11111111-1111-4111-8111-111111111111";
      const memberDir = memberMemoryDir(globalMemoryDir(), "m1", generation);
      await mkdir(memberDir, { recursive: true });
      await writeTopic(memberDir, "mine", "project", "排期 约定 MEMBER_PRIVATE_CANARY", "2026-11-16T00:00:00.000Z");
      await writeTopic(globalMemoryDir(), "shared", "project", "排期 约定 TEAM_PUBLIC_CANARY", "2026-11-16T00:00:00.000Z");

      const authority: MemoryAuthority = {
        resolveSession: async () => memberMemoryPrincipal("m1", generation, "session"),
        resolveAgent: async () => memberMemoryPrincipal("m1", generation, "worker"),
        assertCurrent: vi.fn(async () => {}),
        withMemberLock: async (_id, fn) => fn(),
      };
      const task = { task: "排期 约定", context: {} as never };
      const asMember = await buildWorkerSystemMessages(task, ws, "", "", {
        principal: memberMemoryPrincipal("m1", generation, "worker"), authority,
      });
      const asWorker = await buildWorkerSystemMessages(task, ws, "", "", {
        principal: anonymousMemoryPrincipal("worker"), authority,
      });
      const textOf = (msgs: readonly { content: string | null }[]): string => msgs.map((m) => m.content ?? "").join("\n");
      expect(textOf(asMember)).toContain("TEAM_PUBLIC_CANARY");
      expect(textOf(asWorker)).toContain("TEAM_PUBLIC_CANARY");
      // Task 6 proves principal forwarding; Task 8 now proves current-generation member reads.
      expect(authority.assertCurrent).toHaveBeenCalledWith(memberMemoryPrincipal("m1", generation, "worker"));
      expect(authority.assertCurrent).toHaveBeenCalledWith(anonymousMemoryPrincipal("worker"));
      expect(textOf(asMember)).toContain("MEMBER_PRIVATE_CANARY");
      expect(textOf(asWorker)).not.toContain("MEMBER_PRIVATE_CANARY");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
