import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createEventLog } from "../../../src/events";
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

vi.mock("../../../src/main/agent-runner", async (original) => ({
  ...await original<typeof import("../../../src/main/agent-runner")>(),
  handleAgentRun: vi.fn(async () => ({ ok: true })),
}));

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
  vi.mocked(handleAgentRun).mockReset();
  vi.mocked(handleAgentRun).mockResolvedValue({ ok: true });
  const host = createKernelHost({ workspaces: [workspace], activeWorkspace: workspace, userDataDir: userData, outbox: () => undefined });
  hosts.push(host);
  return { host, workspace, teamPath: teamLogPath(userData) };
}

async function sessionLog(workspace: string, id: string) {
  const root = join(workspace, ".agent", "sessions");
  const path = join(root, `${id}.jsonl`);
  const log = createEventLog(path);
  return { root, path, log };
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
});

describe("desktop memory authority", () => {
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

  test("a missing session file is the only empty-history case and resolves anonymous", async () => {
    const { host } = await hostFixture();
    await expect(host.run({ message: "new", mode: "default", sessionId: "fresh" })).resolves.toMatchObject({ ok: true });
    expect(vi.mocked(handleAgentRun).mock.calls[0]![1]!.memoryPrincipal).toEqual({
      kind: "anonymous", source: "session", scopes: ["project", "team"],
    });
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
