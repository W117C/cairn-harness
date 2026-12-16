import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EpisodeRecord } from "../src/agent/evolve/episode";
import { projectMemoryDir, writeStats, writeTopic } from "../src/agent/memory/store";
import { parseFrontmatter } from "../src/agent/plugins/frontmatter";
import { appendEpisode } from "../src/main/evolve/episode-store";
import {
  defaultGraduatedSkillsRoot,
  SkillGraduationCorruptError,
  SkillGraduationStore,
} from "../src/main/evolve/skill-graduation";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSuccessEpisode(workspace: string, index: number): EpisodeRecord {
  return {
    v: 1,
    id: `ep_${String(index)}`,
    ts: 1_700_000_000_000 + index * 1_000,
    workspace,
    sessionId: `sess_${String(index)}`,
    run: {
      startEventId: 1,
      endEventId: 6,
      logPath: join(workspace, `.agent/sessions/s${String(index)}.jsonl`),
      logSha256: null,
    },
    task: {
      signature: "sig-test-run",
      class: "test",
      intentExcerpt: "run vitest and verify types",
      tokens: ["vitest", "typecheck", "verify"],
    },
    assembly: {
      harnessRev: null,
      configDigest: null,
      model: "glm-5",
      provider: "glm",
      tier: "standard",
    },
    outcome: {
      verify: "green",
      judge: "pass",
      user: "accepted",
      final: "success",
    },
    cost: {
      tokensIn: 100,
      tokensOut: 50,
      mainTokens: 150,
      workerTokens: 0,
      requests: 1,
      usd: 0.01,
      durationMs: 500,
      toolCalls: 3,
    },
    evidence: {
      verifyCauses: {},
      failedToolCalls: 0,
      stuckSignals: [],
      touchedPaths: ["src/index.ts"],
      toolNames: ["read_file", "edit_file", "verify"],
      toolSequence: ["read_file(path)", "edit_file(new_string,old_string,path)", "verify()"],
      diffDigest: "abc123",
    },
    assignment: {
      source: "absent",
      experimentId: null,
      arm: "none",
      propensity: null,
      policyVersion: "evolve-v1",
      injectedExperienceIds: [],
      injectedChars: 0,
    },
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("SkillGraduationStore 版本化毕业、默认禁用与 1 步回滚", () => {
  it("从 skill-synthesis 与 workflow-graduate 毕业为默认禁用的 v1.0.0，启用与 v1.1.0 升级后支持 1 步回滚", async () => {
    const root = await makeTempDir("cairn-skills-");
    const workspace = join(root, "workspace");
    const appDataDir = join(root, "appdata");
    await mkdir(workspace, { recursive: true });

    const skillsRoot = defaultGraduatedSkillsRoot(appDataDir);
    expect(skillsRoot).toBe(join(resolve(appDataDir), "skills"));

    // 1. Seed 3 successful episodes with identical toolSequence for skill-synthesis.
    for (let i = 1; i <= 3; i++) {
      await appendEpisode(workspace, makeSuccessEpisode(workspace, i));
    }

    // 2. Seed a high-hit workflow topic for workflow-graduate.
    const memDir = projectMemoryDir(workspace);
    const wfTopic = "workflow-release-checklist";
    const wfBody = "1. Run pnpm typecheck\n2. Run pnpm test:capped\n3. Verify clean git status";
    await writeTopic(memDir, wfTopic, "project", wfBody, "2026-12-16T00:00:00.000Z");
    await writeStats(memDir, {
      [wfTopic]: {
        topic: wfTopic,
        hits: 4,
        lastRetrieved: "2026-12-16T00:00:00.000Z",
        strength: 0.9,
      },
    });

    const store = new SkillGraduationStore(skillsRoot);
    const result = await store.graduateFromWorkspace(workspace, {
      minEpisodes: 3,
      now: 1_700_000_100_000,
    });

    expect(result.seeded?.added).toBe(1);
    expect(result.workflows).toHaveLength(1);
    expect(result.graduated).toHaveLength(2);

    // Every graduated skill starts disabled by default (enabled: false, activeVersion: null).
    for (const rec of result.graduated) {
      expect(rec.enabled).toBe(false);
      expect(rec.activeVersion).toBeNull();
      expect(rec.previousVersion).toBeNull();
      expect(rec.latestVersion).toBe("1.0.0");
      const mdPath = join(skillsRoot, rec.id, "v1.0.0", "SKILL.md");
      expect(rec.versions["1.0.0"]?.skillMdPath).toBe(mdPath);
      const mdText = await readFile(mdPath, "utf8");
      const parsed = parseFrontmatter(mdText);
      expect(parsed.frontmatter.version).toBe("1.0.0");
      expect(await store.readActiveSkillContent(rec.id)).toBeNull();
    }
    expect(await store.listEnabledSkills()).toEqual([]);

    // Re-running graduateFromWorkspace is idempotent (same digest -> skipped).
    const secondRun = await store.graduateFromWorkspace(workspace, {
      minEpisodes: 3,
      now: 1_700_000_200_000,
    });
    expect(secondRun.graduated).toHaveLength(0);
    expect(secondRun.skipped.length).toBeGreaterThanOrEqual(2);

    // 3. Explicit enablement activates v1.0.0.
    const wfSkill = await store.setEnabled(wfTopic, true);
    expect(wfSkill.enabled).toBe(true);
    expect(wfSkill.activeVersion).toBe("1.0.0");
    expect(wfSkill.previousVersion).toBeNull();
    expect(await store.readActiveSkillContent(wfTopic)).toContain("Run pnpm typecheck");

    // 4. Graduate v1.1.0 -> active pointer stays on v1.0.0 until explicitly enabled.
    const v11 = await store.graduateSkill({
      id: wfTopic,
      version: "1.1.0",
      body: wfBody + "\n4. Tag release",
      source: "workflow-graduate",
      evidenceIds: ["hits:6"],
    });
    expect(v11.latestVersion).toBe("1.1.0");
    expect(v11.activeVersion).toBe("1.0.0");
    expect(v11.enabled).toBe(true);

    // Enable v1.1.0 -> switches active pointer to 1.1.0 and remembers 1.0.0 as previousVersion.
    const switched = await store.setEnabled(wfTopic, true, "v1.1.0");
    expect(switched.enabled).toBe(true);
    expect(switched.activeVersion).toBe("1.1.0");
    expect(switched.previousVersion).toBe("1.0.0");
    expect(await store.readActiveSkillContent(wfTopic)).toContain("4. Tag release");

    // 5. 1-step rollback reverts cleanly to v1.0.0 (and persists across store reload).
    const rolledBack1 = await store.rollback(wfTopic);
    expect(rolledBack1.enabled).toBe(true);
    expect(rolledBack1.activeVersion).toBe("1.0.0");
    expect(rolledBack1.previousVersion).toBeNull();

    const reloaded = new SkillGraduationStore(skillsRoot);
    const activeAfterRollback = await reloaded.readActiveSkillContent(wfTopic);
    expect(activeAfterRollback).toContain("Run pnpm typecheck");
    expect(activeAfterRollback).not.toContain("4. Tag release");

    // 6. Second rollback disables cleanly when no prior version remains.
    const rolledBack2 = await reloaded.rollback(wfTopic);
    expect(rolledBack2.enabled).toBe(false);
    expect(rolledBack2.activeVersion).toBeNull();
    expect(rolledBack2.previousVersion).toBeNull();
    expect(await reloaded.readActiveSkillContent(wfTopic)).toBeNull();
  });

  it("单个版本启用后回滚直接禁用，且损坏 index.json 拒绝静默覆盖", async () => {
    const root = await makeTempDir("cairn-skills-failclosed-");
    const skillsRoot = join(root, "skills");
    const store = new SkillGraduationStore(skillsRoot);

    const created = await store.graduateSkill({
      id: "single-ver-skill",
      version: "1.0.0",
      body: "Step 1: run checks",
    });
    expect(created.enabled).toBe(false);
    expect(created.activeVersion).toBeNull();

    const enabled = await store.setEnabled("single-ver-skill", true);
    expect(enabled.enabled).toBe(true);
    expect(enabled.activeVersion).toBe("1.0.0");

    // Rolling back when only 1 version was ever enabled disables it atomically.
    const rolledBack = await store.rollback("single-ver-skill");
    expect(rolledBack.enabled).toBe(false);
    expect(rolledBack.activeVersion).toBeNull();

    // Corrupt index.json fails closed.
    await writeFile(store.indexPath, "{corrupt", "utf8");
    await expect(store.listSkills()).rejects.toBeInstanceOf(SkillGraduationCorruptError);
  });
});
