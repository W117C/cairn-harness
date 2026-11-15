// LSP 长驻 client 的请求接 AbortSignal（方案 B）：取消只收束**这一条**请求，
// client 留给其他请求复用；不传 signal 的一面逐字是旧行为。
import { type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CancellationToken } from "vscode-languageserver-protocol/node";
import type { PublishDiagnosticsParams } from "vscode-languageserver-protocol/node";
import {
  LspClient,
  closeAllLspClients,
  lsp,
  registerPluginLspServers,
  setLspTrustedRepos,
  unregisterPluginLspServers,
} from "../src/tools/lsp";
import type { ToolContext } from "../src/tools";

const require = createRequire(import.meta.url);
const dirs: string[] = [];
const children: EventEmitter[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) child.emit("exit", 0);
  await closeAllLspClients();
  setLspTrustedRepos([]);
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<unknown>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** 与 tests/lsp-request-lifecycle.test.ts 同形的假 conn：sendRequest 可挂住、并交出真 SDK token。 */
function controlledClient() {
  const replies: ReturnType<typeof deferred>[] = [];
  const tokens: CancellationToken[] = [];
  const send = vi.fn((_method: string, _params: unknown, token: CancellationToken): Promise<unknown> => {
    const reply = deferred();
    replies.push(reply);
    tokens.push(token);
    return reply.promise;
  });
  const dispose = vi.fn();
  const notify = vi.fn(async (_method: string, _params: unknown): Promise<void> => {});
  let onDiagnostics: ((params: PublishDiagnosticsParams) => void) | undefined;
  const child = new EventEmitter();
  children.push(child);
  const connection = {
    onNotification(_type: unknown, handler: (params: PublishDiagnosticsParams) => void) { onDiagnostics = handler; },
    sendRequest: send, sendNotification: notify, dispose,
  } as unknown as ConstructorParameters<typeof LspClient>[1];
  const client = new LspClient(child as ChildProcess, connection, "/fixture", "signal-lifecycle");
  const publish = (params: PublishDiagnosticsParams) => {
    if (!onDiagnostics) throw new Error("diagnostic handler missing");
    onDiagnostics(params);
  };
  /** 私有面只用来断言「这格 inflight 清干净了」，不借它驱动任何行为。 */
  const inflightCount = () => (client as unknown as { inflight: Map<string, unknown> }).inflight.size;
  return { client, child, replies, tokens, send, dispose, notify, publish, inflightCount };
}

const ABORT_MESSAGE = "lsp: 请求随会话取消而终止（fail-closed）";

