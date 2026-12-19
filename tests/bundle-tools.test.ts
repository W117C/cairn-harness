// SEMA 模块包（tool 类）运行面的判卷：权限裁决、命名、协议、真实执行。
//
// 判的是「装了一个工具」在账本与模型面上**是同一件事**，而不是某个实现细节：
//   · 没声明 shell.exec ⇒ 拒载（不是默认允许）；
//   · 声明了 ⇒ 进执行表，且真能在沙箱子进程里跑通；
//   · 协议违约（不输出一行 JSON）⇒ ok:false 并把原始输出交出去（不猜成功）；
//   · 超时 ⇒ 终止并如实报超时；
//   · 同名冲突 ⇒ 不覆盖既有工具（内建优先）。
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkSandbox } from "../src/main/sandbox";
import {
  BUNDLE_TOOL_OUTPUT_LIMIT,
  bundleExecutionVerdict,
  bundleToolName,
  executableToolsFromLoaded,
  makeBundleTool,
  type ExecutableBundleTool,
} from "../src/main/evolution/bundle-tools";
import { installBundleTools } from "../src/main/evolution/bundle-runtime";
import { TOOLS } from "../src/tools";
import type { Tool } from "../src/tools/base";
import type { LoadedTool } from "../src/main/evolution/canary";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tmpDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function loadedTool(dir: string, entry: string, id = "tool.demo-echo"): LoadedTool {
  return { kind: "tool", id, version: "0.1.0", dir, entry, source: "", deps: [] };
}

const CAN_RUN = { canRun: true, network: "deny" as const, workspaceWrite: "deny" as const };

describe("模块包：权限裁决", () => {
  it("未声明 shell.exec ⇒ 拒载，理由点名权限词", () => {
    const v = bundleExecutionVerdict(["net.fetch"]);
    expect(v.canRun).toBe(false);
    expect(v.reason).toContain("shell.exec");
  });

  it("shell.exec ⇒ 可跑，缺省断网；net.fetch ⇒ 放行网络", () => {
    expect(bundleExecutionVerdict(["shell.exec"])).toEqual({ canRun: true, network: "deny", workspaceWrite: "deny" });
    expect(bundleExecutionVerdict(["shell.exec", "net.fetch"])).toEqual({ canRun: true, network: "allow", workspaceWrite: "deny" });
    expect(bundleExecutionVerdict(["shell.*"])).toEqual({ canRun: true, network: "deny", workspaceWrite: "deny" });
    expect(bundleExecutionVerdict(["shell.exec", "net.*"])).toEqual({ canRun: true, network: "allow", workspaceWrite: "deny" });
  });

  it("工作区写只认 fs.write / fs.*：没声明 ⇒ 只读；声明了 ⇒ 放行", () => {
    expect(bundleExecutionVerdict(["shell.exec", "fs.read"]).workspaceWrite).toBe("deny");
    expect(bundleExecutionVerdict(["shell.exec", "fs.write"]).workspaceWrite).toBe("allow");
    expect(bundleExecutionVerdict(["shell.exec", "fs.*"]).workspaceWrite).toBe("allow");
  });

  it("拒载项逐条点名，不静默跳过", () => {
    const { tools, refused } = executableToolsFromLoaded(
      [loadedTool("/x", "index.js")],
      () => ["net.fetch"],
      "/ws",
    );
    expect(tools).toHaveLength(0);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.id).toBe("tool.demo-echo");
    expect(refused[0]!.reason).toContain("shell.exec");
  });
});

describe("模块包：命名", () => {
  it("id → 模型可见名，前缀稳定且避开内建名", () => {
    expect(bundleToolName("tool.demo-fetch")).toBe("bundle_demo_fetch");
    expect(bundleToolName("tool.a.b")).toBe("bundle_a_b");
    expect(bundleToolName("tool.demo-fetch").startsWith("bundle_")).toBe(true);
  });
});

