// SEMA staged 包的**生产跑闸入口**：把 `GateRunner` 的编排面接到真实 TCB 命令面。
//
// 为什么需要这个脚本：`src/main/evolution/gate-runner.ts` 的 doc 写着「生产接线在 scripts/ 侧」，
// 但在它之前没有任何脚本实例化它 ⇒ 编排与落账只有判卷证据、没有生产入口。这里补上那一半：
// 读 registry 里已注册的 staged 包，按 manifest 声明的门逐道跑 `pnpm run <gate>`，
// 每道结论经 `recordGate` 落账。门命令永远来自 package.json（TCB），不从 registry 读命令。
//
// 用法：
//   node --import tsx scripts/evolution-gate.ts --workspace <ws> --id <bundle> --version <v>
//   [--timeout-ms 600000] [--direct]
//
// 退出码：0 全过 / 1 有门红 / 2 参数或 registry 错误（跑不了 ≠ 通过）。
import { spawn } from "node:child_process";
import { GateRunner } from "../src/main/evolution/gate-runner";
import { ModuleRegistry, RegistryStateError } from "../src/main/evolution/registry";
import { GATES, gateCommand } from "./gate-manifest";

const argv = process.argv.slice(2);
function pick(flag: string, dflt: string): string {
  const eq = flag + "=";
  const withEq = argv.find((a) => a.startsWith(eq));
  if (withEq !== undefined) return withEq.slice(eq.length);
  const i = argv.indexOf(flag);
  return i < 0 || argv[i + 1] === undefined ? dflt : String(argv[i + 1]);
}
const workspace = pick("--workspace", process.cwd());
const id = pick("--id", "");
const version = pick("--version", "");
const timeoutMs = Number(pick("--timeout-ms", "600000"));
const direct = argv.includes("--direct");

if (id === "" || version === "") {
  console.error("[evolution-gate] 缺 --id 或 --version（staged 包身份必须显式给出）");
  process.exit(2);
}
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
  console.error("[evolution-gate] --timeout-ms 须为正数");
  process.exit(2);
}

function runCommand(gate: string, cwd: string): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const spec = gateCommand(gate, { direct, scripts: {}, root: cwd });
    if (spec.missingScript || spec.cmd === "") {
      resolve({ code: 127, output: "package.json 没有门槛命令：" + gate });
      return;
    }
    const env = { ...process.env, PATH: spec.pathPrepend === undefined ? process.env.PATH : spec.pathPrepend + ":" + (process.env.PATH ?? "") };
    const child = spawn(spec.cmd, spec.args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const keep = (chunk: Buffer): void => {
      output = (output + chunk.toString("utf8")).slice(-4000);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const timer = setTimeout(() => {
      output = (output + "\n[evolution-gate] 超时强杀 " + gate + " @" + String(timeoutMs) + "ms").slice(-4000);
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: 1, output: "起不来 " + gate + "：" + err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output });
    });
  });
}

try {
  const registry = new ModuleRegistry(workspace, { knownGates: new Set(GATES) });
  const runner = new GateRunner({
    registry,
    cwd: workspace,
    timeoutMs,
    runGate: async (gate, opts) => runCommand(gate, opts.cwd),
  });
  const results = await runner.runDeclaredGates(id, version);
  for (const result of results) {
    console.log((result.passed ? "✅ " : "❌ ") + result.gate + (result.detail === undefined ? "" : "：" + result.detail));
  }
  process.exit(results.every((result) => result.passed) ? 0 : 1);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error("[evolution-gate] " + (err instanceof RegistryStateError ? "registry 拒绝：" : "失败：") + message);
  process.exit(2);
}
