// 审批卡上的预算读数（2026-12-11，loop 审计）。
//
// `maxBudgetUsd: 0` 是缺省值 = **未配置**，而 orchestrator-budget 的闸是
// `if (!b || !(b.maxUsd > 0)) return false;` ⇒ 0 一路等于「成本闸恒放行」，即**没有上限**。
// 旧渲染把 0 印成 `budget=$0`，人在唯一的人类决策点上读到的是「这轮花不了一分钱」，与真实约束相反。
import { describe, expect, it } from "vitest";
import { superviseApprovalDigest } from "../src/agent/supervisor";

const digest = (budget: number): string =>
  superviseApprovalDigest({ goal: "修好 todo", budget, forbidden: [], maxStages: 6 });

describe("supervise 审批卡：budget=0 必须读成「无上限」而不是「上限 0」", () => {
  it("0 与非有限值渲染成未配置（无上限）", () => {
    expect(digest(0)).toContain("未配置（无上限）");
    expect(digest(0), "印成 $0 会让人以为花不了钱").not.toContain("$0 ");
    expect(digest(Number.NaN)).toContain("未配置（无上限）");
  });

  it("真配了正数时照旧印金额", () => {
    expect(digest(1.5)).toContain("$1.5");
    expect(digest(0.25)).toContain("$0.25");
    expect(digest(1.5)).not.toContain("未配置");
  });

  it("其余契约面逐字不变（回归护栏）", () => {
    const d = superviseApprovalDigest({ goal: "修复 todo", budget: 1.0, forbidden: ["src/secret.ts"], maxStages: 6 });
    expect(d).toContain("maxStages=6");
    expect(d).toContain("forbidden=src/secret.ts");
    expect(d).toContain("goal=修复 todo");
  });
});
