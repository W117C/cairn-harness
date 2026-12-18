// 模块包安装 CLI（SEMA 生命周期第 2、3 步的产线出口）：跑门 → 人工批准 → 安装。
//
// 为什么需要：`GateRunner` 与 `EvolutionPlane.installApprovedProposal` 此前只有判卷在调，
// 产线没有任何调用方 ⇒ `evolve-promote` 把包写进 modules/staging 之后就永远停在那里，
// 桌面「设置 → 进化 → 模块包」只能看、只能回滚，装不了。这里把那条链接上。
//
// 安全边界：
//  · 跑门执行面留在本文件（TCB 侧）：门命令取自 scripts/gate-manifest 的 `gateCommand()`
//    与 package.json scripts，src 只编排「跑哪几道」。
//  · 默认 dry-run：只注册 + 跑门 + 落账，不安装。`--approve <人>` 才进安装序。
//  · 安装走 `EvolutionPlane.installApprovedProposal`：自审批（approvedBy === actor）被它拒绝，
//    授权面从 modules/grants.json 现读，高危权限缺人工确认即拒装。
//
// 用法：
//   node --import tsx scripts/evolve-install.ts <id>@<version> [--workspace <w>] [--approve <人>] [--json]
//   node --import tsx scripts/evolve-install.ts list --workspace <w> [--json]

import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openEvolutionRegistry } from "../src/main/evolution/activation-host";
import { EvolutionPlane, ProposalRefusedError } from "../src/main/evolution/evolution-plane";
import { GateRunner, type GateRunResult } from "../src/main/evolution/gate-runner";
import { InstallRefusedError } from "../src/main/evolution/installer";
import { RegistryStateError, type ModuleRegistry } from "../src/main/evolution/registry";
import { gateCommand } from "./gate-manifest";
import { runCommand } from "./lib/gate-runner";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** 账面 actor：与桌面回滚的 desktop-human 分开记，审计时能分清哪条链装进去的。 */
export const INSTALL_ACTOR = "evolve-install-cli";
const GATE_TAIL_CHARS = 400;
/** 未带 `--approve` 时的结论：判卷直接比这个常量，不抄一遍文案（顶包候选帽）。 */
export const DRY_RUN_DETAIL = "门已全绿；未安装（dry-run）。人工确认后加 --approve <人> 才进安装序";

export interface EvolveInstallOutput {
  workspace: string;
  id: string;
  version: string;
  /** 本轮真跑了的门（按声明序；首红即停，后面的不在表里）。 */
  gates: GateRunResult[];
  installed: boolean;
  detail: string;
}

export interface EvolveInstallListEntry {
  id: string;
  version: string;
  kind: string;
  active: string | null;
  gates: Array<{ name: string; result: "pass" | "fail" | "pending" }>;
}

interface ParsedArgs {
  command: string;
  positional: string[];
  flags: Map<string, string | true>;
}

function parseArgs(args: readonly string[]): ParsedArgs {
  // 只有 `list` 是子命令；安装目标的第一个位置参数就是 <id>@<version>，不能被当成命令吃掉。
  const first = args.find((arg) => !arg.startsWith("-"));
  const command = first === "list" ? "list" : "";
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
  return { command, positional: command === "" ? positional : positional.filter((value) => value !== command), flags };
}

function workspaceOf(flags: Map<string, string | true>): string {
  const value = flags.get("workspace");
  return resolve(typeof value === "string" ? value : process.cwd());
}

function splitSpec(spec: string): { id: string; version: string } {
  const at = spec.lastIndexOf("@");
  if (at <= 0 || at === spec.length - 1) throw new Error(`目标须写成 <id>@<version>（收到 ${JSON.stringify(spec)}）`);
  return { id: spec.slice(0, at), version: spec.slice(at + 1) };
}

/** 跑门执行面：命令来自 gate-manifest + package.json，src 侧只拿退出码。 */
async function makeGateRunner(registry: ModuleRegistry): Promise<GateRunner> {
  const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as { scripts?: Record<string, string> };
  const scripts = pkg.scripts ?? {};
  return new GateRunner({
    registry,
    cwd: ROOT,
    runGate: async (gate, opts) => {
      const plan = gateCommand(gate, { direct: true, scripts, root: ROOT });
      if (plan.missingScript === true) {
        return { code: 1, output: `package.json scripts 里没有 ${JSON.stringify(gate)}（不静默跳门）` };
      }
      const env: NodeJS.ProcessEnv = { ...process.env, TERM: "dumb", NO_COLOR: "1" };
      if (plan.pathPrepend !== undefined) env.PATH = plan.pathPrepend + ":" + (process.env.PATH ?? "");
      const run = await runCommand(gate, { cmd: plan.cmd, args: plan.args, cwd: opts.cwd, env, timeoutMs: opts.timeoutMs });
      return { code: run.code, output: run.output.slice(-GATE_TAIL_CHARS) };
    },
  });
}

