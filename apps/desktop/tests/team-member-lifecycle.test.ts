import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, describe, expect, test } from "vitest";
import { withMemberMemoryLock } from "../../../src/agent/memory/principal";
import {
  appendTeamPatch,
  memberLifecyclePatch,
  readTeamRecords,
  saveTeamMemberLifecycle,
  teamLogPath,
} from "../src/main/team-store";

let root: string | null = null;
afterEach(async () => { if (root !== null) await rm(root, { recursive: true, force: true }); root = null; });

async function scratch(): Promise<{ path: string; memoryHome: string }> {
  root = await mkdtemp(join(tmpdir(), "cairn-member-lifecycle-"));
  return { path: teamLogPath(root), memoryHome: join(root, "memory") };
}

describe("trusted member lifecycle patch", () => {
  test("create and restore mint generations; edit and remove preserve them", () => {
    const create = memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } });
    const generation = create["member.m1.memoryGeneration"];
    expect(generation).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(memberLifecyclePatch({ id: "m1", mode: "edit", fields: { role: "R2" } })).not.toHaveProperty("member.m1.memoryGeneration");
    expect(memberLifecyclePatch({ id: "m1", mode: "remove" })).toEqual({ "member.m1.removed": "1" });
    const restore = memberLifecyclePatch({ id: "m1", mode: "restore" });
    const secondRestore = memberLifecyclePatch({ id: "m1", mode: "restore" });
    expect(restore["member.m1.removed"]).toBe("0");
    expect(restore["member.m1.memoryGeneration"]).not.toBe(generation);
    expect(secondRestore["member.m1.memoryGeneration"]).not.toBe(restore["member.m1.memoryGeneration"]);
  });

  test("untrusted generation fields cannot override lifecycle actions", () => {
    const forged = "22222222-2222-4222-8222-222222222222";
    const fields = { role: "R2", memoryGeneration: forged, removed: "1" } as unknown as NonNullable<Parameters<typeof memberLifecyclePatch>[0]["fields"]>;
    const create = memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", ...fields } });
    expect(create["member.m1.memoryGeneration"]).not.toBe(forged);
    expect(create).not.toHaveProperty("member.m1.removed");
    expect(memberLifecyclePatch({ id: "m1", mode: "edit", fields })).toEqual({ "member.m1.role": "R2" });
    expect(memberLifecyclePatch({ id: "m1", mode: "remove", fields })).toEqual({ "member.m1.removed": "1" });
    const restore = memberLifecyclePatch({ id: "m1", mode: "restore", fields });
    expect(restore["member.m1.removed"]).toBe("0");
    expect(restore["member.m1.memoryGeneration"]).not.toBe(forged);
  });
});

describe("member lifecycle persistence", () => {
  test("empty create and edit are rejected without writing a generation-only patch", async () => {
    const { path, memoryHome } = await scratch();
    const input = { path, memoryHome, teamTier: "read-only" as const };
    await expect(saveTeamMemberLifecycle({ ...input, member: { id: "m1" } })).rejects.toThrow("没有要写的字段");
    expect(await readTeamRecords(path)).toEqual([]);
    await saveTeamMemberLifecycle({ ...input, member: { id: "m1", fields: { name: "M", role: "R" } } });
    await expect(saveTeamMemberLifecycle({ ...input, member: { id: "m1" } })).rejects.toThrow("没有要写的字段");
    expect(await readTeamRecords(path)).toHaveLength(1);
  });

  test("create edit remove and repeated restore use the trusted generation sequence", async () => {
    const { path, memoryHome } = await scratch();
    const save = (member: Parameters<typeof saveTeamMemberLifecycle>[0]["member"]) =>
      saveTeamMemberLifecycle({ path, memoryHome, teamTier: "read-only", member });

    const created = await save({ id: "m1", fields: { name: "M", role: "R" } });
    const first = created.members[0]?.memoryGeneration;
    expect(first).toBeDefined();

    const edited = await save({ id: "m1", fields: { role: "R2" } });
    expect(edited.members[0]).toMatchObject({ role: "R2", memoryGeneration: first });

    const removed = await save({ id: "m1", remove: true });
    expect(removed.members).toEqual([]);
    expect((await readTeamRecords(path)).at(-1)?.patch).toEqual({ "member.m1.removed": "1" });

    const restored = await save({ id: "m1", remove: true, restore: true });
    const second = restored.members[0]?.memoryGeneration;
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect((await readTeamRecords(path)).at(-1)?.patch).toMatchObject({ "member.m1.removed": "0" });

    const restoredAgain = await save({ id: "m1", restore: true });
    expect(restoredAgain.members[0]?.memoryGeneration).toBeDefined();
    expect(restoredAgain.members[0]?.memoryGeneration).not.toBe(second);
    expect((await readTeamRecords(path))[0]?.patch["member.m1.memoryGeneration"]).toBe(first);
  });

  test("case-distinct member ids cannot be created alongside an existing profile", async () => {
    const { path, memoryHome } = await scratch();
    const input = { path, memoryHome, teamTier: "read-only" as const };
    await saveTeamMemberLifecycle({ ...input, member: { id: "Foo", fields: { name: "Foo", role: "R" } } });
    await expect(saveTeamMemberLifecycle({
      ...input, member: { id: "foo", fields: { name: "foo", role: "R" } },
    })).rejects.toThrow("大小写冲突");
    expect(await readTeamRecords(path)).toHaveLength(1);
  });

  test("a pre-existing case-variant memory directory blocks member creation", async () => {
    const { path, memoryHome } = await scratch();
    await mkdir(join(memoryHome, "members", "Foo"), { recursive: true });
    await expect(saveTeamMemberLifecycle({
      path, memoryHome, teamTier: "read-only", member: { id: "foo", fields: { name: "foo", role: "R" } },
    })).rejects.toThrow("大小写冲突");
    expect(await readTeamRecords(path)).toEqual([]);
  });

  test("lifecycle read and append wait for the shared member lock", async () => {
    const { path, memoryHome } = await scratch();
    await appendTeamPatch(path, memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } }));
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const blocker = withMemberMemoryLock(memoryHome, "m1", async () => { entered(); await gate; });
    await started;
    try {
      const saving = saveTeamMemberLifecycle({
        path, memoryHome, teamTier: "read-only", member: { id: "m1", fields: { role: "R2" } },
      });
      await nextTurn();
      expect(await readTeamRecords(path)).toHaveLength(1);
      release();
      const roster = await saving;
      expect(roster.members[0]?.role).toBe("R2");
      expect(await readTeamRecords(path)).toHaveLength(2);
    } finally {
      release();
      await blocker;
    }
  });

  test("concurrent creates cannot mint a second generation for the same member", async () => {
    const { path, memoryHome } = await scratch();
    const input = { path, memoryHome, teamTier: "read-only" as const };
    const [first, second] = await Promise.all([
      saveTeamMemberLifecycle({ ...input, member: { id: "m1", fields: { name: "M", role: "R" } } }),
      saveTeamMemberLifecycle({ ...input, member: { id: "m1", fields: { name: "M2", role: "R2" } } }),
    ]);
    expect(first.members[0]?.memoryGeneration).toBeDefined();
    expect(second.members[0]?.memoryGeneration).toBe(first.members[0]?.memoryGeneration);
    const generations = (await readTeamRecords(path)).flatMap((record) =>
      Object.entries(record.patch).filter(([key]) => key === "member.m1.memoryGeneration").map(([, value]) => value));
    expect(generations).toEqual([first.members[0]?.memoryGeneration]);
  });
});
