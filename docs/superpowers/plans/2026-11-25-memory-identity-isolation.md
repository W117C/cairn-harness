# 记忆身份与隔离闭环 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让成员私有记忆在真实主会话、worker、写入、沉淀、巩固与面板中按可信身份和世代隔离，移除立即失权，同名恢复不继承旧记忆。

**Architecture:** 核心 `src/agent/memory/` 只定义可信主体、作用域、世代目录、身份错误和成员生命周期锁；桌面主进程从团队日志与有效会话元数据解析主体，经内部 `RunOverrides` 注入。所有记忆消费方共享同一主体，在每次读取/写入边界复核，外部等待返回后再复核；成员目录只解析一个世代，legacy 不迁移。

**Tech Stack:** TypeScript、Node.js、pnpm workspace、Vitest、Electron main（仅身份解析宿主）、现有 JSONL 事件日志与记忆存储层。

**Spec:** `docs/superpowers/specs/2026-11-25-memory-identity-isolation-design.md`

## Global Constraints

- 证据基线：`b158425f1ece35a5047ab2a53f0d12233778ebe9`。
- 核心 `src/` 不得 import Electron 或桌面 UI；桌面层可 import 核心，反向依赖禁止。
- 不新增事件种类、IPC 通道或模型可见工具参数；`RunRequest` 不得增加成员身份字段。
- 身份真源是团队事件日志与有效会话元数据，不是 `RunRequest`、模型参数或单独可信的 `agent_id`。
- 身份失效必须 fail-closed，不得降级 anonymous；错误不回显私有正文、完整记忆路径或凭据。
- 未授权层不读索引、不读强度账、不读正文、不 embedding、不注入。
- 成员目录只能由 `memberId + memoryGeneration` 解析；拒绝路径穿越和符号链接逃逸。
- 新成员生成随机 UUID；普通编辑保持世代；移除保持世代；显式恢复写 `removed=0` 和新 UUID。
- legacy 成员继续使用 `<home>/members/<id>`；新世代使用 `<home>/members/<id>/generations/<generation>`；不做批量迁移。
- 成员 `memoryScope` 本批仍是面板分类，不作为授权或默认写入作用域。
- 成员创建、移除、恢复、记忆 append/replace、注入落盘读取、强度落账和当前世代巩固共用按成员串行的进程内锁。
- embedding 网络等待不持锁；返回后、构造注入文本前再次复核主体。
- CLI、定时任务和临时日志默认 anonymous；CLI/headless 没有成员主体，不能写成员层。
- 不删除旧世代数据；代码回滚不得以删除新世代文件为代价。
- 保留所有无关未提交文件；不得 reset、stash、clean 或把它们纳入本批提交。
- 不修改冻结判卷或 fixture，不弱化断言，不降低验证要求。
- `outputs/` 只放非 TS 证据，不得存放源码副本。
- 每个行为先写会红的测试，再实现；聚焦 Vitest 统一使用 `--maxWorkers=2`。
- 提交步骤只有在用户单独授权提交后才执行；批准 spec 或批准实施计划不等于批准提交。

## File Map

### 核心记忆策略与存储

- Create `src/agent/memory/principal.ts`：`MemoryPrincipal`、`MemoryAuthority`、身份错误、作用域策略、成员锁。
- Modify `src/agent/memory/scope.ts`：世代目录解析；保留 legacy 默认参数兼容旧调用。
- Modify `src/agent/memory/store.ts`：成员路径的真实路径/符号链接边界校验。
- Modify `src/agent/memory/semantic.ts`：hybrid 入口前置过滤。
- Modify `src/agent/memory/retrieval.ts`：lexical 只遍历可见候选。
- Modify `src/agent/memory/inject.ts`：主体化注入、逐层前置允许、身份错误穿透、延迟强度落账复核。
- Modify `src/agent/memory/distill.ts`：主体绑定上下文、动态 scope 指令、成员沉淀。
- Modify `src/agent/memory/consolidate.ts`：成员 scope 的巩固报告与查重条子。

### 运行接线

- Modify `src/tools/base.ts`、`src/tools/remember.ts`：工具上下文携带主体/权威，成员写入锁内复核。
- Modify `src/agent/loop.ts`：`LoopOptions` 向 `ToolContext` 透传主体/权威。
- Modify `src/agent/session-provider.ts`、`src/main/provider-assembly.ts`：主会话 provider 消费同一主体。
- Modify `src/agent/orchestrator-types.ts`、`src/agent/orchestrator.ts`、`src/agent/worker-prompt.ts`：worker 主体解析与透传。
- Modify `src/main/session-assembly.ts`：唯一编排器构造口接收/转发权威，恢复路径 fail-closed。
- Modify `src/main/agent-runner.ts`：`RunOptions`/`RunOverrides` 冻结并透传主体，覆盖 provider、loop、orchestrator、distill。

### 桌面身份与成员生命周期

- Create `apps/desktop/src/main/memory-authority.ts`：桌面 `MemoryAuthority` 实现。
- Modify `apps/desktop/src/main/team-store.ts`：可信生命周期补丁构造与共享成员锁。
- Modify `apps/desktop/src/main/kernel-host.ts`：run 前解析会话主体并注入内部 overrides。
- Modify `apps/desktop/src/main/index.ts`：成员保存/恢复与面板使用当前世代。
- Modify `src/agent/team/members.ts`：`memoryGeneration` 字段、校验、普通编辑保留。
- Modify `src/main/ipc-protocol.ts`：`TeamMemberInput.restore?: boolean`；不增加 run 身份字段。
- Modify `apps/desktop/src/main/memory-panel.ts`：使用真实索引/强度账常量，只统计当前世代。

### 测试与变异

- Create `tests/memory-principal.test.ts`、`tests/memory-generation.test.ts`、`tests/memory-identity-injection.test.ts`。
- Create `tests/memory-identity-write.test.ts`、`tests/memory-identity-distill.test.ts`。
- Create `apps/desktop/tests/memory-authority.test.ts`、`apps/desktop/tests/memory-generation-panel.test.ts`。
- Create `tests/memory-identity-e2e.test.ts`。
- Modify `scripts/lib/mutations/agent-runtime.mjs`、`scripts/lib/mutations/main.mjs`：加入本批九个变异锚点。

---

### Task 1: 核心主体、身份错误、世代目录与成员锁

**Files:**
- Create: `src/agent/memory/principal.ts`
- Modify: `src/agent/memory/scope.ts:36-55`
- Modify: `src/agent/memory/store.ts:48-70`
- Test: `tests/memory-principal.test.ts`
- Test: `tests/memory-generation.test.ts`

**Interfaces:**
- Consumes: `MemoryScopeName` from `src/agent/memory/scope.ts`; `AgentEvent` from `src/events`.
- Produces:
  - `MemoryPrincipalSource = "session" | "worker"`.
  - `MemoryPrincipal = { kind: "anonymous"; source; scopes: readonly MemoryScopeName[] } | { kind: "member"; source; memberId; memoryGeneration; scopes: readonly MemoryScopeName[] }`.
  - `MemoryIdentityErrorCode = "member_missing" | "member_removed" | "generation_mismatch" | "invalid_principal"`.
  - `MemoryAuthority.resolveSession(events): Promise<MemoryPrincipal>`, `resolveAgent(agentId): Promise<MemoryPrincipal>`, `assertCurrent(principal): Promise<void>`, `withMemberLock<T>(memberId, fn): Promise<T>`.
  - `anonymousMemoryPrincipal(source)`, `memberMemoryPrincipal(memberId, memoryGeneration, source)`, `memoryScopesOf(principal)`.
  - `withMemberMemoryLock<T>(memoryHome, memberId, fn): Promise<T>`.
  - `memberMemoryDir(memoryHome, memberId, memoryGeneration = "legacy"): string`.

- [ ] **Step 1: Write failing core-policy tests**

```ts
import { describe, expect, test } from "vitest";
import {
  MemoryIdentityError,
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  memoryScopesOf,
  withMemberMemoryLock,
} from "../src/agent/memory/principal";
import { memberMemoryDir } from "../src/agent/memory/scope";

describe("memory principal policy", () => {
  test("anonymous and member scopes are closed and source-tagged", () => {
    expect(anonymousMemoryPrincipal("session")).toEqual({
      kind: "anonymous", source: "session", scopes: ["project", "team"],
    });
    expect(memberMemoryPrincipal("m1", "g1", "worker")).toEqual({
      kind: "member", source: "worker", memberId: "m1", memoryGeneration: "g1",
      scopes: ["project", "team", "member"],
    });
    expect(memoryScopesOf(memberMemoryPrincipal("m1", "g1", "session"))).toEqual(["project", "team", "member"]);
  });

  test("identity errors carry a stable non-content code", () => {
    const error = new MemoryIdentityError("member_removed");
    expect(error.code).toBe("member_removed");
    expect(error.message).not.toContain("/members/");
  });

  test("member lock serializes the same normalized home and id", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const first = withMemberMemoryLock("/tmp/memory", "m1", async () => {
      order.push("first:start"); await gate; order.push("first:end");
    });
    const second = withMemberMemoryLock("/tmp/memory/", "m1", async () => { order.push("second"); });
    await Promise.resolve();
    expect(order).toEqual(["first:start"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["first:start", "first:end", "second"]);
  });
});
```

```ts
import { describe, expect, test } from "vitest";
import { memberMemoryDir } from "../src/agent/memory/scope";

describe("member generation directories", () => {
  test("legacy remains the old directory", () => {
    expect(memberMemoryDir("/tmp/memory", "m1")).toBe("/tmp/memory/members/m1");
  });
  test("new generations are isolated", () => {
    expect(memberMemoryDir("/tmp/memory", "m1", "g1")).toBe("/tmp/memory/members/m1/generations/g1");
    expect(memberMemoryDir("/tmp/memory", "m1", "g2")).toBe("/tmp/memory/members/m1/generations/g2");
  });
  test("id and generation cannot escape the member directory", () => {
    expect(() => memberMemoryDir("/tmp/memory", "../m1", "g1")).toThrow();
    expect(() => memberMemoryDir("/tmp/memory", "m1", "../g1")).toThrow();
    expect(() => memberMemoryDir("/tmp/memory", "m1", "legacy/../g1")).toThrow();
  });
});
```

