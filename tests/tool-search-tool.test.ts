import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginRuntime } from "../src/agent/plugins";
import type { McpToolInfo } from "../src/agent/plugins/mcp";
import {
  installPluginTools,
  pluginToolSpecsFromRuntime,
  resolveLivePluginTool,
  sessionToolFace,
  setToolGateDeps,
  readOnlyGateSession,
} from "../src/main/tool-gates";
import { TOOLS } from "../src/tools";

const SERVER = "fake/stub";

function scoped(tool: string): string {
  return "mcp__plugin_fake_stub__" + tool;
}

function toolInfo(tool: string, grade: McpToolInfo["grade"], schema: Record<string, unknown>): McpToolInfo & { plugin: string; server: string } {
  return {
    name: tool,
    description: tool === "echo" ? "回显输入文本" : "写入一条备注（有副作用）",
    inputSchema: schema,
    scopedName: scoped(tool),
    grade,
    plugin: "fake",
    server: "stub",
  };
}

function fakeRuntime(): {
  rt: PluginRuntime;
  active: Set<string>;
  calls: Array<{ tool: string; args: Record<string, unknown> }>;
} {
  const active = new Set<string>();
  const staticActive = new Set<string>();
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const schemas: Record<string, Record<string, unknown>> = {
    echo: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    write_note: { type: "object", properties: { note: { type: "string" } }, required: ["note"] },
  };
  const tools = new Map<string, McpToolInfo & { plugin: string; server: string }>();
  tools.set(scoped("echo"), toolInfo("echo", { annotated: true, readOnly: true }, schemas.echo!));
  tools.set(scoped("write_note"), toolInfo("write_note", { annotated: false }, schemas.write_note!));
  const runtime = {
    mcpTools: tools,
    skills: () => [],
    isMcpToolActive: (name: string) => active.has(name),
    isMcpServerActive: () => false,
    activeMcpToolCount: () => active.size,
    mcpServerSummaries: () => [{ key: SERVER, plugin: "fake", server: "stub", toolCount: 2, active: false, activeMode: "none", activeToolCount: 0 }],
    mcpServerTools: (key: string) => key === SERVER
      ? [...tools.values()].map((info) => ({ name: info.name, scopedName: info.scopedName, description: info.description, active: active.has(info.scopedName) }))
      : null,
    activateMcpTools: (key: string, names: string[]) => {
      if (key !== SERVER) return { ok: false, tools: [], error: "unknown server" };
      for (const info of tools.values()) {
        if (names.includes(info.name) || names.includes(info.scopedName)) active.add(info.scopedName);
      }
      return { ok: true, tools: (runtime as { mcpServerTools(k: string): unknown[] }).mcpServerTools(key) };
    },
    activateMcpServer: () => ({ ok: true, tools: [] }),
    releaseMcpServer: () => ({ ok: true, removed: 0 }),
    releaseMcpTool: () => ({ ok: true }),
    mcp: {
      callTool: async (_plugin: string, _server: string, tool: string, args: Record<string, unknown>) => {
        calls.push({ tool, args });
        return { ok: true, output: "called " + tool };
      },
    },
    skillDenial: () => null,
    activateStaticTool: (name: string) => { staticActive.add(name); },
    staticToolsActive: () => staticActive,
  };
  return { rt: runtime as unknown as PluginRuntime, active, calls };
}

