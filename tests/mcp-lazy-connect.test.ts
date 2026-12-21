// ADR 0006（2026-12-21 修订）：MCP 连接期懒加载行为证人。
// 验证：装载/安装元工具/无参 mcp_list() 均为零连接启动；
// 指定 server 的 mcp_list/mcp_activate 只按需连接目标 server（并发去重）；
// tool_search 才并行补连全部尚未连接的受信 server。
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginRuntime, scopedToolName } from "../src/agent/plugins";
import { installPluginTools, pluginToolSpecsFromRuntime } from "../src/main/tool-gates";
import { TOOLS } from "../src/tools";

const dirs: string[] = [];
afterEach(async () => {
  for (const name of ["tool_search", "mcp_list", "mcp_activate", "mcp_release"]) {
    delete (TOOLS as unknown as Record<string, unknown>)[name];
  }
  while (dirs.length > 0) {
    const d = dirs.pop()!;
    await rm(d, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

describe("ADR 0006 连接期懒加载", () => {
  it("装载、注册元工具与无参 mcp_list 均不触发 MCP 连接；按需连接目标 server 后可激活", async () => {
    const trustDir = await makeTempDir("cairn-mcp-lazy-");
    const rt = await PluginRuntime.load({
      projectPluginsDir: join(process.cwd(), "fixtures", "plugins", "project"),
      workspace: process.cwd(),
      pluginDataRoot: join(trustDir, "data"),
      trustFile: join(trustDir, "trust.json"),
    });
    const connectSpy = vi.spyOn(rt.mcp, "connect");
    await rt.trustDecide("echo-suite", true);

    expect(connectSpy).toHaveBeenCalledTimes(0);
    expect(rt.mcpTools.size).toBe(0);
    const configured = rt.configuredMcpServers();
    expect(configured.some((s) => s.key === "echo-suite/stub")).toBe(true);

    // 模型面与执行面即使在未连接时也挂载元工具。
    const specs = pluginToolSpecsFromRuntime(rt).map((s) => s.name);
    expect(specs).toEqual(expect.arrayContaining(["tool_search", "mcp_list", "mcp_activate", "mcp_release"]));
    const injected = installPluginTools(rt);
    expect(injected).toEqual(expect.arrayContaining(["tool_search", "mcp_list", "mcp_activate", "mcp_release"]));

    // 无参 mcp_list() 只读配置摘要，仍零连接启动。
    const listAll = await (TOOLS as unknown as Record<string, { run: (a: Record<string, unknown>, c: { workspace: string }) => Promise<{ ok: boolean; output: string }> }>)["mcp_list"]!.run({}, { workspace: process.cwd() });
    expect(listAll.ok).toBe(true);
    expect(listAll.output).toContain("echo-suite/stub");
    expect(listAll.output).toContain("未连接");
    expect(connectSpy).toHaveBeenCalledTimes(0);

    // mcp_list({ server }) 与 mcp_activate({ server }) 按需连接并去重（只连 1 次）。
    const listOne = await (TOOLS as unknown as Record<string, { run: (a: Record<string, unknown>, c: { workspace: string }) => Promise<{ ok: boolean; output: string }> }>)["mcp_list"]!.run({ server: "echo-suite/stub" }, { workspace: process.cwd() });
    expect(listOne.ok).toBe(true);
    expect(listOne.output).toContain(scopedToolName("echo-suite", "stub", "echo"));
    expect(connectSpy).toHaveBeenCalledTimes(1);

    const activate = await (TOOLS as unknown as Record<string, { run: (a: Record<string, unknown>, c: { workspace: string }) => Promise<{ ok: boolean; output: string }> }>)["mcp_activate"]!.run({ server: "echo-suite/stub" }, { workspace: process.cwd() });
    expect(activate.ok).toBe(true);
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(rt.isMcpServerActive("echo-suite/stub")).toBe(true);

    await rt.shutdown();
  });

  it("tool_search 在未连接时触发并行补连并返回 MCP 候选", async () => {
    const trustDir = await makeTempDir("cairn-mcp-lazy-search-");
    const rt = await PluginRuntime.load({
      projectPluginsDir: join(process.cwd(), "fixtures", "plugins", "project"),
      workspace: process.cwd(),
      pluginDataRoot: join(trustDir, "data"),
      trustFile: join(trustDir, "trust.json"),
    });
    const connectSpy = vi.spyOn(rt.mcp, "connect");
    await rt.trustDecide("echo-suite", true);
    installPluginTools(rt);
    expect(connectSpy).toHaveBeenCalledTimes(0);

    const res = await (TOOLS as unknown as Record<string, { run: (a: Record<string, unknown>, c: { workspace: string }) => Promise<{ ok: boolean; output: string }> }>)["tool_search"]!.run({ query: "echo" }, { workspace: process.cwd() });
    expect(res.ok).toBe(true);
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(res.output).toContain(scopedToolName("echo-suite", "stub", "echo"));

    await rt.shutdown();
  });
});
