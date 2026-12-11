// 模块接线尺：这些目录里的每个模块，必须至少有一个**非测试**消费者（生产或 TCB 脚本）。
//
// 立尺原因：`session-cursor` / `agent-thread-projector` / `acceptance-sampler` 都曾长期只有
// tests 引用；判卷全绿，但生产里没人调用。这个脚本把「有没有生产消费者」变成可跑的红绿，
// 而不是靠人记。脚本消费者算数（eval/evolve/verification 是 CLI 流水线，不是常驻主链），
// 但会单独标 `script`，让「只被脚本接」与「进主链」在输出里分得开。
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = process.cwd();
const TARGET_GROUPS = [
  "src/agent/eval",
  "src/agent/evolution",
  "src/agent/impact",
  "src/main/evolution",
  "src/main/evolve",
  "src/orchestration",
  "src/verification",
];
const CONSUMER_ROOTS = ["src", "apps/desktop/src/main", "apps/desktop/src/renderer", "scripts"];

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "dist-electron") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

const rel = (path: string): string => relative(ROOT, path).replace(/\\/g, "/");
const targets = TARGET_GROUPS.flatMap((group) => walk(join(ROOT, group)));
const consumers = new Map<string, Set<string>>();

for (const root of CONSUMER_ROOTS) {
  for (const file of walk(join(ROOT, root))) {
    const text = readFileSync(file, "utf8");
    const re = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const spec = match[1]!;
      if (!spec.startsWith(".")) continue;
      let abs = resolve(dirname(file), spec).replace(/\\/g, "/");
      if (abs.endsWith(".js")) abs = abs.slice(0, -3) + ".ts";
      for (const candidate of [abs + ".ts", abs + "/index.ts", abs]) {
        if (!existsSync(candidate) || !candidate.endsWith(".ts")) continue;
        const key = rel(candidate);
        if (!consumers.has(key)) consumers.set(key, new Set());
        consumers.get(key)!.add(rel(file));
      }
    }
  }
}

const rows: Array<{ module: string; prod: string[]; script: string[] }> = [];
const missing: string[] = [];
for (const target of targets) {
  const key = rel(target);
  const users = [...(consumers.get(key) ?? [])].filter((user) => user !== key);
  const prod = users.filter((user) => user.startsWith("src/") || user.startsWith("apps/desktop/src/"));
  const script = users.filter((user) => user.startsWith("scripts/"));
  rows.push({ module: key, prod, script });
  if (prod.length === 0 && script.length === 0) missing.push(key);
}

for (const row of rows.sort((a, b) => a.module.localeCompare(b.module))) {
  const kind = row.prod.length > 0 ? "prod" : "script";
  console.log([row.module, kind, row.prod.join(",") || "-", row.script.join(",") || "-"].join("\t"));
}

console.log("\n[module-wiring] modules=" + String(rows.length) +
  " prod=" + String(rows.filter((row) => row.prod.length > 0).length) +
  " script-only=" + String(rows.filter((row) => row.prod.length === 0 && row.script.length > 0).length) +
  " test-only=" + String(missing.length));
if (missing.length > 0) {
  console.error("[module-wiring] ❌ 以下模块只有 tests 引用（没有生产/脚本消费者）：");
  for (const module of missing) console.error("  - " + module);
  process.exit(1);
}
console.log("[module-wiring] ✅ 每个模块都有非测试消费者");
