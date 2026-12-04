#!/usr/bin/env node
// 「死规则」扫描 —— **只报告，不修改**。
//
// 三类（2026-12-04 业主指定）：
//   A. CSS 里出现、tsx 里零使用的类名
//   B. hsl(var(--x)) 但 --x 本身已是完整颜色值（双重包裹 ⇒ 整条声明失效）
//   C. 被更高特异性/更靠后规则压住、从未生效的声明
//
// 用法：node scripts/scan-dead-rules.mjs [--json]
//
// 判据的诚实边界（每类都会误报，报告里逐条标注置信度）：
//   A. 类名可能由模板字符串拼出来（`"row " + kind`），静态扫不到 ⇒ 只报「整词在 tsx 全文
//      里一次都没出现」的，且排除 vendor/ 与第三方运行时注入的前缀。
//   B. 要顺着 token 的定义链求值：--x: var(--y) 时看 --y 是不是完整颜色。
//      只报能确定求值到 hsl()/rgb()/color() 的那些。
//   C. 静态层叠只能算「同属性、同元素能匹配、特异性更高或同特异性更靠后」，
//      算不出 !important 之外的真实渲染结果 ⇒ 标为「疑似」，需运行时复核。

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const RENDERER = join(DESKTOP, "src", "renderer");
const AS_JSON = process.argv.includes("--json");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { walk(full, out); continue; }
    out.push(full);
  }
  return out;
}
const ALL = walk(RENDERER);
const isVendor = (p) => p.includes("/vendor/");
const CSS = ALL.filter((p) => p.endsWith(".css") && !isVendor(p));
const TSX = ALL.filter((p) => /\.(tsx|ts)$/.test(p));
const rel = (p) => relative(DESKTOP, p);
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");
/** 等长空白替换：删内容但**保留字符位置与换行**，这样算出来的行号仍指向原文。
 *  直接 replace 成 "" 会让后续所有行号偏移 —— 实测报出的位置全是错的。 */
const blankOut = (s, re) => s.replace(re, (m) => m.replace(/[^\n]/g, " "));

/* ── A. 零使用类名 ────────────────────────────────────────────────────── */

// 第三方运行时注入 / 框架命名空间：不是我们写的，扫不到使用点是正常的。
const RUNTIME_PREFIXES = ["radix-", "cds-", "dsh-", "dsw-", "lucide", "sonner", "cm-", "hljs", "katex"];
// 状态类常由拼接产生，单独出现率极高，列出但不算「死」（报告里分档）。
const STATE_WORDS = new Set(["on", "off", "open", "closed", "active", "selected", "disabled", "pending", "done",
  "failed", "interrupted", "unknown", "loading", "ready", "error", "warn", "ok", "live", "stale", "busy",
  "empty", "collapsed", "expanded", "hidden", "visible", "dark", "light", "primary", "danger", "ghost",
  "default", "sm", "md", "lg", "xs", "small", "large", "wide", "narrow", "compact", "loose"]);

const tsxText = TSX.map((p) => readFileSync(p, "utf8")).join("\n");

