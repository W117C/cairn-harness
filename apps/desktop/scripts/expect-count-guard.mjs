#!/usr/bin/env node
/**
 * expect-count-guard —— 改动的测试文件，`expect(` 调用数不得减少。
 *
 * 业主口径（2026-12-03）：「改动的每个测试文件，改前改后的 expect( 调用数不得减少，
 * 减少的列出来说明。」
 *
 * 为什么需要它：改名/换钉这类改动最容易顺手删断言。测试数（it 条数）可能不变，
 * 但一条 it 里从 5 个 expect 降到 1 个，判卷实际变松了 —— 而 `Tests N passed`
 * 这个读数看不出来。这个闸只看 expect 调用数。
 *
 * 用法：
 *   node scripts/expect-count-guard.mjs                 # 对比 HEAD vs 工作区
 *   node scripts/expect-count-guard.mjs --base <rev>    # 指定基线
 *
 * 退出码：0 = 无减少（或减少项已登记豁免）；1 = 有未登记的减少。
 */
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";

const args = process.argv.slice(2);
const baseIdx = args.indexOf("--base");
const base = baseIdx >= 0 ? args[baseIdx + 1] : "HEAD";

const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** 只数真正「断言」的 expect(，排除注释里的字样。 */
function countExpect(src) {
  // 去掉块注释与行注释，避免注释里提到 expect( 被计入
  const stripped = src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
  return (stripped.match(/\bexpect\s*\(/g) ?? []).length;
}

/** 被改动的测试文件（含新增/删除）。
 *  注意：git 返回的路径是**仓库根相对**（apps/desktop/tests/...），
 *  而本脚本在工作区 apps/desktop 下跑 ⇒ 读文件前要剥掉前缀，否则
 *  每个文件都会被误判成「已删除」，闸永远报 -N。 */
function changedTestFiles() {
  const out = git("diff", "--name-only", "--diff-filter=ACMR", base, "--", "tests");
  return out
    .split("\n")
    .filter((p) => p.endsWith(".test.ts") || p.endsWith(".test.tsx"))
    .map((p) => ({ repoPath: p, localPath: p.replace(/^apps\/desktop\//, "") }));
}

function readAtRev(rev, path) {
  try {
    // 新增文件在基线里不存在时 git 会往 stderr 打 fatal:，那是正常的，
    // 但混进输出会让人以为闸出错 ⇒ 吞掉 stderr，只在返回值上区分。
    return execFileSync("git", ["show", `${rev}:${path}`], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null; // 新增文件在基线里不存在
  }
}

/**
 * 豁免登记：只允许「断言搬到了另一个文件」或「断言被更强的判卷取代」这类
 * 明确说明过的减少。每条必须写清为什么，否则闸会红。
 * 格式：路径 → 允许减少的条数 + 理由
 */
const EXEMPT = new Map([
  // 例：["tests/foo.test.ts", { drop: 2, why: "两条断言并入 bar.test.ts 的成对判卷" }],
]);

const files = changedTestFiles();
if (files.length === 0) {
  console.log("expect-count-guard: 没有改动的测试文件");
  process.exit(0);
}

let bad = 0;
const rows = [];
for (const { repoPath, localPath } of files) {
  const f = localPath;
  const before = readAtRev(base, repoPath);
  const beforeCount = before === null ? 0 : countExpect(before);
  const abs = existsSync(f) ? f : null;
  if (abs === null) {
    rows.push({ f, beforeCount, afterCount: 0, delta: -beforeCount, note: "文件被删除" });
    bad += beforeCount > 0 ? 1 : 0;
    continue;
  }
  const afterCount = countExpect(readFileSync(f, "utf8"));
  const delta = afterCount - beforeCount;
  const ex = EXEMPT.get(f);
  const allowed = ex !== undefined ? -ex.drop : 0;
  const ok = delta >= allowed;
  if (!ok) bad += 1;
  rows.push({ f, beforeCount, afterCount, delta, note: ok ? "" : ex === undefined ? "未登记减少" : "超出登记额度" });
}

rows.sort((a, b) => a.delta - b.delta);
console.log("文件                                       改前  改后  差");
for (const r of rows) {
  const mark = r.note === "" ? "  " : "✗ ";
  console.log(
    `${mark}${r.f.padEnd(42)} ${String(r.beforeCount).padStart(4)} ${String(r.afterCount).padStart(5)} ${String(r.delta).padStart(4)}${r.note === "" ? "" : "  " + r.note}`,
  );
}
const totalBefore = rows.reduce((s, r) => s + r.beforeCount, 0);
const totalAfter = rows.reduce((s, r) => s + r.afterCount, 0);
console.log(`\n合计 expect( ${totalBefore} → ${totalAfter}（${totalAfter - totalBefore >= 0 ? "+" : ""}${totalAfter - totalBefore}）`);

if (bad > 0) {
  console.error(`\n✗ ${String(bad)} 个文件的 expect( 调用数减少了，且未登记理由。`);
  console.error("  要么补回断言，要么在 scripts/expect-count-guard.mjs 的 EXEMPT 里写明为什么可以少。");
  process.exit(1);
}
console.log("\n✓ 所有改动的测试文件 expect( 调用数没有减少");
