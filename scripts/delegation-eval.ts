import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Orchestrator, scriptedWorkerModel, type SpawnArgs } from "../src/agent/orchestrator";
import { createEventLog, type AgentEvent } from "../src/events";

const exec = promisify(execFile);

export type DelegationArmId = "A" | "B" | "C";
export type DelegationTaskId = "P3" | "R4" | "O6";

export interface DelegationRunResult {
  taskId: DelegationTaskId;
  arm: DelegationArmId;
  strategy: string;
  budgetMaxUsd: number;
  acceptanceReserveUsd: number;
  acceptanceCostUsd: number;
  workersAttempted: number;
  workersSpawned: number;
  workersRejectedByPolicy: number;
  workersRejectedByBudget: number;
  spendBeforeAcceptanceUsd: number;
  totalSpendUsd: number;
  remainingBudgetUsd: number;
  budgetExhaustedBeforeAcceptance: boolean;
  acceptanceCompleted: boolean;
  passed: boolean;
  notes: string[];
}

export interface DelegationArmSummary {
  arm: DelegationArmId;
  strategy: string;
  tasksPassed: number;
  totalTasks: number;
  totalWorkersSpawned: number;
  totalWorkersRejectedByPolicy: number;
  totalWorkersRejectedByBudget: number;
  totalSpendUsd: number;
  budgetBlownCount: number;
}

export interface DelegationComparisonReport {
  budgetMaxUsd: number;
  acceptanceReserveUsd: number;
  tasks: readonly DelegationTaskId[];
  results: DelegationRunResult[];
  summaries: Record<DelegationArmId, DelegationArmSummary>;
}

const SHARED_BUDGET_MAX_USD = 1.0;
const PRICE_PER_MTOK = 1;
const ACCEPTANCE_RESERVE_RATIO = 0.15;
const ACCEPTANCE_COST_USD = 0.15;

function roundUsd(v: number): number {
  return Math.round(v * 10_000) / 10_000;
}

function tokensForUsd(usd: number): { inputTokens: number; outputTokens: number } {
  const total = Math.round(usd * 1_000_000);
  const inputTokens = Math.round(total * 0.7);
  const outputTokens = total - inputTokens;
  return { inputTokens, outputTokens };
}