- [ ] **Step 2: Run RED**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/memory-principal.test.ts tests/memory-generation.test.ts --maxWorkers=2`
Expected: FAIL because `principal.ts` and the generation-aware overload do not exist.

- [ ] **Step 3: Implement the core policy**

Create `src/agent/memory/principal.ts` with the exact public surface above. `MemoryIdentityError` has `readonly code`, a fixed safe message, and `name = "MemoryIdentityError"`. `memberMemoryPrincipal` validates the id with `[A-Za-z0-9_-]{1,64}` and the generation with the same UUID-v4/`legacy` rule as `memberMemoryDir`; invalid values throw `MemoryIdentityError("invalid_principal")`. `memoryScopesOf` returns the principal's declared scopes. The lock map key is `resolve(memoryHome) + "\0" + memberId`; queue jobs with `prev.catch(() => {}).then(fn)` and delete the map entry only when the queued promise is still current.

Replace the member-directory function in `scope.ts` with:

```ts
export function memberMemoryDir(memoryHome: string, memberId: string, memoryGeneration = "legacy"): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(memberId)) {
    throw new Error("成员 id 不合法");
  }
  if (memoryGeneration !== "legacy" && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(memoryGeneration)) {
    throw new Error("成员记忆世代不合法");
  }
  const base = join(memoryHome, "members", memberId);
  return memoryGeneration === "legacy" ? base : join(base, "generations", memoryGeneration);
}
```

Add a store-boundary resolver used by later write/read tasks:

```ts
export async function memberMemoryWriteDir(memoryHome: string, memberId: string, memoryGeneration: string): Promise<string> {
  const root = await realpath(memoryHome).catch(() => resolve(memoryHome));
  const expected = resolve(memberMemoryDir(root, memberId, memoryGeneration));
  const rel = relative(join(root, "members", memberId), expected);
  if (rel === "" || isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) {
    throw new MemoryError("call_failed", "成员记忆目录越界");
  }
  if (await resolveDeepest(expected, "memory") !== expected) {
    throw new MemoryError("call_failed", "成员记忆不能通过符号链接访问");
  }
  return expected;
}
```

- [ ] **Step 4: Run GREEN**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/memory-principal.test.ts tests/memory-generation.test.ts tests/memory-scope.test.ts --maxWorkers=2`
Expected: PASS; existing scope behavior remains green.

- [ ] **Step 5: Commit only if separately authorized**

```bash
git add src/agent/memory/principal.ts src/agent/memory/scope.ts src/agent/memory/store.ts tests/memory-principal.test.ts tests/memory-generation.test.ts
git commit -m "feat(memory): add trusted principals and generation-aware member paths"
```

---

### Task 2: 成员世代档案与可信恢复动作

**Files:**
- Modify: `src/agent/team/members.ts:24-40,122-135,182-192`
- Modify: `apps/desktop/src/main/team-store.ts`
- Modify: `apps/desktop/src/main/index.ts:857-893`
- Modify: `src/main/ipc-protocol.ts` (`TeamMemberInput`)
- Test: `tests/team-memory-generation.test.ts`
- Test: `apps/desktop/tests/team-member-lifecycle.test.ts`

**Interfaces:**
- Consumes: `withMemberMemoryLock` from Task 1.
- Produces:
  - `MemberProfile.memoryGeneration?: string`.
  - `MEMBER_FIELDS` includes `"memoryGeneration"`.
  - `memberLifecyclePatch(input: { id; mode: "create" | "edit" | "remove" | "restore"; fields?: Omit<Partial<Record<MemberField, string | readonly string[] | null>>, "memoryGeneration"> }): Record<string, string>`.
  - `TeamMemberInput.restore?: boolean`.

- [ ] **Step 1: Write failing generation/lifecycle tests**

```ts
import { describe, expect, test } from "vitest";
import { memberPatch, projectMembers } from "../src/agent/team/members";

const records = (patch: Record<string, string>) => [{ at: 1, patch }];

describe("member memory generation profile", () => {
  test("new generation survives ordinary edits and removal", () => {
    const created = projectMembers(records(memberPatch("m1", { name: "M", role: "R", memoryGeneration: "11111111-1111-4111-8111-111111111111" })), "read-only");
    expect(created.members[0]?.memoryGeneration).toBe("11111111-1111-4111-8111-111111111111");
    const edited = projectMembers([
      ...records(memberPatch("m1", { name: "M", role: "R", memoryGeneration: "11111111-1111-4111-8111-111111111111" })),
      { at: 2, patch: memberPatch("m1", { role: "R2" }) },
    ], "read-only");
    expect(edited.members[0]?.memoryGeneration).toBe("11111111-1111-4111-8111-111111111111");
    const removed = projectMembers([
      ...records(memberPatch("m1", { name: "M", role: "R", memoryGeneration: "11111111-1111-4111-8111-111111111111" })),
      { at: 2, patch: memberPatch("m1", { removed: "1" }) },
    ], "read-only");
    expect(removed.members).toEqual([]);
  });

  test("malformed generation is rejected without creating half a profile", () => {
    const roster = projectMembers(records(memberPatch("m1", { name: "M", role: "R", memoryGeneration: "../g1" })), "read-only");
    expect(roster.members).toEqual([]);
    expect(roster.rejected.length).toBeGreaterThan(0);
  });
});
```

```ts
import { describe, expect, test } from "vitest";
import { memberLifecyclePatch } from "./team-store";

describe("trusted member lifecycle patch", () => {
  test("create and restore mint generations; edit and remove preserve them", () => {
    const create = memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } });
    const generation = create["member.m1.memoryGeneration"];
    expect(generation).toMatch(/^[0-9a-f-]{36}$/);
    expect(memberLifecyclePatch({ id: "m1", mode: "edit", fields: { role: "R2" } })).not.toHaveProperty("member.m1.memoryGeneration");
    expect(memberLifecyclePatch({ id: "m1", mode: "remove" })).toEqual({ "member.m1.removed": "1" });
    const restore = memberLifecyclePatch({ id: "m1", mode: "restore" });
    const secondRestore = memberLifecyclePatch({ id: "m1", mode: "restore" });
    expect(restore["member.m1.removed"]).toBe("0");
    expect(restore["member.m1.memoryGeneration"]).not.toBe(generation);
    expect(secondRestore["member.m1.memoryGeneration"]).not.toBe(restore["member.m1.memoryGeneration"]);
  });
});
```

- [ ] **Step 2: Run RED**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/team-memory-generation.test.ts --maxWorkers=2`
Run: `pnpm --filter cairn-desktop test -- --run apps/desktop/tests/team-member-lifecycle.test.ts --maxWorkers=2`
Expected: FAIL because the field/helper do not exist.

- [ ] **Step 3: Implement profile projection and trusted lifecycle helper**

Add `memoryGeneration` to `MEMBER_FIELDS` and optional `MemberProfile`. Validate it with the same UUID-v4 regex used by `memberMemoryDir`; reject malformed values through the existing `group.errors` path. Preserve it on ordinary edits because absent patch keys do not overwrite projected state. Include it in the internal `MemberProfile` result, not in the renderer roster mapping.

In `team-store.ts`, add `randomUUID` and the helper. Create/restore mint a UUID; edit/remove never accept a generation from the caller:

```ts
export function memberLifecyclePatch(input: {
  id: string;
  mode: "create" | "edit" | "remove" | "restore";
  fields?: Omit<Partial<Record<MemberField, string | readonly string[] | null>>, "memoryGeneration">;
}): Record<string, string> {
  if (input.mode === "remove") return memberPatch(input.id, { removed: "1" });
  if (input.mode === "restore") return memberPatch(input.id, { removed: "0", memoryGeneration: randomUUID() });
  return memberPatch(input.id, {
    ...(input.fields ?? {}),
    ...(input.mode === "create" ? { memoryGeneration: randomUUID() } : {}),
  });
}
```

Change `TeamMemberInput` to add `restore?: boolean`. In `teamMemberSave`, determine `mode` from trusted main-process input (`restore` wins, then `remove`, then create/edit based on roster presence), call `memberLifecyclePatch`, and wrap read-current-roster + append in `withMemberMemoryLock(globalMemoryDir(), id, ...)`. Re-read the roster inside the lock so create/edit selection cannot race removal/restore. Renderer input still cannot supply `memoryGeneration`.

- [ ] **Step 4: Run GREEN**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/team-memory-generation.test.ts tests/team-members.test.ts tests/team-identity.test.ts --maxWorkers=2`
Run: `pnpm --filter cairn-desktop test -- --run apps/desktop/tests/team-member-lifecycle.test.ts --maxWorkers=2`
Expected: PASS.

- [ ] **Step 5: Commit only if separately authorized**

```bash
git add src/agent/team/members.ts src/main/ipc-protocol.ts apps/desktop/src/main/team-store.ts apps/desktop/src/main/index.ts tests/team-memory-generation.test.ts apps/desktop/tests/team-member-lifecycle.test.ts
git commit -m "feat(team): isolate restored members with memory generations"
```

---

### Task 3: 检索与注入的前置隔离和身份错误穿透

**Files:**
- Modify: `src/agent/memory/semantic.ts:95-168`
- Modify: `src/agent/memory/retrieval.ts:96-134`
- Modify: `src/agent/memory/inject.ts:194-385,520-703`
- Modify: `tests/memory-scope.test.ts:94-119`
- Test: `tests/memory-hybrid.test.ts`
- Test: `tests/memory-identity-injection.test.ts`

**Interfaces:**
- Consumes: `MemoryPrincipal`, `MemoryAuthority`, `MemoryIdentityError` from Task 1.
- Produces:
  - `MemoryInjectionOptions.principal?: MemoryPrincipal`.
  - `MemoryInjectionOptions.authority?: MemoryAuthority`.
  - `selectRecallHybrid` filters `candidates` before lexical scoring and embedding.
  - `buildMemoryInjectionSafe` rethrows `MemoryIdentityError`.

- [ ] **Step 1: Write failing isolation tests**

