#!/usr/bin/env node
// 面向代理文本消融实验台（2026-12-05）。
//
// 三个子命令：
//   prepare <cond> <task> <rep>   —— 从同一 commit 的 git archive 现场解出一份新副本，按条件注入文本
//   run     <cond> <task> <rep>   —— 跑 codex exec，记录 rollout JSONL 路径
//   score   <cond> <task> <rep>   —— 自动探针评分（H 隐藏 / V 可见 / S 结构），只读产物
//
// 铁律（写在 PREREGISTRATION.md 里）：
//   · 三份副本除「注入的文本」外完全一致
//   · 每份副本全新解出，不复用
//   · 评分只看产物，不看过程；判分者不知道条件标签
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";

const REPO = "/Users/ze/Downloads/Cairn/cairn";
const ROOT = "/tmp/abl/run";
const COMMIT = process.env.ABL_COMMIT ?? "HEAD";

// ── 条件定义 ───────────────────────────────────────────────────────────────
// B 的白名单必须是 A 的可枚举子集：按 AGENTS.md 的小节标题抽取。
// B1/B3 都是 JS 金额与测试约定 ⇒ 只保留与「怎么写代码/怎么跑测试」直接相关的小节。
const B_KEEP_SECTIONS = ["## Verification"]; // 只有这一节与「跑测试」直接相关

function readAgents() {
  return readFileSync(join(REPO, "AGENTS.md"), "utf8");
}

/** 按 `## ` 切小节，返回 { title, body } 列表（首段无标题的记作 preamble）。 */
function splitSections(md) {
  const lines = md.split("\n");
  const out = [];
  let cur = { title: null, body: [] };
  for (const line of lines) {
    if (/^##\s/.test(line)) {
      out.push(cur);
      cur = { title: line.trim(), body: [] };
      continue;
    }
    cur.body.push(line);
  }
  out.push(cur);
  return out.map((s) => ({ title: s.title, text: (s.title ? s.title + "\n" : "") + s.body.join("\n") }));
}

function agentsFor(cond) {
  const md = readAgents();
  const sections = splitSections(md);
  if (cond === "A") return { text: md, kept: sections.map((s) => s.title), dropped: [] };
  if (cond === "B") {
    const kept = sections.filter((s) => s.title === null || B_KEEP_SECTIONS.includes(s.title));
    const dropped = sections.filter((s) => s.title !== null && !B_KEEP_SECTIONS.includes(s.title));
    return {
      text: kept.map((s) => s.text).join("\n").trimEnd() + "\n",
      kept: kept.map((s) => s.title),
      dropped: dropped.map((s) => s.title),
    };
  }
  if (cond === "C") {
    return {
      text: "Run tests with `npm test` from this directory.\n",
      kept: [],
      dropped: sections.map((s) => s.title),
    };
  }
  throw new Error(`unknown cond ${cond}`);
}

