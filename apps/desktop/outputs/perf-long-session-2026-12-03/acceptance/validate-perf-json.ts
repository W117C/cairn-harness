// 独立验收：只校验成员已经落盘的 7 份 smoke JSON 的结构、预算与不变量。
// 不重跑性能（按验收指令，发现行为 FAIL 后停止长跑）；不改动成员文件。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

const dir = join(import.meta.dirname, "..");
const files = [
  "run-400-1.json", "run-400-2.json",
  "run-800-1.json", "run-800-2.json", "run-800-3.json", "run-800-4.json", "run-800-5.json",
];
const expectedBudget = { p95Ms: 200, maxMs: 500, startupMs: 1500, openMs: 1500 };

type Perf = {
  turns: number;
  samples: number;
  startupMs: number;
  openMs: number;
  runningStarted: boolean;
  frameMs: { p50: number; p95: number; max: number; all: number[] };
  dom: { nodes: number; users: number; assistants: number; tools: number; historyPresent: boolean; lastPresent: boolean };
  errors: unknown[];
  budgets: typeof expectedBudget;
};

const rows: Array<Record<string, unknown>> = [];
const failures: string[] = [];
for (const file of files) {
  const path = join(dir, file);
  const text = readFileSync(path, "utf8");
  const data = JSON.parse(text) as Perf;
  const expectedTurns = Number(/run-(\d+)-/.exec(file)?.[1]);
  const checks: Array<[string, boolean]> = [
    ["turns", data.turns === expectedTurns],
    ["samples", data.samples === 40],
    ["runningStarted", data.runningStarted === true],
    ["errorsEmpty", Array.isArray(data.errors) && data.errors.length === 0],
    ["open<=budget", data.openMs <= data.budgets.openMs],
    ["p95<=budget", data.frameMs.p95 <= data.budgets.p95Ms],
    ["max<=budget", data.frameMs.max <= data.budgets.maxMs],
    ["startup<=budget", data.startupMs <= data.budgets.startupMs],
    ["budgetsUnchanged", JSON.stringify(data.budgets) === JSON.stringify(expectedBudget)],
    ["domUsers=turns+1", data.dom.users === data.turns + 1],
    ["domAssistants=turns+1", data.dom.assistants === data.turns + 1],
    ["domTools=turns", data.dom.tools === data.turns],
    ["historyPresent", data.dom.historyPresent === true],
    ["lastPresent", data.dom.lastPresent === true],
    ["max=observedMax", Math.abs(data.frameMs.max - Math.max(...data.frameMs.all)) < 1e-9],
  ];
  const bad = checks.filter(([, ok]) => !ok).map(([name]) => name);
  if (bad.length > 0) failures.push(`${file}: ${bad.join(",")}`);
  const sha256 = createHash("sha256").update(text).digest("hex");
  rows.push({
    file,
    sha256,
    turns: data.turns,
    openMs: Number(data.openMs.toFixed(1)),
    p95: Number(data.frameMs.p95.toFixed(2)),
    max: Number(data.frameMs.max.toFixed(2)),
    startupMs: Number(data.startupMs.toFixed(1)),
    domNodes: data.dom.nodes,
    users: data.dom.users,
    assistants: data.dom.assistants,
    tools: data.dom.tools,
    errors: data.errors.length,
    checks: checks.length,
    failedChecks: bad,
  });
}

const group = (turns: number) => rows.filter((r) => r.turns === turns);
const summary = {
  generatedAt: new Date().toISOString(),
  memberFiles: files.length,
  allChecksPass: failures.length === 0,
  failures,
  runs400: group(400),
  runs800: group(800),
  range800: {
    openMs: [Math.min(...group(800).map((r) => r.openMs as number)), Math.max(...group(800).map((r) => r.openMs as number))],
    p95: [Math.min(...group(800).map((r) => r.p95 as number)), Math.max(...group(800).map((r) => r.p95 as number))],
    max: [Math.min(...group(800).map((r) => r.max as number)), Math.max(...group(800).map((r) => r.max as number))],
  },
  range400: {
    openMs: [Math.min(...group(400).map((r) => r.openMs as number)), Math.max(...group(400).map((r) => r.openMs as number))],
    p95: [Math.min(...group(400).map((r) => r.p95 as number)), Math.max(...group(400).map((r) => r.p95 as number))],
    max: [Math.min(...group(400).map((r) => r.max as number)), Math.max(...group(400).map((r) => r.max as number))],
  },
  note: "结构/预算校验通过不等于独立复现；本轮未重跑 400/800 长跑（见 说明.md）。",
};

console.log(JSON.stringify(summary, null, 2));
process.exit(failures.length === 0 ? 0 : 1);
