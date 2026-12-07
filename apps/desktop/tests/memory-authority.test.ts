import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createEventLog } from "../../../src/events";
import { globalMemoryDir } from "../../../src/agent/memory/store";
import { withMemberMemoryLock } from "../../../src/agent/memory/principal";
import { handleAgentRun } from "../../../src/main/agent-runner";
import { createSession } from "../../../src/main/sessions";
import { createKernelHost, type KernelHost } from "../src/main/kernel-host";
import { createMemoryAuthority } from "../src/main/memory-authority";
import {
  appendTeamPatch,
  memberLifecyclePatch,
  readTeamRecords,
  readTeamRecordsStrict,
  teamLogPath,
} from "../src/main/team-store";
import * as teamStore from "../src/main/team-store";

vi.mock("../../../src/main/agent-runner", async (original) => ({
  ...await original<typeof import("../../../src/main/agent-runner")>(),
  handleAgentRun: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../src/main/team-store", async (original) => {
  const actual = await original<typeof import("../src/main/team-store")>();
  return { ...actual, readTeamRecordsStrict: vi.fn(actual.readTeamRecordsStrict) };
});

const roots: string[] = [];
const hosts: KernelHost[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(hosts.splice(0).map((host) => host.orchestrationClose()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "memory-authority-"));
  roots.push(root);
  const path = teamLogPath(root);
  const authority = createMemoryAuthority({ teamLogPath: path, memoryHome: join(root, "memory") });
  return { root, path, authority };
}

const ownedBy = (member: string) => [{ type: "session_meta_update", patch: { member } } as never];

async function hostFixture() {
  const root = await mkdtemp(join(tmpdir(), "memory-kernel-host-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const userData = join(root, "userData");
  await mkdir(workspace, { recursive: true });
  await mkdir(userData, { recursive: true });
  await writeFile(join(userData, "settings.json"), JSON.stringify({ provider: "demo", model: "" }));
  const outbox: unknown[] = [];
  vi.mocked(handleAgentRun).mockReset();
  vi.mocked(handleAgentRun).mockResolvedValue({ ok: true });
  const host = createKernelHost({ workspaces: [workspace], activeWorkspace: workspace, userDataDir: userData, outbox: (_channel, payload) => outbox.push(payload) });
  hosts.push(host);
  return { host, root, workspace, teamPath: teamLogPath(userData), outbox };
}

async function sessionLog(workspace: string, id: string) {
  const root = join(workspace, ".agent", "sessions");
  const path = join(root, `${id}.jsonl`);
  const log = createEventLog(path);
  return { root, path, log };
}

async function appendRawTeamPatch(path: string, patch: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify({ type: "session_meta_update", patch })}\n`, "utf8");
}

describe("strict team record reading", () => {
  test("an absent team log is empty", async () => {
    const { path } = await fixture();
    await expect(readTeamRecordsStrict(path)).resolves.toEqual([]);
  });

  test("a malformed tail throws instead of becoming a partial roster", async () => {
    const { path } = await fixture();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    await writeFile(path, `${await readFile(path, "utf8")}{bad\n`, "utf8");
    await expect(readTeamRecordsStrict(path)).rejects.toThrow();
  });

  test("non-ENOENT read errors throw while the forgiving UI reader stays unchanged", async () => {
    const { path } = await fixture();
    await mkdir(path, { recursive: true });
    await expect(readTeamRecordsStrict(path)).rejects.toMatchObject({ code: "EISDIR" });
    await expect(readTeamRecords(path)).resolves.toEqual([]);
  });

  test.each([
    ["numeric", 7],
    ["null", null],
    ["array", ["private-capability"]],
  ])("a %s member patch value fails closed without leaking its contents", async (_kind, value) => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    await appendRawTeamPatch(path, { "member.m1.capabilities": value });
    const error = await readTeamRecordsStrict(path).then(() => undefined, (error: unknown) => error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain("private-capability");
    await expect(authority.resolveSession(ownedBy("m1"))).rejects.toMatchObject({ code: "invalid_principal" });
  });

  test.each([
    ["null", null],
    ["array", ["member.m1.name"]],
    ["string", "private-patch"],
    ["number", 7],
  ])("a %s patch container is rejected at the strict IO boundary", async (_kind, patch) => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    await appendRawTeamPatch(path, patch);
    await expect(readTeamRecordsStrict(path)).rejects.toThrow();
    await expect(authority.resolveSession(ownedBy("m1"))).rejects.toMatchObject({ code: "invalid_principal" });
  });
});

describe("desktop memory authority", () => {
  test("case-distinct member ids fail closed instead of aliasing private memory", async () => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "Foo", mode: "create", fields: { name: "Foo", role: "R" } }));
    await appendTeamPatch(path, memberLifecyclePatch({ id: "foo", mode: "create", fields: { name: "foo", role: "R" } }));
    await expect(authority.resolveSession(ownedBy("Foo"))).rejects.toMatchObject({ code: "invalid_principal" });
    await expect(authority.resolveSession(ownedBy("foo"))).rejects.toMatchObject({ code: "invalid_principal" });
  });

  test("a legacy case-variant memory directory blocks the sole matching profile", async () => {
    const { root, path, authority } = await fixture();
    await mkdir(join(root, "memory", "members", "Foo"), { recursive: true });
    await appendTeamPatch(path, memberLifecyclePatch({ id: "foo", mode: "create", fields: { name: "foo", role: "R" } }));
    await expect(authority.resolveSession(ownedBy("foo"))).rejects.toMatchObject({ code: "invalid_principal" });
  });

  test("session member patch resolves the active generation", async () => {
    const { path, authority } = await fixture();
    const patch = memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } });
    await appendTeamPatch(path, patch);
    const principal = await authority.resolveSession(ownedBy("m1"));
    expect(principal).toEqual({
      kind: "member",
      source: "session",
      memberId: "m1",
      memoryGeneration: patch["member.m1.memoryGeneration"],
      scopes: ["project", "team", "member"],
    });
    expect(await authority.resolveSession([{ type: "session_meta_update", patch: {} } as never])).toEqual({
      kind: "anonymous", source: "session", scopes: ["project", "team"],
    });
  });

  test("removed member fails closed and rewind can remove session ownership", async () => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    const member = await authority.resolveSession(ownedBy("m1"));
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "remove" }));
    await expect(authority.assertCurrent(member)).rejects.toMatchObject({ code: "member_removed" });
    const rewound = await authority.resolveSession([
      { type: "session_meta_update", patch: {} } as never,
      ...ownedBy("m1"),
      { type: "session_rewind", to_event_id: 1 } as never,
    ]);
    expect(rewound).toEqual({ kind: "anonymous", source: "session", scopes: ["project", "team"] });
  });

  test("restore rotates the generation and invalidates the old principal", async () => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    const old = await authority.resolveSession(ownedBy("m1"));
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "remove" }));
    const restored = memberLifecyclePatch({ id: "m1", mode: "restore" });
    await appendTeamPatch(path, restored);
    await expect(authority.assertCurrent(old)).rejects.toMatchObject({ code: "generation_mismatch" });
    const current = await authority.resolveSession(ownedBy("m1"));
    expect(current).toMatchObject({ kind: "member", memoryGeneration: restored["member.m1.memoryGeneration"] });
    await expect(authority.assertCurrent(current)).resolves.toBeUndefined();
  });

  test("a malformed removal after remove leaves the latest member state invalid", async () => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    const old = await authority.resolveSession(ownedBy("m1"));
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "remove" }));
    await appendTeamPatch(path, { "member.m1.removed": "yes" });
    await expect(authority.resolveSession(ownedBy("m1"))).rejects.toMatchObject({ code: "invalid_principal" });
    await expect(authority.assertCurrent(old)).rejects.toMatchObject({ code: "invalid_principal" });
  });

  test("a later role patch completes a name-only member as a legacy active profile", async () => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, { "member.m1.name": "M" });
    await appendTeamPatch(path, { "member.m1.role": "R" });
    const current = await authority.resolveSession(ownedBy("m1"));
    expect(current).toMatchObject({ kind: "member", memberId: "m1", memoryGeneration: "legacy" });
    await expect(authority.assertCurrent(current)).resolves.toBeUndefined();
  });

  test("a valid restore after a malformed removal activates a new generation", async () => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    const old = await authority.resolveSession(ownedBy("m1"));
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "remove" }));
    await appendTeamPatch(path, { "member.m1.removed": "yes" });
    const restored = memberLifecyclePatch({ id: "m1", mode: "restore" });
    await appendTeamPatch(path, restored);
    const current = await authority.resolveSession(ownedBy("m1"));
    expect(current).toMatchObject({ kind: "member", memoryGeneration: restored["member.m1.memoryGeneration"] });
    await expect(authority.assertCurrent(current)).resolves.toBeUndefined();
    await expect(authority.assertCurrent(old)).rejects.toMatchObject({ code: "generation_mismatch" });
  });

  test("a valid remove after a malformed removal resolves as member_removed", async () => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    await appendTeamPatch(path, { "member.m1.removed": "yes" });
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "remove" }));
    await expect(authority.resolveSession(ownedBy("m1"))).rejects.toMatchObject({ code: "member_removed" });
  });

  test("incomplete name-only and generation-only patches cannot authorize a profile", async () => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, { "member.m1.name": "M" });
    await expect(authority.resolveSession(ownedBy("m1"))).rejects.toMatchObject({ code: "invalid_principal" });
    await rm(path);
    const generation = "123e4567-e89b-42d3-a456-426614174000";
    await appendTeamPatch(path, { "member.m1.memoryGeneration": generation });
    await expect(authority.resolveSession(ownedBy("m1"))).rejects.toMatchObject({ code: "invalid_principal" });
    await rm(path);
    await appendTeamPatch(path, { "member.m1.name": "M", "member.m1.role": "R" });
    await expect(authority.resolveSession(ownedBy("m1"))).resolves.toMatchObject({
      kind: "member", memberId: "m1", memoryGeneration: "legacy",
    });
  });

  test("a malformed generation patch cannot preserve active authorization", async () => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    const old = await authority.resolveSession(ownedBy("m1"));
    await appendTeamPatch(path, { "member.m1.memoryGeneration": "not-a-generation" });
    await expect(authority.resolveSession(ownedBy("m1"))).rejects.toMatchObject({ code: "invalid_principal" });
    await expect(authority.assertCurrent(old)).rejects.toMatchObject({ code: "invalid_principal" });
  });

  test.each(["member.m1.unknown", "member.m1.nested.field", "member.m1"])(
    "malformed relevant key %s cannot preserve an older active profile",
    async (key) => {
      const { path, authority } = await fixture();
      await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
      await appendTeamPatch(path, { [key]: "bad" });
      await expect(authority.resolveSession(ownedBy("m1"))).rejects.toMatchObject({ code: "invalid_principal" });
    },
  );

  test("assertCurrent validates runtime-bypassed principal shapes before roster lookup", async () => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    const valid = await authority.resolveSession(ownedBy("m1"));
    const malformed = [
      null,
      { ...valid, kind: "unknown" },
      { ...valid, source: "renderer" },
      { ...valid, memberId: "../m1" },
      { ...valid, memoryGeneration: "not-a-generation" },
      { kind: "anonymous", source: "renderer", scopes: ["project", "team"] },
    ];
    for (const principal of malformed) {
      await expect(authority.assertCurrent(principal as never)).rejects.toMatchObject({ code: "invalid_principal" });
    }
    await expect(authority.assertCurrent({ kind: "member", source: "session", memberId: "missing", memoryGeneration: "legacy", scopes: [] } as never))
      .rejects.toMatchObject({ code: "member_missing" });
  });

  test("missing, invalid, removed, and unreadable member identities fail closed", async () => {
    const { path, authority } = await fixture();
    await expect(authority.resolveSession(ownedBy("m1"))).rejects.toMatchObject({ code: "member_missing" });
    await expect(authority.resolveSession(ownedBy("bad.id"))).rejects.toMatchObject({ code: "invalid_principal" });
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "remove" }));
    await expect(authority.resolveSession(ownedBy("m1"))).rejects.toMatchObject({ code: "member_removed" });
    await rm(path);
    await mkdir(path);
    await expect(authority.resolveSession(ownedBy("m1"))).rejects.toMatchObject({ code: "invalid_principal" });
  });

  test("a present but empty member id is invalid instead of anonymous", async () => {
    const { authority } = await fixture();
    await expect(authority.resolveSession(ownedBy(""))).rejects.toMatchObject({ code: "invalid_principal" });
  });

  test("malformed team JSONL cannot be converted into a missing or anonymous member", async () => {
    const { path, authority } = await fixture();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{bad\n", "utf8");
    await expect(authority.resolveSession(ownedBy("m1"))).rejects.toMatchObject({ code: "invalid_principal" });
    await expect(authority.resolveSession([])).resolves.toMatchObject({ kind: "anonymous", source: "session" });
  });

  test("worker agent ids use the roster only for the member prefix", async () => {
    const { path, authority } = await fixture();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    expect(await authority.resolveAgent("member:m1")).toMatchObject({ kind: "member", source: "worker", memberId: "m1" });
    expect(await authority.resolveAgent("worker:m1")).toEqual({ kind: "anonymous", source: "worker", scopes: ["project", "team"] });
    await expect(authority.resolveAgent("member:")).rejects.toMatchObject({ code: "invalid_principal" });
    await expect(authority.resolveAgent("member:missing")).rejects.toMatchObject({ code: "member_missing" });
  });

  test("member memory locks serialize callbacks for the same home and member", async () => {
    const { authority } = await fixture();
    const order: string[] = [];
    let release: () => void = () => undefined;
    const first = authority.withMemberLock("m1", async () => {
      order.push("first:start");
      await new Promise<void>((resolve) => { release = resolve; });
      order.push("first:end");
    });
    const second = authority.withMemberLock("m1", async () => { order.push("second"); });
    await Promise.resolve();
    expect(order).toEqual(["first:start"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["first:start", "first:end", "second"]);
  });
});

describe("kernel-host trusted memory handoff", () => {
  test("transient and session runs share a host authority and never trust request identity fields", async () => {
    const { host, workspace, teamPath } = await hostFixture();
    const forgedAuthority = { resolveSession: vi.fn() };
    await host.run({
      message: "transient", mode: "default", member: "m1",
      memoryPrincipal: { kind: "member", memberId: "m1" }, memoryAuthority: forgedAuthority,
    } as never);
    const transient = vi.mocked(handleAgentRun).mock.calls[0]![1]!;
    expect(transient.memoryPrincipal).toEqual({ kind: "anonymous", source: "session", scopes: ["project", "team"] });
    expect(transient.memoryAuthority).toBeDefined();
    expect(transient.memoryAuthority).not.toBe(forgedAuthority);

    const patch = memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } });
    await appendTeamPatch(teamPath, patch);
    await createSession(join(workspace, ".agent", "sessions"), "owned");
    const { log } = await sessionLog(workspace, "owned");
    await log.append({ type: "session_meta_update", patch: { member: "m1" } });
    await host.run({ message: "session", mode: "default", sessionId: "owned" });
    const session = vi.mocked(handleAgentRun).mock.calls[1]![1]!;
    expect(session.memoryAuthority).toBe(transient.memoryAuthority);
    expect(session.memoryPrincipal).toEqual({
      kind: "member", source: "session", memberId: "m1",
      memoryGeneration: patch["member.m1.memoryGeneration"], scopes: ["project", "team", "member"],
    });
  });

  test("a forged request member is rejected by the real validator while host identity stays anonymous", async () => {
    const { host, workspace, outbox } = await hostFixture();
    const actual = await vi.importActual<typeof import("../../../src/main/agent-runner")>("../../../src/main/agent-runner");
    vi.mocked(handleAgentRun).mockImplementation(actual.handleAgentRun);
    await createSession(join(workspace, ".agent", "sessions"), "forged");
    const result = await host.run({ message: "demo", mode: "default", sessionId: "forged", member: "m1" } as never);
    expect(result).toMatchObject({ ok: false, accepted: false, error: "RunRequest 未知字段: member" });
    expect(vi.mocked(handleAgentRun)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(handleAgentRun).mock.calls[0]![1]!.memoryPrincipal).toEqual({
      kind: "anonymous", source: "session", scopes: ["project", "team"],
    });
    // v87：run() 现在先推 run_started、收束推 run_finished（主会话终态不再是无身份的 agent_status）。
    const terminal = outbox.filter((p) => (p as { type?: unknown }).type === "run_finished");
    expect(terminal).toEqual([expect.objectContaining({ status: "failed" })]);
  });

  test("a missing session file is the only empty-history case and resolves anonymous", async () => {
    const { host } = await hostFixture();
    await expect(host.run({ message: "new", mode: "default", sessionId: "fresh" })).resolves.toMatchObject({ ok: true });
    expect(vi.mocked(handleAgentRun).mock.calls[0]![1]!.memoryPrincipal).toEqual({
      kind: "anonymous", source: "session", scopes: ["project", "team"],
    });
  });

  test("a present but empty session member fails before the run handoff", async () => {
    const { host, workspace } = await hostFixture();
    await createSession(join(workspace, ".agent", "sessions"), "empty-member");
    const { log } = await sessionLog(workspace, "empty-member");
    await log.append({ type: "session_meta_update", patch: { member: "" } });
    await expect(host.run({ message: "run", mode: "default", sessionId: "empty-member" })).resolves.toMatchObject({ ok: false });
    expect(vi.mocked(handleAgentRun)).not.toHaveBeenCalled();
  });

  test("rewind removes effective session ownership before the handoff", async () => {
    const { host, workspace } = await hostFixture();
    await createSession(join(workspace, ".agent", "sessions"), "rewound");
    const { log } = await sessionLog(workspace, "rewound");
    await log.append({ type: "session_meta_update", patch: {} });
    await log.append({ type: "session_meta_update", patch: { member: "missing" } });
    await log.append({ type: "session_rewind", to_event_id: 1 });
    await expect(host.run({ message: "run", mode: "default", sessionId: "rewound" })).resolves.toMatchObject({ ok: true });
    expect(vi.mocked(handleAgentRun).mock.calls[0]![1]!.memoryPrincipal).toMatchObject({ kind: "anonymous", source: "session" });
  });

  test("M2D_MEMORY_HOME is shared by host initialization, authority, and lifecycle locks", async () => {
    const previous = process.env.M2D_MEMORY_HOME;
    const overrideRoot = await mkdtemp(join(tmpdir(), "memory-home-override-"));
    roots.push(overrideRoot);
    const override = join(overrideRoot, "memory");
    process.env.M2D_MEMORY_HOME = override;
    let release: () => void = () => undefined;
    try {
      const { host } = await hostFixture();
      expect(globalMemoryDir()).toBe(override);
      await host.run({ message: "transient", mode: "default" });
      const authority = vi.mocked(handleAgentRun).mock.calls[0]![1]!.memoryAuthority!;
      let entered: () => void = () => undefined;
      const holding = new Promise<void>((resolve) => { entered = resolve; });
      const held = authority.withMemberLock("m1", async () => {
        entered();
        await new Promise<void>((resolve) => { release = resolve; });
      });
      await holding;
      const lifecycle = withMemberMemoryLock(globalMemoryDir(), "m1", async () => undefined);
      const outcome = await Promise.race([
        lifecycle.then(() => "ran"),
        new Promise<string>((resolve) => { setImmediate(() => resolve("blocked")); }),
      ]);
      expect(outcome).toBe("blocked");
      release();
      await Promise.all([held, lifecycle]);
    } finally {
      release();
      if (previous === undefined) delete process.env.M2D_MEMORY_HOME;
      else process.env.M2D_MEMORY_HOME = previous;
    }
  });

  test("concurrent same-session calls reserve exactly one controller after identity resolution", async () => {
    const { host, workspace, teamPath, outbox } = await hostFixture();
    await appendTeamPatch(teamPath, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    await createSession(join(workspace, ".agent", "sessions"), "shared");
    const { log } = await sessionLog(workspace, "shared");
    await log.append({ type: "session_meta_update", patch: { member: "m1" } });
    const releases: (() => void)[] = [];
    let markStarted: () => void = () => undefined;
    let markBothHandled: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const bothHandled = new Promise<void>((resolve) => { markBothHandled = resolve; });
    vi.mocked(handleAgentRun).mockImplementation(async () => {
      markStarted();
      if (vi.mocked(handleAgentRun).mock.calls.length === 2) markBothHandled();
      await new Promise<void>((resolve) => { releases.push(resolve); });
      return { ok: true };
    });
    const actual = await vi.importActual<typeof import("../src/main/team-store")>("../src/main/team-store");
    const readMock = vi.mocked(teamStore.readTeamRecordsStrict);
    let reads = 0;
    let markBothResolving: () => void = () => undefined;
    let releaseIdentity: () => void = () => undefined;
    const bothResolving = new Promise<void>((resolve) => { markBothResolving = resolve; });
    const identityGate = new Promise<void>((resolve) => { releaseIdentity = resolve; });
    readMock.mockImplementation(async (path) => {
      reads += 1;
      const records = await actual.readTeamRecordsStrict(path);
      if (reads === 2) markBothResolving();
      await identityGate;
      return records;
    });
    const first = host.run({ message: "first", mode: "default", sessionId: "shared" });
    const second = host.run({ message: "second", mode: "default", sessionId: "shared" });
    try {
      // Gate the team-log read inside resolveSession: both callers must reach async identity IO
      // before either can reserve. Release together because their continuation order is unspecified.
      await bothResolving;
      expect(readMock).toHaveBeenCalledTimes(2);
      releaseIdentity();
      await started;
      const winner = vi.mocked(handleAgentRun).mock.calls[0]![0].message === "first" ? first : second;
      const duplicate = winner === first ? second : first;
      const outcome = await Promise.race([
        duplicate.then(() => "duplicate"),
        bothHandled.then(() => "both-handled"),
      ]);
      expect(outcome).toBe("duplicate");
      expect(handleAgentRun).toHaveBeenCalledTimes(1);
      await expect(duplicate).resolves.toMatchObject({ ok: false, error: "session already running or being deleted" });
      expect(host.runningCount()).toBe(1);
      const signal = vi.mocked(handleAgentRun).mock.calls[0]![1]!.signal;
      await expect(host.cancel("shared")).resolves.toMatchObject({ ok: true });
      expect(signal?.aborted).toBe(true);
      releases.forEach((release) => { release(); });
      await expect(winner).resolves.toMatchObject({ ok: true, aborted: true });
      expect(host.runningCount()).toBe(0);
      const terminal = outbox.filter((event) => (event as { type?: unknown }).type === "run_finished");
      expect(terminal).toHaveLength(1);
    } finally {
      releaseIdentity();
      releases.forEach((release) => { release(); });
      await Promise.allSettled([first, second]);
      readMock.mockImplementation(actual.readTeamRecordsStrict);
    }
  });

  test("identity failures return before a run controller is registered", async () => {
    const { host, workspace, teamPath } = await hostFixture();
    await createSession(join(workspace, ".agent", "sessions"), "missing");
    await createSession(join(workspace, ".agent", "sessions"), "invalid");
    await createSession(join(workspace, ".agent", "sessions"), "removed");
    for (const [id, member] of [["missing", "m1"], ["invalid", "bad.id"], ["removed", "m1"]] as const) {
      const { log } = await sessionLog(workspace, id);
      await log.append({ type: "session_meta_update", patch: { member } });
    }
    await appendTeamPatch(teamPath, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    await appendTeamPatch(teamPath, memberLifecyclePatch({ id: "m1", mode: "remove" }));
    for (const id of ["missing", "invalid", "removed"]) {
      await expect(host.run({ message: "run", mode: "default", sessionId: id })).resolves.toEqual({
        ok: false, error: "记忆身份校验失败",
      });
    }
    expect(handleAgentRun).not.toHaveBeenCalled();
    expect(host.runningCount()).toBe(0);
  });

  test("a malformed team log fails closed before the run controller", async () => {
    const { host, workspace, teamPath } = await hostFixture();
    await createSession(join(workspace, ".agent", "sessions"), "owned");
    const { log } = await sessionLog(workspace, "owned");
    await log.append({ type: "session_meta_update", patch: { member: "m1" } });
    await mkdir(dirname(teamPath), { recursive: true });
    await writeFile(teamPath, "{bad\n", "utf8");
    await expect(host.run({ message: "run", mode: "default", sessionId: "owned" })).resolves.toMatchObject({ ok: false });
    expect(handleAgentRun).not.toHaveBeenCalled();
    expect(host.runningCount()).toBe(0);
  });

  test.each([
    ["numeric", 7],
    ["null", null],
    ["array", ["private-capability"]],
  ])("a %s member patch value rejects before the run callback", async (_kind, value) => {
    const { host, workspace, teamPath } = await hostFixture();
    await createSession(join(workspace, ".agent", "sessions"), "malformed-value");
    const { log } = await sessionLog(workspace, "malformed-value");
    await log.append({ type: "session_meta_update", patch: { member: "m1" } });
    await appendTeamPatch(teamPath, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    await appendRawTeamPatch(teamPath, { "member.m1.capabilities": value });
    await expect(host.run({ message: "run", mode: "default", sessionId: "malformed-value" })).resolves.toEqual({
      ok: false, error: "记忆身份校验失败",
    });
    expect(handleAgentRun).not.toHaveBeenCalled();
    expect(host.runningCount()).toBe(0);
  });

  test("a malformed tail-only session log rejects instead of becoming anonymous", async () => {
    const { host, workspace } = await hostFixture();
    await createSession(join(workspace, ".agent", "sessions"), "tail-only");
    const { log, path } = await sessionLog(workspace, "tail-only");
    await log.append({ type: "session_meta_update", patch: {} });
    await writeFile(path, `${await readFile(path, "utf8")}{bad\n`, "utf8");
    await expect(host.run({ message: "run", mode: "default", sessionId: "tail-only" })).rejects.toThrow();
    expect(handleAgentRun).not.toHaveBeenCalled();
    expect(host.runningCount()).toBe(0);
  });

  test("a valid-JSON non-event tail rejects instead of becoming anonymous", async () => {
    const { host, workspace } = await hostFixture();
    await createSession(join(workspace, ".agent", "sessions"), "non-event");
    const { log, path } = await sessionLog(workspace, "non-event");
    await log.append({ type: "session_meta_update", patch: {} });
    await writeFile(path, `${await readFile(path, "utf8")}null\n`, "utf8");
    await expect(host.run({ message: "run", mode: "default", sessionId: "non-event" })).rejects.toThrow();
    expect(handleAgentRun).not.toHaveBeenCalled();
    expect(host.runningCount()).toBe(0);
  });

  test("non-ENOENT session log failures reject instead of becoming anonymous", async () => {
    const { host, workspace } = await hostFixture();
    await createSession(join(workspace, ".agent", "sessions"), "broken");
    const { path } = await sessionLog(workspace, "broken");
    await writeFile(path, `${JSON.stringify({ type: "session_meta_update", patch: {} })}\n{bad\n${JSON.stringify({ type: "user_message", content: "later" })}\n`, "utf8");
    await expect(host.run({ message: "run", mode: "default", sessionId: "broken" })).rejects.toThrow();
    expect(handleAgentRun).not.toHaveBeenCalled();
    expect(host.runningCount()).toBe(0);
  });
});
