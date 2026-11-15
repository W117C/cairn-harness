// 工具底座统一（2026-11-15）：错误码 / signal 透传 / 等人门收束。
//
// 三件事各钉一层，不许互相顶包：
//   ① loop 真跑一次：工具抛 ToolError ⇒ tool_result 带机器可读 `errorCode`，文案逐字不变；
//      普通 Error / 直接返回 ok:false ⇒ 这一列缺席（旧日志同形，绝不编造分类）。
//   ② clarify / propose_plan 真跑工具：`ctx.signal` 真递到门里，abort 后等待立即拒绝。
//   ③ ClarifyGate / PlanGate 纯状态机：abort 与 timeoutMs 两条收束通道，pending 不留残。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runLoop, type LoopOptions } from "../src/agent/loop";
import { ClarifyGate, PlanGate } from "../src/agent/gates";
import { TOOL_ERROR_CODES, type AgentEvent, type ToolResultEvent } from "../src/events";
import { ToolError } from "../src/tools/base";
import { clarify } from "../src/tools/clarify";
import { propose_plan } from "../src/tools/propose_plan";

/** 走一遍真 loop：发一次 tool_call，第二轮收束，返回落盘的那条 tool_result。 */
async function settle(run: LoopOptions["tools"] extends never ? never : (args: Record<string, unknown>) => Promise<never | { ok: boolean; output: string; errorCode?: string }>): Promise<ToolResultEvent> {
  const log: AgentEvent[] = [];
  let first = true;
  await runLoop({
    workspace: "/tmp",
    events: { async append(e) { log.push(e); } },
    tools: { t: { name: "t", run } } as never,
    userMessage: "跑一次",
    provider: {
      async *stream() {
        if (first) {
          first = false;
          yield { type: "tool_call", id: "c1", name: "t", args: {} } as never;
        }
      },
    },
  });
  const hit = log.find((e): e is ToolResultEvent => e.type === "tool_result");
  if (hit === undefined) throw new Error("没有落 tool_result ⇒ 判卷没走到被度量者");
  return hit;
}

describe("tool_result.errorCode：工具执行面失败的机器可读分类", () => {
  it("码表非空且无重复（与 blockedBy 是两族，不许折成一列）", () => {
    expect(TOOL_ERROR_CODES.length).toBeGreaterThan(5);
    expect(new Set(TOOL_ERROR_CODES).size).toBe(TOOL_ERROR_CODES.length);
    expect(TOOL_ERROR_CODES).toContain("unwired");
    expect(TOOL_ERROR_CODES).toContain("unexpected");
  });

  it("工具抛带码 ToolError ⇒ 落 errorCode，且 output 文案逐字不变", async () => {
    const hit = await settle(async () => { throw new ToolError("TOOL_ARGS_BAD", "invalid_args"); });
    expect(hit.ok).toBe(false);
    expect(hit.output).toBe("TOOL_ARGS_BAD");
    expect(hit.errorCode).toBe("invalid_args");
    expect(hit.blockedBy, "工具自己失败不许冒充执行前闸").toBeUndefined();
  });

  it("工具抛无码 ToolError ⇒ 落 unexpected（不猜原因，也不缺席）", async () => {
    const hit = await settle(async () => { throw new ToolError("LEGACY_TOOL_ERROR"); });
    expect(hit.errorCode).toBe("unexpected");
    expect(hit.output).toBe("LEGACY_TOOL_ERROR");
  });

  it("零回归：普通 Error ⇒ 这一列缺席（Object.keys 判定，写 undefined 也算编）", async () => {
    const hit = await settle(async () => { throw new Error("PLAIN_BLEW_UP"); });
    expect(hit.ok).toBe(false);
    expect(hit.output).toContain("PLAIN_BLEW_UP");
    expect(Object.keys(hit)).not.toContain("errorCode");
  });

  it("零回归：工具直接返回 ok:false 且不带码 ⇒ 这一列缺席", async () => {
    const hit = await settle(async () => ({ ok: false, output: "SOFT_FAILURE" }));
    expect(hit.ok).toBe(false);
    expect(hit.output).toContain("SOFT_FAILURE");
    expect(Object.keys(hit)).not.toContain("errorCode");
  });

  it("工具直接返回 ok:false 自带码 ⇒ 原样搬运（未接线族走这条路）", async () => {
    const hit = await settle(async () => ({ ok: false, output: "NOT_WIRED", errorCode: "unwired" as const }));
    expect(hit.output).toContain("NOT_WIRED");
    expect(hit.errorCode).toBe("unwired");
  });
});