describe("tool_search runtime wiring", () => {
  const injected = new Set<string>();

  afterEach(() => {
    for (const name of injected) delete TOOLS[name];
    injected.clear();
    setToolGateDeps({ currentSession: () => null });
  });

  it("finds an inactive tool without activating or executing it, and returns the executable schema", async () => {
    const { rt, active, calls } = fakeRuntime();
    for (const name of installPluginTools(rt)) injected.add(name);
    expect(injected.has("tool_search")).toBe(true);
    expect(injected.has(scoped("echo"))).toBe(false);
    const tool = TOOLS["tool_search"]!;
    expect(tool).toBeDefined();
    const result = await tool.run({ query: "echo" }, { workspace: process.cwd() });
    expect(result.ok).toBe(true);
    const payload = JSON.parse(result.output) as {
      hits: Array<{ name: string; active: boolean; inputSchema: unknown; activation?: unknown }>;
    };
    const hit = payload.hits.find((h) => h.name === scoped("echo"));
    expect(hit).toBeDefined();
    expect(hit!.active).toBe(false);
    expect(hit!.inputSchema).toEqual(rt.mcpTools.get(scoped("echo"))!.inputSchema);
    expect(hit!.activation).toEqual({ tool: "mcp_activate", server: SERVER, tool_name: scoped("echo") });
    expect(active.size).toBe(0);
    expect(calls).toHaveLength(0);
    // The search itself is in the model face; the hidden tool is not.
    expect(pluginToolSpecsFromRuntime(rt).map((t) => t.name)).toContain("tool_search");
    expect(pluginToolSpecsFromRuntime(rt).map((t) => t.name)).not.toContain(scoped("echo"));
    // Read-only callers keep the catalog surface (it grants no execution authority).
    const readOnlyFace = sessionToolFace(null, { mode: "read-only", pluginTools: pluginToolSpecsFromRuntime(rt) });
    expect(readOnlyFace.tools.map((t) => t.function.name)).toContain("tool_search");
    expect(readOnlyFace.tools.map((t) => t.function.name)).not.toContain(scoped("write_note"));
  });

  it("still requires the normal activation and permission gate after discovery", async () => {
    const { rt, active, calls } = fakeRuntime();
    for (const name of installPluginTools(rt)) injected.add(name);
    const searched = await TOOLS["tool_search"]!.run({ query: "备注" }, { workspace: process.cwd() });
    expect(searched.ok).toBe(true);
    expect(active.size).toBe(0);
    // Discovery does not make the write tool resolvable.
    expect(resolveLivePluginTool(scoped("write_note"), rt)).toBeUndefined();

    const activated = await TOOLS["mcp_activate"]!.run({ server: SERVER, tools: ["write_note"] }, { workspace: process.cwd() });
    expect(activated.ok).toBe(true);
    expect(active.has(scoped("write_note"))).toBe(true);
    for (const name of installPluginTools(rt)) injected.add(name);

    setToolGateDeps({ currentSession: () => readOnlyGateSession(process.cwd()) });
    const denied = await TOOLS[scoped("write_note")]!.run({ note: "secret" }, { workspace: process.cwd() });
    expect(denied.ok).toBe(false);
    expect(denied.output).toContain("[permission denied]");
    expect(calls).toHaveLength(0);
  });

  it("lets the model discover, activate and call one tool using a compact receipt", async () => {
    const { rt, active, calls } = fakeRuntime();
    for (const name of installPluginTools(rt)) injected.add(name);
    const ctx = { workspace: process.cwd() };
    const surface = pluginToolSpecsFromRuntime(rt).find((t) => t.name === "tool_search")!;
    // 2026-11-30：detail 不是必填——执行面缺省 summary；写成 required 会让模型每轮多填一个字段。
    expect(surface.parameters.required).toContain("query");
    expect(surface.parameters.required).not.toContain("detail");
    const summary = await TOOLS["tool_search"]!.run({ query: scoped("echo"), detail: "summary", max_results: 1 }, ctx);
    const hit = JSON.parse(summary.output).hits[0];
    expect(hit.name).toBe(scoped("echo"));
    expect(hit.active).toBe(false);
    expect(hit.inputSchema).toBeUndefined();
    expect(hit.next_call).toEqual({ name: "mcp_activate", arguments: { server: SERVER, tool: scoped("echo") } });
    expect(active.size).toBe(0);
    const full = await TOOLS["tool_search"]!.run({ query: scoped("echo"), detail: "schema", max_results: 1 }, ctx);
    const fullHit = JSON.parse(full.output).hits[0];
    expect(fullHit.inputSchema).toEqual(rt.mcpTools.get(scoped("echo"))!.inputSchema);
    expect(fullHit.next_call).toEqual(hit.next_call);

    expect((await TOOLS[hit.next_call.name]!.run(hit.next_call.arguments, ctx)).ok).toBe(true);
    expect([...active]).toEqual([scoped("echo")]);
    const nextFace = pluginToolSpecsFromRuntime(rt);
    expect(nextFace.find((t) => t.name === scoped("echo"))?.parameters).toEqual(rt.mcpTools.get(scoped("echo"))!.inputSchema);
    expect(nextFace.some((t) => t.name === scoped("write_note"))).toBe(false);
    setToolGateDeps({ currentSession: () => readOnlyGateSession(ctx.workspace) });
    const result = await resolveLivePluginTool(scoped("echo"), rt)!.run({ text: "receipt" }, ctx);
    expect(result.ok).toBe(true);
    expect(calls).toEqual([{ tool: "echo", args: { text: "receipt" } }]);
  });

  it("按需静态工具：search 命中 → 激活 → 下一轮工具面带上它（藏起来不等于做不到）", async () => {
    const { rt } = fakeRuntime();
    for (const name of installPluginTools(rt)) injected.add(name);
    const ctx = { workspace: process.cwd() };
    const faceOf = () => sessionToolFace(rt, {
      mode: "default", disclosure: "core", pluginTools: pluginToolSpecsFromRuntime(rt),
    });
    expect(faceOf().tools.map((t) => t.function.name), "初始 core 面不应含 fs_ops").not.toContain("fs_ops");
    const found = await TOOLS["tool_search"]!.run({ query: "fs_ops", detail: "schema" }, ctx);
    const hit = JSON.parse(found.output).hits[0];
    expect(hit.name).toBe("fs_ops");
    expect(hit.active).toBe(true);
    expect(hit.next_turn).toContain("下一轮工具表");
    const after = faceOf().tools.map((t) => t.function.name);
    expect(after, "激活后下一轮必须带上它").toContain("fs_ops");
  });

  it("honors a legacy tool_name receipt without activating the entire server", async () => {
    const { rt, active } = fakeRuntime();
    const activateServer = vi.spyOn(rt, "activateMcpServer");
    for (const name of installPluginTools(rt)) injected.add(name);
    const result = await TOOLS["mcp_activate"]!.run({ server: SERVER, tool_name: scoped("echo") }, { workspace: process.cwd() });
    expect(result.ok).toBe(true);
    expect([...active]).toEqual([scoped("echo")]);
    expect(activateServer).not.toHaveBeenCalled();
  });

  it.each([{ tool: "" }, { tool: null }, { tools: [] }, { tools: ["echo", 1] }, { toolName: "echo" }, { tool: "echo", tool_name: "write_note" }])(
    "rejects an invalid selector instead of broadening activation %j",
    async (selector) => {
      const { rt, active } = fakeRuntime();
      const activateServer = vi.spyOn(rt, "activateMcpServer");
      for (const name of installPluginTools(rt)) injected.add(name);
      const result = await TOOLS["mcp_activate"]!.run({ server: SERVER, ...selector }, { workspace: process.cwd() });
      expect(result.ok).toBe(false);
      expect(active.size).toBe(0);
      expect(activateServer).not.toHaveBeenCalled();
    },
  );
});