```ts
import { describe, expect, test, vi } from "vitest";
import { selectRecallHybrid } from "../src/agent/memory/semantic";

describe("hybrid scope isolation", () => {
  test("private candidates never reach lexical scoring or embedding", async () => {
    const embed = vi.fn(async (texts: readonly string[]) => texts.map((_, i) => [1, i === 0 ? 0 : 1]));
    const result = await selectRecallHybrid("public", [
      { topic: "public", type: "project", digest: "public", body: "PUBLIC", scope: "team" },
      { topic: "secret", type: "reference", digest: "secret", body: "SECRET", scope: "member" },
    ], { scopes: ["team"], embedding: { provider: { id: "fake", embed } } });
    expect(result.picks.map((p) => p.topic)).toEqual(["public"]);
    expect(embed.mock.calls[0]?.[0]).toEqual(["public", "public\npublic\nPUBLIC"]);
  });
});
```

```ts
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { anonymousMemoryPrincipal, MemoryIdentityError, type MemoryAuthority } from "../src/agent/memory/principal";
import { buildMemoryInjectionSafe } from "../src/agent/memory/inject";
import { readTextOrNull } from "../src/agent/memory/store";

vi.mock("../src/agent/memory/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/agent/memory/store")>();
  return { ...actual, readTextOrNull: vi.fn(actual.readTextOrNull) };
});

describe("identity-bound memory injection", () => {
  test("anonymous injection never reads project fixed sections", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "memory-inject-"));
    const globalRoot = await mkdtemp(join(tmpdir(), "memory-inject-home-"));
    await mkdir(join(workspace, ".agent", "memory"), { recursive: true });
    await writeFile(join(workspace, ".agent", "ARCHITECTURE.md"), "PRIVATE ARCH");
    const principal = { ...anonymousMemoryPrincipal("session"), scopes: ["team"] as const };
    const out = await buildMemoryInjectionSafe({ workspace, globalRoot, principal });
    expect(out.injection.project).toBeNull();
    expect(out.unavailable).toBeNull();
    const paths = vi.mocked(readTextOrNull).mock.calls.map(([path]) => String(path));
    expect(paths.some((path) => path.endsWith("ARCHITECTURE.md"))).toBe(false);
    expect(paths.some((path) => path.endsWith("DECISIONS.md"))).toBe(false);
    expect(paths.some((path) => path.endsWith(join(workspace, ".agent", "memory", "MEMORY.md")))).toBe(false);
  });

  test("identity revocation escapes the safe wrapper", async () => {
    const authority: MemoryAuthority = {
      resolveSession: async () => anonymousMemoryPrincipal("session"),
      resolveAgent: async () => anonymousMemoryPrincipal("worker"),
      assertCurrent: async () => { throw new MemoryIdentityError("member_removed"); },
      withMemberLock: async (_id, fn) => fn(),
    };
    await expect(buildMemoryInjectionSafe({
      workspace: await mkdtemp(join(tmpdir(), "memory-revoke-")),
      principal: anonymousMemoryPrincipal("session"), authority,
    })).rejects.toBeInstanceOf(MemoryIdentityError);
  });
});
```

- [ ] **Step 2: Run RED**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/memory-hybrid.test.ts tests/memory-identity-injection.test.ts --maxWorkers=2`
Expected: FAIL because hybrid embeds the private candidate and injection lacks principal/authority behavior.

- [ ] **Step 3: Implement shared visible-set filtering**

In `semantic.ts`, import `filterByScope` and replace all uses of `candidates` after the empty check with `visible`:

```ts
const visible = filterByScope(candidates, opts.scopes);
if (k <= 0 || visible.length === 0) return { mode: "hybrid", picks: [] };
const lexical = new Map(scoreRecallCandidates(query, visible).map((row) => [row.topic, row]));
const texts = [query, ...visible.map(semanticText)];
// embedding fallback also calls selectRecall with visible and the same k/nowISO/scopes
// forEach and vector indexing also iterate visible
```

In `retrieval.ts`, change the row loop from `for (const c of candidates)` to `for (const c of visible)`. This keeps scoring, body eligibility and top-k on the same set.

In `inject.ts`, replace `MemoryInjectionOptions.scopes` and `memberId` with optional `principal`/`authority`; absent principal means `anonymousMemoryPrincipal("session")`, never unfiltered access. Update the injection case in `tests/memory-scope.test.ts` to pass explicit principals: the both-layers case uses anonymous, and the project-only case uses `{ kind:"anonymous", source:"session", scopes:["project"] }`. At the start of `buildMemoryInjection`, call `authority.assertCurrent(principal)` when both are present. Compute `readProject`, `readTeam` and `readMember` before any layer IO. Replace the unconditional four-way `Promise.all` with conditional reads: project stats/index only when `readProject`, team stats/index only when `readTeam`. Set `arch`/`decisions` to `null` unless `readProject`; call `lessonsSection` only when `readProject`. Call `recallSection` for project/team only when their gate is true, otherwise use `{ section:null, picked:[], mode:"lexical" }`. Member reads are completed in Task 8 under the lifecycle lock.

After `selectRecallHybrid` returns, execute this exact revalidation before constructing recall lines:

```ts
if (args.authority !== undefined && args.principal !== undefined) await args.authority.assertCurrent(args.principal);
```

In `buildMemoryInjectionSafe`, add:

```ts
} catch (err) {
  if (err instanceof MemoryIdentityError) throw err;
  return { injection: EMPTY_MEMORY_INJECTION, unavailable: memoryUnavailableText(err instanceof Error ? err.message : String(err)) };
}
```

- [ ] **Step 4: Run GREEN**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/memory-hybrid.test.ts tests/memory-scope.test.ts tests/memory-identity-injection.test.ts tests/memory-inject.test.ts --maxWorkers=2`
Expected: PASS; the fake embedder sees only authorized text and identity errors reject.

- [ ] **Step 5: Commit only if separately authorized**

```bash
git add src/agent/memory/semantic.ts src/agent/memory/retrieval.ts src/agent/memory/inject.ts tests/memory-scope.test.ts tests/memory-hybrid.test.ts tests/memory-identity-injection.test.ts
git commit -m "fix(memory): filter before retrieval and propagate identity revocation"
```

---

### Task 4: 桌面可信身份解析与 kernel-host 注入

**Files:**
- Create: `apps/desktop/src/main/memory-authority.ts`
- Modify: `apps/desktop/src/main/team-store.ts`
- Modify: `apps/desktop/src/main/kernel-host.ts:95-100,351-389,631-713`
- Test: `apps/desktop/tests/memory-authority.test.ts`

**Interfaces:**
- Consumes: `MemoryPrincipal`, `MemoryAuthority`, `MemoryIdentityError`, `anonymousMemoryPrincipal`, `memberMemoryPrincipal`, `withMemberMemoryLock` from Task 1; `sessionMetaPatch` from `src/events/projection`.
- Produces:
  - `createMemoryAuthority(deps: { teamLogPath: string; memoryHome: string }): MemoryAuthority`.
  - `readTeamRecordsStrict(path: string): Promise<MemberPatchRecord[]>`.

- [ ] **Step 1: Write failing authority tests**

```ts
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createMemoryAuthority } from "../src/main/memory-authority";
import { appendTeamPatch, memberLifecyclePatch, teamLogPath } from "../src/main/team-store";

describe("desktop memory authority", () => {
  test("session member patch resolves the active generation", async () => {
    const userData = await mkdtemp(join(tmpdir(), "memory-authority-"));
    const path = teamLogPath(userData);
    const patch = memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } });
    await appendTeamPatch(path, patch);
    const generation = patch["member.m1.memoryGeneration"];
    const authority = createMemoryAuthority({ teamLogPath: path, memoryHome: join(userData, "memory") });
    const principal = await authority.resolveSession([{ type: "session_meta_update", patch: { member: "m1" } } as never]);
    expect(principal.kind).toBe("member");
    if (principal.kind === "member") expect(principal.memoryGeneration).toBe(generation);
  });

  test("removed member fails closed and rewind can remove session ownership", async () => {
    const userData = await mkdtemp(join(tmpdir(), "memory-authority-"));
    const path = teamLogPath(userData);
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    const authority = createMemoryAuthority({ teamLogPath: path, memoryHome: join(userData, "memory") });
    const member = await authority.resolveSession([{ type: "session_meta_update", patch: { member: "m1" } } as never]);
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "remove" }));
    await expect(authority.assertCurrent(member)).rejects.toMatchObject({ code: "member_removed" });
    const rewound = await authority.resolveSession([
      { type: "session_meta_update", patch: {} } as never,
      { type: "session_meta_update", patch: { member: "m1" } } as never,
      { type: "session_rewind", to_event_id: 1 } as never,
    ]);
    expect(rewound.kind).toBe("anonymous");
  });
});
```

- [ ] **Step 2: Run RED**

Run: `pnpm --filter cairn-desktop test -- --run tests/memory-authority.test.ts --maxWorkers=2`
Expected: FAIL because `memory-authority.ts` does not exist.

- [ ] **Step 3: Implement strict roster reading and authority**

Add `readTeamRecordsStrict` beside `readTeamRecords`. It returns `[]` only for `ENOENT`; malformed JSONL and other read errors throw. Keep the existing forgiving reader unchanged for current UI callers.

Create `memory-authority.ts`. Use `sessionMetaPatch(events).member` as the only session ownership input. Empty/absent means `anonymousMemoryPrincipal("session")`. Invalid id, unreadable team log, missing member, removed member and generation mismatch throw `MemoryIdentityError` with the spec codes. A private `memberState(id)` reads strict team records, finds the last valid `member.<id>.removed` and `member.<id>.memoryGeneration`, and returns `{ removed, generation }`; absence of any profile patch means `member_missing`. `resolveAgent("member:<id>")` uses the same state and tags source `"worker"`; every other agent id is anonymous worker.

