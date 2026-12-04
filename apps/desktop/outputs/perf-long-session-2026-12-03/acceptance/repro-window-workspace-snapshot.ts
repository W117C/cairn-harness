// 独立验收复现：setWorkspaceContext 成功分支里的 workspaceContext() 读到的是
// run() 入栈时的快照（旧工作区），不是 select() 刚落下的新工作区。
//
// 复现只使用真实 WindowWorkspaceContext 类与真实调用时序；provider 装载用
// 纯函数桩代替 loadCustomProviders/installCustomProviders，以便把「装了谁」打印出来。
// 运行：node --import tsx <this file>
import { WindowWorkspaceContext } from "../../../src/main/window-workspace-context.ts";

type Owner = object;
type Loaded = { kind: "ok"; derived: string[]; path: string } | { kind: "absent" };

// 与 src/main/custom-provider-store.ts 同语义的桩：工作区 → 该项目的 providers。
function loadCustomProviders(workspace: string): Loaded {
  return workspace === "/ws/BROKEN"
    ? { kind: "absent" }
    : { kind: "ok", derived: [`providers-of:${workspace}`], path: `${workspace}/.agent/providers.json` };
}

// 进程级注册表（src/providers/registry.ts 的 customProviders 模块变量）。
let installed: string[] = [];
function installCustomProviders(list: readonly string[]): void {
  installed = [...list];
}
function installedCustomProviders(): readonly string[] {
  return installed;
}

const ctx = new WindowWorkspaceContext<Owner>(async (path) => (path.startsWith("/ws/") ? path : null));
const sender: Owner = {};

// 与 apps/desktop/src/main/index.ts setWorkspaceContext 成功分支逐句同构。
async function ipcSetWorkspaceContext(path: string) {
  return ctx.run(sender, async () => {
    const before = ctx.current();
    const selected = await ctx.select(path);
    if (selected.ok) {
      const current = ctx.current();
      const loaded = current === null ? null : loadCustomProviders(current);
      installCustomProviders(loaded?.kind === "ok" ? loaded.derived : []);
    }
    return { before, selected, after: ctx.current(), installed: installedCustomProviders() };
  });
}

// 新一次 IPC 调用里读窗口工作区（renderer refreshProviderInfo 的对应读侧）。
async function ipcProviderInfo() {
  return ctx.run(sender, async () => ({ workspace: ctx.current(), providers: installedCustomProviders() }));
}

const out: Record<string, unknown> = { node: process.version, steps: [] };
const steps = out.steps as unknown[];
steps.push({ step: "open A (first report for this window)", result: await ipcSetWorkspaceContext("/ws/A") });
steps.push({ step: "providerInfo after opening A", result: await ipcProviderInfo() });
steps.push({ step: "switch to B", result: await ipcSetWorkspaceContext("/ws/B") });
steps.push({ step: "providerInfo after switching to B", result: await ipcProviderInfo() });
steps.push({ step: "next invocation: set context to A (no-op switch)", result: await ipcSetWorkspaceContext("/ws/A") });
steps.push({ step: "providerInfo after that call", result: await ipcProviderInfo() });

// 场景 2：切换失败 + 渲染层的清空上报。真实校验只认 /ws/GOOD。
installed = [];
const ctx2 = new WindowWorkspaceContext<Owner>(async (path) => (path === "/ws/GOOD" ? path : null));
const sender2: Owner = {};
async function ipc2(path: string) {
  return ctx2.run(sender2, async () => {
    const before = ctx2.current();
    const selected = await ctx2.select(path);
    if (selected.ok) {
      const current = ctx2.current();
      const loaded = current === null ? null : loadCustomProviders(current);
      installCustomProviders(loaded?.kind === "ok" ? loaded.derived : []);
    }
    return { before, selected, after: ctx2.current(), installed: installedCustomProviders() };
  });
}
async function ipc2Read() {
  return ctx2.run(sender2, async () => ({ workspace: ctx2.current(), providers: installedCustomProviders() }));
}
steps.push({ step: "scenario2 open GOOD", result: await ipc2("/ws/GOOD") });
steps.push({ step: "scenario2 switch to unregistered path (fails)", result: await ipc2("/ws/NOT-REGISTERED") });
steps.push({ step: "scenario2 renderer follow-up clear call", result: await ipc2("") });
steps.push({ step: "scenario2 providerInfo after failure + clear", result: await ipc2Read() });

console.log(JSON.stringify(out, null, 2));

// 断言独立验收结论：窗口最终在 B，但切换当次装的是 A；首次报告装的是空。
const r = out.steps as Array<{ result: Record<string, unknown> }>;
const s0 = r[0].result as { installed: string[] };
const s2 = r[2].result as { installed: string[] };
const s3 = r[3].result as { workspace: string | null; providers: string[] };
const f0 = r[6].result as { installed: string[] };
const f2 = r[8].result as { installed: string[] };
const f3 = r[9].result as { workspace: string | null; providers: string[] };
const failed = !(
  s0.installed.length === 0 &&
  s2.installed[0] === "providers-of:/ws/A" &&
  s3.workspace === "/ws/B" &&
  s3.providers[0] === "providers-of:/ws/A" &&
  f0.installed.length === 0 &&
  f2.installed[0] === "providers-of:/ws/GOOD" &&
  f3.workspace === null &&
  f3.providers[0] === "providers-of:/ws/GOOD"
);
console.log(failed ? "REPRO: 与验收结论不一致（复核脚本）" : "REPRO: 首次开 A 装空；切到 B 装 A；失败清空后注册表仍留着 GOOD 的清单");
process.exit(failed ? 1 : 0);
