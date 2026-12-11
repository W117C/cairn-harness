/** AGENTS.md「Event log」那条纪律的机器面（`scripts/lib/event-kind-face.ts`）两态判卷。
 *
 *  真机那一态（读真 `src/events/types.ts`）钉在下面第一组：它保证今天这份名单**是自洽的**。
 *  合成那一态钉后面几组：每条判据都必须能转红——一条判不出红的判据是摆设。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkEventKindFace } from "../scripts/lib/event-kind-face";

const REAL = readFileSync(join(process.cwd(), "src", "events", "types.ts"), "utf8");

const src = (known: string, control?: string, action?: string): string =>
  [
    `export const KNOWN_TYPES: Record<AgentEvent["type"], true> = {`,
    ...known.split(",").filter((k) => k !== "").map((k) => `  ${k.trim()}: true,`),
    `};`,
    control === undefined
      ? ""
      : [
          "/** 控制记录：",
          ...control
            .split(",")
            .filter((k) => k !== "")
            .map((k) => ` *  · \`${k.trim()}\` — 关于日志本身的记录`),
          " */",
          `export const CONTROL_RECORD_KINDS: readonly string[] = [`,
          ...control.split(",").filter((k) => k !== "").map((k) => `  "${k.trim()}",`),
          `];`,
        ].join("\n"),
    action === undefined
      ? ""
      : [
          `export const DESCRIBES_AGENT_ACTION: readonly string[] = [`,
          ...action.split(",").filter((k) => k !== "").map((k) => `  "${k.trim()}",`),
          `];`,
        ].join("\n"),
  ].join("\n");

describe("真机：仓库自己那份名单是自洽的", () => {
  it("现读 src/events/types.ts 不出声", () => {
    expect(checkEventKindFace({ typesSource: REAL })).toEqual([]);
  });

  it("判据面是活的（真读到了那两份名单，不是空表空转）", () => {
    // 防「正则写错 → 什么都没解析出来 → 永远绿」的假测试。
    const findings = checkEventKindFace({ typesSource: REAL });
    expect(findings).toEqual([]);
    // 反向：把控制记录名单删掉必须响（否则上面那条是空转）。
    const withoutWhitelist = REAL.replace(/export const CONTROL_RECORD_KINDS[\s\S]*?\];/u, "");
    expect(checkEventKindFace({ typesSource: withoutWhitelist }).length).toBeGreaterThan(0);
  });
});

describe("每条判据都能转红", () => {
  it("没有白名单 ⇒ missing-control-whitelist（这是今天的旧状态，必须被指出来）", () => {
    const findings = checkEventKindFace({ typesSource: src("user_message,tool_result", undefined, "user_message,tool_result") });
    expect(findings.map((f) => f.kind)).toEqual(["missing-control-whitelist"]);
    expect(findings[0]!.detail).toContain("AGENTS.md 的「新事件类型只允许是日志结构控制记录」");
  });

  it("白名单点了不存在的事件类型 ⇒ control-not-in-known", () => {
    const findings = checkEventKindFace({
      typesSource: src("user_message,session_rewind", "session_rewind,session_teleport", "user_message"),
    });
    expect(findings.some((f) => f.kind === "control-not-in-known")).toBe(true);
  });

  it("空白名单 ⇒ empty-whitelist（空集会让判据恒真）", () => {
    const findings = checkEventKindFace({ typesSource: src("user_message", "", "user_message") });
    expect(findings.some((f) => f.kind === "empty-whitelist")).toBe(true);
  });

  it("新增一种「描述 agent 行为」的事件却没登记 ⇒ unregistered-kind（这条规则的全部意义）", () => {
    // 这是 AGENTS.md 明令禁止的形状：新开一种事件来描述 agent 做了什么。
    const findings = checkEventKindFace({
      typesSource: src("user_message,session_meta,agent_thought", "session_meta", "user_message"),
    });
    expect(findings.map((f) => f.kind)).toContain("unregistered-kind");
    expect(findings.some((f) => f.detail.includes("agent_thought"))).toBe(true);
  });

  it("登记表缺席时，除控制记录外的每一种都必须当场被解释（不留静默盲区）", () => {
    const findings = checkEventKindFace({ typesSource: src("user_message,tool_result,session_meta", "session_meta") });
    const named = findings.filter((f) => f.kind === "unregistered-kind").map((f) => f.detail);
    expect(named.some((d) => d.includes("user_message"))).toBe(true);
    expect(named.some((d) => d.includes("tool_result"))).toBe(true);
    expect(named.some((d) => d.includes("`session_meta`"))).toBe(false);
  });

  it("同一种事件同时进两份名单 ⇒ duplicate-registration", () => {
    const findings = checkEventKindFace({
      typesSource: src("user_message,session_meta", "session_meta", "user_message,session_meta"),
    });
    expect(findings.some((f) => f.kind === "duplicate-registration")).toBe(true);
  });

  it("白名单成员没有理由注释 ⇒ unregistered-kind（有没有写理由是机器可判的）", () => {
    const noReason = [
      `export const KNOWN_TYPES: Record<AgentEvent["type"], true> = { session_meta: true, user_message: true };`,
      `export const CONTROL_RECORD_KINDS: readonly string[] = ["session_meta"];`,
      `export const DESCRIBES_AGENT_ACTION: readonly string[] = ["user_message"];`,
    ].join("\n");
    const findings = checkEventKindFace({ typesSource: noReason });
    expect(findings.some((f) => f.kind === "unregistered-kind" && f.detail.includes("没有理由"))).toBe(true);
  });
});