```ts
export function createMemoryAuthority(deps: { teamLogPath: string; memoryHome: string }): MemoryAuthority {
  const state = async (id: string) => {
    let records: Awaited<ReturnType<typeof readTeamRecordsStrict>>;
    try {
      records = await readTeamRecordsStrict(deps.teamLogPath);
    } catch {
      throw new MemoryIdentityError("invalid_principal");
    }
    let seen = false;
    let removed = false;
    let generation = "legacy";
    for (const record of records) {
      const prefix = `member.${id}.`;
      for (const [key, value] of Object.entries(record.patch)) {
        if (!key.startsWith(prefix)) continue;
        seen = true;
        if (key === prefix + "removed") removed = value === "1";
        if (key === prefix + "memoryGeneration") generation = value;
      }
    }
    return { seen, removed, generation };
  };
  const member = async (id: string, source: "session" | "worker") => {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new MemoryIdentityError("invalid_principal");
    const current = await state(id);
    if (!current.seen) throw new MemoryIdentityError("member_missing");
    if (current.removed) throw new MemoryIdentityError("member_removed");
    return memberMemoryPrincipal(id, current.generation, source);
  };
  return {
    resolveSession: async (events) => {
      const id = sessionMetaPatch(events).member;
      return id === undefined || id === "" ? anonymousMemoryPrincipal("session") : member(id, "session");
    },
    resolveAgent: async (agentId) => agentId.startsWith("member:") ? member(agentId.slice(7), "worker") : anonymousMemoryPrincipal("worker"),
    assertCurrent: async (principal) => {
      if (principal.kind === "anonymous") return;
      const current = await state(principal.memberId);
      if (!current.seen) throw new MemoryIdentityError("member_missing");
      if (current.removed) throw new MemoryIdentityError("member_removed");
      if (current.generation !== principal.memoryGeneration) throw new MemoryIdentityError("generation_mismatch");
    },
    withMemberLock: (id, fn) => withMemberMemoryLock(deps.memoryHome, id, fn),
  };
}
```

In `kernel-host.ts`, construct one authority after `initMemoryHome`. Transient runs pass anonymous session principal plus the authority. Session runs read raw events from the resolved session root, treating only `ENOENT` as an empty new session; any other read failure is rejected rather than converted to anonymous. Call `resolveSession`, and pass `memoryPrincipal`/`memoryAuthority` in `RunOverrides` before `handleAgentRun`. Return identity errors as `{ ok:false, error }` before registering a run controller. Do not read any member field from `req`.

- [ ] **Step 4: Run GREEN**

Run: `pnpm --filter cairn-desktop test -- --run tests/memory-authority.test.ts tests/team-dispatch.test.ts tests/kernel-host.test.ts --maxWorkers=2`
Expected: PASS; active member resolves, removal rejects, rewind changes effective ownership.

- [ ] **Step 5: Commit only if separately authorized**

```bash
git add apps/desktop/src/main/memory-authority.ts apps/desktop/src/main/team-store.ts apps/desktop/src/main/kernel-host.ts apps/desktop/tests/memory-authority.test.ts
git commit -m "feat(desktop): resolve trusted memory principals from session metadata"
```

---

### Task 5: 主 run、provider 与工具循环的主体接线

**Files:**
- Modify: `src/main/agent-runner.ts:907-991,1160-1235,1339-1354,1459-1468,1613-1650,1822-1850,1998-2067,2227-2301`
- Modify: `src/main/provider-assembly.ts:44-71,160-191`
- Modify: `src/agent/session-provider.ts:25-26,363-424,740-746`
- Modify: `src/agent/loop.ts:34-131,826-840`
- Modify: `src/tools/base.ts:37-70`
- Test: `tests/memory-main-principal.test.ts`
- Test: `tests/session-provider.test.ts`

**Interfaces:**
- Consumes: `MemoryPrincipal`, `MemoryAuthority`, `MemoryIdentityError`, `anonymousMemoryPrincipal`.
- Produces:
  - `RunOptions.memoryPrincipal?`, `RunOptions.memoryAuthority?`.
  - `RunOverrides.memoryPrincipal?`, `RunOverrides.memoryAuthority?`.
  - `SessionProviderOptions.memoryPrincipal?`, `SessionProviderOptions.memoryAuthority?`.
  - `createSessionProvider` options `memoryPrincipal?`, `memoryAuthority?`.
  - `LoopOptions.memoryPrincipal?`, `LoopOptions.memoryAuthority?`.
  - `ToolContext.memoryPrincipal?`, `ToolContext.memoryAuthority?`.

- [ ] **Step 1: Write failing main-plumbing tests**

```ts
import { describe, expect, test } from "vitest";
import { anonymousMemoryPrincipal, memberMemoryPrincipal, MemoryIdentityError } from "../src/agent/memory/principal";
import { runAgent } from "../src/main/agent-runner";

describe("run memory principal", () => {
  test("member principal without authority is rejected before provider work", async () => {
    await expect(runAgent({
      workspace: "/tmp", message: "x", mode: "read-only", logPath: "/tmp/unused.jsonl",
      memoryPrincipal: memberMemoryPrincipal("m1", "11111111-1111-4111-8111-111111111111", "session"),
    })).rejects.toBeInstanceOf(MemoryIdentityError);
  });

  test("anonymous default remains available", () => {
    expect(anonymousMemoryPrincipal("session").scopes).toEqual(["project", "team"]);
  });
});
```

Add a session-provider test that constructs `createSessionProvider` with a member principal and an authority whose `assertCurrent` throws on the second request. Use a fake transport that captures request count; the first request may complete, the second must reject before transport is called.

- [ ] **Step 2: Run RED**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/memory-main-principal.test.ts tests/session-provider.test.ts --maxWorkers=2`
Expected: FAIL because run/provider/loop do not accept or enforce the principal.

- [ ] **Step 3: Implement frozen per-run principal and forwarding**

Add the optional fields to `RunOptions` and `RunOverrides`. At the first line of `runAgent`, before tool installation, settings/provider work or log mutation, freeze the principal. If a session run has no explicit principal, read its existing log with `replay` and `sessionMetaPatch`; a non-empty effective `member` patch without `memoryPrincipal`/`memoryAuthority` throws `invalid_principal` instead of becoming anonymous:

```ts
let memoryPrincipal = opts.memoryPrincipal ?? anonymousMemoryPrincipal("session");
if (opts.memoryPrincipal === undefined && opts.sessionId !== undefined) {
  const events = await replay(opts.logPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [] as AgentEvent[];
    throw error;
  });
  if ((sessionMetaPatch(events).member ?? "") !== "") {
    if (opts.memoryAuthority === undefined) throw new MemoryIdentityError("invalid_principal");
    memoryPrincipal = await opts.memoryAuthority.resolveSession(events);
  }
}
if (memoryPrincipal.kind === "member" && opts.memoryAuthority === undefined) {
  throw new MemoryIdentityError("invalid_principal");
}
if (opts.memoryAuthority !== undefined) await opts.memoryAuthority.assertCurrent(memoryPrincipal);
```

Use `memoryPrincipal` and `opts.memoryAuthority` for every `buildSessionOrchestrator`, `runLoop`, reflection provider, main provider and both distill provider constructions. In `runValidatedRequest`, forward both override fields into every goal continuation `runAgent` call; never derive them from `req`.

Add both fields to `SessionProviderOptions` and the `createSessionProvider` options object. `createProvider` forwards them. In `createSessionProvider`, default an absent principal to anonymous session; a member principal without authority throws `MemoryIdentityError("invalid_principal")`. Call `authority.assertCurrent(principal)` at the start of every request assembly, before `transport`; then pass the same principal/authority to `buildMemoryInjectionSafe` instead of `scopesForAgent(undefined)`.

Add both fields to `LoopOptions` and `ToolContext`; replace the old `agentId` memory-authorization comment with an attribution-only comment. In the loop tool-context object, forward them only when defined. `agentId` remains attribution/hook data and is not consulted for memory authorization.

- [ ] **Step 4: Run GREEN**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/memory-main-principal.test.ts tests/session-provider.test.ts tests/loop.test.ts tests/remember-member-scope.test.ts --maxWorkers=2`
Expected: PASS; a revoked member cannot start a run or send the next provider request.

- [ ] **Step 5: Commit only if separately authorized**

```bash
git add src/main/agent-runner.ts src/main/provider-assembly.ts src/agent/session-provider.ts src/agent/loop.ts src/tools/base.ts tests/memory-main-principal.test.ts tests/session-provider.test.ts
git commit -m "feat(agent): carry one memory principal through main runs"
```

---

### Task 6: worker 主体、编排器与恢复路径

**Files:**
- Modify: `src/agent/orchestrator-types.ts:219-331`
- Modify: `src/agent/orchestrator.ts:1272-1274,1309-1319`
- Modify: `src/agent/worker-prompt.ts:34-70`
- Modify: `src/main/session-assembly.ts:38-60,100-120,153,210-225`
- Modify: `src/main/agent-runner.ts:239-250,1339-1354`
- Modify: `apps/desktop/src/main/kernel-host.ts:47-55,389`
- Test: `tests/team-identity.test.ts`
- Test: `tests/worker-memory-principal.test.ts`
- Test: `tests/recovery-parent-mode.test.ts`

**Interfaces:**
- Consumes: `MemoryAuthority`, `MemoryPrincipal`, `MemoryIdentityError`, `anonymousMemoryPrincipal`.
- Produces:
  - `OrchestratorOptions.memoryAuthority?: MemoryAuthority`.
  - `buildSessionOrchestrator` argument `memoryAuthority?: MemoryAuthority`.
  - `SessionAssemblyDeps.memoryAuthority: () => MemoryAuthority | null`.
  - `setRecoveryMemoryAuthority(authority: MemoryAuthority | null): void`.
  - `buildWorkerSystemMessages(..., memory: { principal: MemoryPrincipal; authority?: MemoryAuthority })`.

- [ ] **Step 1: Write failing worker/recovery tests**

```ts
import { describe, expect, test } from "vitest";
import { memberMemoryPrincipal, MemoryIdentityError, type MemoryAuthority } from "../src/agent/memory/principal";
import { buildWorkerSystemMessages } from "../src/agent/worker-prompt";

describe("worker memory principal", () => {
  test("member worker without authority fails closed", async () => {
    await expect(buildWorkerSystemMessages(
      { task: "t", context: {}, mode: "read" }, "/tmp", "", "",
      { principal: memberMemoryPrincipal("m1", "11111111-1111-4111-8111-111111111111", "worker") },
    )).rejects.toBeInstanceOf(MemoryIdentityError);
  });

  test("anonymous worker uses anonymous scopes", async () => {
    const authority: MemoryAuthority = {
      resolveSession: async () => memberMemoryPrincipal("m1", "11111111-1111-4111-8111-111111111111", "session"),
      resolveAgent: async () => memberMemoryPrincipal("m1", "11111111-1111-4111-8111-111111111111", "worker"),
      assertCurrent: async () => {},
      withMemberLock: async (_id, fn) => fn(),
    };
    const messages = await buildWorkerSystemMessages(
      { task: "t", context: {}, mode: "read" }, "/tmp", "", "",
      { principal: (await import("../src/agent/memory/principal")).anonymousMemoryPrincipal("worker"), authority },
    );
    expect(messages.length).toBeGreaterThan(0);
  });
});
```

