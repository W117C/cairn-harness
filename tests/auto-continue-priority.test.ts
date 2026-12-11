// 2026-12-07（运行状态第二批）：自动续跑的「用户输入优先」闸。
// 正反两面：
//   ① 有待发消息（steering.size()>0；默认回车就是排队，主进程只收到长度、看不到内容）
//      ⇒ 验证拍红后**不再**自动返修（验证证据只落 1 条）；
//   ② 没有待发消息 ⇒ 返修**恰好一次**（首验 + 返修重验 = 2 条），不被额度外的第三拍。
// 剧本必须让"返修轮也写盘"，否则 repairBeat 的 wroteSinceAutoBeat 不成立，测不到闸。
import { describe, expect, it } from "vitest";
import { QualityGateError, runLoop } from "../src/agent/loop";
import { DELIVERY_GUARD_CALL_ID } from "../src/agent/delivery-guard";
import type { AgentEvent, TurnBoundaryEvent } from "../src/events";

async function run(waiting: number, queueDuringVerify = false) {
  const log: AgentEvent[] = [];
  const boundaries: TurnBoundaryEvent[] = [];
  let requests = 0;
  let verifies = 0;
  await runLoop({
    workspace: process.cwd(),
    userMessage: "改一下",
    mode: "auto",
    interactive: true,
    maxSteps: 8,
    events: { async append(event) { log.push(event); } },
    onTurnBoundary: (event: TurnBoundaryEvent) => { boundaries.push(event); },
    tools: { write_file: { name: "write_file", async run() { return { ok: true, output: "written" }; } } },
    verify: {
      surface: async () => true,
      // 真红（有命令、非环境因）：空 results 会被判成环境红 → 本来就不返修，测不出闸。
      run: async () => {
        verifies += 1;
        if (queueDuringVerify) waiting = 1;
        return { ok: false as const, results: [{ command: "pnpm test", ok: false, output: "FAIL", exitCode: 1 }] };
      },
    },
    autoVerify: true,
    autoVerifyRepair: true,
    // 排队消息只有长度、没有内容。
    steering: { take: () => undefined, size: () => waiting },
    provider: {
      async *stream() {
        requests += 1;
        // 1–3 轮调工具；第 4 轮纯文本 = 收束段（首拍红在这里落）；
        // 第 5 轮必须是**写盘**的返修轮（repairBeat 要看 wroteSinceAutoBeat）。
        if (requests <= 3 || requests === 5) {
          yield { type: "tool_call", id: "w" + String(requests), name: "write_file", args: { path: "a.ts" } };
        } else {
          yield { type: "assistant_message", content: "done" };
        }
      },
    },
  });
  return { requests, verifies, boundaries, log };
}

describe("自动续跑的用户输入优先闸（2026-12-07 运行状态第二批）", () => {
  it("没有待发消息 ⇒ 验证拍红后返修恰好一次（两拍证据）", async () => {
    const { requests, verifies, boundaries } = await run(0);
    expect(requests).toBe(6);
    expect(verifies, "首验 + 返修重验 = 2；第三拍就是额度外的").toBe(2);
    expect(boundaries.flatMap((event) => event.repair ?? [])).toEqual([{ index: 1, max: 1 }]);
  });

  it("有待发消息 ⇒ 验证拍红后不再返修（只落首验 1 条）", async () => {
    const { requests, verifies } = await run(1);
    expect(requests).toBe(4);
    expect(verifies, "用户在等的时候，自动返修必须让路").toBe(1);
  });

  it("验证还在执行时收到排队消息，只跑首验并交还控制权", async () => {
    const { requests, verifies, boundaries } = await run(0, true);
    expect(requests).toBe(4);
    expect(verifies).toBe(1);
    expect(boundaries.some((event) => event.repair !== undefined)).toBe(false);
  });

  it("轮界只推给实时界面，历史日志只保留原有事件", async () => {
    const { boundaries, log } = await run(0);
    expect(boundaries).toHaveLength(2);
    expect(log).not.toContainEqual(expect.objectContaining({ type: "turn_boundary" }));
  });

  it("交付检查落下失败证据期间收到排队消息，不发起补做", async () => {
    let waiting = 0;
    let requests = 0;
    const events: AgentEvent[] = [];
    await runLoop({
      workspace: process.cwd(),
      userMessage: "交付小改动",
      deliveryRepair: true,
      steering: { take: () => undefined, size: () => waiting },
      events: {
        async append(event) {
          events.push(event);
          if (event.type === "tool_result" && event.callId === DELIVERY_GUARD_CALL_ID) waiting = 1;
        },
      },
      provider: { async *stream() { requests += 1; yield { type: "assistant_message", content: "" }; } },
    });
    expect(events).toContainEqual(expect.objectContaining({ callId: DELIVERY_GUARD_CALL_ID, ok: false }));
    expect(requests).toBe(1);
  });

  it("有排队消息时保留截断事实并让下一条消息先执行", async () => {
    let requests = 0;
    const events: AgentEvent[] = [];
    await runLoop({
      workspace: process.cwd(),
      userMessage: "说明一下",
      steering: { take: () => undefined, size: () => 1 },
      events: { async append(event) { events.push(event); } },
      provider: {
        async *stream() {
          requests += 1;
          yield { type: "assistant_delta", callId: "reply", text: "先说第一部分" };
          yield { type: "turn_truncated", callId: "reply", stop_reason: "output_budget", outcome: "output_budget" };
        },
      },
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "turn_truncated" }));
    expect(requests).toBe(1);
  });
});

it("验证总额度用完后，截断续跑的新增写入不会偷偷触发第三次验证", async () => {
  let requests = 0;
  let verifies = 0;
  const log: AgentEvent[] = [];
  await expect(runLoop({
    workspace: process.cwd(),
    userMessage: "改一点并验证",
    mode: "auto",
    interactive: true,
    maxSteps: 10,
    requireGreenVerify: true,
    autoVerify: true,
    autoVerifyRepair: true,
    events: { async append(event) { log.push(event); } },
    tools: { write_file: { name: "write_file", async run() { return { ok: true, output: "written" }; } } },
    verify: { async run() {
      verifies += 1;
      if (verifies > 1) return { ok: true, results: [] };
      return { ok: false, results: [{ command: "pnpm test", ok: false, output: "FAIL", exitCode: 1 }] };
    } },
    provider: { async *stream() {
      requests += 1;
      if ([1, 2, 3, 5, 7].includes(requests)) {
        yield { type: "tool_call", id: "w" + String(requests), name: "write_file", args: { path: "a.ts" } };
      } else if (requests === 6) {
        yield { type: "turn_truncated", callId: "reply", stop_reason: "output_budget", outcome: "output_budget" };
      } else {
        yield { type: "assistant_message", content: "完成了" };
      }
    } },
  })).rejects.toBeInstanceOf(QualityGateError);
  expect(requests).toBe(8);
  expect(verifies).toBe(2);
  expect(log.filter((event) => event.type === "verify_result").map((event) => event.ok)).toEqual([false, true]);
});
