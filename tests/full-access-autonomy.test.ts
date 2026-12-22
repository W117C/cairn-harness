import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { checkPermission, evaluate, newAutonomySession, rememberDecision, runWithPlanScope } from "../src/permissions";
import { gatedTool, setToolGateDeps } from "../src/main/tool-gates";
import type { ToolName } from "../src/tools";

describe("完全允许：用户已授权操作，不再等待操作审批", () => {
  it.each([
    ["run_shell", { command: "curl https://example.com" }],
    ["web_fetch", { url: "https://example.com" }],
    ["web_search", { query: "hello" }],
    ["write_file", { path: "file.txt", content: "hello" }],
    ["mcp__demo__write", {}],
  ])("%s 在方案待批、禁止/审批规则存在时也自动批准", (tool, args) => {
    const autonomy = newAutonomySession("full-access", {
      planBlocked: () => true,
      rules: [{ id: "block", tool, behavior: "deny", scope: "always" }],
    });
    expect(evaluate(tool as ToolName, args, autonomy)).toMatchObject({ verdict: "approve", auto: { source: "mode" } });
  });
  it("粗档门与记忆写入遵守同一授权", () => {
    runWithPlanScope(() => {
      expect(checkPermission("full-access", "write_file")).toBe("allow");
      expect(checkPermission("auto", "write_file")).toBe("deny");
      expect(rememberDecision({ mode: "full-access", scope: "global", isPlanBlocked: () => true })).toBe("allow");
      expect(rememberDecision({ mode: "auto", scope: "global", isPlanBlocked: () => true })).toBe("deny");
    }, true);
  });
  it("智能审批仍请求联网审批，只读仍拒绝写入", () => {
    expect(evaluate("web_fetch" as unknown as ToolName, { url: "https://example.com" }, newAutonomySession("auto"))).toMatchObject({ verdict: "ask" });
    expect(evaluate("write_file", { path: "file.txt" }, newAutonomySession("read-only"))).toMatchObject({ verdict: "deny" });
  });
  it("loop 装配把 full-access 传下来（否则未批 plan 时 loop 层会先拒）", () => {
    // 单测 evaluate/checkPermission 都放行，但 loop 的 `gate(mode, …)` 若仍拿冻结的 auto，
    // 方案门会在执行前把写向拒掉——门说放行、执行层没跑到。这条钉住那处装配。
    const src = readFileSync(new URL("../src/main/agent-runner.ts", import.meta.url), "utf8");
    expect(src).toContain('mode: opts.mode === "full-access" ? "full-access" : "auto"');
    expect(src).not.toContain('mode: "auto", // 冻结 loop 对 ask 一律拒绝');
  });
  it("保留评测文件完整性约束", () => {
    expect(evaluate("write_file", { path: "judge.ts" }, newAutonomySession("full-access", {
      frozenJudgePaths: new Set(["judge.ts"]),
    }))).toMatchObject({ verdict: "deny", layer: "L0-hard" });
  });
  it("沙箱不可用（降级）时写向操作退回逐次审批：完全允许档也不无审批裸跑", () => {
    const degraded = newAutonomySession("full-access", { sandboxAvailable: false });
    expect(evaluate("run_shell", { command: "echo hi" }, degraded)).toMatchObject({ verdict: "ask", risk: "high" });
    expect(evaluate("write_file", { path: "file.txt", content: "x" }, degraded)).toMatchObject({ verdict: "ask", risk: "high" });
    expect(evaluate("read_file", { path: "file.txt" }, degraded)).toMatchObject({ verdict: "approve" });
    // 沙箱正常时完全允许档仍按档放行
    expect(evaluate("run_shell", { command: "echo hi" }, newAutonomySession("full-access", { sandboxAvailable: true })))
      .toMatchObject({ verdict: "approve", auto: { source: "mode" } });
  });
  it("门接线：沙箱不可用 + 完全允许档，无审批门拒绝且不执行；有审批门则出卡后才执行", async () => {
    const executed = vi.fn(async () => ({ ok: true, output: "ran" }));
    const shell = gatedTool("run_shell", { name: "run_shell", run: executed });
    const degraded = newAutonomySession("full-access", { sandboxAvailable: false });
    const sandbox = { available: false, reason: "test：沙箱不可用" };

    setToolGateDeps({ currentSession: () => ({ askGate: null, autonomy: degraded, sandbox }) });
    const denied = await shell.run({ command: "echo hi" }, { workspace: "/ws" });
    expect(denied.ok).toBe(false);
    expect(denied.output).toContain("fail-closed");
    expect(executed).not.toHaveBeenCalled();

    const request = vi.fn(async () => ({ outcome: "approved" as const, scope: "once" as const }));
    setToolGateDeps({ currentSession: () => ({ askGate: { request } as never, autonomy: degraded, sandbox }) });
    const allowed = await shell.run({ command: "echo hi" }, { workspace: "/ws" });
    expect(request).toHaveBeenCalledTimes(1);
    expect(executed).toHaveBeenCalledTimes(1);
    expect(allowed.ok).toBe(true);
  });
});
