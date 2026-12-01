import { gateToolSpecs } from "../../src/agent/tool-specs.ts";

// 问题：core 描述已经很紧（最长 334），参数 schema 才是大头。
// 那小窗口下真正能省的是什么？⇒ 看「每个参数/属性的描述」占多少。
const AUTO = ["automation_update", "automation_create", "automation_delete", "automation_list", "automation_run"];
const specs = gateToolSpecs("default");

let propDescTotal = 0;
let propCount = 0;
let toolDescTotal = 0;
const perTool = [];

for (const s of specs) {
  const props = s.function.parameters?.properties ?? {};
  let pd = 0;
  let pc = 0;
  for (const [, v] of Object.entries(props as Record<string, { description?: string }>)) {
    pd += (v?.description ?? "").length;
    pc += 1;
  }
  propDescTotal += pd;
  propCount += pc;
  toolDescTotal += (s.function.description ?? "").length;
  perTool.push({ n: s.function.name, propDesc: pd, propCount: pc, tier: AUTO.includes(s.function.name) ? "opt" : "core" });
}

console.log("全表工具", specs.length, "件");
console.log("工具描述合计", toolDescTotal, "字符");
console.log("参数属性描述合计", propDescTotal, "字符（", propCount, "个属性）");
console.log();
console.log("参数属性描述最长的 12 件：");
perTool.sort((a, b) => b.propDesc - a.propDesc).slice(0, 12).forEach((r) =>
  console.log("  " + r.n.padEnd(20) + r.tier.padEnd(5) + "属性描述" + String(r.propDesc).padStart(5) + "（" + r.propCount + " 个属性）"));

// 关键问：子代理那七件（spawn/send/wait/cancel/list/resume/close）占多少？
const SUB = ["spawn_agent", "send_agent", "wait_for_agents", "cancel_agents", "list_agents", "resume_agent", "close_agent"];
let subTotal = 0;
for (const s of specs) if (SUB.includes(s.function.name)) subTotal += JSON.stringify(s).length;
console.log();
console.log("子代理七件合计", subTotal, "字符（占全表", ((subTotal / specs.reduce((a, s) => a + JSON.stringify(s).length, 0)) * 100).toFixed(1) + "%）");
