import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../src/events";
import type { ContextMessage } from "../src/agent/context";
import {
  assemblyChars,
  atomicUnits,
  calibrateFactor,
  DEFAULT_COMPACTION_CONFIG,
  keepFirstSet,
  selectCut,
  selectMicroPrune,
} from "../src/agent/compaction";
import {
  bindTailAbort,
  registerSessionTailWork,
  waitForSessionTailWork,
} from "../src/main/session-tail";

describe("Phase 1 · tail abort listener hygiene & compaction memoization", () => {
  it("bindTailAbort 透传中断并在 detach 后彻底解绑，反复挂载不泄漏监听", () => {
    const parent = new AbortController();
    let attached = 0;
    const origAdd = parent.signal.addEventListener.bind(parent.signal);
    const origRemove = parent.signal.removeEventListener.bind(parent.signal);
    const addSpy = vi.spyOn(parent.signal, "addEventListener").mockImplementation((...args) => {
      attached += 1;
      return origAdd(...args);
    });
    const removeSpy = vi.spyOn(parent.signal, "removeEventListener").mockImplementation((...args) => {
      attached -= 1;
      return origRemove(...args);
    });

    for (let i = 0; i < 50; i++) {
      const { tailAbort, detach } = bindTailAbort(parent.signal);
      expect(tailAbort.signal.aborted).toBe(false);
      detach();
    }
    expect(attached).toBe(0);
    expect(addSpy).toHaveBeenCalledTimes(50);
    expect(removeSpy).toHaveBeenCalledTimes(50);

    const active = bindTailAbort(parent.signal);
    parent.abort("session-stop");
    expect(active.tailAbort.signal.aborted).toBe(true);
    expect(active.tailAbort.signal.reason).toBe("session-stop");
    active.detach();

    const preAborted = bindTailAbort(parent.signal);
    expect(preAborted.tailAbort.signal.aborted).toBe(true);
    expect(preAborted.tailAbort.signal.reason).toBe("session-stop");
    preAborted.detach();
  });

  it("registerSessionTailWork 链上尾工拒绝后仍能 settle 并自动清理", async () => {
    const logPath = "/tmp/phase1-tail-settle-test.jsonl";
    const ctrl = new AbortController();
    registerSessionTailWork(logPath, Promise.reject(new Error("boom")), (r) => ctrl.abort(r));
    await expect(waitForSessionTailWork(logPath)).resolves.toBeUndefined();
  });

  it("eventChars / assemblyChars / calibrateFactor 缓存复用且结果与克隆突变隔离", () => {
    let eventJsonCalls = 0;
    let argsJsonCalls = 0;
    let msgJsonCalls = 0;

    const events: AgentEvent[] = [
      { type: "user_message", content: "优化核心模块性能" },
    ];
    for (let i = 0; i < 40; i++) {
      const id = `call-${i}`;
      const args: Record<string, unknown> = { path: `src/f${i}.ts`, content: "x".repeat(400) };
      if (i === 0) {
        Object.defineProperty(args, "toJSON", {
          enumerable: false,
          value: () => {
            argsJsonCalls += 1;
            return { path: `src/f${i}.ts`, content: "x".repeat(400) };
          },
        });
      }
      const callEvent: AgentEvent = { type: "tool_call", id, name: "write_file", args };
      if (i === 1) {
        Object.defineProperty(callEvent, "toJSON", {
          enumerable: false,
          value: () => {
            eventJsonCalls += 1;
            return { type: "tool_call", id, name: "write_file", args };
          },
        });
      }
      events.push(
        callEvent,
        { type: "tool_result", callId: id, ok: true, output: "y".repeat(600) },
      );
    }
    events.push(
      { type: "assistant_message", content: "已完成" },
      { type: "usage", inputTokens: 1200, outputTokens: 200 },
      { type: "user_message", content: "继续检查回归" },
    );

    const units = atomicUnits(events);
    const keepFirst = keepFirstSet(events);
    const factor1 = calibrateFactor(events);
    const factor2 = calibrateFactor(events);
    expect(factor2).toBe(factor1);
    expect(argsJsonCalls).toBe(1);

    const ctx = {
      availableTokens: 6000,
      factor: factor1,
      keepFirst,
      excluded: new Set<number>(),
      lastUserMsgId: events.length,
      units,
    };
    const cut1 = selectCut(events, DEFAULT_COMPACTION_CONFIG, ctx);
    const cut2 = selectCut(events, DEFAULT_COMPACTION_CONFIG, ctx);
    const micro1 = selectMicroPrune(events, DEFAULT_COMPACTION_CONFIG, ctx, 12_000);
    const micro2 = selectMicroPrune(events, DEFAULT_COMPACTION_CONFIG, ctx, 12_000);
    expect(cut2).toEqual(cut1);
    expect(micro2).toEqual(micro1);
    expect(eventJsonCalls).toBe(1);

    const messages: ContextMessage[] = [{ role: "user", content: "hello".repeat(50) }];
    Object.defineProperty(messages[0], "toJSON", {
      enumerable: false,
      value: () => {
        msgJsonCalls += 1;
        return { role: "user", content: "hello".repeat(50) };
      },
    });
    const c1 = assemblyChars(messages);
    const c2 = assemblyChars(messages);
    expect(c2).toBe(c1);
    expect(msgJsonCalls).toBe(1);

    // 克隆替换后产生新引用，不误命中旧缓存
    const clonedMsg: ContextMessage = { role: "user", content: "short" };
    expect(assemblyChars([clonedMsg])).toBe(JSON.stringify(clonedMsg).length);
  });
});
