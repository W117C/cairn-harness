// 把 SEMA 账本里**已激活**的 `tool` 包变成可执行工具（运行面装载的唯一出口）。
//
// 为什么需要它：`RuntimeLoader` 早就把 `tool` 包的 entry 源码读出来了，但**从来没有人执行它**——
// `activation-host.ts` 只消费 `content-pack`。于是「装了一个工具」在账本上是真的、在模型面上是空的。
// 本模块补上这一格，并且刻意复用既有安全面，不另造一条执行路径：
//
//  · 权限门：包必须声明 `shell.exec`（或 `shell.*`）才可能被执行——它本质是跑一段本机代码；
//  · 执行面：与 `run_shell` 同一条沙箱（macOS Seatbelt，`runInSandbox`），网络按声明的 `net.*`
//    决定，**缺省断网**（fail-closed）；
//  · 输入输出：JSON 进、JSON 出，与 MCP stdio 同一种「子进程 + 结构化协议」形状——
//    这正是插件边界「零进程内第三方代码」的延续：代码在**另一个进程**里跑，不在宿主进程里 eval。
//
// 包协议（写进 docs/evolution-bundles.md）：
//   entry 是一个可执行脚本（`#!/usr/bin/env node` 或任意可执行文件），从 stdin 读一行 JSON
//   `{ tool: string, args: Record<string, unknown>, workspace: string }`，
//   向 stdout 写一行 JSON `{ ok: boolean, output: string }`。
//
// 为什么不做 `import()` 进程内加载：那会让第三方代码拿到宿主的全部权限（密钥、事件流、文件句柄），
// 而现有信任模型是「内容指纹 + 权限词 + 沙箱」，没有一条能约束进程内代码。子进程是唯一能让
// 「声明的权限」与「实际能做的事」对齐的形状。
import { join } from "node:path";
import { buildSandboxProfile } from "../sandbox";
import { killGroup, sanitizedEnv, spawnTracked, type TrackedChild } from "../../tools/process";
import { createChunkText, headWithinBytes } from "../../tools/output-ring";
import type { Tool, ToolContext, ToolResult } from "../../tools/base";
import type { LoadedTool } from "./canary";

/** 一个已装载的工具包（账本里的 `tool` 版本 + 它的 manifest 面）。 */
export interface ExecutableBundleTool {
  id: string;
  version: string;
  /** 模型可见的工具名：`bundle.<kebab>` → 下划线化，避开静态工具名冲突。 */
  name: string;
  dir: string;
  entry: string;
  /** 声明里的 `shell.exec` 一族；缺它就拒载（不是「默认允许」）。 */
  permissions: readonly string[];
}

/** 单次调用上限：与 `run_shell` 的缺省同量级（工具包不该比一条 shell 命令更久）。 */
export const BUNDLE_TOOL_TIMEOUT_MS = 120_000;
/** 输出上限：与 `run_shell` 的 32k 同口径（超了截断并明说）。 */
export const BUNDLE_TOOL_OUTPUT_LIMIT = 32 * 1024;
/** 协议线（stdout/stderr 原始累计）上限：防跑飞的包把宿主内存撑爆。
 *  它只兜底；解析后的 `output` 仍按 32KB 字节帽截断（JSON 转义会放大字节数）。 */
const BUNDLE_TOOL_WIRE_LIMIT_BYTES = 1024 * 1024;

/** 模型可见名：`tool.demo-fetch` → `bundle_demo_fetch`。
 *
 *  为什么要前缀：`KNOWN_TOOL_NAMES` 是静态表 ∪ 注入表，未知名 fail-closed。包工具必须是
 *  **可识别的一族**（前缀），才能在不改静态表的前提下被权限层当成「认得的注入工具」；
 *  同时前缀让 hook/审计一眼看出「这是模块包，不是内建工具」。 */
export function bundleToolName(id: string): string {
  return "bundle_" + id.replace(/^tool\./u, "").replace(/[^a-z0-9]+/gu, "_");
}

/** 权限裁决：跑本机代码必须有 `shell.exec`（或 `shell.*`）；断网是缺省，`net.*` 才放行；
 *  工作区写只有声明 `fs.write` / `fs.*` 才放行。 */
export function bundleExecutionVerdict(permissions: readonly string[]): {
  canRun: boolean;
  network: "allow" | "deny";
  workspaceWrite: "allow" | "deny";
  reason?: string;
} {
  const has = (word: string): boolean => permissions.includes(word);
  const hasNs = (ns: string): boolean => permissions.includes(ns + ".*");
  if (!has("shell.exec") && !hasNs("shell")) {
    return {
      canRun: false,
      network: "deny",
      workspaceWrite: "deny",
      reason: "包未声明 shell.exec（跑本机代码必须有这条权限）——拒载，不是默认允许",
    };
  }
  const network = has("net.fetch") || has("net.*") || hasNs("net") ? "allow" : "deny";
  const workspaceWrite = has("fs.write") || hasNs("fs") ? "allow" : "deny";
  return { canRun: true, network, workspaceWrite };
}

