import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MemoryIdentityError,
  memberMemoryPrincipal,
  withMemberMemoryLock,
  type MemoryAuthority,
  type MemoryPrincipal,
} from "../src/agent/memory/principal";
import { globalMemoryDir, parseTopicDoc, ROOT_FILES } from "../src/agent/memory/store";
import { remember } from "../src/tools/remember";
import type { ToolContext } from "../src/tools";

const GENERATION = "11111111-1111-4111-8111-111111111111";
const RESTORED_GENERATION = "22222222-2222-4222-8222-222222222222";
const originalMemoryHome = process.env.M2D_MEMORY_HOME;

let ws: string;
let home: string;

beforeEach(async () => {
  ws = await mkdtemp(join(tmpdir(), "cairn-identity-write-ws-"));
  home = await mkdtemp(join(tmpdir(), "cairn-identity-write-home-"));
  process.env.M2D_MEMORY_HOME = home;
});

afterEach(async () => {
  if (originalMemoryHome === undefined) delete process.env.M2D_MEMORY_HOME;
  else process.env.M2D_MEMORY_HOME = originalMemoryHome;
  await rm(ws, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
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

function memberContext(principal: MemoryPrincipal, authority: MemoryAuthority): ToolContext {
  return { workspace: ws, memoryPrincipal: principal, memoryAuthority: authority };
}

function writeArgs(content: string, op: "append" | "replace" = "append") {
  return {
    scope: "member",
    kind: "memory",
    type: "user",
    topic: "identity",
    content,
    op,
    ...(op === "replace" ? { old_content: "seed" } : {}),
  };
}

function generationFile(generation = GENERATION): string {
  return join(home, "members", "m1", "generations", generation, "identity.md");
}

describe("member remember identity writes", () => {
  it.each(["append", "replace"] as const)("%s 只写当前世代且回执不泄露路径或世代", async (op) => {
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    const authority = authorityFor(principal);
    if (op === "replace") {
      await remember.run(writeArgs("seed"), memberContext(principal, authority));
    }
    const result = await remember.run(
      writeArgs(op === "append" ? "safe" : "replacement", op),
      memberContext(principal, authority),
    );
    expect(result.ok).toBe(true);
    const raw = await readFile(generationFile(), "utf8");
    expect(parseTopicDoc(raw).body).toContain(op === "append" ? "safe" : "replacement");
    expect(existsSync(join(home, "members", "m1", "identity.md"))).toBe(false);
    expect(existsSync(generationFile(RESTORED_GENERATION))).toBe(false);
    expect(result.output).toContain("m1");
    expect(result.output).not.toContain(home);
    expect(result.output).not.toContain(GENERATION);
    expect(result.output).not.toContain("generations");
  });

  it("legacy 主体仍可 append 与 replace 旧目录", async () => {
    const principal = memberMemoryPrincipal("m1", "legacy", "worker");
    const authority = authorityFor(principal);
    await remember.run(writeArgs("legacy seed"), memberContext(principal, authority));
    const result = await remember.run(
      { ...writeArgs("legacy replacement", "replace"), old_content: "legacy seed" },
      memberContext(principal, authority),
    );
    expect(result.ok).toBe(true);
    const raw = await readFile(join(home, "members", "m1", "identity.md"), "utf8");
    expect(parseTopicDoc(raw).body).toBe("legacy replacement");
    expect(existsSync(join(home, "members", "m1", "generations"))).toBe(false);
  });

  it.each(["append", "replace"] as const)("撤销后的 %s 在解析目录前被拒且不创建文件", async (op) => {
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    const outside = await mkdtemp(join(tmpdir(), "cairn-identity-write-outside-"));
    try {
      await mkdir(join(home, "members"), { recursive: true });
      await symlink(outside, join(home, "members", "m1"), "dir");
      const authority = authorityFor(principal, {
        assertCurrent: async () => { throw new MemoryIdentityError("member_removed"); },
      });
      const error = await remember.run(
        writeArgs("must not land", op),
        memberContext(principal, authority),
      ).catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(MemoryIdentityError);
      expect(error).toMatchObject({ code: "member_removed" });
      expect(existsSync(generationFile())).toBe(false);
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it.each([
    { scope: "project", kind: "memory" },
    { scope: "global", kind: "memory" },
    { scope: "project", kind: "architecture" },
    { scope: "project", kind: "decision" },
  ] as const)("撤销后的成员不能写 $scope/$kind 共享记忆", async ({ scope, kind }) => {
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    const authority = authorityFor(principal, {
      assertCurrent: async () => { throw new MemoryIdentityError("member_removed"); },
    });
    const error = await remember.run({
      scope,
      kind,
      op: "append",
      type: "user",
      topic: "identity",
      content: "must not land",
    }, memberContext(principal, authority)).then(() => undefined, (cause: unknown) => cause);
    expect(error).toBeInstanceOf(MemoryIdentityError);
    expect(error).toMatchObject({ code: "member_removed" });
    const target = kind === "memory"
      ? scope === "global" ? join(globalMemoryDir(), "identity.md") : join(ws, ".agent", "memory", "identity.md")
      : join(ws, ".agent", ROOT_FILES[kind]);
    expect(existsSync(target)).toBe(false);
  });

  it("成员主体缺少权威时不能借 project/global 写入共享记忆", async () => {
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    const error = await remember.run({
      scope: "project", kind: "memory", type: "user", topic: "identity", content: "must not land",
    }, { workspace: ws, memoryPrincipal: principal }).then(() => undefined, (cause: unknown) => cause);
    expect(error).toBeInstanceOf(MemoryIdentityError);
    expect(error).toMatchObject({ code: "invalid_principal" });
    expect(existsSync(join(ws, ".agent", "memory", "identity.md"))).toBe(false);
  });

  it.each([
    { scope: "global", op: "append" },
    { scope: "global", op: "replace" },
  ] as const)("remove and $scope/$op shared write have only legal serial orders", async ({ scope, op }) => {
    const target = join(globalMemoryDir(), "identity.md");
    const args = (content: string, replace = false) => ({
      scope, kind: "memory", type: "user", topic: "identity", content, op,
      ...(replace ? { old_content: op === "replace" ? (content === "before remove" ? "seed" : "before remove") : undefined } : {}),
    });
    await remember.run({ ...args("seed"), op: "append" }, { workspace: ws });
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let removed = false;
    let assertedNow = false;
    const authority = authorityFor(principal, {
      assertCurrent: async () => {
        assertedNow = true;
        if (removed) throw new MemoryIdentityError("member_removed");
      },
    });
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const holder = authority.withMemberLock("m1", async () => { entered(); await gate; });
    await started;
    const beforeRemove = remember.run(args("before remove", op === "replace"), memberContext(principal, authority));
    try {
      for (let i = 0; i < 50; i++) await nextTurn();
      expect(assertedNow).toBe(false);
    } finally {
      release();
      await holder;
    }
    expect((await beforeRemove).ok).toBe(true);
    await authority.withMemberLock("m1", async () => { removed = true; });
    const error = await remember.run(args("after remove", op === "replace"), memberContext(principal, authority))
      .then(() => undefined, (cause: unknown) => cause);
    expect(error).toMatchObject({ code: "member_removed" });
    const body = parseTopicDoc(await readFile(target, "utf8")).body;
    expect(body).toContain("before remove");
    expect(body).not.toContain("after remove");
  });

  it.each(["append", "replace"] as const)("%s 的权威复核与写入同处成员锁临界区", async (op) => {
    const principal = memberMemoryPrincipal("m1", GENERATION, "worker");
    const seedAuthority = authorityFor(principal);
    if (op === "replace") {
      await remember.run(writeArgs("seed"), memberContext(principal, seedAuthority));
    }
    let activeChecks = 0;
    let maxActiveChecks = 0;
    const bodiesAtLockRelease: (string | null)[] = [];
    const authority = authorityFor(principal, {
      assertCurrent: async () => {
        activeChecks += 1;
        maxActiveChecks = Math.max(maxActiveChecks, activeChecks);
        await new Promise<void>((resolve) => setImmediate(resolve));
        activeChecks -= 1;
      },
      withMemberLock: (id, fn) => withMemberMemoryLock(home, id, async () => {
        const result = await fn();
        const path = generationFile();
        const raw = existsSync(path) ? await readFile(path, "utf8") : null;
        bodiesAtLockRelease.push(raw === null ? null : parseTopicDoc(raw).body);
        return result;
      }),
    });
    const first = remember.run(
      writeArgs(op === "append" ? "first" : "first replacement", op),
      memberContext(principal, authority),
    );
    const second = remember.run(
      op === "append"
        ? writeArgs("second")
        : { ...writeArgs("second replacement", "replace"), old_content: "first replacement" },
      memberContext(principal, authority),
    );
    const results = await Promise.allSettled([first, second]);
    expect(maxActiveChecks).toBe(1);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(bodiesAtLockRelease).toEqual(
      op === "append" ? ["first", "first\n\nsecond"] : ["first replacement", "second replacement"],
    );
    const body = parseTopicDoc(await readFile(generationFile(), "utf8")).body;
    if (op === "append") {
      expect(body).toContain("first");
      expect(body).toContain("second");
    } else {
      expect(body).toBe("second replacement");
    }
  });

  it("remove and member write have only legal serial orders", async () => {
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let removed = false;
    let markAsserted!: () => void;
    const asserted = new Promise<void>((resolve) => { markAsserted = resolve; });
    const authority = authorityFor(principal, {
      assertCurrent: async () => {
        markAsserted();
        if (removed) throw new MemoryIdentityError("member_removed");
      },
    });

    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const holder = authority.withMemberLock("m1", async () => { entered(); await gate; });
    await started;
    const beforeRemove = remember.run(writeArgs("before remove"), memberContext(principal, authority));
    let order: string;
    try {
      order = await Promise.race([
        asserted.then(() => "asserted"),
        nextTurn().then(() => "blocked"),
      ]);
    } finally {
      release();
      await holder;
    }
    expect(order).toBe("blocked");
    expect((await beforeRemove).ok).toBe(true);

    await authority.withMemberLock("m1", async () => { removed = true; });
    const error = await remember.run(writeArgs("after remove"), memberContext(principal, authority))
      .then((result) => result, (cause: unknown) => cause);
    expect(error).toBeInstanceOf(MemoryIdentityError);
    expect(error).toMatchObject({ code: "member_removed" });
    const body = parseTopicDoc(await readFile(generationFile(), "utf8")).body;
    expect(body).toContain("before remove");
    expect(body).not.toContain("after remove");
  });

  it("排队期间发生世代恢复，旧世代写入在锁内复核失败且不落盘", async () => {
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let releaseHolder!: () => void;
    let notifyHolder!: () => void;
    const holderEntered = new Promise<void>((resolve) => { notifyHolder = resolve; });
    const holderGate = new Promise<void>((resolve) => { releaseHolder = resolve; });
    const holder = withMemberMemoryLock(home, "m1", async () => {
      notifyHolder();
      await holderGate;
    });
    await holderEntered;

    let currentGeneration = GENERATION;
    const authority = authorityFor(principal, {
      assertCurrent: async (candidate) => {
        if (candidate.kind !== "member" || candidate.memoryGeneration !== currentGeneration) {
          throw new MemoryIdentityError("generation_mismatch");
        }
      },
    });
    const pending = remember.run(writeArgs("stale generation"), memberContext(principal, authority))
      .then((result) => result, (cause: unknown) => cause);
    currentGeneration = RESTORED_GENERATION;
    releaseHolder();
    await holder;

    const error = await pending;
    expect(error).toBeInstanceOf(MemoryIdentityError);
    expect(error).toMatchObject({ code: "generation_mismatch" });
    expect(existsSync(generationFile())).toBe(false);
    expect(existsSync(generationFile(RESTORED_GENERATION))).toBe(false);
  });
});
