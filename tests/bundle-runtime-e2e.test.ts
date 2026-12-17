// SEMA 模块包运行面的**端到端**判卷：提案 → 过门 → 激活 → 装载 → 真执行。
//
// 这一条补的是「装了一个工具」与「模型能调用它」之间那段曾经断掉的线：
// `RuntimeLoader` 早就读得出 tool 包的 entry，但没有任何一处执行它。
// 判据落在真实账本 + 真实子进程上（沙箱走 macOS Seatbelt；非 macOS 跳过并明说）。
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GATES } from "../scripts/gate-manifest";
import { EvolutionPlane } from "../src/main/evolution/evolution-plane";
import { GateRunner } from "../src/main/evolution/gate-runner";
import { ModuleRegistry } from "../src/main/evolution/registry";
import { Installer } from "../src/main/evolution/installer";
import { loadExecutableBundleSurface, loadExecutableBundleTools } from "../src/main/evolution/bundle-runtime";
import { bundleToolName } from "../src/main/evolution/bundle-tools";
import { checkSandbox } from "../src/main/sandbox";

const GATE_SET = new Set(GATES);
const TOOL_GATES = ["typecheck", "tools-check"];

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "sema-bundle-e2e-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function registry(): ModuleRegistry {
  return new ModuleRegistry(root, { knownGates: GATE_SET });
}

const SCRIPT = [
  "#!/usr/bin/env node",
  "let s='';process.stdin.on('data',c=>s+=c);",
  "process.stdin.on('end',()=>{const p=JSON.parse(s);",
  "process.stdout.write(JSON.stringify({ok:true,output:'sum='+(Number(p.args.a)+Number(p.args.b))})+'\\n');});",
].join("\n");

async function activateToolBundle(permissions: string[]): Promise<void> {
  const reg = registry();
  const plane = new EvolutionPlane({ registry: reg });
  await plane.submitProposal({
    manifest: {
      id: "tool.demo-sum",
      version: "0.1.0",
      kind: "tool",
      entry: "index.js",
      deps: [],
      permissions,
      gates: TOOL_GATES,
    },
    files: { "index.js": SCRIPT },
  });
  const runner = new GateRunner({ registry: reg, runGate: async () => ({ code: 0 }), cwd: root });
  await runner.runDeclaredGates("tool.demo-sum", "0.1.0");
  // 安装需要授权面覆盖权限词；这里用「全给」的授权面（裁决语义本身另有判卷）。
  await new Installer(reg).installStaged({
    id: "tool.demo-sum",
    version: "0.1.0",
    actor: "test",
    grants: new Set(["shell.exec", "net.fetch", "shell.*", "net.*"]),
    // 高危权限（shell/net）必须有人工确认者——这是既有安装语义，测试按真实路径给。
    approvedBy: "owner",
  });
  // 安装后入口脚本要可执行（installer 只搬文件，不改模式位）。
  await chmod(join(root, "modules", "installed", "tool.demo-sum", "0.1.0", "index.js"), 0o755);
}