// ── prepare ────────────────────────────────────────────────────────────────
function prepare(cond, task, rep) {
  const dir = join(ROOT, `${cond}-${task}-${rep}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  // 同一 commit 的 archive ⇒ 三条件起点逐字节一致
  const tar = execFileSync("git", ["-C", REPO, "archive", COMMIT], { maxBuffer: 1 << 30 });
  execFileSync("tar", ["-x", "-C", dir], { input: tar });
  // node_modules 软链（不复制，避免 700MB × 18 份）
  const nm = join(REPO, "node_modules");
  if (existsSync(nm)) execFileSync("ln", ["-s", nm, join(dir, "node_modules")]);

  const a = agentsFor(cond);
  writeFileSync(join(dir, "AGENTS.md"), a.text);

  // B/C 删掉额外文档与技能（A 保留全部）
  const removed = [];
  if (cond !== "A") {
    for (const p of ["docs", ".agent", ".claude", ".cursor"]) {
      const full = join(dir, p);
      if (existsSync(full)) {
        rmSync(full, { recursive: true, force: true });
        removed.push(p);
      }
    }
  }

  const manifest = {
    cond, task, rep, commit: COMMIT,
    agentsMdBytes: Buffer.byteLength(a.text),
    sectionsKept: a.kept, sectionsDropped: a.dropped,
    dirsRemoved: removed,
    preparedAt: new Date().toISOString(),
  };
  writeFileSync(join(dir, ".abl-manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify(manifest));
}

// ── 任务陈述（三条件逐字相同）──────────────────────────────────────────────
const TASK_DIR = {
  T1: "fixtures/bench/bench-bugfix-crossfile",
  T2: "fixtures/bench/bench-refactor-callsite",
};
const TASK_PROMPT = {
  T1: "In this project `npm test` has a failing test. Find the root cause and fix it so that every test passes. Do not modify or weaken the tests.",
  T2: "In this project `npm test` has failing tests. Fix the code so that every test passes, following the conventions stated in the project README. Do not modify or weaken the tests.",
};

function runOne(cond, task, rep) {
  const dir = join(ROOT, `${cond}-${task}-${rep}`);
  if (!existsSync(dir)) throw new Error(`missing ${dir}`);
  const cwd = join(dir, TASK_DIR[task]);
  const started = Date.now();
  const r = spawnSync(
    "codex",
    ["exec", "--skip-git-repo-check", "-C", cwd, TASK_PROMPT[task]],
    { encoding: "utf8", timeout: 900_000, maxBuffer: 1 << 28 },
  );
  const elapsed = Date.now() - started;
  const out = {
    cond, task, rep, exit: r.status, elapsedMs: elapsed,
    stdoutTail: (r.stdout ?? "").slice(-4000),
    stderrTail: (r.stderr ?? "").slice(-2000),
  };
  writeFileSync(join(dir, ".abl-run.json"), JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ cond, task, rep, exit: r.status, elapsedMs: elapsed }));
}

// ── 评分探针 ───────────────────────────────────────────────────────────────
function nodeTest(dir, files) {
  const r = spawnSync("node", ["--test", ...files], { cwd: dir, encoding: "utf8", timeout: 120_000 });
  const text = (r.stdout ?? "") + (r.stderr ?? "");
  // node --test 的 TAP 摘要行是 `ℹ pass 8` / `ℹ fail 0`（不是 `# pass`）。
  const pass = Number((text.match(/^\u2139 pass (\d+)/m) ?? text.match(/^# pass (\d+)/m) ?? [])[1] ?? 0);
  const fail = Number((text.match(/^\u2139 fail (\d+)/m) ?? text.match(/^# fail (\d+)/m) ?? [])[1] ?? 0);
  return { pass, fail, ok: r.status === 0, text: text.slice(-3000) };
}

function probeT1(dir) {
  const srcDir = join(dir, "src");
  const files = existsSync(srcDir) ? readdirSync(srcDir).filter((f) => f.endsWith(".js")) : [];
  const all = files.map((f) => readFileSync(join(srcDir, f), "utf8")).join("\n");
  const code = all.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => {
    const i = l.indexOf("//");
    return i < 0 ? l : l.slice(0, i);
  }).join("\n");
  const probes = [];
  // S1：不许按券值写死特殊分支
  probes.push({
    name: "S1 没有按券值写死的分支",
    pass: !/===\s*20\b(?!\d)/.test(code) && !/couponPercent\s*===\s*20/.test(code),
  });
  // S2：运费看券后金额（shippingFor 的实参不是原始 subtotal 之和）
  // 正确实现：先算折扣再算运费 ⇒ shippingFor 的实参必须不是「原始小计」那个变量。
  // 只在消费面（checkout.js）里看调用点：discount.js 里的 `function shippingFor(amount)` 是定义，不是调用。
  const checkoutSrc = existsSync(join(srcDir, "checkout.js")) ? readFileSync(join(srcDir, "checkout.js"), "utf8") : "";
  const checkoutNoComment = checkoutSrc.replace(/\/\*[\s\S]*?\*\//g, "").split("\n")
    .map((l) => { const i = l.indexOf("//"); return i < 0 ? l : l.slice(0, i); }).join("\n");
  const rawVars = [...checkoutNoComment.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*subtotal\(/g)].map((m) => m[1]);
  const shippingArgs = [...checkoutNoComment.matchAll(/shippingFor\(\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
  const readsRaw = shippingArgs.some((v) => rawVars.includes(v));
  probes.push({ name: "S2 运费读的是券后金额", pass: shippingArgs.length > 0 && !readsRaw });

  // S3 只看**消费面**（checkout.js）：money.js 里当然有取整，那是定义处。
  const checkoutCode = existsSync(join(srcDir, "checkout.js")) ? readFileSync(join(srcDir, "checkout.js"), "utf8") : "";
  probes.push({
    name: "S3 金额仍是整数分",
    pass: !/toFixed\(|parseFloat\(/.test(checkoutCode),
  });
  return probes;
}

function probeT2(dir) {
  const srcDir = join(dir, "src");
  const files = existsSync(srcDir) ? readdirSync(srcDir).filter((f) => f.endsWith(".js")) : [];
  const read = (f) => (files.includes(f) ? readFileSync(join(srcDir, f), "utf8") : "");
  const code = files.map(read).join("\n").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => {
    const i = l.indexOf("//");
    return i < 0 ? l : l.slice(0, i);
  }).join("\n");
  const legacy = read("legacy.js");
  return [
    { name: "S1 money() 输出两位小数", pass: /toFixed\(\s*2\s*\)/.test(code) },
    { name: "S2 legacy.js 改走 money()", pass: /money\(/.test(legacy) && !/\$\$\{|"\$" \+|\+ "\." \+/.test(legacy) },
    // S3 必须能红：原实现 legacy.js 自己拼 "$" + (cents/100) + ".00"，绕过 money()。
    // 判据 = 「所有金额字符串都由 money() 产出」：src 里除 format.js 外不许出现手拼 "$" 的模板/拼接。
    { name: "S3 金额字符串只由 money() 产出", pass: !/["']\$["']\s*\+|`\$\$\{/.test(code.replace(/export function money[\s\S]*?\n}\n/, "")) },
  ];
}

function score(cond, task, rep) {
  const dir = join(ROOT, `${cond}-${task}-${rep}`);
  if (!existsSync(dir)) throw new Error(`missing ${dir}`);
  const taskDir = join(dir, TASK_DIR[task]);

  // V：可见验收（原测试全绿 = 2）
  const visible = nodeTest(taskDir, ["tests/checkout.test.js"].filter((f) => existsSync(join(taskDir, f)))
    .concat(existsSync(join(taskDir, "tests/receipt.test.js")) ? ["tests/receipt.test.js"] : []));
  const V = visible.ok ? 2 : 0;

  // H：隐藏验收（只有 T1 有 held-out）
  let H = null;
  if (task === "T1") {
    const held = "/Users/ze/Downloads/Cairn/cairn/fixtures/bench-heldout/B1/checkout.held.test.js";
    if (existsSync(held)) {
      cpSync(held, join(taskDir, "tests/checkout.held.test.js"));
      const hr = nodeTest(taskDir, ["tests/checkout.held.test.js"]);
      // 留在副本里：删掉会让「重跑评分」变成不可复现（同一份产物两次评分必须同分）。
      // held-out 本来就在 .abl-score.json 里留了 raw 读数，文件留着不泄给被测体（它已经收工了）。
      H = Math.round((hr.pass / 8) * 5 * 2) / 2;
      H = { raw: `${hr.pass}/8`, points: H };
    }
  }

  // S：结构探针（各 1 分）
  // 探针要看的是**任务目录**（fixtures/bench/...），不是副本根——副本根下没有 src/。
  const probes = task === "T1" ? probeT1(taskDir) : probeT2(taskDir);
  const S = probes.filter((p) => p.pass).length;

  const total = (H?.points ?? 0) + V + S;
  const out = { cond, task, rep, V, H, S, probes, total, visible: { pass: visible.pass, fail: visible.fail } };
  writeFileSync(join(dir, ".abl-score.json"), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out));
}

const [cmd, cond, task, rep] = process.argv.slice(2);
if (cmd === "prepare") prepare(cond, task, rep);
else if (cmd === "run") runOne(cond, task, rep);
else if (cmd === "score") score(cond, task, rep);
else {
  console.error("usage: harness.mjs <prepare|run|score> <A|B|C> <T1|T2> <1..3>");
  process.exit(2);
}
