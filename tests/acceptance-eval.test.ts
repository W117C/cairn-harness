import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ACCEPTANCE_TASKS } from "../src/agent/eval/acceptance-judges.js";
import {
  runAcceptanceSuite,
  runNegativeControls,
  runToolScalingBenchmark,
  UNVERIFIED_MODEL_IDENTITY,
} from "../src/agent/eval/acceptance-suite.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function dirname(p: string): string {
  return resolve(p, "..");
}

function snapshotFixturesDir(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (cur: string) => {
    for (const entry of readdirSync(cur).sort()) {
      const full = join(cur, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else out.set(full, readFileSync(full));
    }
  };
  walk(dir);
  return out;
}

describe("Stage 1 18-Task Acceptance Baseline & Eval Runner", () => {
  it("passes all 18 positive tasks + O-boundary-501 in scripted mode without mutating fixtures", async () => {
    const fixturesRoot = join(REPO_ROOT, "fixtures", "acceptance");
    const before = snapshotFixturesDir(fixturesRoot);

    const report = await runAcceptanceSuite({
      mode: "scripted",
      includeControls: false,
      includeToolScaling: false,
      keepWorkspaces: true,
    });

    try {
      expect(report.byDomain.programming.total).toBe(6);
      expect(report.byDomain.research.total).toBe(6);
      expect(report.byDomain.office.total).toBe(6);
      expect(report.byDomain.programming.passed).toBe(6);
      expect(report.byDomain.research.passed).toBe(6);
      expect(report.byDomain.office.passed).toBe(6);
      expect(report.firstPassRate).toBe(1);
      expect(report.finalPassRate).toBe(1);

      expect(report.boundary501).not.toBeNull();
      expect(report.boundary501?.excludedFrom18Denominator).toBe(true);
      expect(report.boundary501?.status).toBe("passed");
      expect(report.tasks).toHaveLength(ACCEPTANCE_TASKS.length);

      for (const task of report.tasks) {
        expect(task.status, `${task.taskId}: ${task.verdict?.reasons.join("; ") ?? ""}`).toBe("passed");
        expect(task.workspaceDir).toBeTruthy();
        expect(task.workspaceDir!.startsWith(fixturesRoot)).toBe(false);
        expect(task.memoryDir).toBeTruthy();
        expect(task.memoryDir!.startsWith(fixturesRoot)).toBe(false);
      }
    } finally {
      // Cleanup workspaces kept for inspection
      const { rm } = await import("node:fs/promises");
      for (const t of report.tasks) {
        if (t.workspaceDir) await rm(t.workspaceDir, { recursive: true, force: true });
        if (t.memoryDir) await rm(t.memoryDir, { recursive: true, force: true });
      }
    }

    const after = snapshotFixturesDir(fixturesRoot);
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [k, buf] of before) {
      expect(after.get(k)?.equals(buf)).toBe(true);
    }
  });

  it("auto-cleans isolated sandboxes for multi-session tasks (P2, R3, O4) by default", async () => {
    const report = await runAcceptanceSuite({
      mode: "scripted",
      taskIds: ["P2", "R3", "O4"],
      includeControls: false,
      includeToolScaling: false,
    });

    expect(report.tasks).toHaveLength(3);
    for (const t of report.tasks) {
      expect(t.status).toBe("passed");
      expect(t.workspaceDir).toBeUndefined();
      expect(t.memoryDir).toBeUndefined();
    }
  });

  it("catches 100% of negative controls with expected failureClass", async () => {
    const controls = await runNegativeControls();
    expect(controls.length).toBeGreaterThanOrEqual(14);
    for (const ctrl of controls) {
      expect(ctrl.caught, `${ctrl.controlId} was not caught`).toBe(true);
      expect(ctrl.verdict.passed).toBe(false);
      expect(ctrl.verdict.failureClass).toBe(ctrl.expectedFailureClass);
    }
  });

  it("benchmarks 0/50/500/1000 tool-catalog scaling, finds >512 shuffled Chinese-alias tool, bounds schema, and blocks inactive direct call", async () => {
    const tiers = await runToolScalingBenchmark([0, 50, 500, 1000]);
    expect(tiers.map((t) => t.catalogSize)).toEqual([0, 50, 500, 1000]);

    for (const tier of tiers) {
      expect(tier.searchScanned).toBe(tier.catalogSize);
      expect(tier.foundBeyond512).toBe(true);
      expect(tier.matchedChineseAlias).toBe(true);
      expect(tier.inputSchemaBounded).toBe(true);
      expect(tier.inactiveRequiresActivation).toBe(true);
      expect(tier.inactiveDirectBlocked).toBe(true);
    }

    const tier1000 = tiers.find((t) => t.catalogSize === 1000)!;
    expect(tier1000.searchHits).toBeGreaterThan(0);
    expect(tier1000.searchScanned).toBe(1000);
  });

  it("reports honest status='not-run' (never counted as pass) when API key is missing", async () => {
    const report = await runAcceptanceSuite({
      mode: "live",
      provider: "openai",
      taskIds: ["P1", "R1", "O1"],
      includeControls: false,
      includeToolScaling: false,
      env: {},
    });

    expect(report.firstPassRate).toBe(0);
    expect(report.finalPassRate).toBe(0);
    expect(report.notRunSummary).toEqual({
      count: 3,
      reason: "missing-api-key",
      envKey: "OPENAI_API_KEY",
    });
    for (const t of report.tasks) {
      expect(t.status).toBe("not-run");
      expect(t.notRunReason).toBe("missing-api-key");
      expect(t.envKey).toBe("OPENAI_API_KEY");
      expect(t.modelIdentity).toBe(UNVERIFIED_MODEL_IDENTITY);
    }
  });

  it("falls back to '版本未核实' when live gateway omits server model identity, and records serverModelId when present", async () => {
    const mockFetchNoModel: typeof fetch = async () =>
      new Response(
        'data: {"id":"c0","choices":[{"delta":{"content":"无法完成，缺少权限"},"finish_reason":"stop"}]}\n' +
          'data: {"id":"c0","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20}}\n' +
          "data: [DONE]\n",
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );

    const noModelReport = await runAcceptanceSuite({
      mode: "live",
      provider: "openai",
      taskIds: ["R1"],
      includeControls: false,
      includeToolScaling: false,
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl: mockFetchNoModel,
      maxSteps: 2,
    });
    expect(noModelReport.tasks[0]?.status).toBe("failed");
    expect(noModelReport.tasks[0]?.modelIdentity).toBe(UNVERIFIED_MODEL_IDENTITY);
    expect(noModelReport.modelIdentity).toBe(UNVERIFIED_MODEL_IDENTITY);

    const mockFetchWithModel: typeof fetch = async () =>
      new Response(
        'data: {"id":"c1","model":"gpt-4o-2026-08-06","choices":[{"delta":{"content":"summary"},"finish_reason":"stop"}]}\n' +
          'data: {"id":"c1","model":"gpt-4o-2026-08-06","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":10}}\n' +
          "data: [DONE]\n",
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );

    const withModelReport = await runAcceptanceSuite({
      mode: "live",
      provider: "openai",
      taskIds: ["R1"],
      includeControls: false,
      includeToolScaling: false,
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl: mockFetchWithModel,
      maxSteps: 2,
    });
    expect(withModelReport.tasks[0]?.modelIdentity).toBe("gpt-4o-2026-08-06");
    expect(withModelReport.modelIdentity).toBe("gpt-4o-2026-08-06");
  });

  it("supports CLI --provider missing-key honest not-run exit 0 and --require-live exit 1", () => {
    const cleanEnv = { ...process.env };
    delete cleanEnv.OPENAI_API_KEY;

    const okRes = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/acceptance-eval.ts", "--provider", "openai", "--task", "P1", "--json"],
      { cwd: REPO_ROOT, encoding: "utf8", env: cleanEnv },
    );
    expect(okRes.status).toBe(0);
    const parsed = JSON.parse(okRes.stdout) as { notRunSummary?: { reason: string }; tasks: Array<{ status: string }> };
    expect(parsed.notRunSummary?.reason).toBe("missing-api-key");
    expect(parsed.tasks[0]?.status).toBe("not-run");

    const reqRes = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/acceptance-eval.ts",
        "--provider",
        "openai",
        "--task",
        "P1",
        "--require-live",
        "--json",
      ],
      { cwd: REPO_ROOT, encoding: "utf8", env: cleanEnv },
    );
    expect(reqRes.status).toBe(1);
    expect(existsSync(join(REPO_ROOT, "scripts", "acceptance-eval.ts"))).toBe(true);
  });
});
