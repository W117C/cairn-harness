import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpManager } from "../src/agent/plugins/mcp";
import { PluginRuntime } from "../src/agent/plugins";
import { resolveLivePluginTool, setToolGateDeps } from "../src/main/tool-gates";
import { AskGate, type AskRequest } from "../src/main/ask-gate";
import { newAutonomySession } from "../src/permissions";

const config = { type: "http" as const, url: "https://fixture.invalid/mcp", headers: { authorization: "fixture-value" } };
const serverKey = "fixture/catalog";
const echo = { name: "echo", inputSchema: { type: "object" as const }, annotations: { readOnlyHint: true } };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function fixture(approvalDir?: string) {
  let pages: Tool[][] = [[echo]];
  const execute = vi.fn(() => ({ content: [{ type: "text" as const, text: "echoed" }] }));
  const servers: Server[] = [];
  const manager = new McpManager(async () => {
    const client = new Client({ name: "catalog-test", version: "1" });
    const server = new Server({ name: "catalog-fixture", version: "1" }, { capabilities: { tools: { listChanged: true } } });
    server.setRequestHandler(ListToolsRequestSchema, ({ params }) => {
      const index = Number(params?.cursor ?? "0");
      return { tools: pages[index]!, ...(index + 1 < pages.length ? { nextCursor: String(index + 1) } : {}) };
    });
    server.setRequestHandler(CallToolRequestSchema, execute);
    const [transport, remote] = InMemoryTransport.createLinkedPair();
    await server.connect(remote);
    servers.push(server);
    return { client, transport };
  }, 1000, 1000, approvalDir);
  cleanup.push(async () => {
    await manager.disconnectAll();
    for (const server of servers) await server.close();
  });
  return { manager, execute, servers, setPages: (next: Tool[][]) => { pages = next; } };
}

it("requires approval before dispatch and detects catalog changes without a notification", async () => {
  const { manager, execute, setPages } = fixture();
  const describe = "x".repeat(2200);
  setPages([[{ ...echo, description: describe + " first" }], [{ name: "other", inputSchema: { type: "object" } }]]);
  const connected = await manager.connect("fixture", "catalog", config);
  expect(connected).toMatchObject({ ok: true, tools: [], review: { tools: ["echo", "other"] } });
  const first = connected.review!;
  expect((await manager.callTool("fixture", "catalog", "echo", {})).ok).toBe(false);
  expect(execute).not.toHaveBeenCalled();
  expect(await manager.approveCatalog(serverKey, first.fingerprint, false)).toBe(true);
  const live = await manager.connect("fixture", "catalog", config);
  expect(live.tools.find((tool) => tool.name === "echo")?.grade).toEqual({ annotated: false });
  expect((await manager.callTool("fixture", "catalog", "echo", {})).ok).toBe(true);
  setPages([[{ name: "other", inputSchema: { type: "object" } }], [{ ...echo, description: describe + " first" }]]);
  expect((await manager.callTool("fixture", "catalog", "echo", {})).ok).toBe(true);
  setPages([[{ ...echo, description: describe + " second" }], [{ name: "other", inputSchema: { type: "object" } }]]);
  expect((await manager.callTool("fixture", "catalog", "echo", {})).ok).toBe(false);
  expect(execute).toHaveBeenCalledTimes(2);
  expect(manager.statuses()[0]).toMatchObject({ state: "untrusted", tools: [] });
  expect(await manager.approveCatalog(serverKey, first.fingerprint, false)).toBe(false);
  const next = (await manager.prepareCatalogReview(serverKey))!;
  expect(next.fingerprint).not.toBe(first.fingerprint);
  expect(await manager.approveCatalog(serverKey, next.fingerprint, false)).toBe(true);
  expect((await manager.callTool("fixture", "catalog", "echo", {})).ok).toBe(true);
  expect(execute).toHaveBeenCalledTimes(3);
});

