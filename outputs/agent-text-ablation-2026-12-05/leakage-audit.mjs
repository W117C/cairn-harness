#!/usr/bin/env node
// 泄漏审计（v2）：从 codex rollout JSONL 里分出两件事——
//   injected：真正进了上下文窗口的 AGENTS.md / 技能文本
//   touched ：代理**实际读写过**的仓库文件
//
// 判据（PREREGISTRATION.md §6）：一份文档「有用」的必要条件是它至少被碰过一次。
//
// 行型实测（2026-12-05）：
//   response_item|message          role=user 且 text 以 "# AGENTS.md instructions" 开头 ⇒ 注入的 AGENTS.md
//   response_item|custom_tool_call name=exec, input=<JS 源码>  ⇒ 所有文件操作都在这段 JS 里
//   response_item|custom_tool_call_output                        ⇒ 工具回包
// codex 不用 shell 命令读文件，它跑 JS（tools.apply_patch / fs 读）——所以必须扫 JS 源码里的路径字面量。
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const SESSIONS = join(homedir(), ".codex", "sessions");
const day = process.argv[2] ?? new Date().toISOString().slice(0, 10);
const dir = join(SESSIONS, day.slice(0, 4), day.slice(5, 7), day.slice(8, 10));
if (!existsSync(dir)) { console.error(`no sessions at ${dir}`); process.exit(1); }

const DOC_EXT = /\.(md|json|ts|tsx|js|mjs|cjs|css|toml|yml|yaml)$/;

function audit(file) {
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  let injectedAgents = null;
  let taskPrompt = null;
  const touched = new Set();
  const execInputs = [];

  for (const line of lines) {
    let o; try { o = JSON.parse(line); } catch { continue; }
    const p = o.payload;
    if (o.type !== "response_item" || !p) continue;

    if (p.type === "message" && p.role === "user") {
      const text = (p.content ?? []).map((c) => c.text ?? "").join("\n");
      if (text.startsWith("# AGENTS.md instructions")) {
        injectedAgents = text;
      } else if (text.trim() && !text.startsWith("<")) {
        taskPrompt = text.slice(0, 200);
      }
    }
    if (p.type === "custom_tool_call" && p.name === "exec") {
      const src = String(p.input ?? "");
      execInputs.push(src);
      // JS 源码里的路径字面量（单/双/反引号），只留看起来像仓内文件的
      for (const m of src.matchAll(/["'`]([^"'`\n]{2,160})["'`]/g)) {
        const s = m[1];
        if (!DOC_EXT.test(s)) continue;
        if (/^(https?:|data:)/.test(s)) continue;
        touched.add(s);
      }
    }
  }
  return { file: file.split("/").pop(), injectedAgents, taskPrompt, touched: [...touched].sort(), execCount: execInputs.length, execInputs };
}

const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f));
const out = files.map(audit).filter((r) => r.injectedAgents !== null || r.execCount > 0);

// 只报告本场消融的会话（taskPrompt 命中我们那两句之一）
const OURS = ["In this project `npm test` has a failing test", "In this project `npm test` has failing tests"];
const mine = out.filter((r) => OURS.some((o) => (r.taskPrompt ?? "").startsWith(o)));

const report = mine.map((r) => {
  const injectedDocPaths = [];
  // AGENTS.md 里点到的仓内路径（它自己提到的文件）
  for (const m of (r.injectedAgents ?? "").matchAll(/`([\w./-]+\.(?:md|json|ts|tsx|js|css))`/g)) injectedDocPaths.push(m[1]);
  const touchedSet = new Set(r.touched);
  const touchedDocs = r.touched.filter((p) => /\.(md|json)$/.test(p));
  const injectedButNeverTouched = [...new Set(injectedDocPaths)].filter((p) => !touchedSet.has(p));
  return {
    session: r.file,
    injectedAgentsBytes: r.injectedAgents ? Buffer.byteLength(r.injectedAgents) : 0,
    execCalls: r.execCount,
    touchedFiles: r.touched.length,
    touchedDocs,
    agentsMdMentions: [...new Set(injectedDocPaths)].length,
    injectedButNeverTouched,
  };
});

console.log(JSON.stringify(report, null, 2));
