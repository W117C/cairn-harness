import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { newExperience, type ExperienceEntry, type PlaybookOp } from "../src/agent/evolve/playbook";
import { appendPlaybookEvents, loadPlaybook } from "../src/main/evolve/playbook-store";
import { activatePlaybookEntry, activationBlockers } from "../src/main/evolve/activation";
import { buildEvolveReport } from "../src/main/evolve/report";
import {
  formatEvolveActivate,
  formatEvolveActivateList,
  runEvolveActivate,
  runEvolveActivateList,
} from "../scripts/evolve-activate";

const execFileAsync = promisify(execFile);
const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((workspace) => rm(workspace, { recursive: true, force: true })));
});

async function tempWorkspace(): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), "evolve-ci95-"));
  workspaces.push(workspace);
  return workspace;
}

function candidateEntry(
  workspace: string,
  id: string,
  causal: { trials: number; riskDiff: number | null; ci95: [number, number] | null },
): ExperienceEntry {
  const entry = newExperience({
    id,
    kind: "strategy",
    scope: { workspace },
    trigger: { when: "always" },
    body: "CI95 gate test entry " + id,
    status: "candidate",
    evidenceEpisodes: ["ep_seed_" + id],
    now: 1_000,
    expiresAt: null,
  });
  return {
    ...entry,
    confidence: { ...entry.confidence, causal },
  };
}

function addOp(entry: ExperienceEntry): PlaybookOp {
  return { v: 1, op: "add", ts: 1_000, entry, evidence: [], reason: "test" };
}