describe("门工具透传 ctx.signal：非生产装配路径也能被取消", () => {
  const QUESTIONS = [{ question: "选一个？", options: [{ label: "A" }, { label: "B" }] }];
  const PLAN = { goal: "改 a.ts", files: [{ path: "a.ts", action: "edit" as const, summary: "改一行" }] };

  it("clarify：signal 真递到门里；abort ⇒ 等待立即 fail-closed，pending 清零", async () => {
    const gate = new ClarifyGate();
    const ac = new AbortController();
    const seen: (AbortSignal | undefined)[] = [];
    const channel = {
      wait: (id: string, opts?: { signal?: AbortSignal }) => {
        seen.push(opts?.signal);
        return gate.wait(id, opts);
      },
    };
    const pending = clarify.run(
      { questions: QUESTIONS },
      { workspace: "/tmp", callId: "c1", emit: () => {}, clarify: channel, signal: ac.signal },
    );
    expect(gate.pendingCount).toBe(1);
    expect(seen[0]).toBe(ac.signal);
    ac.abort();
    await expect(pending).rejects.toThrow("随会话中止而取消");
    expect(gate.pendingCount).toBe(0);
  });

  it("propose_plan：signal 真递到门里；abort ⇒ 等待立即 fail-closed，pending 清零", async () => {
    const gate = new PlanGate();
    const ac = new AbortController();
    const seen: (AbortSignal | undefined)[] = [];
    const channel = {
      waitApproval: (id: string, opts?: { signal?: AbortSignal }) => {
        seen.push(opts?.signal);
        return gate.waitApproval(id, opts);
      },
    };
    const pending = propose_plan.run(
      PLAN,
      { workspace: "/tmp", callId: "p1", emit: () => {}, plan: channel, signal: ac.signal },
    );
    expect(gate.pendingCount).toBe(1);
    expect(seen[0]).toBe(ac.signal);
    ac.abort();
    await expect(pending).rejects.toThrow("随会话中止而取消");
    expect(gate.pendingCount).toBe(0);
  });

  it("负控：不给 signal 时 opts 是空对象，交互等人语义逐字不变", async () => {
    const gate = new ClarifyGate();
    const seen: unknown[] = [];
    const channel = { wait: (id: string, opts?: unknown) => { seen.push(opts); return gate.wait(id); } };
    const pending = clarify.run(
      { questions: QUESTIONS },
      { workspace: "/tmp", callId: "c2", emit: () => {}, clarify: channel },
    );
    expect(seen[0]).toEqual({});
    expect(gate.submit("c2", { "选一个？": "A" })).toBe(true);
    expect((await pending).ok).toBe(true);
    expect(gate.pendingCount).toBe(0);
  });
});

describe("等人门状态机：abort / timeoutMs 两条收束通道", () => {
  it("ClarifyGate：超时拒绝并清 pending；plan 门同族同形", async () => {
    const c = new ClarifyGate();
    await expect(c.wait("c", { timeoutMs: 5 })).rejects.toThrow("超时（5ms，fail-closed）");
    expect(c.pendingCount).toBe(0);
    const p = new PlanGate();
    await expect(p.waitApproval("p", { timeoutMs: 5 })).rejects.toThrow("超时（5ms，fail-closed）");
    expect(p.pendingCount).toBe(0);
  });

  it("已经 abort 的 signal ⇒ 登记前就拒绝（不许留一个永远没人解的 pending）", async () => {
    const c = new ClarifyGate();
    const ac = new AbortController();
    ac.abort();
    await expect(c.wait("c", { signal: ac.signal })).rejects.toThrow("随会话中止而取消");
    expect(c.pendingCount).toBe(0);
    const p = new PlanGate();
    await expect(p.waitApproval("p", { signal: ac.signal })).rejects.toThrow("随会话中止而取消");
    expect(p.pendingCount).toBe(0);
  });

  it("生产接线：装配根两扇门都带 signal + 无人值守超时（纯逻辑全绿 ≠ 入口接了线）", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/main/agent-runner.ts", import.meta.url)), "utf8");
    const clarifyBlock = /clarify: \{\n([\s\S]*?)\n      \},/.exec(src)?.[1] ?? "";
    const planBlock = /plan: \{\n([\s\S]*?)\n      \},/.exec(src)?.[1] ?? "";
    for (const [name, block] of [["clarify", clarifyBlock], ["plan", planBlock]] as const) {
      expect(block, name + " 包装块没取到 ⇒ 取料面坏了，不是绿").not.toBe("");
      expect(block, name + " 丢了 signal ⇒ cancel 收不掉等人门").toContain("signal,");
      expect(block, name + " 丢了超时 ⇒ 无人值守挂 60s 看门狗").toContain("UNATTENDED_GATE_WAIT_MS");
      expect(block).toContain("opts.unattended === true || opts.noAnswerer === true");
    }
  });
});
