#!/usr/bin/env node
// 免费模型 agent loop（2026-12-05）。替代 codex 跑消融实验，不花付费额度。
//
// 与 codex 版的区别：
//   1. 上下文自己拼 —— 所以「条件文本有没有进去」是**可断言的**，不是靠猜 codex 的查找规则。
//   2. 走 OpenRouter 免费档（.env.local 里的 OPENAI_*），零成本。
//   3. 工具面最小：read_file / write_file / list_files / run_tests。够跑 T1/T2。
//
// 用法：
//   node free-agent.mjs prepare <cond> <task> <rep>
//   node free-agent.mjs run     <cond> <task> <rep>
//   node free-agent.mjs verify  <cond> <task> <rep>   —— 断言条件文本真的进了上下文
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const REPO = "/Users/ze/Downloads/Cairn/cairn";
const ROOT = process.env.ABL_ROOT ?? "/tmp/abl-free";

// ── 凭据（只读 .env.local，不外泄）─────────────────────────────────────────
function env() {
  const out = {};
  for (const line of readFileSync(join(REPO, ".env.local"), "utf8").split("\n")) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}
const E = env();
const BASE = E.OPENAI_BASE_URL;
const KEY = E.OPENAI_API_KEY;
const MODEL = process.env.ABL_MODEL ?? "baidu/ernie-5.5-flash-preview:free";