Update `tests/team-identity.test.ts` to pass an explicit member principal with generation instead of `"member:m1"`. Add a recovery test where the session has a member patch but no injected authority; `ensureSessionOrchestrator` must reject with `invalid_principal` rather than build an anonymous orchestrator.

- [ ] **Step 2: Run RED**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/worker-memory-principal.test.ts tests/team-identity.test.ts tests/recovery-parent-mode.test.ts --maxWorkers=2`
Expected: FAIL because workers still derive scopes from `agentId` and recovery has no identity gate.

- [ ] **Step 3: Resolve worker principal at the trusted orchestrator boundary**

Add `memoryAuthority` to `OrchestratorOptions`. Before building worker system messages, resolve the principal with an explicit member fail-closed branch:

```ts
let principal: MemoryPrincipal;
if (w.agentId.startsWith("member:")) {
  if (this.opts.memoryAuthority === undefined) throw new MemoryIdentityError("invalid_principal");
  principal = await this.opts.memoryAuthority.resolveAgent(w.agentId);
} else {
  principal = anonymousMemoryPrincipal("worker");
}
```

Pass `{ principal, ...(this.opts.memoryAuthority ? { authority: this.opts.memoryAuthority } : {}) }` to `buildWorkerSystemMessages`, and pass `memoryPrincipal: principal` plus optional `memoryAuthority` to `runLoop`.

Replace the final `agentId?: string` parameter in `buildWorkerSystemMessages` with `memory: { principal: MemoryPrincipal; authority?: MemoryAuthority } = { principal: anonymousMemoryPrincipal("worker") }`. Its memory injection call uses only `principal`/`authority`; remove `scopesForAgent` and `memberIdOf` imports. If a member principal has no authority, throw `MemoryIdentityError("invalid_principal")`.

Add `memoryAuthority` to `buildSessionOrchestrator` arguments and forward it into `new Orchestrator`. Add `memoryAuthority: () => MemoryAuthority | null` to `SessionAssemblyDeps`. In `agent-runner.ts`, add a module-level `recoveryMemoryAuthority` plus exported `setRecoveryMemoryAuthority(authority: MemoryAuthority | null)`; inject a live getter into `setSessionAssemblyDeps`. `kernel-host.ts` calls the setter with its host-owned authority immediately after creating it, so restart recovery can resolve the current session before any new run. In `buildRecoveredOrchestrator`, read events once, call `D().memoryAuthority()?.resolveSession(events)`; if the effective patch names a member and no authority exists, throw `invalid_principal`. Pass the resolved authority into `buildSessionOrchestrator`. `runAgent` forwards `opts.memoryAuthority` at its construction call.

- [ ] **Step 4: Run GREEN**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/worker-memory-principal.test.ts tests/team-identity.test.ts tests/recovery-parent-mode.test.ts tests/orchestrator-construction-sites.test.ts --maxWorkers=2`
Expected: PASS; member workers use the authority, anonymous workers remain anonymous, recovery fails closed.

- [ ] **Step 5: Commit only if separately authorized**

```bash
git add src/agent/orchestrator-types.ts src/agent/orchestrator.ts src/agent/worker-prompt.ts src/main/session-assembly.ts src/main/agent-runner.ts apps/desktop/src/main/kernel-host.ts tests/worker-memory-principal.test.ts tests/team-identity.test.ts tests/recovery-parent-mode.test.ts
git commit -m "feat(agent): bind worker and recovery memory to trusted principals"
```

---

### Task 7: 主体绑定的成员写入

**Files:**
- Modify: `src/tools/remember.ts:10-25,98-106,136-165`
- Modify: `src/agent/memory/store.ts` (member write resolver from Task 1)
- Test: `tests/memory-identity-write.test.ts`
- Test: `tests/remember-member-scope.test.ts`

**Interfaces:**
- Consumes: `MemoryPrincipal`, `MemoryAuthority`, `MemoryIdentityError`, `memberMemoryWriteDir`.
- Produces: `remember.scope=member` accepts only a trusted member principal and writes only its current generation directory.

- [ ] **Step 1: Write failing write tests**

```ts
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { remember } from "../src/tools/remember";
import { anonymousMemoryPrincipal, memberMemoryPrincipal, MemoryIdentityError, type MemoryAuthority } from "../src/agent/memory/principal";

const generation = "11111111-1111-4111-8111-111111111111";

describe("member remember identity", () => {
  test("forged agentId cannot authorize member write", async () => {
    await expect(remember.run({ scope: "member", kind: "memory", type: "user", topic: "x", content: "secret" }, {
      workspace: "/tmp", agentId: "member:m1",
    })).rejects.toBeInstanceOf(MemoryIdentityError);
  });

  test("member principal writes only its generation", async () => {
    const home = await mkdtemp(join(tmpdir(), "member-write-"));
    process.env.M2D_MEMORY_HOME = home;
    const principal = memberMemoryPrincipal("m1", generation, "session");
    const authority: MemoryAuthority = {
      resolveSession: async () => principal,
      resolveAgent: async () => principal,
      assertCurrent: async () => {},
      withMemberLock: async (_id, fn) => fn(),
    };
    const result = await remember.run({ scope: "member", kind: "memory", type: "user", topic: "x", content: "safe" }, {
      workspace: "/tmp", memoryPrincipal: principal, memoryAuthority: authority,
    });
    expect(result.ok).toBe(true);
    expect(await readFile(join(home, "members", "m1", "generations", generation, "x.md"), "utf8")).toContain("safe");
  });

  test("anonymous principal cannot write member scope", async () => {
    await expect(remember.run({ scope: "member", kind: "memory", type: "user", topic: "x", content: "safe" }, {
      workspace: "/tmp", memoryPrincipal: anonymousMemoryPrincipal("session"),
    })).rejects.toBeInstanceOf(MemoryIdentityError);
  });
});
```

- [ ] **Step 2: Run RED**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/memory-identity-write.test.ts tests/remember-member-scope.test.ts --maxWorkers=2`
Expected: FAIL because `agentId` still authorizes writes and generation is ignored.

- [ ] **Step 3: Implement locked, revalidated member writes**

Remove `memberIdOf`/`memberMemoryDir` imports from `remember.ts`; import `MemoryIdentityError` and `memberMemoryWriteDir`. For `scope === "member"`, require `ctx.memoryPrincipal?.kind === "member"`, `ctx.memoryAuthority`, and source `"session"` or `"worker"`; otherwise throw `MemoryIdentityError("invalid_principal")`.

Resolve the directory and perform append/replace inside the authority lock:

```ts
const writeMember = async (write: (dir: string) => Promise<ToolResult>): Promise<ToolResult> => {
  const principal = ctx.memoryPrincipal;
  const authority = ctx.memoryAuthority;
  if (principal?.kind !== "member" || authority === undefined) throw new MemoryIdentityError("invalid_principal");
  return authority.withMemberLock(principal.memberId, async () => {
    await authority.assertCurrent(principal);
    const dir = await memberMemoryWriteDir(globalMemoryDir(), principal.memberId, principal.memoryGeneration);
    return write(dir);
  });
};
```

Use `writeMember` for both append and replace. Keep project/global branches and their approval wrappers unchanged. Output may name the member id but never the full path or generation.

- [ ] **Step 4: Run GREEN**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/memory-identity-write.test.ts tests/remember-member-scope.test.ts tests/worker-remember-scope.test.ts --maxWorkers=2`
Expected: PASS; forged attribution has no authority and the file lands only in the current generation.

- [ ] **Step 5: Commit only if separately authorized**

```bash
git add src/tools/remember.ts src/agent/memory/store.ts tests/memory-identity-write.test.ts tests/remember-member-scope.test.ts
git commit -m "fix(memory): authorize member writes by trusted generation"
```

---

### Task 8: 主体绑定的沉淀、巩固与延迟强度落账

**Files:**
- Modify: `src/agent/memory/inject.ts:194-385,524-675`
- Modify: `src/agent/memory/distill.ts:20-28,57-86,261-415`
- Modify: `src/agent/memory/consolidate.ts:141-154`
- Modify: `src/main/agent-runner.ts:1822-1850`
- Test: `tests/memory-identity-distill.test.ts`
- Test: `tests/memory-identity-injection.test.ts`
- Test: `tests/memory-consolidation.test.ts`

**Interfaces:**
- Consumes: `MemoryPrincipal`, `MemoryAuthority`, `MemoryIdentityError`, `memberMemoryDir`, `memberMemoryWriteDir`.
- Produces:
  - `DistillOptions.memoryPrincipal?: MemoryPrincipal`, `DistillOptions.memoryAuthority?: MemoryAuthority`.
  - `distillInstructionFor(principal: MemoryPrincipal): string`.
  - `consolidationDigest` accepts scope `"project" | "global" | "member"`.
  - Pending RECALL entries carry `{ dir, topic, principal?, authority? }`.

- [ ] **Step 1: Write failing distill/stat/consolidation tests**

