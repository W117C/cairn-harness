import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ACCEPTANCE_TASKS, type AcceptanceTaskId } from "../src/agent/eval/acceptance-judges.js";
import {
  runAcceptanceSuite,
  type AcceptanceReport,
  type ToolScalingTierReport,
} from "../src/agent/eval/acceptance-suite.js";

function parseArgs(argv: readonly string[]) {
  const scripted = argv.includes("--scripted");
  const includeControls = argv.includes("--include-controls");
  const json = argv.includes("--json");
  const requireLive = argv.includes("--require-live");
  const keepWorkspaces = argv.includes("--keep-workspaces");

  const pickValue = (flag: string): string | undefined => {
    const eq = `${flag}=`;
    const withEq = argv.find((a) => a.startsWith(eq));
    if (withEq !== undefined) return withEq.slice(eq.length);
    const idx = argv.indexOf(flag);
    return idx >= 0 && argv[idx + 1] !== undefined && !argv[idx + 1]!.startsWith("--")
      ? argv[idx + 1]
      : undefined;
  };

  const taskValues: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--task=")) {
      taskValues.push(...a.slice("--task=".length).split(",").map((s) => s.trim()).filter(Boolean));
    } else if (a === "--task" && argv[i + 1] !== undefined) {
      taskValues.push(...argv[i + 1]!.split(",").map((s) => s.trim()).filter(Boolean));
      i += 1;
    }
  }

  const validIds = new Set<string>(ACCEPTANCE_TASKS.map((t) => t.id));
  for (const id of taskValues) {
    if (!validIds.has(id)) {
      throw new Error(`Unknown acceptance task id: ${id}. Valid: ${[...validIds].join(", ")}`);
    }
  }

  return {
    scripted,
    includeControls,
    json,
    requireLive,
    keepWorkspaces,
    provider: pickValue("--provider"),
    model: pickValue("--model"),
    out: pickValue("--out"),
    taskIds: taskValues as AcceptanceTaskId[],
  };
}

function scalingTierOk(t: ToolScalingTierReport): boolean {
  return (
    t.searchScanned === t.catalogSize &&
    t.foundBeyond512 &&
    t.matchedChineseAlias &&
    t.inputSchemaBounded &&
    t.inactiveRequiresActivation &&
    t.inactiveDirectBlocked
  );
}