/** 从账本装载产物造一个模型可调用工具。纯构造：不读盘、不 spawn（`run` 才执行）。 */
export function makeBundleTool(
  bundle: ExecutableBundleTool,
  opts: { workspace: string; network: "allow" | "deny"; workspaceWrite: "allow" | "deny" },
): Tool {
  return {
    name: bundleToolName(bundle.id),
    async run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
      if (ctx.signal?.aborted) return { ok: false, output: "[cancelled] 会话已取消，工具没有执行", exitCode: null, timedOut: false };
      // 沙箱可写根 = 工作区（只有声明 fs.write 才放行）；包目录本身**永远只读**——
      // 即便它落在工作区内，也不能让包改自己的代码逃过下一次内容指纹。
      const cwd = ctx.workspace || opts.workspace;
      const payload = JSON.stringify({
        tool: bundleToolName(bundle.id),
        args,
        workspace: cwd,
      });
      const profile = buildSandboxProfile(cwd, {
        network: opts.network,
        workspaceWrite: opts.workspaceWrite,
        denyWritePaths: [bundle.dir],
      });
      return await new Promise<ToolResult>((settle) => {
        let settled = false;
        // 逐块 decode 会把跨块的多字节字符拆成两个 U+FFFD；用与 run_shell 同一把解码器。
        const out = createChunkText(BUNDLE_TOOL_WIRE_LIMIT_BYTES);
        const err = createChunkText(BUNDLE_TOOL_WIRE_LIMIT_BYTES);
        let timedOut = false;
        let cancelled = false;
        let spawnError: string | undefined;
        let tracked: TrackedChild | undefined;
        function onAbort(): void {
          if (settled) return;
          cancelled = true;
          if (tracked !== undefined) killGroup(tracked.child);
          finish(null);
        }
        function finish(code: number | null): void {
          if (settled) return;
          settled = true;
          tracked?.dispose();
          ctx.signal?.removeEventListener("abort", onAbort);
          const trimmed = out.text().trim();
          const errTrimmed = err.text().trim();
          if (cancelled) {
            settle({ ok: false, output: "[bundle] 会话已取消，工具包已终止", exitCode: null, timedOut: false });
            return;
          }
          if (spawnError !== undefined) {
            settle({ ok: false, output: "[bundle] 工具包起不来：" + spawnError, exitCode: null, timedOut: false });
            return;
          }
          if (timedOut) {
            settle({ ok: false, output: "[bundle] 工具包超时（" + String(Math.round(BUNDLE_TOOL_TIMEOUT_MS / 1000)) + "s），已终止", exitCode: null, timedOut: true });
            return;
          }
          let parsed: unknown = null;
          try {
            parsed = trimmed === "" ? null : JSON.parse(trimmed.split("\n").pop() ?? "");
          } catch {
            parsed = null;
          }
          if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
            // 协议违约：不猜「它大概成功了」。把原始输出与 stderr 一起交出去，让模型/人能修包。
            settle({
              ok: false,
              output: "[bundle] 工具包没有按协议输出一行 JSON（{ok, output}）。原始 stdout：\n" +
                cap(trimmed) + (errTrimmed === "" ? "" : "\nstderr：\n" + cap(errTrimmed)),
              exitCode: code,
              timedOut: false,
            });
            return;
          }
          const rec = parsed as { ok?: unknown; output?: unknown };
          settle({
            ok: rec.ok === true,
            output: typeof rec.output === "string" ? cap(rec.output) : "",
            exitCode: code,
            timedOut: false,
          });
        }
        // 进程组 + 超时强杀（killGroup 收整棵进程树），与 run_shell 同一套进程管理。
        tracked = spawnTracked("sandbox-exec", ["-p", profile, join(bundle.dir, bundle.entry)], {
          cwd,
          env: sanitizedEnv(),
          timeoutMs: BUNDLE_TOOL_TIMEOUT_MS,
          onTimeout: () => {
            timedOut = true;
            finish(null);
          },
        });
        const child = tracked.child;
        // 会话取消：立即组杀在途工具包并收束，不等 120s 超时。
        if (ctx.signal) {
          if (ctx.signal.aborted) onAbort();
          else ctx.signal.addEventListener("abort", onAbort, { once: true });
        }
        child.stdout?.on("data", (c: Buffer) => { out.push(c); });
        child.stderr?.on("data", (c: Buffer) => { err.push(c); });
        child.on("error", (e) => {
          spawnError = e.message;
          finish(null);
        });
        child.on("close", (code) => {
          finish(code);
        });
        child.stdin?.end(payload + "\n");
      });
    },
  };
}

function cap(text: string): string {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= BUNDLE_TOOL_OUTPUT_LIMIT) return text;
  return headWithinBytes(text, BUNDLE_TOOL_OUTPUT_LIMIT) +
    "\n…[truncated: 输出 " + String(bytes) + " 字节超上限 " + String(BUNDLE_TOOL_OUTPUT_LIMIT) + "]";
}

/** 从 `RuntimeLoader.load()` 的产物造可执行面：只有 `tool` 且有 `shell.exec` 才收。
 *  返回 `{ tools, refused }`：拒载项**逐条点名**（不是静默跳过）。 */
export function executableToolsFromLoaded(
  loaded: readonly LoadedTool[],
  permissionsOf: (id: string, version: string) => readonly string[],
  workspace: string,
): { tools: Tool[]; refused: { id: string; version: string; reason: string }[] } {
  const tools: Tool[] = [];
  const refused: { id: string; version: string; reason: string }[] = [];
  for (const bundle of loaded) {
    const permissions = permissionsOf(bundle.id, bundle.version);
    const verdict = bundleExecutionVerdict(permissions);
    if (!verdict.canRun) {
      refused.push({ id: bundle.id, version: bundle.version, reason: verdict.reason ?? "权限不足" });
      continue;
    }
    tools.push(makeBundleTool({
      id: bundle.id,
      version: bundle.version,
      name: bundleToolName(bundle.id),
      dir: bundle.dir,
      entry: bundle.entry,
      permissions,
    }, { workspace, network: verdict.network, workspaceWrite: verdict.workspaceWrite }));
  }
  return { tools, refused };
}
