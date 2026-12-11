#!/usr/bin/env node
// 一条命令跑完三道门禁，并把失败清单与**真基线**对比。
//
//   pnpm --dir apps/desktop verify
//
// 三道：① typecheck ② 设计令牌闸 ③ 桌面全量套件
// 然后输出三栏：新增失败 / 已修复 / 持续失败。
//
// 为什么需要它（2026-12-05 立）：阶段 3/3.5/3.6 只跑 typecheck 就报完成，
// 漏掉 9 个判卷锚失配；而「stage2-done 就红」不能证明失败是既有的 ——
// 那个 tag 已经包含阶段 2 的改动，拿它当基线是循环论证。
// 真基线是 3ecc9b21（阶段 1 末），清单固化在 tests/baseline-failures.json。
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const BASELINE = join(DESKTOP, "tests", "baseline-failures.json");

const run = (cmd, args, opts = {}) => {
  try {
    execFileSync(cmd, args, { cwd: DESKTOP, stdio: "inherit", ...opts });
    return true;
  } catch {
    return false;
  }
};

const steps = [];
console.log("═══ ① typecheck ═══");
steps.push(["typecheck", run("npx", ["tsc", "-p", "tsconfig.json", "--noEmit"])]);

console.log("\n═══ ② 设计令牌闸 ═══");
steps.push(["design-tokens", run("npx", ["vitest", "run", "tests/design-tokens-defined.test.ts"])]);

// ②b 样式构建闸（2026-12-06 验收小修 5）：cairn-theme.css 一处孤儿注释曾经让
// lightningcss 在 ** 处 SyntaxError、整表构建失败——typecheck 与测试全绿照样漏。
// 样式必须过一次真实构建（vite build 跑 lightningcss minify）才算数。
// 只跑 vite build 本体（不带 build:preload/tsc，那两个已有独立步）：
// dist 同时被 *-smoke.cjs 探针与生产壳加载，过期 dist 会让证据读数过期。
console.log("\n═══ ②b 样式构建闸 ═══");
steps.push(["style-build", run("npx", ["vite", "build"])]);

console.log("\n═══ ③ 桌面全量套件 ═══");
const tmp = mkdtempSync(join(tmpdir(), "cairn-verify-"));
const outJson = join(tmp, "result.json");
// 全量失败时 vitest 退出码非 0，但 JSON 仍会写出 —— 不能据此短路。
// 与 gates 的 desktop-test 同一开关：不开这一格，真机焦点用例在这里静默跳过，而基线（3610/2）
// 是按「它真跑」录的 ⇒ 三栏里会把 26 条断言读成不存在。测试自己会剥掉继承来的 ELECTRON_RUN_AS_NODE。
run("npx", ["vitest", "run", "--reporter=json", `--outputFile=${outJson}`], {
  env: { ...process.env, CAIRN_UI_ELECTRON: "1" },
});

if (!existsSync(outJson)) {
  console.error("\n✗ 全量套件没有产出 JSON（启动错误？）。先修启动问题再看三栏。");
  console.error("  已知坑：worktree 里缺 .agent/memory 会让 globalSetup 抛错，");
  console.error("  而 vite 的错误打印器会二次崩溃掩盖真因。");
  rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
}

const cur = JSON.parse(readFileSync(outJson, "utf8"));
const keyOf = (file, a) => `${file.split("/").pop()}||${a.fullName ?? a.title}`;
const curFailed = new Set();
const curPassed = new Set();
const curSkipped = new Set();
let curTotal = 0;
for (const tr of cur.testResults ?? []) {
  for (const a of tr.assertionResults ?? []) {
    curTotal += 1;
    if (a.status === "failed") curFailed.add(keyOf(tr.name, a));
    if (a.status === "passed") curPassed.add(keyOf(tr.name, a));
    if (["pending", "skipped", "todo"].includes(a.status)) curSkipped.add(keyOf(tr.name, a));
  }
}

if (!existsSync(BASELINE)) {
  console.error(`\n✗ 缺基线清单 ${BASELINE}`);
  rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
}
const base = JSON.parse(readFileSync(BASELINE, "utf8"));
const baseFailed = new Set(base.failed);

const added = [...curFailed].filter((k) => !baseFailed.has(k)).sort();
const fixed = [...baseFailed].filter((k) => curPassed.has(k)).sort();
const persist = [...curFailed].filter((k) => baseFailed.has(k)).sort();
const notExercised = [...baseFailed].filter((k) => !curFailed.has(k) && !curPassed.has(k)).sort();
// 跳过 ≠ 通过：整文件 describe.skip、include 收窄都不会让 total 变（skip 仍计数），
// 只让跳过集变大。基线登记的跳过项是**已知且接受**的，多出来的必须判红；
// 用例总数下降同样判红（有人把一整段测试摘了也会减少计数）。
const baseSkipped = new Set(base.skipped ?? []);
const unexpectedSkipped = [...curSkipped].filter((k) => !baseSkipped.has(k)).sort();
const totalDropped = curTotal < base.numTotalTests;

const show = (title, rows) => {
  console.log(`\n── ${title}：${rows.length}`);
  for (const r of rows) console.log(`   ${r.replace("||", " :: ")}`);
};
console.log("\n═══ 与真基线对比 ═══");
console.log(`基线 ${base.baselineCommit}（${base.baselineNote}）`);
console.log(`基线 ${base.numTotalTests} 用例 / ${base.numFailedTests} 失败`);
console.log(`当前 ${curTotal} 用例 / ${cur.numPassedTests} 通过 / ${curFailed.size} 失败 / ${curSkipped.size} 跳过`);
if (curTotal !== base.numTotalTests) {
  console.log(`⚠ 用例总数变化 ${base.numTotalTests} → ${curTotal}（差 ${curTotal - base.numTotalTests}）——必须逐条说明来源`);
}
show("新增失败（我们引起的，必须处理）", added);
show("已修复", fixed);
show("持续失败（基线既有）", persist);
show("基线项当前缺席或跳过", notExercised);
show("跳过", [...curSkipped].sort());
if (unexpectedSkipped.length > 0) show("未登记的跳过（新出现的静默降级）", unexpectedSkipped);
if (totalDropped) console.log(`\n✗ 用例总数下降 ${base.numTotalTests} → ${curTotal}：有测试被摘掉/收窄，必须说明并更新基线。`);

rmSync(tmp, { recursive: true, force: true });

const gatesOk = steps.every(([, ok]) => ok);
console.log(`\n门禁：${steps.map(([n, ok]) => `${n} ${ok ? "✓" : "✗"}`).join(" / ")}`);
if (added.length > 0) {
  console.log("\n✗ 有新增失败 —— 完成报告里必须逐条归因，不许当既有失败报。");
  process.exit(1);
}
if (unexpectedSkipped.length > 0) {
  console.log("\n✗ 有未登记的跳过 —— 跳过不算通过；要么恢复执行，要么把接受理由写进基线 skipped。");
  process.exit(1);
}
if (totalDropped) {
  console.log("\n✗ 用例总数下降 —— 有测试被摘掉或 include 收窄；恢复后重跑，确属删除的先改基线并说明。");
  process.exit(1);
}
if (!gatesOk) {
  console.log("\n✗ typecheck 或设计令牌闸未过。");
  process.exit(1);
}
console.log("\n✓ 无新增失败；持续失败全部来自真基线。");
process.exit(0);
