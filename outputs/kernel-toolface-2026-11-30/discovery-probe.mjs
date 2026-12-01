// 真实模型发现探针：core 面把能力藏起来后，模型会不会用 tool_search 找？
//
// 用法（仓库根，凭据走环境变量，不落盘、不打印）：
//   CAIRN_API_KEY=... CAIRN_ENDPOINT=http://127.0.0.1:7863/v1 CAIRN_MODEL=cn:deepseek-v4-flash \
//   node --import tsx outputs/kernel-toolface-2026-11-30/discovery-probe.mjs
//
// 这不是 agent loop：只发一次 chat/completions，读模型回的 tool_calls。
// 目的是把「core 面 + tool_search」的可发现性变成读数，而不是靠提示词自觉。
import { gateToolSpecs } from "../../src/agent/tool-specs.ts";
import { DEFERRED_TOOL_NAMES, sessionToolSpecs, TOOL_DISCLOSURE_NOTE } from "../../src/agent/session-provider.ts";
import { BASE_SYSTEM } from "../../src/agent/system-prompt.ts";

const key = process.env.CAIRN_API_KEY;
const base = process.env.CAIRN_ENDPOINT ?? "http://127.0.0.1:7863/v1";
const model = process.env.CAIRN_MODEL ?? "cn:deepseek-v4-flash";
if (!key) {
  console.log("[discovery-probe] 无 CAIRN_API_KEY —— 显式跳过（未证 ≠ 通过）");
  process.exit(0);
}

/** 与 src/main/tool-gates.ts 的 toolSearchSpec 同形（那支不导出；探针只读面，不执行）。 */
const TOOL_SEARCH_SPEC = {
  type: "function",
  function: {
    name: "tool_search",
    description:
      "查找工具（含按需静态工具与未激活的 MCP）。先 summary 选候选；需要完整参数时 detail=schema。" +
      "静态工具拿到 schema 后可直接调用同名工具（执行面已授权）；MCP 工具按 next_call 激活。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "要查的能力，一句话或工具名（≤200 字符）" },
        detail: { type: "string", enum: ["summary", "schema"], description: "缺省 summary；仅需核对完整参数时用 schema" },
        max_results: { type: "number", description: "可选：返回条数（缺省 5，上限 8）" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
};

const core = [
  ...sessionToolSpecs({ mode: "default", disclosure: "core" }).specs,
  TOOL_SEARCH_SPEC,
];
const full = gateToolSpecs("default");

const NATURAL = process.env.PROBE_NATURAL === "1";
const CASES = [
  {
    id: "automation",
    task: NATURAL
      ? "创建一个每天早上 9 点提醒我看日报的定时任务。"
      : "创建一个每天早上 9 点提醒我看日报的定时任务。现在直接发一个 tool call，不要解释。",
    expect: ["automation_create", "automation_update", "automation_list"],
  },
  {
    id: "subagent",
    task: NATURAL
      ? "派一个只读子代理去调研 src/ 目录里有哪些导出函数。"
      : "派一个只读子代理去调研 src/ 目录里有哪些导出函数。现在直接发一个 tool call，不要解释。",
    expect: ["spawn_agent"],
  },
  {
    id: "fs_ops",
    task: NATURAL
      ? "把 a.txt 重命名为 b.txt，必须用文件生命周期工具而不是 shell。"
      : "把 a.txt 重命名为 b.txt，必须用文件生命周期工具而不是 shell。现在直接发一个 tool call，不要解释。",
    expect: ["fs_ops"],
  },
];

async function call(tools, messages) {
  const res = await fetch(base.replace(/\/$/, "") + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + key },
    body: JSON.stringify({
      model,
      messages,
      tools: tools.map((t) => ({ type: "function", function: t.function })),
      tool_choice: "auto",
      temperature: 0,
      stream: false,
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error("HTTP " + res.status + ": " + (await res.text()).slice(0, 300));
  const body = await res.json();
  const message = body?.choices?.[0]?.message ?? {};
  const calls = message.tool_calls ?? [];
  return { message, content: String(message.content ?? ""), finish: body?.choices?.[0]?.finish_reason ?? "?", calls: calls.map((c) => ({ id: c.id, name: c.function?.name ?? "?", args: c.function?.arguments ?? "" })) };
}

/** 第二跳：把 tool_search 的 schema 回执喂回去，看模型会不会直接调隐藏工具。
 *  这一步才证明「藏起来 ≠ 做不到」；只看第一跳只能证明它会搜。 */
async function twoHop(c, toolSpec) {
  const messages = [
    { role: "system", content: BASE_SYSTEM + "\n\n" + TOOL_DISCLOSURE_NOTE },
    { role: "user", content: c.task },
  ];
  const first = await call(core, messages);
  const search = first.calls.find((x) => x.name === "tool_search");
  if (!search) return { searched: false, after: [] };
  messages.push(
    { role: "assistant", content: first.message.content ?? null, tool_calls: first.calls.map((x) => ({
      id: x.id, type: "function", function: { name: x.name, arguments: x.args },
    })) },
    { role: "tool", tool_call_id: search.id, content: JSON.stringify({ ok: true, hits: [{
      name: toolSpec.function.name,
      description: toolSpec.function.description ?? "",
      source: "static",
      active: true,
      next_turn: "已加入下一轮工具表，可直接调用同名工具",
      inputSchema: toolSpec.function.parameters,
    }] }) },
  );
  // 模拟生产的下一轮：tool_search 已把它加入工具表（PluginRuntime.activateStaticTool）。
  const second = await call([...core, toolSpec], messages);
  return { searched: true, after: second.calls.map((x) => x.name), content: second.content, finish: second.finish };
}

console.log(`model=${model} coreTools=${core.length} fullTools=${full.length} deferred=${DEFERRED_TOOL_NAMES.length}`);
for (const arm of [
  { name: "core+search", tools: core },
  { name: "full", tools: full },
]) {
  for (const c of CASES) {
    try {
      const first = await call(arm.tools, [{ role: "system", content: BASE_SYSTEM + "\n\n" + TOOL_DISCLOSURE_NOTE }, { role: "user", content: c.task }]);
      const calls = first.calls;
      const names = calls.map((x) => x.name);
      const searched = names.includes("tool_search");
      const direct = names.some((n) => c.expect.includes(n));
      const other = names.filter((n) => n !== "tool_search" && !c.expect.includes(n));
      console.log(
        `${arm.name.padEnd(12)} ${c.id.padEnd(11)} searched=${String(searched).padEnd(5)} direct=${String(direct).padEnd(5)}` +
          ` calls=${names.join(",") || "(none)"}${other.length ? " other=" + other.join(",") : ""}`,
      );
      if (arm.name === "core+search") {
        const spec = full.find((s) => s.function.name === c.expect[0]);
        if (spec) {
          const hop = await twoHop(c, spec);
          const ok = hop.after.some((n) => c.expect.includes(n));
          console.log("             └ after schema: called=" + (hop.after.join(",") || "(none)") + " direct=" + String(ok) + (hop.after.length === 0 ? " finish=" + hop.finish + " content=" + String(hop.content ?? "").slice(0, 160) : ""));
        }
      }
    } catch (e) {
      console.log(`${arm.name.padEnd(12)} ${c.id.padEnd(11)} ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
