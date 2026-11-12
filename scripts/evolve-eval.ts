// 离线评估 CLI（Cairn Evolve · P3 补齐）：从 JSON 读 baseline/candidate runs，配对评估并写候选档案。
// 不自动晋升；promotion 会再查 holdout。
//
// 输入 JSON：
//   { "cohort": "batch-v1", "tasks": [{"id":"t1","split":"holdout"}],
//     "baseline": [{"taskId":"t1","ok":true,"costUsd":1}],
//     "candidate": [{"taskId":"t1","ok":true,"costUsd":1}] }
// cohort 可选。同批 Pareto 比较要求一致的模型、预算、判卷与任务版本，且共用同一份基线运行。
//
// 用法：
//   node --import tsx scripts/evolve-eval.ts record <cand_id> --workspace <w> --file <input.json> [--json]
//   node --import tsx scripts/evolve-eval.ts show <cand_id> --workspace <w> [--json]

import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadCandidate } from "../src/main/evolve/candidate-store";
import { recordOfflineEvaluation } from "../src/main/evolve/offline-eval-store";

interface ParsedArgs {
  command: string;
  positional: string[];
  flags: Map<string, string | true>;
}

function parseArgs(args: readonly string[]): ParsedArgs {
  const command = args.find((arg) => !arg.startsWith("-")) ?? "";
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        flags.set(key, next);
        i += 1;
      } else {
        flags.set(key, true);
      }
      continue;
    }
    if (!arg.startsWith("-")) positional.push(arg);
  }
  return { command, positional: positional.filter((value) => value !== command), flags };
}

function workspaceOf(flags: Map<string, string | true>): string {
  const value = flags.get("workspace");
  return resolve(typeof value === "string" ? value : process.cwd());
}

export interface EvolveEvalOutput {
  command: string;
  text: string;
  json: unknown;
}

export async function runEvolveEval(args: readonly string[]): Promise<EvolveEvalOutput> {
  const parsed = parseArgs(args);
  const workspace = workspaceOf(parsed.flags);
  const id = parsed.positional[0];
  if (id === undefined) throw new Error(parsed.command + " 需要候选 id");
  if (parsed.command === "record") {
    const file = parsed.flags.get("file");
    if (typeof file !== "string") throw new Error("record 需要 --file <input.json>");
    const input: unknown = JSON.parse(readFileSync(resolve(file), "utf8"));
    const recorded = await recordOfflineEvaluation(workspace, id, input);
    const result = recorded.result;
    return {
      command: "record",
      text: [
        "candidate " + recorded.candidate.id + " → " + recorded.candidate.status,
        "offline " + result.status + " / " + result.decision,
        "holdout " + (result.holdoutScores === null ? "不可测" : "success " + String(result.holdoutScores.success)
          + " / cost " + (result.holdoutScores.costUsd === null ? "不可定价" : String(result.holdoutScores.costUsd))
          + " / safety " + result.holdoutScores.safety),
        "McNemar p " + (result.mcnemarP === null ? "不可测" : result.mcnemarP.toFixed(4)),
        result.reason,
      ].join("\n"),
      json: recorded,
    };
  }
  if (parsed.command === "show") {
    const candidate = await loadCandidate(workspace, id);
    if (candidate === null) throw new Error("候选不存在或坏档：" + id);
    return {
      command: "show",
      text: candidate.id + " · " + candidate.status + "\n" + JSON.stringify(candidate.eval, null, 2),
      json: candidate,
    };
  }
  throw new Error("未知命令（record / show）：" + parsed.command);
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;

if (invokedDirectly) {
  const args = process.argv.slice(2);
  runEvolveEval(args)
    .then((out) => {
      console.log(args.includes("--json") ? JSON.stringify(out.json, null, 2) : out.text);
    })
    .catch((err: unknown) => {
      console.error("[evolve-eval] " + (err instanceof Error ? err.message : String(err)));
      process.exitCode = 1;
    });
}
