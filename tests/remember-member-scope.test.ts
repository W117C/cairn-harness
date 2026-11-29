import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MemoryIdentityError,
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  withMemberMemoryLock,
  type MemoryAuthority,
  type MemoryPrincipal,
} from "../src/agent/memory/principal";
import { MEMORY_INDEX, MemoryError } from "../src/agent/memory/store";
import { remember } from "../src/tools/remember";
import type { ToolContext } from "../src/tools";

const GENERATION = "11111111-1111-4111-8111-111111111111";
const originalMemoryHome = process.env.M2D_MEMORY_HOME;

let ws: string;
let home: string;

beforeEach(() => {
  ws = mkdtempSync(join(tmpdir(), "cairn-member-mem-ws-"));
  home = mkdtempSync(join(tmpdir(), "cairn-member-mem-home-"));
  process.env.M2D_MEMORY_HOME = home;
});

afterEach(() => {
  if (originalMemoryHome === undefined) delete process.env.M2D_MEMORY_HOME;
  else process.env.M2D_MEMORY_HOME = originalMemoryHome;
  rmSync(ws, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function authorityFor(principal: MemoryPrincipal, overrides: Partial<MemoryAuthority> = {}): MemoryAuthority {
  return {
    resolveSession: async () => principal,
    resolveAgent: async () => principal,
    assertCurrent: async () => {},
    withMemberLock: (id, fn) => withMemberMemoryLock(home, id, fn),
    ...overrides,
  };
}

function ctx(principal?: MemoryPrincipal, authority?: MemoryAuthority, agentId?: string): ToolContext {
  return {
    workspace: ws,
    ...(agentId === undefined ? {} : { agentId }),
    ...(principal === undefined ? {} : { memoryPrincipal: principal }),
    ...(authority === undefined ? {} : { memoryAuthority: authority }),
  };
}

const memberWrite = {
  scope: "member",
  kind: "memory",
  type: "project",
  topic: "mine",
  content: "成员私有笔记",
};

describe("成员私有记忆写入", () => {
  it.each(["session", "worker"] as const)("%s 成员主体写当前世代，agentId 不改写授权主体", async (source) => {
    const principal = memberMemoryPrincipal("m1", GENERATION, source);
    const result = await remember.run(
      memberWrite,
      ctx(principal, authorityFor(principal), "member:someone-else"),
    );
    expect(result.ok).toBe(true);
    const generationDir = join(home, "members", "m1", "generations", GENERATION);
    expect(existsSync(join(generationDir, "mine.md"))).toBe(true);
    expect(existsSync(join(generationDir, MEMORY_INDEX))).toBe(true);
    expect(existsSync(join(home, "members", "m1", "mine.md"))).toBe(false);
    expect(existsSync(join(home, "members", "someone-else"))).toBe(false);
    expect(existsSync(join(home, "mine.md"))).toBe(false);
    expect(existsSync(join(ws, ".agent", "memory", "mine.md"))).toBe(false);
  });

  it("伪造 agentId 不能授权成员写入，也不创建成员目录", async () => {
    const error = await remember.run(memberWrite, ctx(undefined, undefined, "member:m1")).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(MemoryIdentityError);
    expect(error).toMatchObject({ code: "invalid_principal" });
    expect(existsSync(join(home, "members", "m1"))).toBe(false);
  });

  it("匿名主体即使带权威也不能写成员层", async () => {
    const principal = anonymousMemoryPrincipal("session");
    const error = await remember.run(
      memberWrite,
      ctx(principal, authorityFor(principal), "member:m1"),
    ).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(MemoryIdentityError);
    expect(error).toMatchObject({ code: "invalid_principal" });
    expect(existsSync(join(home, "members", "m1"))).toBe(false);
  });

  it("成员主体缺少或为空权威时 fail closed", async () => {
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    for (const authority of [undefined, null]) {
      const context: ToolContext = {
        workspace: ws,
        memoryPrincipal: principal,
        ...(authority === undefined ? {} : { memoryAuthority: authority as unknown as MemoryAuthority }),
      };
      const error = await remember.run(memberWrite, context).catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(MemoryIdentityError);
      expect(error).toMatchObject({ code: "invalid_principal" });
    }
    expect(existsSync(join(home, "members", "m1"))).toBe(false);
  });

  it("非法 source 与畸形主体字段一律按 invalid_principal 拒绝", async () => {
    const valid = memberMemoryPrincipal("m1", GENERATION, "session");
    const invalidPrincipals = [
      { ...valid, source: "cli" },
      { ...valid, memberId: "../m1" },
      { ...valid, memoryGeneration: "not-a-generation" },
    ];
    for (const principal of invalidPrincipals) {
      const forged = principal as unknown as MemoryPrincipal;
      const error = await remember.run(
        { ...memberWrite, topic: "invalid" },
        ctx(forged, authorityFor(forged)),
      ).catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(MemoryIdentityError);
      expect(error).toMatchObject({ code: "invalid_principal" });
    }
    expect(existsSync(join(home, "members"))).toBe(false);
  });

  it("成员层只收记忆笔记（kind 为架构/决策/偏好一律拒）", async () => {
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    for (const kind of ["architecture", "decision", "preference"]) {
      await expect(
        remember.run({ scope: "member", kind, op: "append", content: "x" }, ctx(principal, authorityFor(principal))),
      ).rejects.toBeInstanceOf(MemoryError);
    }
    expect(existsSync(join(home, "members"))).toBe(false);
  });
});
