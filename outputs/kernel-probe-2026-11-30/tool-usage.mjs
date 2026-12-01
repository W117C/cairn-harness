// 内核度量探针（一次性）：从真实事件流里量「工具面实际使用分布」。
//
// 目的：为"是否/如何裁剪常驻工具面"提供事实基础，而不是靠直觉。
// 口径：tool_call 事件的 name 频次；每个 run 的不同工具数；工具面覆盖率。
// 复跑：node --import tsx outputs/kernel-probe-2026-11-30/tool-usage.mjs
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = "/Users/ze/Downloads/Cairn/cairn/outputs";

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (entry.endsWith(".events.jsonl")) out.push(p);
  }
  return out;
}

const files = walk(ROOT);
const calls = new Map();       // tool name -> count
const runs = [];               // per-run: {file, tools:Set, calls, steps}
let totalCalls = 0;
let totalRuns = 0;
let runWithUsage = 0;
const usageAgg = { inputTokens: 0, outputTokens: 0, cacheRead: 0, requests: 0 };

for (const file of files) {
  let events = [];
  try {
    events = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch { continue; }
  const tools = new Set();
  let nCalls = 0;
  let hasUsage = false;
  for (const e of events) {
    if (e.type === "tool_call" && typeof e.name === "string") {
      tools.add(e.name);
      calls.set(e.name, (calls.get(e.name) ?? 0) + 1);
      nCalls++;
      totalCalls++;
    }
    if (e.type === "usage") {
      hasUsage = true;
      usageAgg.requests++;
      usageAgg.inputTokens += e.inputTokens ?? 0;
      usageAgg.outputTokens += e.outputTokens ?? 0;
      usageAgg.cacheRead += e.cacheReadInputTokens ?? 0;
    }
  }
  if (nCalls > 0) {
    totalRuns++;
    if (hasUsage) runWithUsage++;
    runs.push({ file: file.replace(ROOT + "/", ""), tools, nCalls });
  }
}

// 频次分布
const sorted = [...calls.entries()].sort((a, b) => b[1] - a[1]);
const total = sorted.reduce((s, [, c]) => s + c, 0);

console.log("=== 语料规模 ===");
console.log(`事件流文件：${files.length}　含工具调用的 run：${totalRuns}（其中带 usage：${runWithUsage}）`);
console.log(`工具调用总数：${totalCalls}　不同工具：${sorted.length}`);

console.log("\n=== 工具使用频次（全语料）===");
for (const [name, c] of sorted) {
  const pct = ((c / total) * 100).toFixed(2);
  const runsUsing = runs.filter((r) => r.tools.has(name)).length;
  console.log(
    `  ${name.padEnd(24)} ${String(c).padStart(5)} 次  ${pct.padStart(6)}%  出现在 ${runsUsing}/${totalRuns} 个 run`,
  );
}

// 集中度：头部 N 个工具占了多少调用
let acc = 0;
const cum = [];
for (const [, c] of sorted) { acc += c; cum.push(acc / total); }
console.log("\n=== 集中度（调用量累计占比）===");
for (const n of [1, 3, 5, 8, 10, 15, 20]) {
  if (n <= cum.length) console.log(`  头部 ${String(n).padStart(2)} 个工具 → 累计 ${(cum[n - 1] * 100).toFixed(1)}%`);
}

// 每 run 实际用到的工具数分布
const perRun = runs.map((r) => r.tools.size).sort((a, b) => a - b);
const median = perRun[Math.floor(perRun.length / 2)] ?? 0;
console.log("\n=== 每个 run 实际用到的工具数 ===");
console.log(`  中位数 ${median}　最小 ${perRun[0]}　最大 ${perRun[perRun.length - 1]}　平均 ${(perRun.reduce((a, b) => a + b, 0) / perRun.length).toFixed(1)}`);

// 长尾：哪些工具在少数 run 里出现过一次（可能是偶发/错误调用）
const rare = sorted.filter(([, c]) => c <= 3);
console.log(`\n=== 稀疏工具（总调用 ≤3 次）：${rare.length} 个 ===`);
console.log("  " + rare.map(([n, c]) => `${n}(${c})`).join("  "));

console.log("\n=== usage 汇总 ===");
console.log(`  请求数 ${usageAgg.requests}　input ${usageAgg.inputTokens}　output ${usageAgg.outputTokens}　cacheRead ${usageAgg.cacheRead}`);
if (usageAgg.inputTokens > 0) {
  console.log(`  cacheRead 占 input 口径 ${(usageAgg.cacheRead / (usageAgg.inputTokens || 1) * 100).toFixed(1)}%`);
}
