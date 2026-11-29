import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { memberMemoryDir } from "../../../src/agent/memory/scope";
import { memberPatch } from "../../../src/agent/team/members";
import {
  appendTeamPatch,
  memberLifecyclePatch,
  readTeamRoster,
  teamLogPath,
} from "../src/main/team-store";
import { dirStat, memoryPanelFor } from "../src/main/memory-panel";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(): Promise<{ root: string; projectDir: string; teamDir: string; memoryHome: string }> {
  const root = await mkdtemp(join(tmpdir(), "memory-panel-"));
  roots.push(root);
  const projectDir = join(root, "project");
  const teamDir = join(root, "team");
  const memoryHome = join(root, "memory");
  await Promise.all([projectDir, teamDir, memoryHome].map((dir) => mkdir(dir, { recursive: true })));
  return { root, projectDir, teamDir, memoryHome };
}

const currentGeneration = "11111111-1111-4111-8111-111111111111";
const oldGeneration = "22222222-2222-4222-8222-222222222222";

describe("generation-aware memory panel", () => {
  test("index and stats are not topics and only the current generation is counted", async () => {
    const { projectDir, teamDir, memoryHome } = await fixture();
    const current = join(memoryHome, "members", "m1", "generations", currentGeneration);
    const old = join(memoryHome, "members", "m1", "generations", oldGeneration);
    await mkdir(current, { recursive: true });
    await mkdir(old, { recursive: true });
    await writeFile(join(projectDir, "MEMORY.md"), "- p · project · 2026-01-01 · p\n");
    await writeFile(join(projectDir, "p.md"), "p");
    await writeFile(join(projectDir, "ignored.txt"), "not a topic");
    await writeFile(join(current, "MEMORY.md"), "- c · user · 2026-01-01 · c\n");
    await writeFile(join(current, "c.md"), "c");
    await writeFile(join(current, "memory-stats.json"), "{}");
    await writeFile(join(old, "old.md"), "old");

    const view = await memoryPanelFor({
      projectDir,
      teamDir,
      memoryHome,
      members: [{ id: "m1", memoryGeneration: currentGeneration }],
    });

    expect(view.rows.find((row) => row.scope === "project")?.topics).toBe(1);
    expect(view.rows.find((row) => row.scope === "member")).toEqual({
      scope: "member",
      memberId: "m1",
      dir: current,
      topics: 1,
      bytes: 1,
    });
    expect(view.total).toEqual({ topics: 2, bytes: 2 });
    expect(JSON.stringify(view)).not.toContain(oldGeneration);
    expect(JSON.stringify(view)).not.toContain("old.md");
  });

  test("member panel never counts a symlinked generation or topic", async () => {
    const { projectDir, teamDir, memoryHome } = await fixture();
    const current = memberMemoryDir(memoryHome, "m1", currentGeneration);
    const old = memberMemoryDir(memoryHome, "m1", oldGeneration);
    await mkdir(old, { recursive: true });
    await writeFile(join(old, "old.md"), "old");
    await symlink(old, current, "dir");

    const redirected = await memoryPanelFor({
      projectDir,
      teamDir,
      memoryHome,
      members: [{ id: "m1", memoryGeneration: currentGeneration }],
    });
    expect(redirected.rows.find((row) => row.scope === "member")).toMatchObject({ topics: 0, bytes: 0 });

    await rm(current);
    await mkdir(current, { recursive: true });
    await symlink(join(old, "old.md"), join(current, "linked.md"));
    const linkedTopic = await memoryPanelFor({
      projectDir,
      teamDir,
      memoryHome,
      members: [{ id: "m1", memoryGeneration: currentGeneration }],
    });
    expect(linkedTopic.rows.find((row) => row.scope === "member")).toMatchObject({ topics: 0, bytes: 0 });
  });

  test("directory stats exclude the real index and strength ledger", async () => {
    const { projectDir } = await fixture();
    await writeFile(join(projectDir, "MEMORY.md"), "index bytes are not topic bytes");
    await writeFile(join(projectDir, "memory-stats.json"), "stats bytes are not topic bytes");
    await writeFile(join(projectDir, "topic.md"), "topic");

    expect(await dirStat(projectDir)).toEqual({ dir: projectDir, topics: 1, bytes: 5 });
  });

  test("legacy members resolve normally while invalid Unicode ids and generations are skipped fail-closed", async () => {
    const { projectDir, teamDir, memoryHome } = await fixture();
    const legacyDir = join(memoryHome, "members", "legacy-member");
    const unicodeDir = join(memoryHome, "members", "旧成员");
    const malformedDir = join(memoryHome, "members", "m2");
    const currentDir = join(memoryHome, "members", "m1", "generations", currentGeneration);
    await Promise.all([legacyDir, unicodeDir, malformedDir, currentDir].map((dir) => mkdir(dir, { recursive: true })));
    await writeFile(join(projectDir, "MEMORY.md"), "index");
    await writeFile(join(projectDir, "project.md"), "p");
    await writeFile(join(legacyDir, "legacy.md"), "legacy");
    await writeFile(join(unicodeDir, "private.md"), "private");
    await writeFile(join(malformedDir, "must-not-count.md"), "malformed");
    await writeFile(join(currentDir, "current.md"), "current");

    const view = await memoryPanelFor({
      projectDir,
      teamDir,
      memoryHome,
      members: [
        { id: "legacy-member" },
        { id: "旧成员" },
        { id: "m2", memoryGeneration: "../../outside" },
        { id: "m1", memoryGeneration: currentGeneration },
      ],
    });

    expect(view.rows.map((row) => [row.scope, row.memberId ?? "", row.topics, row.dir])).toEqual([
      ["project", "", 1, projectDir],
      ["team", "", 0, teamDir],
      ["member", "legacy-member", 1, legacyDir],
      ["member", "m1", 1, currentDir],
    ]);
    expect(view.total).toEqual({ topics: 3, bytes: 14 });
    expect(view.missingScopes).toEqual([]);
    const rendered = JSON.stringify(view);
    expect(rendered).not.toContain("旧成员");
    expect(rendered).not.toContain("private.md");
    expect(rendered).not.toContain(join(memoryHome, "members", "m2"));
    expect(rendered).not.toContain("must-not-count.md");
    expect(rendered).not.toContain("../../outside");
  });

  test("a removed roster member is absent and its retained generation is never counted", async () => {
    const { root, projectDir, teamDir, memoryHome } = await fixture();
    const path = teamLogPath(root);
    const removedGeneration = "33333333-3333-4333-8333-333333333333";
    const activeGeneration = "44444444-4444-4444-8444-444444444444";
    await appendTeamPatch(path, memberPatch("removed", {
      name: "Removed", role: "R", memoryGeneration: removedGeneration,
    }));
    await appendTeamPatch(path, memberPatch("active", {
      name: "Active", role: "R", memoryGeneration: activeGeneration,
    }));
    await appendTeamPatch(path, memberLifecyclePatch({ id: "removed", mode: "remove" }));
    const removedDir = memberMemoryDir(memoryHome, "removed", removedGeneration);
    const activeDir = memberMemoryDir(memoryHome, "active", activeGeneration);
    await mkdir(removedDir, { recursive: true });
    await mkdir(activeDir, { recursive: true });
    await writeFile(join(removedDir, "retained.md"), "retained");
    await writeFile(join(activeDir, "active.md"), "active");
    await writeFile(join(projectDir, "project.md"), "p");

    const roster = await readTeamRoster(path, "guided");
    expect(roster.members.map((member) => member.id)).toEqual(["active"]);
    const view = await memoryPanelFor({
      projectDir,
      teamDir,
      memoryHome,
      members: roster.members.map(({ id, memoryGeneration }) => ({ id, ...(memoryGeneration ? { memoryGeneration } : {}) })),
    });

    expect(view.rows.map((row) => [row.scope, row.memberId ?? "", row.topics])).toEqual([
      ["project", "", 1],
      ["team", "", 0],
      ["member", "active", 1],
    ]);
    expect(view.total).toEqual({ topics: 2, bytes: 7 });
    expect(JSON.stringify(view)).not.toContain(join(memoryHome, "members", "removed"));
    expect(JSON.stringify(view)).not.toContain("retained.md");
    expect(JSON.stringify(view)).not.toContain(removedGeneration);
  });
});