const classUses = new Map(); // class -> [{file, line}]
for (const p of CSS) {
  const raw = blankOut(readFileSync(p, "utf8"), /\/\*[\s\S]*?\*\//g);
  const lines = raw.split("\n");
  lines.forEach((line, i) => {
    // 只看选择器部分（{ 之前），避免把声明里的词当类名
    const selPart = line.split("{")[0];
    for (const m of selPart.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) {
      const cls = m[1];
      if (!classUses.has(cls)) classUses.set(cls, []);
      classUses.get(cls).push({ file: rel(p), line: i + 1 });
    }
  });
}

const deadClasses = [];
const stateClasses = [];
for (const [cls, locs] of classUses) {
  if (RUNTIME_PREFIXES.some((pre) => cls.startsWith(pre))) continue;
  // 整词在 tsx 全文里出现（含字符串拼接片段）就算「可能被用」
  const re = new RegExp(`\\b${cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
  if (re.test(tsxText)) continue;
  const entry = { cls, count: locs.length, locations: locs.slice(0, 4) };
  if (STATE_WORDS.has(cls)) stateClasses.push(entry); else deadClasses.push(entry);
}
deadClasses.sort((a, b) => b.count - a.count);
stateClasses.sort((a, b) => b.count - a.count);

/* ── B. 双重包裹 ──────────────────────────────────────────────────────── */

// 收集所有 token 定义（含 vendor —— 求值链可能穿过 vendor）
const tokenDefs = new Map(); // name -> [{value, file, line}]
for (const p of ALL.filter((x) => x.endsWith(".css"))) {
  const raw = blankOut(readFileSync(p, "utf8"), /\/\*[\s\S]*?\*\//g);
  raw.split("\n").forEach((line, i) => {
    const m = line.match(/^\s*(--[\w-]+)\s*:\s*([^;]+);/);
    if (!m) return;
    if (!tokenDefs.has(m[1])) tokenDefs.set(m[1], []);
    tokenDefs.get(m[1]).push({ value: m[2].trim(), file: rel(p), line: i + 1 });
  });
}

/** 顺着 var() 链求值，判断最终是不是「完整颜色」而不是 h s l 三元组。 */
function resolvesToFullColor(name, depth = 0, seen = new Set()) {
  if (depth > 8 || seen.has(name)) return null;
  seen.add(name);
  const defs = tokenDefs.get(name);
  if (defs === undefined || defs.length === 0) return null;
  // 任一分支是完整颜色就算命中（亮暗分支可能不同型，报告里给出全部分支）
  for (const d of defs) {
    const v = d.value;
    if (/^(hsl|hsla|rgb|rgba|color|oklch|lab|lch)\s*\(/.test(v)) return { via: name, value: v, file: d.file, line: d.line };
    if (/^#[0-9a-fA-F]{3,8}$/.test(v)) return { via: name, value: v, file: d.file, line: d.line };
    const inner = v.match(/^var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)$/);
    if (inner) {
      const r = resolvesToFullColor(inner[1], depth + 1, new Set(seen));
      if (r) return r;
    }
  }
  return null;
}

const doubleWraps = [];
for (const p of CSS) {
  const raw = blankOut(readFileSync(p, "utf8"), /\/\*[\s\S]*?\*\//g);
  raw.split("\n").forEach((line, i) => {
    // hsl(var(--x)) / hsla(var(--x) / a) —— 外层已经是颜色函数
    for (const m of line.matchAll(/\b(hsla?|rgba?)\(\s*var\(\s*(--[\w-]+)\s*\)/g)) {
      const hit = resolvesToFullColor(m[2]);
      if (hit) {
        doubleWraps.push({
          file: rel(p), line: i + 1, snippet: line.trim().slice(0, 120),
          wrapper: m[1], token: m[2],
          resolvesTo: hit.value.slice(0, 60), definedAt: `${hit.file}:${hit.line}`, via: hit.via,
        });
      }
    }
  });
}

/* ── C. 疑似被压住的声明 ──────────────────────────────────────────────── */

/** 极简特异性：(id, class/attr/pseudo-class, element)。够用做静态比较。 */
function specificity(sel) {
  const s = sel.replace(/::[\w-]+/g, ""); // 伪元素算元素级
  const ids = (s.match(/#[\w-]+/g) ?? []).length;
  const cls = (s.match(/\.[\w-]+/g) ?? []).length
    + (s.match(/\[[^\]]+\]/g) ?? []).length
    + (s.match(/:(?!:)(?:not|is|where|has)\(/g) ?? []).length
    + (s.match(/:(?!:)[\w-]+/g) ?? []).length;
  const els = (s.match(/(?:^|[\s>+~])[a-zA-Z][\w-]*/g) ?? []).length;
  return ids * 10000 + cls * 100 + els;
}

// 收集所有规则（选择器 + 声明的属性名），保持文件加载序。
/* 加载序**从 main.tsx 真实 import 读**，不硬编码。
   重要边界：只有 main.tsx 直接 import 的那几个 CSS 有确定顺序；
   组件自带的 CSS（home-stage / pane-tabs / plugins …）由**懒加载组件**引入，
   落盘顺序取决于运行时哪个组件先挂载 ⇒ 静态不可确定。
   这类比较不能算「高置信度」，只能靠 !important 定胜负。 */
const MAIN_TSX = readFileSync(join(RENDERER, "main.tsx"), "utf8");
const LOAD_ORDER = [...MAIN_TSX.matchAll(/import\s+"\.\/([^"]+\.css)"/g)].map((m) => m[1]);
const orderOf = (p) => {
  const norm = p.replace(/^src\/renderer\//, "");
  const i = LOAD_ORDER.indexOf(norm);
  return i < 0 ? null : i;   // null = 懒加载组件 CSS，序不可静态确定
};

const rules = [];
for (const p of CSS) {
  let raw = blankOut(readFileSync(p, "utf8"), /\/\*[\s\S]*?\*\//g);
  // @keyframes 的 from/to/百分比不是选择器，整块**空白化**（保留位置，行号才准）
  raw = blankOut(raw, /@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g);
  raw = blankOut(raw, /@font-face[^{]*\{[^{}]*\}/g);
  // 粗粒度切规则：selector { body }
  for (const m of raw.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim();
    if (sel.startsWith("@") || sel === "" || sel.includes("%")) continue;
    const body = m[2];
    const props = [...body.matchAll(/(?:^|;)\s*([\w-]+)\s*:/g)].map((x) => x[1]);
    if (props.length === 0) continue;
    // m[1] 含前导空白/换行（正则 [^{}]+ 会把上一条规则尾部的空白吃进来），
    // 直接用 m.index 会指到**上一条规则的尾行**。跳过前导空白才是选择器首行。
    const lead = m[1].length - m[1].trimStart().length;
    const line = raw.slice(0, m.index + lead).split("\n").length;
    // 逗号拆分必须尊重括号深度：`:is(.a, .b)` 里的逗号不是顶层分隔符，
    // 直接 split(",") 会造出 `…:is(.a` 和 `.b)` 两个幻影选择器。
    const parts = [];
    let depth = 0, cur = "";
    for (const ch of sel) {
      if (ch === "(" || ch === "[") depth += 1;
      else if (ch === ")" || ch === "]") depth -= 1;
      if (ch === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
      cur += ch;
    }
    parts.push(cur);
    for (const one of parts) {
      const s = one.trim();
      if (s === "") continue;
      rules.push({ file: rel(p), line, sel: s, spec: specificity(s), order: orderOf(rel(p)), props, important: /!important/.test(body) });
    }
  }
}

/** 高置信度重叠：两条选择器的**末段复合选择器完全相同**，只差祖先前缀。
 *  这是「同一元素被更高特异性/更靠后规则压住」的典型形状，误报率低。
 *  松判据（任一方无类名就算重叠）实测产出 10802 条噪声，已弃用。 */
function lastCompound(sel) {
  const parts = sel.split(/[\s>+~]+/).filter(Boolean);
  return parts[parts.length - 1] ?? sel;
}
function classesOf(sel) {
  return new Set((sel.match(/\.([\w-]+)/g) ?? []).map((x) => x.slice(1)));
}
function sameTarget(a, b) {
  // 末段复合选择器必须逐字相同（含类名）：`.q-free textarea` 与 `.orch-editor textarea`
  // 末段都是 textarea，但命中的是**不同元素**，不能算被压住。
  if (lastCompound(a) !== lastCompound(b)) return false;
  // 且败者的类集必须是胜者类集的子集 —— 胜者要能命中败者命中的那些元素。
  // `.ss-row` ⊆ `.sp-page .ss-row` ✓；`.q-free textarea` ⊄ `.orch-editor textarea` ✗
  const ca = classesOf(a), cb = classesOf(b);
  for (const c of ca) if (!cb.has(c)) return false;
  return true;
}

const shadowed = [];
const seenDead = new Set();
for (let i = 0; i < rules.length; i += 1) {
  const a = rules[i];
  if (a.important) continue;
  for (const prop of a.props) {
    let winner = null;
    for (let j = 0; j < rules.length; j += 1) {
      if (i === j) continue;
      const b = rules[j];
      // 同一个声明块（逗号选择器列表被拆成多条）不算「被压住」——
      // `html[x] .a, .a { … }` 里两个分支共享同一份声明，不是死规则。
      if (a.file === b.file && a.line === b.line) continue;
      if (!b.props.includes(prop)) continue;
      if (!sameTarget(a.sel, b.sel)) continue;
      const orderKnown = a.order !== null && b.order !== null;
      const wins = b.important ? true
        : b.spec > a.spec ? true
        : (b.spec === a.spec && orderKnown && b.order > a.order);
      if (!wins) continue;
      // 取最强的那个压制者
      if (winner === null || b.spec > winner.spec) winner = b;
    }
    if (winner === null) continue;
    // 互斥属性条件：`[data-x]` 与 `:not([data-x])` 永不同时命中 ⇒ 不是压制关系。
    const attrsOf = (sel) => (sel.match(/\[([\w-]+)/g) ?? []).map((x) => x.slice(1));
    const negOf = (sel) => (sel.match(/:not\(\[([\w-]+)/g) ?? []).map((x) => x.slice(1));
    const aNeg = negOf(a.sel), wNeg = negOf(winner.sel);
    const aPos = attrsOf(a.sel), wPos = attrsOf(winner.sel);
    const exclusive = aNeg.some((x) => wPos.includes(x)) || wNeg.some((x) => aPos.includes(x));
    if (exclusive) continue;
    /* 置信度分档（静态分析的本质边界）：
       高 = 选择器逐字相同，只靠加载序/!important 分胜负 ⇒ 确定是重复定义。
       中 = 胜者多了祖先或属性条件 ⇒ 败者可能在**别的状态**下仍生效，须运行时复核。 */
    const tier = a.sel === winner.sel ? "high" : "medium";
    const key = `${a.file}:${a.line}:${prop}`;
    if (seenDead.has(key)) continue;
    seenDead.add(key);
    shadowed.push({
      prop, tier, file: a.file, dead: `${a.file}:${a.line}`, deadSel: a.sel.slice(0, 70), deadSpec: a.spec,
      winner: `${winner.file}:${winner.line}`, winSel: winner.sel.slice(0, 70), winSpec: winner.spec,
      reason: winner.important && !a.important ? "!important" : winner.spec > a.spec ? "更高特异性" : "同特异性更靠后（main.tsx 序）",
    });
  }
}

/* ── 输出 ─────────────────────────────────────────────────────────────── */

if (AS_JSON) {
  console.log(JSON.stringify({ deadClasses, stateClasses, doubleWraps, shadowed }, null, 1));
} else {
  const byFile = (rows, key = "file") => {
    const m = new Map();
    for (const r of rows) { const f = typeof r[key] === "string" ? r[key] : r.locations[0].file; m.set(f, (m.get(f) ?? 0) + 1); }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  console.log("═══ 死规则扫描（只报告，未修改任何文件）═══\n");
  console.log(`扫描面：${CSS.length} 个产品 CSS（vendor 已排除）／ ${TSX.length} 个 ts/tsx\n`);

  console.log(`── A. CSS 有、tsx 零使用的类名：${deadClasses.length} 个（另有 ${stateClasses.length} 个状态词单列）`);
  for (const [f, n] of byFile(deadClasses)) console.log(`     ${String(n).padStart(3)}  ${f}`);
  console.log("   前 20（按 CSS 出现次数）：");
  for (const d of deadClasses.slice(0, 20)) console.log(`     ${d.cls.padEnd(30)} ×${d.count}  ${d.locations[0].file}:${d.locations[0].line}`);
  if (stateClasses.length > 0) {
    console.log(`   状态词（多为拼接产生，低置信度）：${stateClasses.slice(0, 12).map((s) => s.cls).join(", ")}`);
  }

  console.log(`\n── B. 双重包裹 hsl(var(--x))，--x 已是完整颜色：${doubleWraps.length} 处`);
  for (const d of doubleWraps) console.log(`     ${d.file}:${d.line}  ${d.wrapper}(var(${d.token}))  ⇒ ${d.token} = ${d.resolvesTo}  (${d.definedAt})`);

  const high = shadowed.filter((x) => x.tier === "high");
  const medium = shadowed.filter((x) => x.tier === "medium");
  console.log(`\n── C. 被压住的声明：${shadowed.length} 条 = 高置信度 ${high.length} + 中置信度 ${medium.length}`);
  console.log(`   高置信度（选择器逐字相同，仅加载序/!important 分胜负 ⇒ 确定重复定义）：`);
  for (const x of high.slice(0, 20)) console.log(`     ${x.prop.padEnd(18)} ${x.dead}  ←被压─ ${x.winner}  (${x.reason})  ${x.deadSel}`);
  console.log(`   中置信度（胜者多了祖先/属性条件 ⇒ 败者可能在别的状态下仍生效，须运行时复核）：`);
  for (const [f, n] of byFile(medium, "file").slice(0, 12)) console.log(`     ${String(n).padStart(3)}  ${f}`);
  const byReason = new Map();
  for (const s of shadowed) byReason.set(s.reason, (byReason.get(s.reason) ?? 0) + 1);
  console.log("   按原因：", [...byReason.entries()].map(([k, v]) => `${k} ${v}`).join(" / "));
  console.log("   前 15：");
  for (const s of medium.slice(0, 10)) console.log(`     ${s.prop.padEnd(18)} ${s.dead}  ←被压─ ${s.winner}  (${s.reason})`);
}