```ts
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runSessionEndDistill } from "../src/agent/memory/distill";
import { buildMemoryInjection, flushRecallHits } from "../src/agent/memory/inject";
import { memberMemoryDir } from "../src/agent/memory/scope";
import { memberMemoryPrincipal, MemoryIdentityError, type MemoryAuthority } from "../src/agent/memory/principal";
import { createEventLog } from "../src/events";

const generation = "11111111-1111-4111-8111-111111111111";

describe("member distill and delayed stats", () => {
  test("member distill can write member scope and anonymous cannot", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "member-distill-"));
    const home = await mkdtemp(join(tmpdir(), "member-distill-home-"));
    process.env.M2D_MEMORY_HOME = home;
    const logPath = join(workspace, "s.jsonl");
    const log = createEventLog(logPath);
    await log.append({ type: "user_message", content: "remember this" });
    await log.append({ type: "assistant_message", content: "ok" });
    const principal = memberMemoryPrincipal("m1", generation, "session");
    const authority: MemoryAuthority = {
      resolveSession: async () => principal,
      resolveAgent: async () => principal,
      assertCurrent: async () => {},
      withMemberLock: async (_id, fn) => fn(),
    };
    const outcome = await runSessionEndDistill({
      enabled: true, logPath, workspace, memoryPrincipal: principal, memoryAuthority: authority,
      provider: { async *stream() { yield { type: "tool_call", id: "m", name: "remember", args: { scope: "member", kind: "memory", type: "user", topic: "x", content: "member note" } }; } },
      rememberTool: (await import("../src/tools/remember")).remember,
      emit: async () => {},
    });
    expect(outcome.kind).toBe("saved");
    expect(await readFile(join(home, "members", "m1", "generations", generation, "x.md"), "utf8")).toContain("member note");
    const anonymous = await runSessionEndDistill({
      enabled: true, logPath, workspace,
      provider: { async *stream() { yield { type: "tool_call", id: "a", name: "remember", args: { scope: "member", kind: "memory", type: "user", topic: "anon", content: "must not write" } }; } },
      rememberTool: (await import("../src/tools/remember")).remember,
      emit: async () => {},
    });
    expect(anonymous.kind).toBe("no_content");
    await expect(readFile(join(home, "members", "m1", "generations", generation, "anon.md"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("revoked pending RECALL hit is discarded before stats write", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "member-stat-ws-"));
    const home = await mkdtemp(join(tmpdir(), "member-stat-home-"));
    process.env.M2D_MEMORY_HOME = home;
    const dir = join(home, "members", "m1", "generations", generation);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "MEMORY.md"), "- x · user · 2026-01-01 · alpha\n");
    await writeFile(join(dir, "x.md"), "alpha");
    const principal = memberMemoryPrincipal("m1", generation, "session");
    let removed = false;
    const authority: MemoryAuthority = {
      resolveSession: async () => principal,
      resolveAgent: async () => principal,
      assertCurrent: async () => { if (removed) throw new MemoryIdentityError("member_removed"); },
      withMemberLock: async (_id, fn) => fn(),
    };
    await buildMemoryInjection({ workspace, queryText: "alpha", principal, authority });
    removed = true;
    await flushRecallHits();
    await expect(readFile(join(dir, "memory-stats.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
```

Add these two exact regressions to the same file:

```ts
test("revocation during embedding discards the whole batch", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "member-embed-ws-"));
  const home = await mkdtemp(join(tmpdir(), "member-embed-home-"));
  process.env.M2D_MEMORY_HOME = home;
  const dir = memberMemoryDir(home, "m1", generation);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "MEMORY.md"), "- x · user · 2026-01-01 · alpha\n");
  await writeFile(join(dir, "x.md"), "MEMBER_EMBED_CANARY");
  const principal = memberMemoryPrincipal("m1", generation, "session");
  let revoked = false;
  const authority: MemoryAuthority = {
    resolveSession: async () => principal,
    resolveAgent: async () => principal,
    assertCurrent: async () => { if (revoked) throw new MemoryIdentityError("member_removed"); },
    withMemberLock: async (_id, fn) => fn(),
  };
  await expect(buildMemoryInjection({
    workspace,
    queryText: "alpha",
    principal,
    authority,
    embedding: { provider: { id: "revoke-after-embed", embed: async () => { revoked = true; return [[1, 0], [1, 0]]; } } },
  })).rejects.toBeInstanceOf(MemoryIdentityError);
});

test("remove and member write have only legal serial orders", async () => {
  const home = await mkdtemp(join(tmpdir(), "member-lock-home-"));
  process.env.M2D_MEMORY_HOME = home;
  const principal = memberMemoryPrincipal("m1", generation, "session");
  let lockCalls = 0;
  const authority: MemoryAuthority = {
    resolveSession: async () => principal,
    resolveAgent: async () => principal,
    assertCurrent: async () => {},
    withMemberLock: async (_id, fn) => { lockCalls += 1; return fn(); },
  };
  await (await import("../src/tools/remember")).remember.run({
    scope: "member", kind: "memory", type: "user", topic: "locked", content: "safe",
  }, { workspace: home, memoryPrincipal: principal, memoryAuthority: authority });
  expect(lockCalls).toBe(1);
});
```

Add the consolidation regression with this body:

```ts
test("only the current member generation is consolidated", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "member-consolidate-ws-"));
  const home = await mkdtemp(join(tmpdir(), "member-consolidate-home-"));
  process.env.M2D_MEMORY_HOME = home;
  const current = memberMemoryDir(home, "m1", generation);
  const old = memberMemoryDir(home, "m1", "22222222-2222-4222-8222-222222222222");
  await mkdir(current, { recursive: true });
  await mkdir(old, { recursive: true });
  await writeFile(join(current, "current.md"), "current");
  await writeFile(join(old, "old.md"), "old");
  const logPath = join(workspace, "s.jsonl");
  const log = createEventLog(logPath);
  await log.append({ type: "user_message", content: "remember this" });
  await log.append({ type: "assistant_message", content: "ok" });
  const principal = memberMemoryPrincipal("m1", generation, "session");
  const authority: MemoryAuthority = {
    resolveSession: async () => principal,
    resolveAgent: async () => principal,
    assertCurrent: async () => {},
    withMemberLock: async (_id, fn) => fn(),
  };
  await runSessionEndDistill({
    enabled: true, logPath, workspace, memoryPrincipal: principal, memoryAuthority: authority,
    provider: { async *stream() { yield { type: "assistant_message", content: "无" }; } },
    rememberTool: (await import("../src/tools/remember")).remember,
    emit: async () => {},
  });
  expect(await readFile(join(current, "memory-stats.json"), "utf8")).toContain("current");
  await expect(readFile(join(old, "memory-stats.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
});
```

- [ ] **Step 2: Run RED**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/memory-identity-distill.test.ts tests/memory-identity-injection.test.ts tests/memory-consolidation.test.ts --maxWorkers=2`
Expected: FAIL because distill has no principal, member consolidation is absent and pending hits have no identity.

- [ ] **Step 3: Implement principal-bound distill and consolidation**

Add the two optional fields to `DistillOptions`. At function entry, default absent principal to anonymous session; a member principal without authority throws `invalid_principal`. Revalidate before replay, before deterministic writes, before provider construction/stream, after the provider yields a tool call, and immediately before `rememberTool.run`.

Replace the static instruction with `distillInstructionFor(principal)`. Anonymous text lists only `project|global`; member text lists `project|global|member` and states that `member` means the current member's private generation. Keep all existing skip/security sentences.

Build the tool context as:

```ts
const ctx: ToolContext = {
  workspace: opts.workspace,
  signal: opts.signal,
  ...(opts.memoryPrincipal ? { memoryPrincipal: opts.memoryPrincipal } : {}),
  ...(opts.memoryAuthority ? { memoryAuthority: opts.memoryAuthority } : {}),
};
```

Keep global merged approval unchanged. Project and member writes use `DISTILL_GATE.auto`; an anonymous caller requesting member scope still reaches `remember` and is rejected by the trusted identity check. In the inner tool catch, emit the paired failure and rethrow `MemoryIdentityError` so the outer catch returns `failed` and no later provider output is consumed.

Extend the consolidation loop to `["project", "global", "member"]`. Skip member unless the principal is member. For member, resolve `memberMemoryDir(globalMemoryDir(), id, generation)` and run the entire `consolidateMemoryDir` inside `authority.withMemberLock`, with `assertCurrent` before consolidation. Extend `consolidationDigest` scope union and label member as `成员私有层`; its guidance must only name scopes writable by the current principal.

- [ ] **Step 4: Implement locked member reads and principal-bound RECALL stats**

In `buildMemoryInjection`, derive `scopes` from the principal and define exact layer gates:

```ts
const principal = opts.principal ?? anonymousMemoryPrincipal("session");
const scopes = memoryScopesOf(principal);
const readProject = scopeAllowed("project", scopes);
const readTeam = scopeAllowed("team", scopes);
const readMember = scopeAllowed("member", scopes) && principal.kind === "member";
```

Every project/team read is conditional on its gate. Resolve the member directory only from `opts.principal.memberId` and `opts.principal.memoryGeneration`. Perform member index/stats/body disk reads inside `authority.withMemberLock`, but release the lock before `selectRecallHybrid` calls the embedder. After embedding returns, execute this exact revalidation before building recall lines:

```ts
if (args.authority !== undefined && args.principal !== undefined) await args.authority.assertCurrent(args.principal);
```

Change pending hits to records carrying principal/authority. `recordRecallHitsForSurvivors` receives them; project/team records may omit them. `flushRecallHits` groups by directory, and for member records does:

```ts
await authority.withMemberLock(principal.memberId, async () => {
  await authority.assertCurrent(principal);
  await updateStats(dir, async (stats) => {
    for (const topic of topics) stats[topic] = bumpStat(stats[topic] ?? null, topic, nowISO);
    return { value: undefined, next: stats };
  });
});
```

A `MemoryIdentityError` in this path discards that member batch without warning or write; other IO errors retain the existing warn behavior. Include survived member topics in `MemoryInjection.recall`. After all sanitization and budget work, immediately before constructing the return value, call `authority.assertCurrent(principal)` again when both are present; this closes revocation during external-reference approval or other post-read waits.

- [ ] **Step 5: Run GREEN**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/memory-identity-distill.test.ts tests/memory-identity-injection.test.ts tests/memory-consolidation.test.ts tests/memory-runner.test.ts tests/memory-strength.test.ts --maxWorkers=2`
Expected: PASS; revoked delayed hits write nothing, current generation consolidates, old generations remain untouched.

- [ ] **Step 6: Commit only if separately authorized**

```bash
git add src/agent/memory/inject.ts src/agent/memory/distill.ts src/agent/memory/consolidate.ts src/main/agent-runner.ts tests/memory-identity-distill.test.ts tests/memory-identity-injection.test.ts tests/memory-consolidation.test.ts
git commit -m "fix(memory): bind distillation consolidation and recall stats to identity"
```

---

### Task 9: 当前世代记忆面板与真实索引计数

