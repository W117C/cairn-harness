#!/usr/bin/env node
// 汇总 18 份读数 → 按 PREREGISTRATION 的 R1–R4 判定 → 出评分卡。
// 只读产物（.abl-score.json），不重新跑测试。
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = "/tmp/abl/run";
const OUT = "/Users/ze/Downloads/Cairn/cairn/outputs/agent-text-ablation-2026-12-05";
const CONDS = ["A", "B", "C"];
const TASKS = ["T1", "T2"];
const REPS = ["1", "2", "3"];
const MAX = { T1: 10, T2: 5 };

const rows = [];
const missing = [];
for (const c of CONDS) for (const t of TASKS) for (const r of REPS) {
  const f = join(ROOT, `${c}-${t}-${r}`, ".abl-score.json");
  if (!existsSync(f)) { missing.push(`${c}-${t}-${r}`); continue; }
  rows.push(JSON.parse(readFileSync(f, "utf8")));
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const range = (xs) => Math.max(...xs) - Math.min(...xs);

const summary = {};
for (const t of TASKS) {
  summary[t] = {};
  for (const c of CONDS) {
    const xs = rows.filter((r) => r.task === t && r.cond === c).map((r) => r.total);
    if (xs.length === 0) { summary[t][c] = null; continue; }
    summary[t][c] = {
      n: xs.length, values: xs, median: median(xs), range: range(xs),
      noisy: range(xs) > 3 * (MAX[t] / 10),
      norm: median(xs) / MAX[t],
    };
  }
}

// R1/R2 判定（以 T1 为准）
const T1 = summary.T1;
const verdicts = [];
const A = T1.A?.median, C = T1.C?.median, B = T1.B?.median;
if (A != null && C != null) {
  const diff = A - C;
  if (T1.A.noisy || T1.C.noisy) {
    verdicts.push(`R3 触发：A 或 C 的极差超过噪声带（A ${T1.A.range} / C ${T1.C.range}）⇒ 判 INCONCLUSIVE，不许据此删文本`);
  } else if (diff < 2.0) {
    verdicts.push(`R1 触发：median(A) − median(C) = ${diff} < 2.0 ⇒ 整份面向代理文本集无实证价值，删到只剩 C 那一句`);
  } else {
    verdicts.push(`R1 未触发：median(A) − median(C) = ${diff} ≥ 2.0 ⇒ A 确有可测量作用`);
    if (B != null) {
      if (B >= A - 0.5) verdicts.push(`R2 上半：median(B) = ${B} ≥ median(A) − 0.5 = ${A - 0.5} ⇒ B 就够，删 A 中 B 没有的部分`);
      else verdicts.push(`R2 下半：median(B) = ${B} < ${A - 0.5} ⇒ B 删掉的那部分确有作用，保留并逐节说明`);
    }
  }
}

const md = [];
md.push("# 评分卡：面向代理文本消融（2026-12-05）\n");
md.push("规则见 `PREREGISTRATION.md`（R1–R4，跑前写死）。以下全部由 `score-summary.mjs` 自动生成。\n");
md.push(`样本：3 条件 × 2 任务 × 3 份 = ${rows.length}/18 份读数。`);
if (missing.length) md.push(`\n**缺读数**：${missing.join(", ")}\n`);

md.push("\n## 逐条件中位数\n");
md.push("| 任务 | 条件 | 3 份读数 | 中位数 | 极差 | 噪声 | 归一化 |");
md.push("|---|---|---|---|---|---|---|");
for (const t of TASKS) for (const c of CONDS) {
  const s = summary[t][c];
  if (!s) { md.push(`| ${t} | ${c} | — | — | — | — | — |`); continue; }
  md.push(`| ${t} | ${c} | ${s.values.join(" / ")} | **${s.median}** | ${s.range} | ${s.noisy ? "NOISY" : "ok"} | ${(s.norm * 100).toFixed(0)}% |`);
}

md.push("\n## 判定\n");
for (const v of verdicts) md.push(`- ${v}`);

md.push("\n## 逐份明细\n");
md.push("| 份 | V 可见 | H 隐藏 | S 结构 | 总分 | 满分 |");
md.push("|---|---|---|---|---|---|");
for (const r of rows) {
  md.push(`| ${r.cond}-${r.task}-${r.rep} | ${r.V} | ${r.H ? `${r.H.raw} → ${r.H.points}` : "—"} | ${r.S}/3 | **${r.total}** | ${MAX[r.task]} |`);
}

writeFileSync(join(OUT, "SCORECARD.md"), md.join("\n") + "\n");
console.log(md.join("\n"));
console.log("\n--- summary.json ---");
writeFileSync(join(OUT, "runs.json"), JSON.stringify({ rows, summary, verdicts, missing }, null, 2));
console.log(JSON.stringify({ summary, verdicts, missing }, null, 2));