export async function runEvolveInstallList(args: readonly string[]): Promise<{ workspace: string; entries: EvolveInstallListEntry[] }> {
  const workspace = workspaceOf(parseArgs(args).flags);
  const opened = await openEvolutionRegistry(workspace, [], { readOnly: true });
  if (opened.kind === "absent") return { workspace, entries: [] };
  if (opened.kind === "broken") throw new Error("账本读不动，先修账：" + opened.detail);
  const entries: EvolveInstallListEntry[] = [];
  for (const [id, entry] of Object.entries(opened.index.bundles)) {
    for (const [version, v] of Object.entries(entry.versions)) {
      entries.push({
        id,
        version,
        kind: v.kind,
        active: entry.active?.version ?? null,
        gates: v.declaredGates.map((name) => ({ name, result: v.gates[name] ?? "pending" })),
      });
    }
  }
  entries.sort((a, b) => a.id.localeCompare(b.id) || a.version.localeCompare(b.version));
  return { workspace, entries };
}

export async function runEvolveInstall(args: readonly string[]): Promise<EvolveInstallOutput> {
  const parsed = parseArgs(args);
  const workspace = workspaceOf(parsed.flags);
  const spec = parsed.positional[0];
  if (spec === undefined) throw new Error("用法：evolve-install.ts <id>@<version> [--workspace <w>] [--approve <人>] [--json]");
  const { id, version } = splitSpec(spec);
  const approvedBy = parsed.flags.get("approve");
  if (approvedBy === true) throw new Error("--approve 需要一个人名（这是审计面上的审批者，不能留空）");

  const opened = await openEvolutionRegistry(workspace, []);
  if (opened.kind === "absent") throw new Error("工作区没有 modules/（SEMA 未启用）：" + workspace);
  if (opened.kind === "broken") throw new Error("账本读不动，先修账：" + opened.detail);
  const { registry, index } = opened;
  const entry = index.bundles[id];
  if (entry === undefined) throw new Error(`${id} 不在账本上——先 evolve-promote / submitProposal 进 staging`);
  const v = entry.versions[version];
  if (v === undefined) throw new Error(`${id}@${version} 未注册——先 registerStaged`);
  if (v.prunedAt !== undefined) throw new Error(`${id}@${version} 已清退（pruned），不能再装`);

  const runner = await makeGateRunner(registry);
  const gates = await runner.runDeclaredGates(id, version);
  const red = gates.find((gate) => !gate.passed);
  if (red !== undefined) {
    return {
      workspace, id, version, gates, installed: false,
      detail: `门未过（${red.gate}）：先修包再重跑，未过验证的包不进安装序`
        + (red.detail !== undefined ? " · " + red.detail : ""),
    };
  }
  if (typeof approvedBy !== "string") {
    return { workspace, id, version, gates, installed: false, detail: DRY_RUN_DETAIL };
  }

  const plane = new EvolutionPlane({ registry, actor: INSTALL_ACTOR, requiredGatesByKind: {} });
  try {
    const outcome = await plane.installApprovedProposal(id, version, { approvedBy });
    return {
      workspace, id, version, gates, installed: true,
      detail: `已安装并激活 ${id}@${outcome.activeVersion}（${outcome.deployedTo}；审批者 ${approvedBy}）`,
    };
  } catch (err) {
    // 拒绝原因原样上屏（授权缺口 / 高危未确认 / 自审批 / 版本已存在），不折成一句「失败」。
    if (err instanceof InstallRefusedError || err instanceof ProposalRefusedError || err instanceof RegistryStateError) {
      return { workspace, id, version, gates, installed: false, detail: err.message };
    }
    throw err;
  }
}

/** 人读面：每道门带一句自己的结论行，红门不让读者去翻日志。 */
function renderInstall(out: EvolveInstallOutput): string {
  const lines = [`workspace: ${out.workspace}`, `目标: ${out.id}@${out.version}`];
  lines.push(out.gates.length === 0 ? "门: （manifest 没声明门）" : "门:");
  for (const gate of out.gates) {
    lines.push(`  ${gate.passed ? "✅" : "❌"} ${gate.gate}` + (gate.detail !== undefined ? " · " + gate.detail : ""));
  }
  lines.push(out.installed ? "结论: " + out.detail : "结论: " + out.detail);
  return lines.join("\n");
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;

if (invokedDirectly) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const command = args.find((arg) => !arg.startsWith("-")) ?? "";
  const task = command === "list" ? runEvolveInstallList(args) : runEvolveInstall(args);
  task
    .then((out) => {
      if (json) {
        console.log(JSON.stringify(out, null, 2));
        return;
      }
      if (command === "list") {
        const listed = out as { workspace: string; entries: EvolveInstallListEntry[] };
        console.log("workspace: " + listed.workspace);
        if (listed.entries.length === 0) console.log("没有登记在账的模块包");
        for (const item of listed.entries) {
          const gates = item.gates.length === 0
            ? "无门"
            : item.gates.map((gate) => gate.name + "=" + gate.result).join(",");
          console.log(`  ${item.id}@${item.version} · ${item.kind} · active=${item.active ?? "-"} · ${gates}`);
        }
        return;
      }
      console.log(renderInstall(out as EvolveInstallOutput));
    })
    .catch((err: unknown) => {
      console.error("[evolve-install] " + (err instanceof Error ? err.message : String(err)));
      process.exitCode = 1;
    });
}
