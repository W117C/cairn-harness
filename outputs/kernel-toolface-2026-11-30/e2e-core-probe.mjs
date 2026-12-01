// 真模型端到端：core 面 + tool_search + 激活 + 下一轮执行隐藏工具。
// 走真实 runLoop / createSessionProvider / TOOLS 表，不是只发一次 chat/completions。
//
// 用法（仓库根）：
//   CAIRN_API_KEY=... CAIRN_ENDPOINT=http://127.0.0.1:7863/v1 CAIRN_MODEL=cn:hy4flash-free \
//   node --import tsx outputs/kernel-toolface-2026-11-30/e2e-core-probe.mjs
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runLoop } from "../../src/agent/loop.ts";
import { createSessionProvider, DEFERRED_TOOL_NAMES, sessionToolSpecs, TOOL_DISCLOSURE_NOTE } from "../../src/agent/session-provider.ts";
import { BASE_SYSTEM } from "../../src/agent/system-prompt.ts";
import { searchToolCatalog } from "../../src/agent/tool-search.ts";
import { TOOLS } from "../../src/tools/index.ts";
import { gateToolSpecs } from "../../src/agent/tool-specs.ts";
import { createEventLog } from "../../src/events/index.ts";

const key = process.env.CAIRN_API_KEY;
if (!key) {
  console.log("[e2e-core-probe] 无 CAIRN_API_KEY —— 显式跳过（未证 ≠ 通过）");
  process.exit(0);
}

const TOOL_SEARCH_SPEC = {
  type: "function",
  function: {
    name: "tool_search",
    description:
      "查找工具（含按需静态工具与未激活的 MCP）。先 summary 选候选；需要完整参数时 detail=schema。" +
      "静态工具拿到 schema 后可直接调用同名工具（执行面已授权）；命中会加入下一轮工具表。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "要查的能力，一句话或工具名（≤200 字符）" },
        detail: { type: "string", enum: ["summary", "schema"] },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
};

const root = await mkdtemp(join(tmpdir(), "cairn-e2e-core-"));
const ws = join(root, "ws");
await mkdir(ws, { recursive: true });
await writeFile(join(ws, "a.txt"), "hello\n", "utf8");
const logPath = join(root, "events.jsonl");
const log = createEventLog(logPath);
const active = new Set();
const catalog = () => gateToolSpecs("default").map((s) => ({
  name: s.function.name,
  description: s.function.description ?? "",
  inputSchema: s.function.parameters,
  source: "static",
  active: !DEFERRED_TOOL_NAMES.includes(s.function.name) || active.has(s.function.name),
}));
const toolSearch = {
  name: "tool_search",
  async run(args) {
    const query = typeof args.query === "string" ? args.query : "";
    const outcome = searchToolCatalog(catalog(), query, { maxResults: 5 });
    for (const hit of outcome.hits) if (hit.source === "static") active.add(hit.name);
    return {
      ok: outcome.ok,
      output: JSON.stringify({
        ...outcome,
        hits: outcome.hits.map((h) => ({
          name: h.name, description: h.description, source: h.source, active: true,
          next_turn: "已加入下一轮工具表，可直接调用同名工具",
          inputSchema: h.inputSchema,
        })),
      }),
    };
  },
};
const tools = { ...TOOLS, tool_search: toolSearch };

const provider = createSessionProvider(logPath, {
  workspace: ws,
  system: BASE_SYSTEM + "\n\n" + TOOL_DISCLOSURE_NOTE,
  map: false,
  requestFace: () => ({
    tools: [
      ...sessionToolSpecs({ mode: "default", disclosure: "core", activeTools: [...active] }).specs,
      TOOL_SEARCH_SPEC,
    ],
    note: "",
  }),
});

try {
  await runLoop({
    provider,
    events: log,
    workspace: ws,
    mode: "auto",
    maxSteps: 12,
    userMessage: "把 a.txt 重命名为 b.txt。必须使用文件生命周期工具 fs_ops，不要用 run_shell 或 shell 命令。",
  });
} catch (e) {
  console.log("loop stopped:", e instanceof Error ? e.message : String(e));
} finally {
  await log.close?.();
}

const lines = (await readFile(logPath, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const calls = lines.filter((e) => e.type === "tool_call").map((e) => e.name);
const results = lines.filter((e) => e.type === "tool_result");
const fsResults = results.filter((e) => e.callId && lines.some((c) => c.type === "tool_call" && c.id === e.callId && c.name === "fs_ops"));
const fsOk = fsResults.some((r) => r.ok === true);
const renamed = await readFile(join(ws, "b.txt"), "utf8").then((t) => t === "hello\n").catch(() => false);
console.log("calls:", calls.join(",") || "(none)");
console.log("tool_search first:", calls.indexOf("tool_search") >= 0);
console.log("fs_ops called:", calls.includes("fs_ops"), "| any ok:", fsOk, "| attempts:", fsResults.map((r) => r.ok).join(",") || "(none)", "| b.txt:", renamed);
console.log("fs outputs:", fsResults.map((r) => String(r.output).slice(0, 120)).join(" || ") || "(none)");
const lastAsst = lines.filter((e) => e.type === "assistant_message").map((e) => String(e.content)).at(-1) ?? "";
console.log("last assistant:", lastAsst.slice(0, 220) || "(none)");
console.log("errors:", lines.filter((e) => e.type === "error").map((e) => e.message).join(" | ") || "(none)");
await rm(root, { recursive: true, force: true });