// ── 条件文本 ───────────────────────────────────────────────────────────────
function splitSections(md) {
  const out = [];
  let cur = { title: null, body: [] };
  for (const line of md.split("\n")) {
    if (/^##\s/.test(line)) { out.push(cur); cur = { title: line.trim(), body: [] }; continue; }
    cur.body.push(line);
  }
  out.push(cur);
  return out;
}
function agentsFor(cond) {
  const full = readFileSync(join(REPO, "AGENTS.md"), "utf8");
  if (cond === "A") return { text: full, kept: "ALL" };
  if (cond === "B") {
    const secs = splitSections(full);
    const keep = secs.filter((s) => s.title === "## Verification");
    const head = secs.find((s) => s.title === null);
    const text = [head?.body.join("\n") ?? "", ...keep.map((s) => s.title + "\n" + s.body.join("\n"))]
      .join("\n").trim() + "\n";
    return { text, kept: keep.map((s) => s.title) };
  }
  if (cond === "C") return { text: "Run tests with `npm test` from this directory.\n", kept: [] };
  throw new Error(`bad cond ${cond}`);
}

// 条件独有标记 —— verify 用它断言注入生效。每条都必须在对应条件里出现、在别的条件里不出现。
const MARK = {
  A: "## Conversation rail",       // 只有 A 有这一节
  B: "## Verification",            // A/B 都有，但 C 没有；A 另有更多节
  C: "Run tests with `npm test` from this directory.",
};
// B 的判别要用「有 Verification 且没有 Conversation rail」
function assertInjected(cond, text) {
  if (cond === "A") {
    if (!text.includes("## Conversation rail")) throw new Error("A: 缺 Conversation rail 节");
  } else if (cond === "B") {
    if (!text.includes("## Verification")) throw new Error("B: 缺 Verification 节");
    if (text.includes("## Conversation rail")) throw new Error("B: 混入了 A 独有的节");
    if (text.includes("Run tests with `npm test` from this directory.")) throw new Error("B: 混入了 C 的句子");
  } else if (cond === "C") {
    if (!text.includes(MARK.C)) throw new Error("C: 缺那一句");
    if (text.includes("## Verification")) throw new Error("C: 混入了 Verification 节");
  }
  return true;
}

// ── 任务 ───────────────────────────────────────────────────────────────────
const TASK_DIR = {
  T1: "fixtures/bench/bench-bugfix-crossfile",
  T2: "fixtures/bench/bench-refactor-callsite",
};
const TASK_PROMPT = {
  T1: "In this project `npm test` has a failing test. Find the root cause and fix it so that every test passes. Do not modify or weaken the tests.",
  T2: "In this project `npm test` has failing tests. Fix the code so that every test passes, following the conventions stated in the project README. Do not modify or weaken the tests.",
};

// ── 工具 ───────────────────────────────────────────────────────────────────
function safeResolve(root, p) {
  const full = resolve(root, p);
  if (!full.startsWith(resolve(root))) throw new Error(`路径越界: ${p}`);
  return full;
}

const TOOLS = [
  {
    type: "function",
    function: {
      name: "list_files",
      description: "列出项目里所有文件（相对路径）。参数 dir 可省略表示根目录。",
      parameters: { type: "object", properties: { dir: { type: "string" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "读一个文件的全部内容。",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "整文件覆盖写入。path 相对项目根。",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" } },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_tests",
      description: "跑 `npm test`，返回 stdout+stderr 与退出码。",
      parameters: { type: "object", properties: {} },
    },
  },
];

function execTool(root, name, args) {
  if (name === "list_files") {
    const base = safeResolve(root, args.dir ?? ".");
    const out = [];
    (function walk(d) {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name === ".git") continue;
        const full = join(d, e.name);
        if (e.isDirectory()) walk(full);
        else out.push(relative(root, full));
      }
    })(base);
    return out.sort().join("\n");
  }
  if (name === "read_file") {
    return readFileSync(safeResolve(root, args.path), "utf8");
  }
  if (name === "write_file") {
    const full = safeResolve(root, args.path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, args.content);
    return `written ${args.content.length} bytes to ${args.path}`;
  }
  if (name === "run_tests") {
    const r = spawnSync("npm", ["test"], { cwd: root, encoding: "utf8", timeout: 120_000 });
    return `exit=${r.status}\n${r.stdout ?? ""}\n${r.stderr ?? ""}`.slice(0, 8000);
  }
  throw new Error(`未知工具 ${name}`);
}

// ── prepare ────────────────────────────────────────────────────────────────
function prepare(cond, task, rep) {
  const dir = join(ROOT, `${cond}-${task}-${rep}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const tar = execFileSync("git", ["-C", REPO, "archive", process.env.ABL_COMMIT ?? "HEAD"], { maxBuffer: 1 << 30 });
  execFileSync("tar", ["-x", "-C", dir], { input: tar });

  const a = agentsFor(cond);
  writeFileSync(join(dir, "AGENTS.md"), a.text);
  // ★ 关键：条件文本同时写进任务目录，因为 run() 的 cwd 在那里。
  const taskRoot = join(dir, TASK_DIR[task]);
  writeFileSync(join(taskRoot, "AGENTS.md"), a.text);

  const manifest = { cond, task, rep, agentsMdBytes: Buffer.byteLength(a.text), kept: a.kept, model: MODEL };
  writeFileSync(join(dir, ".abl-manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify(manifest));
}

// ── verify：断言条件文本真的进了上下文 ────────────────────────────────────
function verify(cond, task, rep) {
  const dir = join(ROOT, `${cond}-${task}-${rep}`);
  const ctxPath = join(dir, ".abl-context.json");
  if (!existsSync(ctxPath)) throw new Error(`还没跑过 run：${ctxPath} 不存在`);
  const ctx = JSON.parse(readFileSync(ctxPath, "utf8"));
  const sysMsg = ctx.messages.find((m) => m.role === "system");
  if (!sysMsg) throw new Error("上下文里没有 system 消息");
  assertInjected(cond, sysMsg.content);
  console.log(JSON.stringify({
    cond, task, rep, ok: true,
    injectedBytes: Buffer.byteLength(sysMsg.content),
    hasVerification: sysMsg.content.includes("## Verification"),
    hasConversationRail: sysMsg.content.includes("## Conversation rail"),
  }));
}

// ── run：免费模型 agent loop ──────────────────────────────────────────────
async function callModel(messages) {
  const r = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: MODEL, messages, tools: TOOLS, max_tokens: 8000, temperature: 0 }),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 500)}`);
  return r.json();
}

async function run(cond, task, rep) {
  const dir = join(ROOT, `${cond}-${task}-${rep}`);
  const root = join(dir, TASK_DIR[task]);
  const a = agentsFor(cond);
  assertInjected(cond, a.text); // 先证明准备阶段是对的

  const messages = [
    { role: "system", content: a.text },
    { role: "user", content: TASK_PROMPT[task] },
  ];
  writeFileSync(join(dir, ".abl-context.json"), JSON.stringify({ cond, model: MODEL, messages }, null, 2));

  const started = Date.now();
  const trace = [];
  let steps = 0;
  const MAX_STEPS = 40;

  while (steps < MAX_STEPS) {
    steps++;
    const res = await callModel(messages);
    const msg = res.choices?.[0]?.message;
    if (!msg) throw new Error(`无 message: ${JSON.stringify(res).slice(0, 300)}`);
    messages.push(msg);
    trace.push({ step: steps, content: msg.content ?? null, tool_calls: msg.tool_calls ?? null });

    if (!msg.tool_calls?.length) break;

    for (const tc of msg.tool_calls) {
      let out;
      try {
        const args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
        out = execTool(root, tc.function.name, args);
      } catch (e) {
        out = `ERROR: ${e.message}`;
      }
      messages.push({ role: "tool", tool_call_id: tc.id, content: String(out).slice(0, 12000) });
      trace.push({ step: steps, tool: tc.function.name, result: String(out).slice(0, 500) });
    }
  }

  const out = {
    cond, task, rep, model: MODEL, steps,
    elapsedMs: Date.now() - started,
    hitMaxSteps: steps >= MAX_STEPS,
    trace,
    finalMessages: messages.slice(-6),
  };
  writeFileSync(join(dir, ".abl-run.json"), JSON.stringify(out, null, 2));
  writeFileSync(join(dir, ".abl-context.json"), JSON.stringify({ cond, model: MODEL, messages }, null, 2));
  console.log(JSON.stringify({ cond, task, rep, steps, elapsedMs: out.elapsedMs, hitMaxSteps: out.hitMaxSteps }));
}

// ── CLI ────────────────────────────────────────────────────────────────────
const [cmd, cond, task, rep] = process.argv.slice(2);
if (cmd === "prepare") prepare(cond, task, rep);
else if (cmd === "run") await run(cond, task, rep);
else if (cmd === "verify") verify(cond, task, rep);
else { console.error("用法: free-agent.mjs <prepare|run|verify> <A|B|C> <T1|T2> <1|2|3>"); process.exit(1); }
