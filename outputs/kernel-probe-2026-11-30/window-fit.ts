import { gateToolSpecs } from "../../src/agent/tool-specs.ts";
import { planSurfaceBudget, surfaceLimitCharsForWindow } from "../../src/agent/model-surface.ts";

// 小窗口下，core 面（不可自动砍）到底有多大？⇒ 决定「窗口帽」这条路能救到什么程度。
const AUTO = ["automation_update", "automation_create", "automation_delete", "automation_list", "automation_run"];
const all = gateToolSpecs("default");
const coreNames = new Set(all.map((s) => s.function.name).filter((n) => !AUTO.includes(n)));

const systemChars = 6172;
const coreOnly = all.filter((s) => coreNames.has(s.function.name));

console.log("=== 各档位下的固定面体积 ===");
const cases: [string, typeof all][] = [
  ["全表 37 件", all],
  ["去定时五件", all.filter((s) => !AUTO.includes(s.function.name))],
  ["再，子代理七件", all.filter((s) => !AUTO.includes(s.function.name) && !["spawn_agent","send_agent","wait_for_agents","cancel_agents","list_agents","resume_agent","close_agent"].includes(s.function.name))],
];
for (const [label, specs] of cases) {
  const plan = planSurfaceBudget({ specs, systemChars, coreNames });
  console.log("  " + label.padEnd(18) + "工具 " + String(specs.length).padStart(2) + " 件   固定面 " + String(plan.account.totalChars).padStart(6) + " 字符");
}
console.log();
console.log("=== 各窗口下：装得下吗？（用当前全表 + 窗口感知帽）===");
for (const win of [16000, 24000, 32000, 48000, 64000, 128000]) {
  const lim = surfaceLimitCharsForWindow(win);
  const plan = planSurfaceBudget({ specs: all, systemChars, coreNames, limitChars: lim });
  console.log("  窗口 " + String(win).padStart(7) + "  帽 " + String(lim).padStart(6) + "  装配 " + String(plan.account.totalChars).padStart(6) + "  装得下 " + (plan.account.totalChars <= lim ? "是" : "否 ← core 挡住了") + "  unresolvable=" + plan.unresolvable);
}
console.log();
console.log("=== 小窗口的真正可用输入（窗口 - 输出预留 1/4）===");
for (const win of [16000, 24000, 32000, 48000, 64000]) {
  const reserve = Math.max(1024, Math.min(8192, Math.floor(win / 4)));
  const avail = win - reserve;
  const lim = surfaceLimitCharsForWindow(win);
  console.log("  窗口 " + String(win).padStart(7) + "  可用输入 " + String(avail).padStart(7) + "  工具面帽 " + String(lim).padStart(6) + "  " + (lim <= avail ? "帽装得进可用输入 ✓" : "帽 > 可用输入 ✗"));
}