describe("因果 CI95 统计激活门", () => {
  it("ci95 缺失、跨 0、下界为 0、上下界倒置或含 NaN 时阻断并给出 insufficient-statistical-evidence", () => {
    const cases: Array<[string, [number, number] | null]> = [
      ["null", null],
      ["spans-zero", [-0.2, 0.4]],
      ["zero-lower-bound", [0, 0.4]],
      ["inverted-bounds", [0.3, 0.1]],
      ["nan-bound", [Number.NaN, 0.5]],
      ["infinity-bound", [0.1, Number.POSITIVE_INFINITY]],
    ];
    for (const [label, ci95] of cases) {
      const entry = candidateEntry("/ws", "exp_0000000000000001", {
        trials: 20,
        riskDiff: 0.25,
        ci95,
      });
      const blockers = activationBlockers(entry, [entry], 2_000);
      expect(blockers.map((b) => b.code), label).toContain("insufficient-statistical-evidence");
      expect(blockers.find((b) => b.code === "insufficient-statistical-evidence")?.detail, label)
        .toContain("统计证据不足");
    }
  });

  it("保持 no-causal 与 no-improvement 的既有优先级", () => {
    const noTrials = candidateEntry("/ws", "exp_0000000000000002", {
      trials: 0,
      riskDiff: null,
      ci95: null,
    });
    expect(activationBlockers(noTrials, [noTrials], 2_000).map((b) => b.code)).toEqual(["no-causal"]);

    const noDiff = candidateEntry("/ws", "exp_0000000000000003", {
      trials: 20,
      riskDiff: 0,
      ci95: null,
    });
    expect(activationBlockers(noDiff, [noDiff], 2_000).map((b) => b.code)).toEqual(["no-improvement"]);
  });

  it("ci95 严格大于 0 时通过统计门", () => {
    const valid = candidateEntry("/ws", "exp_0000000000000004", {
      trials: 20,
      riskDiff: 0.25,
      ci95: [0.05, 0.45],
    });
    expect(activationBlockers(valid, [valid], 2_000)).toEqual([]);
  });

  it("activatePlaybookEntry 拒绝弱 CI95 条目并放行有效 CI95 条目", async () => {
    const workspace = await tempWorkspace();
    const idNull = "exp_1111111111111111";
    const idSpan = "exp_2222222222222222";
    const idZero = "exp_3333333333333333";
    const idInv = "exp_4444444444444444";
    const idValid = "exp_6666666666666666";

    await appendPlaybookEvents(workspace, [
      addOp(candidateEntry(workspace, idNull, { trials: 20, riskDiff: 0.2, ci95: null })),
      addOp(candidateEntry(workspace, idSpan, { trials: 20, riskDiff: 0.2, ci95: [-0.2, 0.4] })),
      addOp(candidateEntry(workspace, idZero, { trials: 20, riskDiff: 0.2, ci95: [0, 0.4] })),
      addOp(candidateEntry(workspace, idInv, { trials: 20, riskDiff: 0.2, ci95: [0.3, 0.1] })),
      addOp(candidateEntry(workspace, idValid, { trials: 20, riskDiff: 0.25, ci95: [0.05, 0.45] })),
    ]);

    for (const badId of [idNull, idSpan, idZero, idInv]) {
      const res = await activatePlaybookEntry(workspace, badId, { now: 3_000, apply: true });
      expect(res.outcome).toBe("refused");
      if (res.outcome !== "refused") throw new Error("unreachable");
      expect(res.blockers.map((b) => b.code)).toContain("insufficient-statistical-evidence");
    }

    const dry = await activatePlaybookEntry(workspace, idValid, { now: 3_000 });
    expect(dry.outcome).toBe("dry-run");

    const applied = await activatePlaybookEntry(workspace, idValid, { now: 3_000, apply: true });
    expect(applied.outcome).toBe("activated");

    const entries = (await loadPlaybook(workspace)).entries;
    expect(entries.find((e) => e.id === idValid)?.status).toBe("active");
    expect(entries.find((e) => e.id === idSpan)?.status).toBe("candidate");
  });

  it("buildEvolveReport 排除无效/跨 0 CI95，仅纳入严格正区间并回填 ci95 字段", async () => {
    const workspace = await tempWorkspace();
    const idNull = "exp_aaaaaaaaaaaaaaaa";
    const idSpan = "exp_bbbbbbbbbbbbbbbb";
    const idValid = "exp_cccccccccccccccc";

    await appendPlaybookEvents(workspace, [
      addOp(candidateEntry(workspace, idNull, { trials: 20, riskDiff: 0.2, ci95: null })),
      addOp(candidateEntry(workspace, idSpan, { trials: 20, riskDiff: 0.2, ci95: [-0.1, 0.3] })),
      addOp(candidateEntry(workspace, idValid, { trials: 20, riskDiff: 0.22, ci95: [0.05, 0.4] })),
    ]);

    const report = await buildEvolveReport(workspace, 3_000);
    expect(report.playbook.activatable).toEqual([idValid]);
    expect(report.activationCandidates).toHaveLength(1);
    expect(report.activationCandidates[0]).toMatchObject({
      id: idValid,
      riskDiff: 0.22,
      ci95: [0.05, 0.4],
      trials: 20,
      evidence: 1,
    });
  });

  it("runEvolveActivateList 与 runEvolveActivate 及 CLI 输出暴露 insufficient-statistical-evidence", async () => {
    const workspace = await tempWorkspace();
    const idSpan = "exp_dddddddddddddddd";
    const idValid = "exp_eeeeeeeeeeeeeeee";

    await appendPlaybookEvents(workspace, [
      addOp(candidateEntry(workspace, idSpan, { trials: 20, riskDiff: 0.2, ci95: [-0.2, 0.4] })),
      addOp(candidateEntry(workspace, idValid, { trials: 20, riskDiff: 0.25, ci95: [0.05, 0.45] })),
    ]);

    const listed = await runEvolveActivateList(["--workspace", workspace]);
    const spanRow = listed.entries.find((e) => e.id === idSpan);
    const validRow = listed.entries.find((e) => e.id === idValid);
    expect(spanRow?.activatable).toBe(false);
    expect(spanRow?.blockers.map((b) => b.code)).toContain("insufficient-statistical-evidence");
    expect(validRow?.activatable).toBe(true);

    const listText = formatEvolveActivateList(listed);
    expect(listText).toContain(idSpan);
    expect(listText).toContain("insufficient-statistical-evidence");

    const activateOut = await runEvolveActivate([idSpan, "--workspace", workspace]);
    expect(activateOut.result.outcome).toBe("refused");
    if (activateOut.result.outcome !== "refused") throw new Error("unreachable");
    expect(activateOut.result.blockers.map((b) => b.code)).toContain("insufficient-statistical-evidence");

    const activateText = formatEvolveActivate(activateOut);
    expect(activateText).toContain("insufficient-statistical-evidence");
    expect(activateText).toContain("统计证据不足");

    const { stdout: jsonOut } = await execFileAsync(
      process.execPath,
      ["--import", "tsx", "scripts/evolve-activate.ts", "list", "--workspace", workspace, "--json"],
      { cwd: process.cwd() },
    );
    const parsed = JSON.parse(jsonOut) as Awaited<ReturnType<typeof runEvolveActivateList>>;
    const cliRow = parsed.entries.find((e) => e.id === idSpan);
    expect(cliRow?.blockers.map((b) => b.code)).toContain("insufficient-statistical-evidence");
  });
});
