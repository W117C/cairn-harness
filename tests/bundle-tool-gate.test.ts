// SEMA 模块包工具的**权限门**判卷。
//
// 这一条补的是一个真实的绕过面：模块包工具进的是统一执行表 `TOOLS`，而 loop 的执行路径
// 是 `TOOLS[name].run(...)`——不经过 `gatedTool`。插件面安全是因为进表前被 `gatedMcpTool`
// 包了一层；模块包若不包，就是一条绕过四档权限的裸执行面。
//
// 判据：
//   ① 无人值守 + 未登记工具名 ⇒ fail-closed（不执行，理由说清）；
//   ② 交互 + 审批通过 ⇒ 执行，且 gate 留痕落 approved；
//   ③ 交互 + 审批拒绝 ⇒ 不执行；
//   ④ 工具门未接线 ⇒ fail-closed（不是默认放行）。
import { describe, expect, it, vi } from "vitest";
import { gatedBundleTool } from "../src/main/tool-gates";
import { setToolGateDeps } from "../src/main/tool-gates";
import { newAutonomySession } from "../src/permissions";
import type { AskGate } from "../src/main/ask-gate";
import type { Tool } from "../src/tools";
import type { ToolResultWithAudit } from "../src/permissions";

function fakeTool(calls: { n: number }): Tool {
  return {
    name: "bundle_demo_probe",
    async run() {
      calls.n += 1;
      return { ok: true, output: "ran" };
    },
  };
}

function sessionWith(askGate: AskGate | null) {
  return {
    askGate,
    autonomy: newAutonomySession("default"),
    sandbox: null,
  };
}

describe("模块包工具：权限门", () => {
  it("无人值守（无 askGate）⇒ fail-closed，工具不执行", async () => {
    setToolGateDeps({ currentSession: () => sessionWith(null) });
    const calls = { n: 0 };
    const r = await gatedBundleTool(fakeTool(calls)).run({}, { workspace: "/ws" });
    expect(r.ok).toBe(false);
    expect(r.output).toContain("[permission denied]");
    expect(calls.n).toBe(0);
  });

  it("交互 + 审批通过 ⇒ 执行，gate 留痕 approved", async () => {
    const askGate = {
      request: vi.fn(async () => ({ outcome: "approved" as const, scope: "once" as const })),
    } as unknown as AskGate;
    setToolGateDeps({ currentSession: () => sessionWith(askGate) });
    const calls = { n: 0 };
    const r = await gatedBundleTool(fakeTool(calls)).run({}, { workspace: "/ws" });
    expect(r.ok).toBe(true);
    expect(calls.n).toBe(1);
    const gate = (r as ToolResultWithAudit).gate;
    expect(gate?.verdict).toBe("approved");
    expect(gate?.layer).toBe("L4-mcp-unannotated");
  });

  it("交互 + 审批拒绝 ⇒ 不执行", async () => {
    const askGate = {
      request: vi.fn(async () => ({ outcome: "rejected" as const, reason: "user" as const })),
    } as unknown as AskGate;
    setToolGateDeps({ currentSession: () => sessionWith(askGate) });
    const calls = { n: 0 };
    const r = await gatedBundleTool(fakeTool(calls)).run({}, { workspace: "/ws" });
    expect(r.ok).toBe(false);
    expect(calls.n).toBe(0);
  });

  it("工具门未接线 ⇒ fail-closed", async () => {
    setToolGateDeps({ currentSession: () => null });
    const calls = { n: 0 };
    const r = await gatedBundleTool(fakeTool(calls)).run({}, { workspace: "/ws" });
    expect(r.ok).toBe(false);
    expect(r.output).toContain("工具门未接线");
    expect(calls.n).toBe(0);
  });
});