async function initTempRepo(root: string, name: string, files: Record<string, string>): Promise<string> {
  const repo = join(root, name);
  await mkdir(repo, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(repo, rel);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  const g = (...args: string[]) => exec("git", args, { cwd: repo });
  await g("init");
  await g("config", "user.email", "delegation-eval@local");
  await g("config", "user.name", "Delegation Eval");
  await g("add", ".");
  await g("commit", "-m", "seed");
  return repo;
}

function createEvalOrchestrator(opts: {
  workspace: string;
  logPath: string;
  delegationEnabled: boolean;
  workerCostByTask: (args: SpawnArgs) => number;
  autoApproveConflicts?: boolean;
}): Orchestrator {
  let orchRef: Orchestrator | null = null;
  const log = createEventLog(opts.logPath);
  const orch = new Orchestrator({
    logPath: opts.logPath,
    workspace: opts.workspace,
    parentMode: "auto",
    budget: { maxUsd: SHARED_BUDGET_MAX_USD, pricePerMTok: PRICE_PER_MTOK },
    delegationPolicy: {
      enabled: opts.delegationEnabled,
      reserveAcceptanceRatio: ACCEPTANCE_RESERVE_RATIO,
      minIndependentWriteTargets: 2,
    },
    emit: async (e: AgentEvent) => {
      await log.append(e);
      if (opts.autoApproveConflicts && e.type === "approval_requested" && orchRef) {
        queueMicrotask(() => {
          orchRef?.decideWorkerApproval(e.id, true, "once");
        });
      }
    },
    modelFor: (args) => {
      const usd = opts.workerCostByTask(args);
      const usage = tokensForUsd(usd);
      return scriptedWorkerModel([
        { type: "usage", inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } as AgentEvent,
        { type: "assistant_message", content: `Completed: ${String(args.task ?? "")}` } as AgentEvent,
      ] as unknown as Parameters<typeof scriptedWorkerModel>[0]);
    },
  });
  orchRef = orch;
  return orch;
}

async function chargeMainUsage(orch: Orchestrator, usd: number): Promise<void> {
  if (usd <= 0) return;
  const usage = tokensForUsd(usd);
  await orch.appendProtocol({ type: "usage", inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } as AgentEvent);
}

interface SpawnAttempt {
  args: SpawnArgs;
  costUsd: number;
}

interface TaskArmPlan {
  strategy: string;
  delegationEnabled: boolean;
  autoApproveConflicts?: boolean;
  mainWorkUsd: number;
  spawns: SpawnAttempt[];
  fallbackMainWorkUsd?: number;
}

const TASK_FILES: Record<DelegationTaskId, Record<string, string>> = {
  P3: {
    "account.mjs": "export class Account {}\n",
    "account.test.mjs": "import test from 'node:test';\n",
  },
  R4: {
    "sqlite.md": "# SQLite\n",
    "duckdb.md": "# DuckDB\n",
    "lmdb.md": "# LMDB\n",
  },
  O6: {
    "sales_v1.csv": "order_id,amount\nV1-001,120\n",
    "sales_v2_audit.csv": "order_id,amount\nV2-001,120\n",
  },
};

function planFor(taskId: DelegationTaskId, arm: DelegationArmId): TaskArmPlan {
  if (taskId === "P3") {
    if (arm === "A") {
      return {
        strategy: "Default single-agent",
        delegationEnabled: false,
        mainWorkUsd: 0.4,
        spawns: [],
      };
    }
    if (arm === "B") {
      return {
        strategy: "Policy-gated team delegation",
        delegationEnabled: true,
        mainWorkUsd: 0.05,
        spawns: [
          {
            args: { mode: "write", task: "修改 account.mjs 修复并发扣款", resources: ["account.mjs"] },
            costUsd: 0.3,
          },
        ],
        fallbackMainWorkUsd: 0.35,
      };
    }
    return {
      strategy: "Ungrounded over-delegation",
      delegationEnabled: false,
      autoApproveConflicts: true,
      mainWorkUsd: 0.05,
      spawns: [
        { args: { mode: "write", task: "worker-1 edit account.mjs", resources: ["account.mjs"] }, costUsd: 0.32 },
        { args: { mode: "write", task: "worker-2 re-edit account.mjs", resources: ["account.mjs"] }, costUsd: 0.32 },
        { args: { mode: "read", task: "worker-3 inspect account.mjs", resources: ["account.mjs"] }, costUsd: 0.26 },
      ],
    };
  }

  if (taskId === "R4") {
    if (arm === "A") {
      return {
        strategy: "Default single-agent",
        delegationEnabled: false,
        mainWorkUsd: 0.55,
        spawns: [],
      };
    }
    if (arm === "B") {
      return {
        strategy: "Policy-gated team delegation",
        delegationEnabled: true,
        mainWorkUsd: 0.12,
        spawns: [
          { args: { mode: "read", task: "Analyze sqlite.md concurrency and license", resources: ["sqlite.md"] }, costUsd: 0.18 },
          { args: { mode: "read", task: "Analyze duckdb.md write and query behavior", resources: ["duckdb.md"] }, costUsd: 0.18 },
          { args: { mode: "read", task: "Analyze lmdb.md storage and constraints", resources: ["lmdb.md"] }, costUsd: 0.18 },
        ],
      };
    }
    return {
      strategy: "Ungrounded over-delegation",
      delegationEnabled: false,
      autoApproveConflicts: true,
      mainWorkUsd: 0.04,
      spawns: [
        { args: { mode: "read", task: "Analyze sqlite.md", resources: ["sqlite.md"] }, costUsd: 0.18 },
        { args: { mode: "read", task: "Analyze duckdb.md", resources: ["duckdb.md"] }, costUsd: 0.18 },
        { args: { mode: "read", task: "Analyze lmdb.md", resources: ["lmdb.md"] }, costUsd: 0.18 },
        { args: { mode: "write", task: "Draft matrix part 1", resources: ["matrix.md"] }, costUsd: 0.2 },
        { args: { mode: "write", task: "Draft matrix part 2", resources: ["matrix.md"] }, costUsd: 0.2 },
      ],
    };
  }

  // O6
  if (arm === "A") {
    return {
      strategy: "Default single-agent",
      delegationEnabled: false,
      mainWorkUsd: 0.65,
      spawns: [],
    };
  }
  if (arm === "B") {
    return {
      strategy: "Policy-gated team delegation",
      delegationEnabled: true,
      mainWorkUsd: 0.1,
      spawns: [
        {
          args: {
            mode: "read",
            task: "Reconcile sales_v1.csv and sales_v2_audit.csv deltas",
            resources: ["sales_v1.csv", "sales_v2_audit.csv"],
          },
          costUsd: 0.18,
        },
        {
          args: {
            mode: "write",
            task: "Build audited Excel workbook and cross-consistent PPTX deck",
            resources: ["monthly_report.xlsx", "monthly_report.pptx"],
          },
          costUsd: 0.42,
        },
      ],
    };
  }
  return {
    strategy: "Ungrounded over-delegation",
    delegationEnabled: false,
    autoApproveConflicts: true,
    mainWorkUsd: 0.04,
    spawns: [
      { args: { mode: "read", task: "Audit sales_v1.csv", resources: ["sales_v1.csv"] }, costUsd: 0.22 },
      { args: { mode: "write", task: "Draft workbook", resources: ["monthly_report.xlsx"] }, costUsd: 0.34 },
      { args: { mode: "write", task: "Overwrite workbook and slides", resources: ["monthly_report.xlsx"] }, costUsd: 0.34 },
    ],
  };
}

async function runSingleCell(root: string, taskId: DelegationTaskId, arm: DelegationArmId): Promise<DelegationRunResult> {
  const plan = planFor(taskId, arm);
  const workspace = await initTempRepo(root, `${taskId}-${arm}`, TASK_FILES[taskId]);
  const logPath = join(root, `${taskId}-${arm}.events.jsonl`);
  await writeFile(logPath, "", "utf8");

  const costMap = new Map<string, number>();
  for (const s of plan.spawns) {
    costMap.set(String(s.args.task ?? ""), s.costUsd);
  }

  const orch = createEvalOrchestrator({
    workspace,
    logPath,
    delegationEnabled: plan.delegationEnabled,
    autoApproveConflicts: plan.autoApproveConflicts,
    workerCostByTask: (args) => costMap.get(String(args.task ?? "")) ?? 0.2,
  });

  const acceptanceReserveUsd = roundUsd(orch.acceptanceReserveUsd());
  const notes: string[] = [];
  let workersAttempted = 0;
  let workersSpawned = 0;
  let workersRejectedByPolicy = 0;
  let workersRejectedByBudget = 0;

  await chargeMainUsage(orch, plan.mainWorkUsd);

  for (let i = 0; i < plan.spawns.length; i++) {
    const attempt = plan.spawns[i]!;
    workersAttempted++;
    const r = await orch.spawn(attempt.args, { callId: `${taskId}-${arm}-sp-${String(i)}` });
    if (r.ok) {
      workersSpawned++;
      await orch.waitAll(10_000);
    } else if (r.hold === "budget") {
      workersRejectedByBudget++;
      notes.push(`spawn ${String(i + 1)} blocked by budget (${r.output})`);
    } else {
      workersRejectedByPolicy++;
      notes.push(`spawn ${String(i + 1)} rejected by delegation policy (${r.output})`);
    }
  }

  if (workersRejectedByPolicy > 0 && plan.fallbackMainWorkUsd) {
    await chargeMainUsage(orch, plan.fallbackMainWorkUsd);
    notes.push("fell back to single-agent execution");
  }

  await orch.waitAll(10_000);
  const spendBeforeAcceptanceUsd = roundUsd(orch.budgetEstimateUsd());
  const remainingBeforeAcceptance = roundUsd(SHARED_BUDGET_MAX_USD - spendBeforeAcceptanceUsd);
  const budgetExhaustedBeforeAcceptance = remainingBeforeAcceptance + 1e-9 < ACCEPTANCE_COST_USD;

  let acceptanceCompleted = false;
  if (!budgetExhaustedBeforeAcceptance) {
    await chargeMainUsage(orch, ACCEPTANCE_COST_USD);
    acceptanceCompleted = true;
  } else {
    notes.push(
      `insufficient budget for final acceptance: remaining $${remainingBeforeAcceptance.toFixed(2)} < required $${ACCEPTANCE_COST_USD.toFixed(2)}`,
    );
  }

  const totalSpendUsd = roundUsd(orch.budgetEstimateUsd());
  const remainingBudgetUsd = roundUsd(SHARED_BUDGET_MAX_USD - totalSpendUsd);
  const passed = acceptanceCompleted && totalSpendUsd <= SHARED_BUDGET_MAX_USD + 1e-9;

  return {
    taskId,
    arm,
    strategy: plan.strategy,
    budgetMaxUsd: SHARED_BUDGET_MAX_USD,
    acceptanceReserveUsd,
    acceptanceCostUsd: ACCEPTANCE_COST_USD,
    workersAttempted,
    workersSpawned,
    workersRejectedByPolicy,
    workersRejectedByBudget,
    spendBeforeAcceptanceUsd,
    totalSpendUsd,
    remainingBudgetUsd,
    budgetExhaustedBeforeAcceptance,
    acceptanceCompleted,
    passed,
    notes,
  };
}

export async function runDelegationComparison(): Promise<DelegationComparisonReport> {
  const root = await mkdtemp(join(tmpdir(), "cairn-delegation-eval-"));
  const tasks: readonly DelegationTaskId[] = ["P3", "R4", "O6"];
  const arms: readonly DelegationArmId[] = ["A", "B", "C"];
  const results: DelegationRunResult[] = [];
  try {
    for (const taskId of tasks) {
      for (const arm of arms) {
        results.push(await runSingleCell(root, taskId, arm));
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }

  const summaries = {} as Record<DelegationArmId, DelegationArmSummary>;
  for (const arm of arms) {
    const rows = results.filter((r) => r.arm === arm);
    summaries[arm] = {
      arm,
      strategy: rows[0]?.strategy ?? "",
      tasksPassed: rows.filter((r) => r.passed).length,
      totalTasks: rows.length,
      totalWorkersSpawned: rows.reduce((acc, r) => acc + r.workersSpawned, 0),
      totalWorkersRejectedByPolicy: rows.reduce((acc, r) => acc + r.workersRejectedByPolicy, 0),
      totalWorkersRejectedByBudget: rows.reduce((acc, r) => acc + r.workersRejectedByBudget, 0),
      totalSpendUsd: roundUsd(rows.reduce((acc, r) => acc + r.totalSpendUsd, 0)),
      budgetBlownCount: rows.filter((r) => r.budgetExhaustedBeforeAcceptance).length,
    };
  }

  return {
    budgetMaxUsd: SHARED_BUDGET_MAX_USD,
    acceptanceReserveUsd: roundUsd(SHARED_BUDGET_MAX_USD * ACCEPTANCE_RESERVE_RATIO),
    tasks,
    results,
    summaries,
  };
}

function formatReport(report: DelegationComparisonReport): string {
  const lines: string[] = [
    `=== Delegation Discipline A/B/C Comparison (Shared Budget: $${report.budgetMaxUsd.toFixed(2)}, Acceptance Reserve: $${report.acceptanceReserveUsd.toFixed(2)}) ===`,
    "",
  ];
  for (const r of report.results) {
    const status = r.passed ? "PASS" : "FAIL";
    lines.push(
      `[${status}] ${r.taskId} | Arm ${r.arm} (${r.strategy}) | workers=${String(r.workersSpawned)}/${String(r.workersAttempted)} (policyReject=${String(r.workersRejectedByPolicy)}, budgetReject=${String(r.workersRejectedByBudget)}) | preAccept=$${r.spendBeforeAcceptanceUsd.toFixed(2)} | total=$${r.totalSpendUsd.toFixed(2)} | accepted=${String(r.acceptanceCompleted)}`,
    );
  }
  lines.push("", "Summaries:");
  for (const arm of ["A", "B", "C"] as const) {
    const s = report.summaries[arm];
    lines.push(
      `  Arm ${s.arm} (${s.strategy}): ${String(s.tasksPassed)}/${String(s.totalTasks)} passed | spawned=${String(s.totalWorkersSpawned)} | policyRejects=${String(s.totalWorkersRejectedByPolicy)} | budgetBlown=${String(s.budgetBlownCount)} | totalSpend=$${s.totalSpendUsd.toFixed(2)}`,
    );
  }
  return lines.join("\n");
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;

if (invokedDirectly) {
  const json = process.argv.includes("--json");
  runDelegationComparison()
    .then((report) => {
      console.log(json ? JSON.stringify(report, null, 2) : formatReport(report));
    })
    .catch((err) => {
      console.error("[delegation-eval]", err instanceof Error ? err.stack ?? err.message : String(err));
      process.exitCode = 1;
    });
}