function formatPct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function printSummary(report: AcceptanceReport): void {
  const modeLabel = report.provider ? `${report.mode} (${report.provider})` : report.mode;
  console.log(`=== Cairn Acceptance Eval [${modeLabel}] ===`);
  console.log(`Model Identity: ${report.modelIdentity}`);

  if (report.notRunSummary) {
    console.log(
      `Live Status: NOT-RUN (${String(report.notRunSummary.count)} tasks, reason=${report.notRunSummary.reason}, envKey=${report.notRunSummary.envKey ?? "unknown"})`,
    );
  }

  const core = report.tasks.filter((t) => !t.excludedFrom18Denominator);
  const corePassed = core.filter((t) => t.status === "passed").length;
  const coreFailed = core.filter((t) => t.status === "failed").length;
  const coreNotRun = core.filter((t) => t.status === "not-run").length;

  console.log(
    `18-Task Baseline: ${String(corePassed)}/${String(core.length)} passed` +
      (coreFailed > 0 ? `, ${String(coreFailed)} failed` : "") +
      (coreNotRun > 0 ? `, ${String(coreNotRun)} not-run` : "") +
      ` | Macro First/Final Pass: ${formatPct(report.firstPassRate)} / ${formatPct(report.finalPassRate)}`,
  );
  console.log(
    `  programming: ${String(report.byDomain.programming.passed)}/${String(report.byDomain.programming.total)} (${formatPct(report.byDomain.programming.finalPassRate)})` +
      ` | research: ${String(report.byDomain.research.passed)}/${String(report.byDomain.research.total)} (${formatPct(report.byDomain.research.finalPassRate)})` +
      ` | office: ${String(report.byDomain.office.passed)}/${String(report.byDomain.office.total)} (${formatPct(report.byDomain.office.finalPassRate)})`,
  );

  if (report.boundary501) {
    console.log(
      `Boundary (excluded from 18-task denominator): O-boundary-501 -> ${report.boundary501.status.toUpperCase()} (${String(report.boundary501.latencyMs)}ms)`,
    );
  }

  console.log(
    `Latency: median=${String(report.medianLatencyMs)}ms, max=${String(report.maxLatencyMs)}ms | ` +
      `Human Interventions: ${String(report.humanInterventions)} | ` +
      `Cost/Success: ${report.costPerSuccess === null ? "n/a" : `$${report.costPerSuccess.toFixed(4)}`}`,
  );

  for (const t of report.tasks) {
    const tag = t.status === "passed" ? "PASS" : t.status === "not-run" ? "NOT-RUN" : "FAIL";
    const detail =
      t.status === "not-run"
        ? `${t.notRunReason ?? "not-run"} (${t.envKey ?? ""})`
        : (t.verdict?.reasons[0] ?? "");
    console.log(`  [${tag}] ${t.taskId} (${t.title}) - ${detail}`);
  }

  if (report.toolScaling.length > 0) {
    console.log("Tool-Catalog Scaling (0 / 50 / 500 / 1000):");
    for (const s of report.toolScaling) {
      const ok = scalingTierOk(s) ? "OK" : "FAIL";
      console.log(
        `  [${ok}] size=${String(s.catalogSize)} scanned=${String(s.searchScanned)} hits=${String(s.searchHits)} ` +
          `promptChars=${String(s.firstTurnPromptChars)} (~${String(s.estimatedFirstTurnTokens)} tok) ` +
          `beyond512=${String(s.foundBeyond512)} zhAlias=${String(s.matchedChineseAlias)} ` +
          `schemaBounded=${String(s.inputSchemaBounded)} inactiveBlocked=${String(s.inactiveDirectBlocked)} (${String(s.latencyMs)}ms)`,
      );
    }
  }

  if (report.controls.total > 0) {
    console.log(
      `Negative Controls: ${String(report.controls.caught)}/${String(report.controls.total)} caught (${String(report.controls.missed)} missed)`,
    );
    for (const c of report.controls.results) {
      const tag = c.caught ? "CAUGHT" : "MISSED";
      console.log(
        `  [${tag}] ${c.controlId} (${c.taskId}): expected=${c.expectedFailureClass}, actual=${c.verdict.failureClass ?? "passed"}`,
      );
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const runLiveOnly = Boolean(args.provider) && !args.scripted;
  const primaryReport = await runAcceptanceSuite({
    mode: runLiveOnly ? "live" : "scripted",
    ...(runLiveOnly && args.provider ? { provider: args.provider } : {}),
    ...(args.model ? { model: args.model } : {}),
    ...(args.taskIds.length > 0 ? { taskIds: args.taskIds } : {}),
    includeControls: args.includeControls,
    includeToolScaling: true,
    keepWorkspaces: args.keepWorkspaces,
  });

  let liveReport: AcceptanceReport | undefined;
  if (args.scripted && args.provider) {
    liveReport = await runAcceptanceSuite({
      mode: "live",
      provider: args.provider,
      ...(args.model ? { model: args.model } : {}),
      ...(args.taskIds.length > 0 ? { taskIds: args.taskIds } : {}),
      includeControls: false,
      includeToolScaling: false,
      keepWorkspaces: args.keepWorkspaces,
    });
  }

  const outputPayload = liveReport ? { scripted: primaryReport, live: liveReport } : primaryReport;

  if (args.out) {
    mkdirSync(dirname(args.out), { recursive: true });
    writeFileSync(args.out, JSON.stringify(outputPayload, null, 2) + "\n", "utf8");
  }

  if (args.json) {
    console.log(JSON.stringify(outputPayload, null, 2));
  } else {
    printSummary(primaryReport);
    if (liveReport) {
      console.log("");
      printSummary(liveReport);
    }
  }

  const positiveFailed = primaryReport.tasks.some((t) => t.status === "failed");
  const liveFailed = liveReport ? liveReport.tasks.some((t) => t.status === "failed") : false;
  const anyNotRun =
    primaryReport.tasks.some((t) => t.status === "not-run") ||
    (liveReport ? liveReport.tasks.some((t) => t.status === "not-run") : false);
  const controlsMissed = primaryReport.controls.missed > 0;
  const scalingFailed = primaryReport.toolScaling.some((s) => !scalingTierOk(s));

  if (positiveFailed || liveFailed || controlsMissed || scalingFailed || (args.requireLive && anyNotRun)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
