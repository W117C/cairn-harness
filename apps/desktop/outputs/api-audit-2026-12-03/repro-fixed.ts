// 修复后绿色复现（api-audit-2026-12-03）：真实 WindowWorkspaceContext + 与
// setWorkspaceContext handler 成功分支逐句同构的时序。断言**修复后**的行为：
//   首开 A 装 A；A→B 装 B；失败切换保留 GOOD；渲染层补报 "" 后注册表为空；
//   新一次 IPC 调用读到的 workspace 与 providers 一致。
// 运行：node --import tsx <this file>（从仓库根目录）
import { WindowWorkspaceContext } from "../../src/main/window-workspace-context.ts";

type Owner = object;
type Loaded = { kind: "ok"; derived: string[]; path: string } | { kind: "absent" };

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

function makeContext(validate: (path: string) => Promise<string | null>) {
  const ctx = new WindowWorkspaceContext<Owner>(validate);
  const sender: Owner = {};
  // 与 apps/desktop/src/main/index.ts setWorkspaceContext 成功分支逐句同构。
  async function setWorkspaceContext(path: string) {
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
  async function providerInfo() {
    return ctx.run(sender, async () => ({ workspace: ctx.current(), providers: installedCustomProviders() }));
  }
  return { setWorkspaceContext, providerInfo };
}

const steps: Array<{ step: string; result: unknown }> = [];
const main = makeContext(async (path) => (path.startsWith("/ws/") ? path : null));

steps.push({ step: "open A (first report for this window)", result: await main.setWorkspaceContext("/ws/A") });
steps.push({ step: "providerInfo after opening A", result: await main.providerInfo() });
steps.push({ step: "switch to B", result: await main.setWorkspaceContext("/ws/B") });
steps.push({ step: "providerInfo after switching to B", result: await main.providerInfo() });
steps.push({ step: "next invocation: set context to A (no-op switch)", result: await main.setWorkspaceContext("/ws/A") });
steps.push({ step: "providerInfo after that call", result: await main.providerInfo() });

// 场景 2：切换失败 + 渲染层的清空上报。真实校验只认 /ws/GOOD。
installed = [];
const failure = makeContext(async (path) => (path === "/ws/GOOD" ? path : null));
steps.push({ step: "scenario2 open GOOD", result: await failure.setWorkspaceContext("/ws/GOOD") });
steps.push({ step: "scenario2 switch to unregistered path (fails)", result: await failure.setWorkspaceContext("/ws/NOT-REGISTERED") });
steps.push({ step: "scenario2 providerInfo after failed switch", result: await failure.providerInfo() });
steps.push({ step: "scenario2 renderer follow-up clear call", result: await failure.setWorkspaceContext("") });
steps.push({ step: "scenario2 providerInfo after failure + clear", result: await failure.providerInfo() });

console.log(JSON.stringify({ node: process.version, steps }, null, 2));

type SetResult = { after: string | null; installed: string[]; selected: { ok: boolean } };
type ReadResult = { workspace: string | null; providers: string[] };
const r = steps.map((s) => s.result) as Array<SetResult & ReadResult>;
const checks: Array<[string, boolean]> = [
  ["首开 A 当次 current=A", r[0].after === "/ws/A"],
  ["首开 A 装 A", JSON.stringify(r[0].installed) === JSON.stringify(["providers-of:/ws/A"])],
  ["首开后 providerInfo workspace=A", r[1].workspace === "/ws/A"],
  ["首开后 providerInfo providers=A", JSON.stringify(r[1].providers) === JSON.stringify(["providers-of:/ws/A"])],
  ["A→B 当次 current=B", r[2].after === "/ws/B"],
  ["A→B 装 B", JSON.stringify(r[2].installed) === JSON.stringify(["providers-of:/ws/B"])],
  ["切 B 后 providerInfo workspace/providers 一致", r[3].workspace === "/ws/B" && JSON.stringify(r[3].providers) === JSON.stringify(["providers-of:/ws/B"])],
  ["再切 A 装 A", r[5].workspace === "/ws/A" && JSON.stringify(r[5].providers) === JSON.stringify(["providers-of:/ws/A"])],
  ["失败切换不清空当前 GOOD", r[7].after === "/ws/GOOD" && JSON.stringify(r[7].installed) === JSON.stringify(["providers-of:/ws/GOOD"])],
  ["失败切换后 providerInfo 仍是 GOOD", r[8].workspace === "/ws/GOOD" && JSON.stringify(r[8].providers) === JSON.stringify(["providers-of:/ws/GOOD"])],
  ["清空当次 current=null", r[9].after === null],
  ["清空后注册表为空", JSON.stringify(r[9].installed) === JSON.stringify([])],
  ["清空后 providerInfo workspace=null/providers=[]", r[10].workspace === null && JSON.stringify(r[10].providers) === JSON.stringify([])],
];
const failed = checks.filter(([, ok]) => !ok);
for (const [name, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
console.log(failed.length === 0 ? "REPRO-FIXED: 13/13 断言通过" : `REPRO-FIXED: ${failed.length} 条断言失败`);
process.exit(failed.length === 0 ? 0 : 1);