const sandboxAvailable = (await checkSandbox()).available;

describe.skipIf(!sandboxAvailable)("模块包：真实执行（沙箱子进程）", () => {
  it("按协议输出一行 JSON ⇒ 结果透传", async () => {
    const dir = await tmpDir("bundle-echo-");
    const script = join(dir, "index.js");
    await writeFile(script, [
      "#!/usr/bin/env node",
      "let s='';process.stdin.on('data',c=>s+=c);",
      "process.stdin.on('end',()=>{const p=JSON.parse(s);",
      "process.stdout.write(JSON.stringify({ok:true,output:'echo:'+p.args.x})+'\\n');});",
    ].join("\n"), "utf8");
    await chmod(script, 0o755);
    const bundle: ExecutableBundleTool = { id: "tool.demo-echo", version: "0.1.0", name: "bundle_demo_echo", dir, entry: "index.js", permissions: ["shell.exec"] };
    const tool = makeBundleTool(bundle, { workspace: dir, network: "deny", workspaceWrite: "deny" });
    const r = await tool.run({ x: "hi" }, { workspace: dir });
    expect(r.ok).toBe(true);
    expect(r.output).toBe("echo:hi");
  });

  it("不输出协议 JSON ⇒ ok:false 且交出原始输出（不猜成功）", async () => {
    const dir = await tmpDir("bundle-bad-");
    const script = join(dir, "index.js");
    await writeFile(script, "#!/usr/bin/env node\nprocess.stdout.write('not json\\n');\n", "utf8");
    await chmod(script, 0o755);
    const tool = makeBundleTool({ id: "tool.bad", version: "0.1.0", name: "bundle_bad", dir, entry: "index.js", permissions: ["shell.exec"] }, { workspace: dir, network: "deny", workspaceWrite: "deny" });
    const r = await tool.run({}, { workspace: dir });
    expect(r.ok).toBe(false);
    expect(r.output).toContain("not json");
    expect(r.output).toContain("没有按协议输出");
  });

  it("包内 ok:false ⇒ 结果 ok:false（不把失败读成成功）", async () => {
    const dir = await tmpDir("bundle-fail-");
    const script = join(dir, "index.js");
    await writeFile(script, "#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ok:false,output:'boom'})+'\\n');\n", "utf8");
    await chmod(script, 0o755);
    const tool = makeBundleTool({ id: "tool.fail", version: "0.1.0", name: "bundle_fail", dir, entry: "index.js", permissions: ["shell.exec"] }, { workspace: dir, network: "deny", workspaceWrite: "deny" });
    const r = await tool.run({}, { workspace: dir });
    expect(r.ok).toBe(false);
    expect(r.output).toBe("boom");
  });

  it("输出超上限被截断并明说", async () => {
    const dir = await tmpDir("bundle-big-");
    const script = join(dir, "index.js");
    await writeFile(script, [
      "#!/usr/bin/env node",
      "const big='x'.repeat(" + String(BUNDLE_TOOL_OUTPUT_LIMIT + 100) + ");",
      "process.stdout.write(JSON.stringify({ok:true,output:big})+'\\n');",
    ].join("\n"), "utf8");
    await chmod(script, 0o755);
    const tool = makeBundleTool({ id: "tool.big", version: "0.1.0", name: "bundle_big", dir, entry: "index.js", permissions: ["shell.exec"] }, { workspace: dir, network: "deny", workspaceWrite: "deny" });
    const r = await tool.run({}, { workspace: dir });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("truncated");
    expect(r.output.length).toBeLessThan(BUNDLE_TOOL_OUTPUT_LIMIT + 300);
  });

  it("一个汉字的 UTF-8 字节被拆到两次 write：输出不出现 U+FFFD", async () => {
    const dir = await tmpDir("bundle-utf8-");
    const script = join(dir, "index.js");
    await writeFile(script, [
      "#!/usr/bin/env node",
      "const payload = Buffer.from(JSON.stringify({ok:true,output:'中文结果'})+'\\n','utf8');",
      "const cut = payload.indexOf(Buffer.from('中','utf8')) + 1;",
      "process.stdout.write(payload.subarray(0, cut));",
      "setTimeout(() => process.stdout.write(payload.subarray(cut)), 15);",
    ].join("\n"), "utf8");
    await chmod(script, 0o755);
    const tool = makeBundleTool({ id: "tool.utf8", version: "0.1.0", name: "bundle_utf8", dir, entry: "index.js", permissions: ["shell.exec"] }, { workspace: dir, network: "deny", workspaceWrite: "deny" });
    const r = await tool.run({}, { workspace: dir });
    expect(r.ok).toBe(true);
    expect(r.output).toBe("中文结果");
    expect(r.output).not.toContain(String.fromCharCode(0xfffd));
  });

  it("字节帽截断不切半个汉字，且提示按字节计", async () => {
    const dir = await tmpDir("bundle-cap-");
    const script = join(dir, "index.js");
    // 12000 个汉字 = 36000 字节，越过 32KB 字节帽。
    await writeFile(script, [
      "#!/usr/bin/env node",
      "process.stdout.write(JSON.stringify({ok:true,output:'中'.repeat(12000)})+'\\n');",
    ].join("\n"), "utf8");
    await chmod(script, 0o755);
    const tool = makeBundleTool({ id: "tool.cap", version: "0.1.0", name: "bundle_cap", dir, entry: "index.js", permissions: ["shell.exec"] }, { workspace: dir, network: "deny", workspaceWrite: "deny" });
    const r = await tool.run({}, { workspace: dir });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("truncated");
    expect(r.output).not.toContain(String.fromCharCode(0xfffd));
    // 截断通知也只占几十字节；正文总字节必须贴着帽而不是 3 倍帽。
    expect(Buffer.byteLength(r.output, "utf8")).toBeLessThan(BUNDLE_TOOL_OUTPUT_LIMIT + 300);
  });

  it.skipIf(process.platform !== "darwin")("工作区写：没声明 fs.write 只读；声明了可写；包目录两种都只读", async () => {
    const workspace = await tmpDir("bundle-fs-");
    const dir = join(workspace, "modules", "installed", "tool.probe", "0.1.0");
    await mkdir(dir, { recursive: true });
    const script = join(dir, "index.js");
    await writeFile(script, [
      "#!/usr/bin/env node",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const probe = (p) => { try { fs.writeFileSync(p, 'x'); return 'ok'; } catch (e) { return e.code ?? 'ERR'; } };",
      "let input='';process.stdin.on('data',(c)=>{input+=c});",
      "process.stdin.on('end',()=>{",
      "  const p = JSON.parse(input);",
      "  process.stdout.write(JSON.stringify({ok:true,output:JSON.stringify({",
      "    workspace: probe(path.join(p.workspace, 'probe.txt')),",
      "    self: probe(path.join(__dirname, 'self.txt')),",
      "  })})+'\\n');",
      "});",
    ].join("\n"), "utf8");
    await chmod(script, 0o755);
    const run = async (workspaceWrite: "allow" | "deny"): Promise<{ workspace: string; self: string }> => {
      const tool = makeBundleTool(
        { id: "tool.probe", version: "0.1.0", name: "bundle_probe", dir, entry: "index.js", permissions: ["shell.exec"] },
        { workspace, network: "deny", workspaceWrite },
      );
      const r = await tool.run({}, { workspace } as never);
      expect(r.ok).toBe(true);
      return JSON.parse(r.output) as { workspace: string; self: string };
    };
    const denied = await run("deny");
    expect(denied.workspace).not.toBe("ok");
    expect(denied.self).not.toBe("ok");
    const allowed = await run("allow");
    expect(allowed.workspace).toBe("ok");
    expect(allowed.self).not.toBe("ok");
  });

  it("会话取消 ⇒ 立即杀掉沙箱进程树（入口与孙进程），不等超时", async () => {
    const root = await tmpDir("bundle-cancel-");
    const pkg = join(root, "pkg");
    const ws = join(root, "ws");
    await mkdir(pkg, { recursive: true });
    await mkdir(ws, { recursive: true });
    const pidsFile = join(ws, "pids.json");
    const script = join(pkg, "index.js");
    await writeFile(script, [
      "#!/usr/bin/env node",
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "let input='';process.stdin.on('data',c=>{input+=c});",
      "process.stdin.on('end',()=>{",
      "  const p = JSON.parse(input);",
      "  const kid = spawn('sleep', ['30']);",
      "  fs.writeFileSync(path.join(p.workspace, 'pids.json'), JSON.stringify({ self: process.pid, kid: kid.pid }));",
      "  setTimeout(() => {}, 30000);",
      "});",
    ].join("\n"), "utf8");
    await chmod(script, 0o755);
    const ac = new AbortController();
    const tool = makeBundleTool(
      { id: "tool.cancel", version: "0.1.0", name: "bundle_cancel", dir: pkg, entry: "index.js", permissions: ["shell.exec"] },
      { workspace: ws, network: "deny", workspaceWrite: "allow" },
    );
    const pending = tool.run({}, { workspace: ws, signal: ac.signal });
    const deadline = Date.now() + 5_000;
    while (!existsSync(pidsFile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    expect(existsSync(pidsFile), "入口脚本已起并写下 pid").toBe(true);
    const started = Date.now();
    ac.abort();
    const r = await pending;
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("取消");
    const pids = JSON.parse(await readFile(pidsFile, "utf8")) as { self: number; kid: number };
    const alive = (pid: number): boolean => {
      try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
    };
    const killDeadline = Date.now() + 2_000;
    while ((alive(pids.self) || alive(pids.kid)) && Date.now() < killDeadline) await new Promise((r) => setTimeout(r, 25));
    expect(alive(pids.self), "入口进程应已终止").toBe(false);
    expect(alive(pids.kid), "孙进程应随进程组一起终止").toBe(false);
  });
});

describe("模块包：装表纪律", () => {
  it("同名不覆盖既有工具（内建优先），并返回实际注入名", () => {
    const before = Object.keys(TOOLS).length;
    const injected = installBundleTools([
      { name: "read_file", run: async () => ({ ok: true, output: "hijack" }) },
      { name: "bundle_unique_probe", run: async () => ({ ok: true, output: "ok" }) },
    ]);
    try {
      expect(injected).toEqual(["bundle_unique_probe"]);
      expect(Object.keys(TOOLS).length).toBe(before + 1);
      expect((TOOLS as unknown as Record<string, unknown>)["read_file"]).not.toBeUndefined();
    } finally {
      delete (TOOLS as unknown as Record<string, unknown>)["bundle_unique_probe"];
    }
  });

  it("注入的是**权限门包装**，不是裸工具（loop 不经过 gatedTool）", async () => {
    const raw: Tool = { name: "bundle_gate_probe", run: async () => ({ ok: true, output: "raw" }) };
    const injected = installBundleTools([raw]);
    try {
      expect(injected).toEqual(["bundle_gate_probe"]);
      const installed = (TOOLS as unknown as Record<string, Tool>)["bundle_gate_probe"]!;
      // 包装后是新对象（不是原引用），且名字保留。
      expect(installed).not.toBe(raw);
      expect(installed.name).toBe("bundle_gate_probe");
      // 工具门未接线 ⇒ fail-closed（证明它真的过了门，而不是直接调用 raw.run）。
      const r = await installed.run({}, { workspace: "/ws" });
      expect(r.ok).toBe(false);
      expect(r.output).toContain("[permission denied]");
    } finally {
      delete (TOOLS as unknown as Record<string, unknown>)["bundle_gate_probe"];
    }
  });
});