**Files:**
- Modify: `apps/desktop/src/main/memory-panel.ts`
- Modify: `apps/desktop/src/main/index.ts:964-977`
- Test: `apps/desktop/tests/memory-generation-panel.test.ts`
- Test: `apps/desktop/tests/memory-panel.test.ts`

**Interfaces:**
- Consumes: `MEMORY_INDEX`, `MEMORY_STATS_FILE`, `memberMemoryDir`, `MemberProfile.memoryGeneration`.
- Produces: `memoryPanelFor({ projectDir, teamDir, memoryHome, members: readonly { id; memoryGeneration? }[] })`.

- [ ] **Step 1: Write failing panel tests**

```ts
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { memoryPanelFor } from "../src/main/memory-panel";

describe("generation-aware memory panel", () => {
  test("index and stats are not topics and only current generation is counted", async () => {
    const root = await mkdtemp(join(tmpdir(), "memory-panel-"));
    const projectDir = join(root, "project");
    const teamDir = join(root, "team");
    const current = join(root, "members", "m1", "generations", "11111111-1111-4111-8111-111111111111");
    const old = join(root, "members", "m1", "generations", "22222222-2222-4222-8222-222222222222");
    await mkdir(projectDir, { recursive: true });
    await mkdir(teamDir, { recursive: true });
    await mkdir(current, { recursive: true });
    await mkdir(old, { recursive: true });
    await writeFile(join(projectDir, "MEMORY.md"), "- p · project · 2026-01-01 · p\n");
    await writeFile(join(projectDir, "p.md"), "p");
    await writeFile(join(current, "MEMORY.md"), "- c · user · 2026-01-01 · c\n");
    await writeFile(join(current, "c.md"), "c");
    await writeFile(join(current, "memory-stats.json"), "{}");
    await writeFile(join(old, "old.md"), "old");
    const view = await memoryPanelFor({
      projectDir, teamDir, memoryHome: root,
      members: [{ id: "m1", memoryGeneration: "11111111-1111-4111-8111-111111111111" }],
    });
    expect(view.rows.find((r) => r.scope === "project")?.topics).toBe(1);
    expect(view.rows.find((r) => r.scope === "member")?.topics).toBe(1);
  });
});
```

- [ ] **Step 2: Run RED**

Run: `pnpm --filter cairn-desktop test -- --run tests/memory-generation-panel.test.ts tests/memory-panel.test.ts --maxWorkers=2`
Expected: FAIL because the panel counts `MEMORY.md` and resolves only the legacy member directory.

- [ ] **Step 3: Implement current-generation panel stats**

Delete `MEMORY_INDEX_FILE`. Import `MEMORY_INDEX` and `MEMORY_STATS_FILE` from store and filter names with:

```ts
const topics = names.filter((name) => name.endsWith(".md") && name !== MEMORY_INDEX && name !== MEMORY_STATS_FILE);
```

Change `memoryPanelFor` to accept `memoryHome` and `members`, and resolve each active member with `memberMemoryDir(input.memoryHome, member.id, member.memoryGeneration)`. Legacy members omit generation and resolve the old directory. Update the IPC handler to pass `roster.members.map(({ id, memoryGeneration }) => ({ id, ...(memoryGeneration ? { memoryGeneration } : {}) }))`; removed members are already absent from the active roster. Do not expose old generation paths or contents.

- [ ] **Step 4: Run GREEN**

Run: `pnpm --filter cairn-desktop test -- --run tests/memory-generation-panel.test.ts tests/memory-panel.test.ts tests/memory-pane-body-index.test.ts --maxWorkers=2`
Expected: PASS; real `MEMORY.md` and stats are excluded and old generations are not counted.

- [ ] **Step 5: Commit only if separately authorized**

```bash
git add apps/desktop/src/main/memory-panel.ts apps/desktop/src/main/index.ts apps/desktop/tests/memory-generation-panel.test.ts apps/desktop/tests/memory-panel.test.ts
git commit -m "fix(desktop): count only current-generation memory topics"
```

---

### Task 10: 真实入口回归与九个变异锚点

**Files:**
- Create: `tests/memory-identity-e2e.test.ts`
- Modify: `tests/memory-identity-injection.test.ts`, `tests/memory-identity-write.test.ts`, `tests/memory-identity-distill.test.ts`
- Modify: `apps/desktop/tests/memory-authority.test.ts`, `apps/desktop/tests/memory-generation-panel.test.ts`
- Modify: `scripts/lib/mutations/agent-runtime.mjs`
- Modify: `scripts/lib/mutations/main.mjs`

**Interfaces:**
- Consumes: all interfaces produced by Tasks 1-9.
- Produces: end-to-end evidence for dispatch → JSONL → authority → provider wire, member write → remove → restore, and nine mutation anchors.

- [ ] **Step 1: Write the real-file lifecycle regression**

```ts
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { memberLifecyclePatch, appendTeamPatch, teamLogPath } from "../apps/desktop/src/main/team-store";
import { createMemoryAuthority } from "../apps/desktop/src/main/memory-authority";
import { remember } from "../src/tools/remember";

describe("member memory lifecycle on real files", () => {
  test("remove preserves memory and same-name restore starts empty", async () => {
    const userData = await mkdtemp(join(tmpdir(), "member-lifecycle-"));
    const home = join(userData, "memory");
    process.env.M2D_MEMORY_HOME = home;
    const path = teamLogPath(userData);
    const create = memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } });
    await appendTeamPatch(path, create);
    const authority = createMemoryAuthority({ teamLogPath: path, memoryHome: home });
    const first = await authority.resolveAgent("member:m1");
    if (first.kind !== "member") throw new Error("expected member");
    await remember.run({ scope: "member", kind: "memory", type: "user", topic: "old", content: "keep" }, {
      workspace: userData, memoryPrincipal: first, memoryAuthority: authority,
    });
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "remove" }));
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "restore" }));
    const restored = await authority.resolveAgent("member:m1");
    if (restored.kind !== "member") throw new Error("expected restored member");
    expect(restored.memoryGeneration).not.toBe(first.memoryGeneration);
    expect(await readFile(join(home, "members", "m1", "generations", first.memoryGeneration, "old.md"), "utf8")).toContain("keep");
    await expect(readFile(join(home, "members", "m1", "generations", restored.memoryGeneration, "old.md"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
```

- [ ] **Step 2: Write the provider-wire regression**

Create a session JSONL with `session_meta_update.patch.member = "m1"`, resolve it through `createMemoryAuthority`, seed a current-generation topic containing `MEMBER_WIRE_CANARY`, and use this fake transport shape:

```ts
const wire: string[] = [];
const transport: SessionTransport = async function* (messages) {
  wire.push(messages.map((message) => typeof message.content === "string" ? message.content : "").join("\n"));
  yield { type: "assistant_message", content: "ok" };
};
const provider = createSessionProvider(logPath, {
  workspace, map: false, transport, memoryPrincipal: principal, memoryAuthority: authority,
});
for await (const _output of provider.stream([{ role: "user", content: "alpha" }], [])) { /* drain */ }
expect(wire.join("\n")).toContain("MEMBER_WIRE_CANARY");
```

Repeat with `anonymousMemoryPrincipal("session")` and assert its captured wire does not contain the canary. Add this kernel-host regression; it succeeds only if the extra request property is ignored because no `m1` exists in the team log:

```ts
const created = await host.createSession();
const result = await host.run({ message: "demo", mode: "default", sessionId: created.id, member: "m1" } as never);
expect(result.ok, JSON.stringify(result)).toBe(true);
```