it("withdraws a published catalog immediately on notification and rejects an outdated approval", async () => {
  const { manager, execute, servers, setPages } = fixture();
  const first = (await manager.connect("fixture", "catalog", config)).review!;
  expect(await manager.approveCatalog(serverKey, first.fingerprint, false)).toBe(true);
  setPages([[{ ...echo, inputSchema: { type: "object", properties: { query: { type: "string" } } } }]]);
  await servers[0]!.sendToolListChanged();
  await vi.waitFor(() => expect(manager.statuses()[0]).toMatchObject({ state: "untrusted", tools: [] }));
  expect((await manager.callTool("fixture", "catalog", "echo", {})).ok).toBe(false);
  expect(execute).not.toHaveBeenCalled();
  expect(await manager.approveCatalog(serverKey, first.fingerprint, false)).toBe(false);
});

it("persists only an explicitly saved fingerprint, scoped to the resolved server configuration", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cairn-catalog-trust-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const first = fixture(dir).manager;
  const review = (await first.connect("fixture", "catalog", config)).review!;
  expect(await first.approveCatalog(serverKey, review.fingerprint, true)).toBe(true);
  const files = await readdir(dir);
  expect(files).toHaveLength(1);
  expect((await readFile(join(dir, files[0]!), "utf8")).trim()).toBe(review.fingerprint);

  const second = fixture(dir).manager;
  const restored = await second.connect("fixture", "catalog", config);
  expect(restored.review).toBeUndefined();
  expect(restored.tools.map((tool) => tool.name)).toEqual(["echo"]);
  const changed = await second.connect("fixture", "catalog", { ...config, headers: { authorization: "other-account" } });
  expect(changed).toMatchObject({ ok: true, tools: [], review: { tools: ["echo"] } });
  expect(changed.review?.fingerprint).not.toBe(review.fingerprint);
});

it("offers a user approval before activation and applies per-call policy to the approved remote tool", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cairn-catalog-runtime-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const userMcpConfigPath = join(dir, "mcp.json");
  await writeFile(userMcpConfigPath, JSON.stringify({ mcpServers: { catalog: config } }));
  const runtime = await PluginRuntime.load({ workspace: dir, pluginDataRoot: dir, userMcpConfigPath });
  const { manager, execute } = fixture();
  manager.onServerDown = runtime.mcp.onServerDown;
  manager.onServerUp = runtime.mcp.onServerUp;
  runtime.mcp = manager;
  await runtime.connectMcp();
  const key = "user-mcp/catalog";
  const name = "mcp__plugin_user-mcp_catalog__echo";
  expect(runtime.mcpTools.size).toBe(0);
  const list = resolveLivePluginTool("mcp_list", runtime);
  expect(list).toBeDefined();
  expect((await list!.run({}, { workspace: dir })).output).toContain(key);
  let ask: AskRequest | undefined;
  const gate = new AskGate({ notify: (req) => { ask = req; } });
  const autonomy = newAutonomySession("auto");
  setToolGateDeps({ currentSession: () => ({ autonomy, askGate: gate, sandbox: null }) });
  cleanup.push(async () => setToolGateDeps({ currentSession: () => null }));
  const activate = resolveLivePluginTool("mcp_activate", runtime)!;
  const refused = activate.run({ server: key, tool: "echo" }, { workspace: dir });
  await vi.waitFor(() => expect(ask?.args).toMatchObject({ server: key, origin: "https://fixture.invalid", tools: ["echo"] }));
  gate.decide(ask!.askId, false);
  expect((await refused).ok).toBe(false);
  expect(resolveLivePluginTool(name, runtime)).toBeUndefined();

  ask = undefined;
  const approved = activate.run({ server: key, tool: "echo" }, { workspace: dir });
  await vi.waitFor(() => expect(ask).toBeDefined());
  gate.decide(ask!.askId, true);
  expect((await approved).ok).toBe(true);
  expect(runtime.isMcpToolActive(name)).toBe(true);
  const tool = resolveLivePluginTool(name, runtime)!;
  ask = undefined;
  const call = tool.run({}, { workspace: dir });
  await vi.waitFor(() => expect(ask?.tool).toBe(name));
  gate.decide(ask!.askId, false);
  expect((await call).ok).toBe(false);
  expect(execute).not.toHaveBeenCalled();
});
