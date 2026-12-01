import { gateToolSpecs } from "../../src/agent/tool-specs.ts";

const AUTO = ["automation_update", "automation_create", "automation_delete", "automation_list", "automation_run"];
const specs = gateToolSpecs("default");
const core = specs.filter((s) => !AUTO.includes(s.function.name));

let total = 0, descTotal = 0, paramTotal = 0;
const rows = [];
for (const s of core) {
  const full = JSON.stringify(s).length;
  const desc = (s.function.description || "").length;
  const params = JSON.stringify(s.function.parameters || {}).length;
  total += full; descTotal += desc; paramTotal += params;
  rows.push({ n: s.function.name, full, desc, params });
}
rows.sort((a, b) => b.desc - a.desc);

console.log("core 工具", core.length, "件");
console.log("合计字符", total, " 其中描述", descTotal, `(${(descTotal / total * 100).toFixed(1)}%)`, " 参数", paramTotal, `(${(paramTotal / total * 100).toFixed(1)}%)`);
console.log();
console.log("描述最长的 12 个 core 工具：");
rows.slice(0, 12).forEach((r) => console.log("  " + r.n.padEnd(20) + "总" + String(r.full).padStart(5) + "  描述" + String(r.desc).padStart(5) + "  参数" + String(r.params).padStart(5)));
console.log();
const descOver600 = rows.filter((r) => r.desc > 600);
console.log("描述 >600 字符（紧帽）的 core 工具:", descOver600.length, "件，合计描述", descOver600.reduce((s, r) => s + r.desc, 0), "字符");
console.log("若全压到 600：省", descOver600.reduce((s, r) => s + r.desc - 600, 0), "字符");
const over300 = rows.filter((r) => r.desc > 300);
console.log("描述 >300 字符的 core 工具:", over300.length, "件，压到 300 省", over300.reduce((s, r) => s + r.desc - 300, 0), "字符");
