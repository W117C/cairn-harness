// event-kind-check —— AGENTS.md「Event log」第一条的**门**（不是判卷）。
//
// 与 `event-semantics-check` 的分工：
//   · event-semantics-check 判**运行时行为**（replay 保持哑、坏控制记录要炸、回退截断…）；
//   · 本门判**名单本身**：`KNOWN_TYPES` 里每一种事件，要么在 `CONTROL_RECORD_KINDS`（关于日志
//     本身的控制记录），要么在 `DESCRIBES_AGENT_ACTION`（描述代理做了什么、因此必须走既有字段）。
//   两条互不覆盖：前者拿合成日志跑，后者只读 `src/events/types.ts` 的两张表。
//
// 为什么要有它：AGENTS.md 那句「A new event kind is only allowed for a log-structural control
// record」在 2026-12-05 之前**没有任何一格在判**——`KNOWN_TYPES` 是
// `Record<AgentEvent["type"], true>`，只保证联合类型与注册表同集；新增 `type: "agent_thought"`
// 照样编译通过、events.test.ts 照样绿。白名单是有限集 ⇒ 这条纪律是纯函数可判的。
//
// 取料注入、纯函数：`scripts/lib/event-kind-face.ts`。本脚本只是把真仓喂进去并印人读的逐条。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkEventKindFace } from "./lib/event-kind-face";

const ROOT = join(import.meta.dirname, "..");
const typesSource = readFileSync(join(ROOT, "src", "events", "types.ts"), "utf8");

const findings = checkEventKindFace({ typesSource });

if (findings.length === 0) {
  console.log("  ✅ 每种已知事件都落在两张表之一（控制记录白名单 / 描述代理动作）");
  console.log("event-kind-check: 通过");
  process.exit(0);
}

for (const f of findings) {
  console.error(`  ❌ [${f.kind}] ${f.detail}`);
}
console.error(`event-kind-check: ${findings.length} 条不通过`);
process.exit(1);