describe("LSP 请求的 AbortSignal 只收束自己", () => {
  it("signal 缺席时逐字旧行为：不发取消、定时器归零、缓存清干净", async () => {
    vi.useFakeTimers();
    const { client, replies, tokens, send, inflightCount } = controlledClient();
    const waiting = client.request("fixture/query", { query: "legacy" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(tokens[0]?.isCancellationRequested).toBe(false);
    expect(inflightCount()).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    replies[0].resolve("legacy result");
    expect(await waiting).toBe("legacy result");
    expect(tokens[0]?.isCancellationRequested).toBe(false);
    expect(inflightCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("在途 abort ⇒ 当场 reject、SDK token 被取消、inflight 清干净、timer 归零，client 不死", async () => {
    vi.useFakeTimers();
    const { client, replies, tokens, dispose, inflightCount } = controlledClient();
    const controller = new AbortController();
    const waiting = client.request("fixture/query", { query: "aborted" }, undefined, controller.signal);
    expect(vi.getTimerCount()).toBe(1);
    expect(inflightCount()).toBe(1);
    const rejected = expect(waiting).rejects.toThrow(ABORT_MESSAGE);
    controller.abort();
    await rejected;
    // 两件事缺一不可：token 取消本身不会让 sendRequest 的 Promise reject。
    expect(tokens[0]?.isCancellationRequested).toBe(true);
    expect(replies).toHaveLength(1); // 原生请求从未自己 settle
    expect(dispose).not.toHaveBeenCalled(); // 没杀 client
    expect(inflightCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    // 迟到响应不能把已收束的请求改写，也不能留下状态。
    replies[0].resolve("too late");
    await vi.advanceTimersByTimeAsync(0);
    expect(inflightCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const reused = client.request("fixture/query", { query: "reuse" });
    replies[1].resolve("still alive");
    expect(await reused).toBe("still alive");
    expect(dispose).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("已 abort 的 signal 在登记前就拒绝：不发请求、不注册监听、不留计时器", async () => {
    vi.useFakeTimers();
    const { client, send, replies, inflightCount } = controlledClient();
    const controller = new AbortController();
    controller.abort();
    const addSpy = vi.spyOn(controller.signal, "addEventListener");
    const removeSpy = vi.spyOn(controller.signal, "removeEventListener");
    await expect(client.request("fixture/query", {}, undefined, controller.signal)).rejects.toThrow(ABORT_MESSAGE);
    expect(addSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(replies).toHaveLength(0);
    expect(inflightCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("一个请求被 abort 不影响另一个并发请求（client 不能死）", async () => {
    vi.useFakeTimers();
    const { client, replies, tokens, send, dispose, inflightCount } = controlledClient();
    const cancelling = new AbortController();
    const surviving = new AbortController();
    const aborted = client.request("fixture/query", { query: "cancel-me" }, undefined, cancelling.signal);
    const other = client.request("fixture/query", { query: "keep-me" }, undefined, surviving.signal);
    expect(send).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(2);
    cancelling.abort();
    await expect(aborted).rejects.toThrow(ABORT_MESSAGE);
    expect(tokens[0]?.isCancellationRequested).toBe(true);
    expect(tokens[1]?.isCancellationRequested).toBe(false);
    expect(inflightCount()).toBe(1); // 只删自己那一格
    expect(vi.getTimerCount()).toBe(1); // 只清自己那个 timer
    expect(dispose).not.toHaveBeenCalled();
    replies[1].resolve("other result");
    expect(await other).toBe("other result");
    expect(inflightCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

/** 生产接线：真起一台受控 LSP server，让 `lsp.run` 走完全部查询分支并录下 `request` 的实参。
 *  判的是「ctx.signal 真递进去了」而不是源码里出现一行字。 */
async function wiredWorkspace(): Promise<{ ctx: ToolContext; id: string }> {
  const dir = await mkdtemp(join(tmpdir(), "lsp-signal-wiring-"));
  dirs.push(dir);
  const protocol = pathToFileURL(require.resolve("vscode-languageserver-protocol/node")).href;
  const server = join(dir, "server.mjs");
  await writeFile(server, `
import { createProtocolConnection, StreamMessageReader, StreamMessageWriter, InitializeRequest, ShutdownRequest, ExitNotification } from ${JSON.stringify(protocol)};
const conn = createProtocolConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
conn.onRequest(InitializeRequest.type, () => ({ capabilities: {
  definitionProvider: true, implementationProvider: true, referencesProvider: true,
  hoverProvider: true, documentSymbolProvider: true, workspaceSymbolProvider: true,
} }));
conn.onNotification("initialized", () => {});
conn.onNotification("textDocument/didOpen", () => {});
conn.onRequest("textDocument/definition", () => null);
conn.onRequest("textDocument/implementation", () => null);
conn.onRequest("textDocument/references", () => null);
conn.onRequest("textDocument/hover", () => null);
conn.onRequest("textDocument/documentSymbol", () => []);
conn.onRequest("workspace/symbol", () => []);
conn.onRequest(ShutdownRequest.type, () => null);
conn.onNotification(ExitNotification.type, () => process.exit(0));
conn.listen();
`);
  await mkdir(join(dir, ".agent"), { recursive: true });
  // 宿主总开关必须开（插件只能往已经打开的面上加服务器），服务器本体由插件面登记。
  await writeFile(join(dir, ".agent", "lsp.json"), '{"lsp": {}}', "utf8");
  await writeFile(join(dir, "sample.ts"), "SYM(alpha)\n", "utf8");
  // 插件面 = 不受内容指纹门拦，但 getLspClient / startClient 仍是生产那两条（会真起这台受控 server）。
  const id = "signal-stub";
  const registered = registerPluginLspServers(dir, {
    [id]: { command: process.execPath, args: [server], extensions: [".ts"] },
  });
  expect(registered.accepted).toEqual([id]);
  return { ctx: { workspace: dir }, id };
}

describe("lsp.run 把 ctx.signal 递给查询请求", () => {
  it.each([
    ["workspaceSymbol", { operation: "workspaceSymbol", symbol: "alpha" }],
    ["definition", { operation: "definition", path: "sample.ts" }],
    ["implementation", { operation: "implementation", path: "sample.ts" }],
    ["references", { operation: "references", path: "sample.ts" }],
    ["hover", { operation: "hover", path: "sample.ts" }],
    ["documentSymbol", { operation: "documentSymbol", path: "sample.ts" }],
  ])("%s：第 4 实参 === ctx.signal，第 3 实参 === undefined（缺省 8000 不变）", async (_name, args) => {
    const { ctx } = await wiredWorkspace();
    const controller = new AbortController();
    const ctxWithSignal = { ...ctx, signal: controller.signal };
    const spy = vi.spyOn(LspClient.prototype, "request");
    try {
      await lsp.run(args, ctxWithSignal);
      const calls = spy.mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        expect(call[2]).toBeUndefined();
        expect(call[3]).toBe(controller.signal);
      }
    } finally {
      spy.mockRestore();
    }
    unregisterPluginLspServers(ctx.workspace, ["signal-stub"]);
  });

  it("不传 signal 的生产路径保持旧行为：第 4 实参缺席，结果照旧", async () => {
    const { ctx } = await wiredWorkspace();
    const spy = vi.spyOn(LspClient.prototype, "request");
    try {
      const result = await lsp.run({ operation: "documentSymbol", path: "sample.ts" }, ctx);
      expect(result).toEqual({ ok: true, output: "无结果" });
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      for (const call of spy.mock.calls) expect(call[3]).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    unregisterPluginLspServers(ctx.workspace, ["signal-stub"]);
  });
});