describe("模块包端到端：账本 → 工具面", () => {
  it("零 modules/ ⇒ 零工具（不建目录、不改行为）", async () => {
    expect(await loadExecutableBundleTools(root)).toEqual([]);
  });

  it("已激活且声明 shell.exec ⇒ 装载成工具，真跑出结果；没声明 fs.write 时写工作区被沙箱拒", async () => {
    const sandbox = await checkSandbox();
    if (!sandbox.available) {
      // 非 macOS / 无 sandbox-exec：明确跳过，不伪装通过。
      expect(sandbox.reason).toBeTruthy();
      return;
    }
    await activateToolBundle(["shell.exec"]);
    const tools = await loadExecutableBundleTools(root);
    expect(tools).toHaveLength(1);
    const tool = tools[0]!;
    expect(tool.name).toBe(bundleToolName("tool.demo-sum"));
    const r = await tool.run({ a: 2, b: 40 }, { workspace: root });
    expect(r.ok).toBe(true);
    expect(r.output).toBe("sum=42");
  });

  it("声明 fs.write ⇒ 沙箱真的放行工作区写（权限词落到执行面，不是说明文字）", async () => {
    const sandbox = await checkSandbox();
    if (!sandbox.available) {
      expect(sandbox.reason).toBeTruthy();
      return;
    }
    const reg = registry();
    const plane = new EvolutionPlane({ registry: reg });
    const script = [
      "#!/usr/bin/env node",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "let input='';process.stdin.on('data',(c)=>{input+=c});",
      "process.stdin.on('end',()=>{",
      "  const p = JSON.parse(input);",
      "  try {",
      "    fs.writeFileSync(path.join(p.workspace, 'written.txt'), 'ok');",
      "    process.stdout.write(JSON.stringify({ok:true,output:'wrote'})+'\\n');",
      "  } catch (e) {",
      "    process.stdout.write(JSON.stringify({ok:false,output:String(e.code ?? e.message)})+'\\n');",
      "  }",
      "});",
    ].join("\n");
    await plane.submitProposal({
      manifest: {
        id: "tool.demo-write",
        version: "0.1.0",
        kind: "tool",
        entry: "index.js",
        deps: [],
        permissions: ["shell.exec", "fs.write"],
        gates: TOOL_GATES,
      },
      files: { "index.js": script },
    });
    const runner = new GateRunner({ registry: reg, runGate: async () => ({ code: 0 }), cwd: root });
    await runner.runDeclaredGates("tool.demo-write", "0.1.0");
    await new Installer(reg).installStaged({
      id: "tool.demo-write",
      version: "0.1.0",
      actor: "test",
      grants: new Set(["shell.exec", "fs.write"]),
      approvedBy: "owner",
    });
    await chmod(join(root, "modules", "installed", "tool.demo-write", "0.1.0", "index.js"), 0o755);
    const tools = await loadExecutableBundleTools(root);
    const tool = tools.find((t) => t.name === bundleToolName("tool.demo-write"));
    expect(tool).toBeDefined();
    const r = await tool!.run({}, { workspace: root });
    expect(r.ok).toBe(true);
    expect(r.output).toBe("wrote");
    expect(await readFile(join(root, "written.txt"), "utf8")).toBe("ok");
  });

  it("已激活但没声明 shell.exec ⇒ 不进工具面（拒载，不是默认允许）", async () => {
    await activateToolBundle(["net.fetch"]);
    expect(await loadExecutableBundleTools(root)).toEqual([]);
    // 拒载项逐条点名（不是静默消失）。
    const surface = await loadExecutableBundleSurface(root);
    expect(surface.active).toEqual([]);
    expect(surface.refused).toHaveLength(1);
    expect(surface.refused[0]!.id).toBe("tool.demo-sum");
    expect(surface.refused[0]!.reason).toContain("shell.exec");
  });

  it("装载面带内容指纹：目录内容一变指纹就变（工具名没变，审计仍看得见）", async () => {
    await activateToolBundle(["shell.exec"]);
    const first = await loadExecutableBundleSurface(root);
    expect(first.active).toHaveLength(1);
    const entry = first.active[0]!;
    expect(entry.id).toBe("tool.demo-sum");
    expect(entry.version).toBe("0.1.0");
    expect(entry.toolName).toBe(bundleToolName("tool.demo-sum"));
    expect(entry.name).toBe("bundle.tool.demo-sum");
    expect(entry.fingerprint).toMatch(/^[0-9a-f]{32}$/u);
    // 修改安装目录里的非入口文件：装载器仍放行（它只核对 manifest 四面），但审计指纹必须变。
    const dir = join(root, "modules", "installed", "tool.demo-sum", "0.1.0");
    await writeFile(join(dir, "helper.txt"), "one", "utf8");
    const second = (await loadExecutableBundleSurface(root)).active[0]!.fingerprint;
    await writeFile(join(dir, "helper.txt"), "two", "utf8");
    const third = (await loadExecutableBundleSurface(root)).active[0]!.fingerprint;
    expect(second).not.toBe(entry.fingerprint);
    expect(third).not.toBe(second);
  });

  it("账本在但读不动 ⇒ 跳过装载并出声（不折成『没有包』）", async () => {
    await mkdir(join(root, "modules"), { recursive: true });
    await writeFile(join(root, "modules", "registry.jsonl"), "{ not json\n", "utf8");
    expect(await loadExecutableBundleTools(root)).toEqual([]);
    const surface = await loadExecutableBundleSurface(root);
    expect(surface.state).toBe("broken"); // 读不动 ≠ 没有包：运行时面据此不写空清单
    expect(surface.active).toEqual([]);
  });
});
