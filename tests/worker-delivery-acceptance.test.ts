import { describe, expect, it } from "vitest";
import type { WorkerEvidence } from "../src/events";
import {
  deliveryAcceptanceFor,
  type WorkerHandle,
} from "../src/agent/orchestrator-types";

function handle(
  mode: "read" | "write",
  evidence: WorkerEvidence | undefined,
  filesChanged: string[] = ["src/a.ts"],
): WorkerHandle {
  return {
    mode,
    terminalResolved: true,
    terminalStatus: "done",
    lastResult: {
      type: "agent_result",
      agent_id: "worker-test",
      status: "done",
      summary: "done",
      artifacts: {
        report: "done",
        files_changed: filesChanged,
        ...(evidence === undefined ? {} : { verified: evidence }),
      },
      usage: { inputTokens: 1, outputTokens: 1 },
      tool_stats: {},
    },
  } as WorkerHandle;
}

describe("子代理交付验收", () => {
  it("write 有改动时四态原样上送，只有 verified 可交付", () => {
    expect(deliveryAcceptanceFor(handle("write", "verified"))).toMatchObject({
      accepted: true,
      evidence: "verified",
    });
    expect(deliveryAcceptanceFor(handle("write", "failed"))).toMatchObject({
      accepted: false,
      evidence: "failed",
    });
    expect(deliveryAcceptanceFor(handle("write", "stale"))).toMatchObject({
      accepted: false,
      evidence: "stale",
    });
    expect(deliveryAcceptanceFor(handle("write", "absent"))).toMatchObject({
      accepted: false,
      evidence: "absent",
    });
    expect(deliveryAcceptanceFor(handle("write", undefined))).toMatchObject({
      accepted: false,
      evidence: "absent",
    });
  });

  it("write 没有改动时没有待验收交付；read 咨询无需代码验证", () => {
    expect(deliveryAcceptanceFor(handle("write", undefined, []))).toEqual({ accepted: true });
    expect(deliveryAcceptanceFor(handle("write", "failed", []))).toMatchObject({
      accepted: false,
      evidence: "failed",
    });
    expect(deliveryAcceptanceFor(handle("write", "stale", []))).toMatchObject({
      accepted: false,
      evidence: "stale",
    });
    expect(deliveryAcceptanceFor(handle("read", undefined))).toEqual({ accepted: true });
  });
});