- [ ] **Step 3: Run RED**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/memory-identity-e2e.test.ts --maxWorkers=2`
Expected: FAIL until all prior wiring is present; if it passes, the test is not exercising the member generation path and must be corrected before proceeding.

- [ ] **Step 4: Add the nine mutation anchors**

Append the first seven entries to `agent-runtime.mjs` and the two desktop entries to `main.mjs`, with the exact test titles used by the new tests:

```js
{
  id: "memory-hybrid-skips-prefilter",
  src: "src/agent/memory/semantic.ts",
  test: "tests/memory-hybrid.test.ts",
  desc: "hybrid 绕过作用域前置过滤，未授权正文仍进入 embedding 与排序",
  apply: (s) => s.replace("const visible = filterByScope(candidates, opts.scopes);", "const visible = candidates;"),
  expectFail: "private candidates never reach lexical scoring or embedding",
},
{
  id: "memory-inject-reads-project-before-filter",
  src: "src/agent/memory/inject.ts",
  test: "tests/memory-identity-injection.test.ts",
  desc: "项目固定段在允许判定前读盘，未授权内容仍可能被读取",
  apply: (s) => s.replace('const readProject = scopeAllowed("project", scopes);', "const readProject = true;"),
  expectFail: "anonymous injection never reads project fixed sections",
},
{
  id: "memory-member-dir-ignores-generation",
  src: "src/agent/memory/scope.ts",
  test: "tests/memory-generation.test.ts",
  desc: "成员目录忽略世代，同名恢复重新继承旧记忆",
  apply: (s) => s.replace('return memoryGeneration === "legacy" ? base : join(base, "generations", memoryGeneration);', "return base;"),
  expectFail: "new generations are isolated",
},
{
  id: "memory-safe-wrapper-swallows-identity",
  src: "src/agent/memory/inject.ts",
  test: "tests/memory-identity-injection.test.ts",
  desc: "safe wrapper 把身份撤销折成普通记忆不可用，调用方继续运行",
  apply: (s) => s.replace("if (err instanceof MemoryIdentityError) throw err;", "if (false) throw err;"),
  expectFail: "identity revocation escapes the safe wrapper",
},
{
  id: "memory-no-post-embed-revalidation",
  src: "src/agent/memory/inject.ts",
  test: "tests/memory-identity-injection.test.ts",
  desc: "embedding 等待期间成员被移除，返回后仍把整批候选注入",
  apply: (s) => s.replace("if (args.authority !== undefined && args.principal !== undefined) await args.authority.assertCurrent(args.principal);", "if (false) await args.authority?.assertCurrent(args.principal);"),
  expectFail: "revocation during embedding discards the whole batch",
},
{
  id: "memory-write-bypasses-member-lock",
  src: "src/tools/remember.ts",
  test: "tests/memory-identity-write.test.ts",
  desc: "成员写入绕过生命周期锁，移除可以插入检查与写盘之间",
  apply: (s) => s.replace("return authority.withMemberLock(principal.memberId, async () => {", "return Promise.resolve().then(async () => {"),
  expectFail: "remove and member write have only legal serial orders",
},
{
  id: "memory-delayed-stats-skip-revalidation",
  src: "src/agent/memory/inject.ts",
  test: "tests/memory-identity-distill.test.ts",
  desc: "延迟强度落账不复核主体，已撤销命中仍写旧世代账",
  apply: (s) => s.replace("await authority.withMemberLock(principal.memberId, async () => {\n    await authority.assertCurrent(principal);\n    await updateStats(dir,", "await authority.withMemberLock(principal.memberId, async () => {\n    // mutated: delayed stats skip identity revalidation\n    await updateStats(dir,"),
  expectFail: "revoked pending RECALL hit is discarded before stats write",
},
{
  id: "memory-restore-reuses-generation",
  src: "apps/desktop/src/main/team-store.ts",
  test: "apps/desktop/tests/team-member-lifecycle.test.ts",
  config: "apps/desktop/vitest.config.ts",
  desc: "同名恢复复用固定世代，第二次恢复仍继承第一次恢复的记忆",
  apply: (s) => s.replace('if (input.mode === "restore") return memberPatch(input.id, { removed: "0", memoryGeneration: randomUUID() });', 'if (input.mode === "restore") return memberPatch(input.id, { removed: "0", memoryGeneration: "11111111-1111-4111-8111-111111111111" });'),
  expectFail: "create and restore mint generations; edit and remove preserve them",
},
{
  id: "memory-panel-counts-index",
  src: "apps/desktop/src/main/memory-panel.ts",
  test: "apps/desktop/tests/memory-generation-panel.test.ts",
  config: "apps/desktop/vitest.config.ts",
  desc: "面板把真实 MEMORY.md 索引当主题，读数永远多一",
  apply: (s) => s.replace("name !== MEMORY_INDEX && name !== MEMORY_STATS_FILE", 'name !== "MEMORY_INDEX.md" && name !== MEMORY_STATS_FILE'),
  expectFail: "index and stats are not topics and only current generation is counted",
},
```

Add two tests with exact titles required by the anchors: `revocation during embedding discards the whole batch` and `remove and member write have only legal serial orders`. Strengthen the lifecycle test so two consecutive restores mint different generations; this makes the fixed-generation mutation fail for the right reason.

- [ ] **Step 5: Run focused GREEN and needle check**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/memory-identity-e2e.test.ts tests/memory-identity-injection.test.ts tests/memory-identity-write.test.ts tests/memory-identity-distill.test.ts --maxWorkers=2`
Run: `pnpm --filter cairn-desktop test -- --run tests/memory-authority.test.ts tests/memory-generation-panel.test.ts tests/team-member-lifecycle.test.ts --maxWorkers=2`
Run: `pnpm mutate-needles-check`
Expected: all focused tests PASS; every new anchor has a unique, present needle and an exact killer title.

- [ ] **Step 6: Commit only if separately authorized**

```bash
git add tests/memory-identity-e2e.test.ts tests/memory-identity-injection.test.ts tests/memory-identity-write.test.ts tests/memory-identity-distill.test.ts apps/desktop/tests/memory-authority.test.ts apps/desktop/tests/memory-generation-panel.test.ts scripts/lib/mutations/agent-runtime.mjs scripts/lib/mutations/main.mjs
git commit -m "test(memory): prove identity isolation with e2e and mutation anchors"
```

---

### Task 11: 全量验证、HEAD 认证与证据收口

**Files:**
- Modify: only files required to fix failures found by verification.
- Create: `outputs/memory-identity-isolation-2026-11-25/summary.json` (non-TS evidence only).

**Interfaces:**
- Consumes: completed Tasks 1-10.
- Produces: reproducible verification record with exact commands, concurrency, counts, failures/skips and commit SHA.

- [ ] **Step 1: Run focused core and desktop suites**

```bash
mkdir -p outputs/memory-identity-isolation-2026-11-25
pnpm exec vitest run --config tests/vitest.config.ts tests/memory-principal.test.ts tests/memory-generation.test.ts tests/team-memory-generation.test.ts tests/memory-hybrid.test.ts tests/memory-scope.test.ts tests/memory-identity-injection.test.ts tests/memory-main-principal.test.ts tests/worker-memory-principal.test.ts tests/team-identity.test.ts tests/memory-identity-write.test.ts tests/remember-member-scope.test.ts tests/memory-identity-distill.test.ts tests/memory-consolidation.test.ts tests/memory-identity-e2e.test.ts --maxWorkers=2 --reporter=json --outputFile=outputs/memory-identity-isolation-2026-11-25/focused-core.json
pnpm --filter cairn-desktop test -- --run tests/memory-authority.test.ts tests/team-member-lifecycle.test.ts tests/memory-generation-panel.test.ts tests/memory-panel.test.ts tests/team-dispatch.test.ts tests/kernel-host.test.ts --maxWorkers=2 --reporter=json --outputFile=../../outputs/memory-identity-isolation-2026-11-25/focused-desktop.json
```

Record actual selected/test/failed/skipped counts and `--maxWorkers=2`.

- [ ] **Step 2: Run static and documentation gates**

```bash
node --import tsx scripts/typecheck.ts
pnpm desktop-boundary-check
pnpm docs-check
pnpm evidence-typecheck-check
```

Any failure is fixed at its root; do not weaken assertions or skip the failing command.

- [ ] **Step 3: Run the full core suite with reproducible concurrency**

```bash
pnpm test:capped --reporter=json --outputFile=outputs/memory-identity-isolation-2026-11-25/full-core.json
```

Report the real count as `N/N at maxWorkers=2`; list every failure, skip and unverified item. A focused green does not substitute for this run.

- [ ] **Step 4: Run the full desktop suite**

```bash
pnpm --filter cairn-desktop test -- --reporter=json --outputFile=../../outputs/memory-identity-isolation-2026-11-25/full-desktop.json
```

Report actual counts and failures. This includes the desktop boundary check only if the package script says so; run the explicit boundary command from Step 2 regardless.

- [ ] **Step 5: Run full gates on the working tree**

```bash
pnpm gates
```

Record the gate manifest result and every skipped/unverified gate. Do not describe this as HEAD certification.

- [ ] **Step 6: Run targeted mutations after an authorized commit exists**

Only after the user separately authorizes commits and the completed change is committed, run:

```bash
pnpm mutate-verify memory-hybrid-skips-prefilter memory-inject-reads-project-before-filter memory-member-dir-ignores-generation memory-safe-wrapper-swallows-identity memory-no-post-embed-revalidation memory-write-bypasses-member-lock memory-delayed-stats-skip-revalidation memory-restore-reuses-generation memory-panel-counts-index
```

Expected: 9/9 killed, zero survived, zero no-effect, zero misattributed, zero vacuous. Record the measured commit SHA. If no commit is authorized, mark all nine as `unverified` rather than claiming mutation coverage.

- [ ] **Step 7: Run HEAD certification separately**

After the measured commit contains the change:

```bash
pnpm head-cert-check
```

Record the exact SHA and full result. If the known CDS upstream extractor issue blocks any gate, report it as blocked with the original error; do not hand-edit vendored tokens or call the run green.

- [ ] **Step 8: Write the non-TS evidence summary**

Generate `outputs/memory-identity-isolation-2026-11-25/summary.json` from the four Vitest JSON reports. Set `MEMORY_MEASURED_COMMIT`, `MEMORY_MUTATIONS_VERIFIED=1` and `MEMORY_HEAD_CERT` only when those steps actually ran; otherwise leave them unset/zero so the summary records `null`, `unverified` and `missing` rather than a false pass.

```bash
MEMORY_MEASURED_COMMIT="${MEMORY_MEASURED_COMMIT:-}" MEMORY_MUTATIONS_VERIFIED="${MEMORY_MUTATIONS_VERIFIED:-0}" MEMORY_HEAD_CERT="${MEMORY_HEAD_CERT:-missing}" node --input-type=module -e '
import { readFileSync, writeFileSync } from "node:fs";
const root = "outputs/memory-identity-isolation-2026-11-25";
const count = (name) => {
  const report = JSON.parse(readFileSync(`${root}/${name}.json`, "utf8"));
  return { selected: report.numTotalTests, passed: report.numPassedTests, failed: report.numFailedTests, skipped: report.numPendingTests };
};
const measuredCommit = process.env.MEMORY_MEASURED_COMMIT || null;
const mutationsVerified = process.env.MEMORY_MUTATIONS_VERIFIED === "1";
const summary = {
  date: "2026-11-25",
  baseline: "b158425f1ece35a5047ab2a53f0d12233778ebe9",
  measuredCommit,
  coverage: measuredCommit === null ? "working-tree" : "commit",
  focusedCore: { maxWorkers: 2, ...count("focused-core") },
  focusedDesktop: { maxWorkers: 2, ...count("focused-desktop") },
  fullCore: { maxWorkers: 2, ...count("full-core") },
  fullDesktop: count("full-desktop"),
  staticGates: { typecheck: "pass", desktopBoundary: "pass", docs: "pass", evidenceTypecheck: "pass", gates: "pass" },
  mutations: mutationsVerified ? { killed: 9, survived: 0, unverified: 0 } : { killed: 0, survived: 0, unverified: 9 },
  headCert: process.env.MEMORY_HEAD_CERT || "missing",
};
writeFileSync(`${root}/summary.json`, JSON.stringify(summary, null, 2) + "\n");
'
```

Do not run the generator if any preceding command failed. `missing` and `unverified` are not pass.

- [ ] **Step 9: Final self-review**

Re-read the spec acceptance matrix and point each row to a passing test or an explicit unverified item. Verify no `RunRequest.member`, renderer-supplied generation, new event kind, new IPC channel or model-visible generation parameter was introduced. Verify old generation files still exist after restore and no evidence file contains TypeScript source.

- [ ] **Step 10: Commit evidence only if separately authorized**

```bash
git add outputs/memory-identity-isolation-2026-11-25/summary.json
git commit -m "chore(evidence): record memory identity isolation verification"
```
