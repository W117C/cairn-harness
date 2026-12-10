import { PassThrough } from "node:stream";
import { request as httpRequest } from "node:http";
import { describe, expect, it } from "vitest";
import type { AgentRecord, AgentRuntime } from "../src/agent/runtime-types";
import { A2A_PROTOCOL_VERSION, createA2AHandler } from "../src/interop/a2a";
import { serveA2AHttp } from "../src/interop/a2a-http";
import { toAcpUpdates } from "../src/interop/acp";
import { serveAcpStdio } from "../src/interop/acp-stdio";
import { toClientEvents, type AgentClientV1 } from "../src/interop/sdk";
import { createAcpAskGate } from "../src/main/interop-acp-ask-gate";

function fakeA2ARuntime(): AgentRuntime & { setStatus(id: string, status: AgentRecord["status"], summary?: string): void } {
  const records = new Map<string, AgentRecord>();
  const runtime: AgentRuntime & { setStatus(id: string, status: AgentRecord["status"], summary?: string): void } = {
    async spawn(spec) {
      const id = spec.threadId ?? "task-1";
      const record: AgentRecord = {
        id,
        workspace: "/tmp/ws",
        sessionId: "s-" + id,
        task: spec.task,
        mode: spec.mode,
        status: "running",
        runIds: ["r-1"],
        currentRunId: "r-1",
        ...(spec.fence ? { fence: spec.fence } : {}),
        createdAt: 1,
        updatedAt: 1,
        usage: { inputTokens: 0, outputTokens: 0 },
      };
      records.set(id, record);
      return record;
    },
    async send(id, msg) {
      return { ok: true, threadId: id, runId: "r-1", messageId: msg.id, duplicate: false };
    },
    async wait(ids) {
      return {
        rows: ids.map((id) => records.get(id)).filter((r): r is AgentRecord => r !== undefined),
        timedOut: [],
        unknown: ids.filter((id) => !records.has(id)),
      };
    },
    async resume(id) {
      return records.get(id)!;
    },
    async close(id) {
      return { ok: true, threadId: id, duplicate: false };
    },
    async list() {
      return [...records.values()];
    },
    async cancel(ids) {
      return ids.map((id) => ({ ok: true, threadId: id, duplicate: false }));
    },
    setStatus(id, status, summary) {
      const r = records.get(id);
      if (r) {
        r.status = status;
        if (summary !== undefined) r.summary = summary;
      }
    },
  };
  return runtime;
}

describe("ACP/A2A/SDK 跨协议加固", () => {
  it("SDK 与 ACP 仅透传 session_meta_update 的数字 segment/segment_reason 并脱敏密钥", () => {
    const secret = "sk-" + "b".repeat(24);
    const segmentEvents = toClientEvents(
      { type: "session_meta_update", patch: { segment: "3", segment_reason: "compaction " + secret, member: "worker-1" } },
      { sessionId: "s1", runId: "r1", ts: 10 },
    );
    expect(segmentEvents).toHaveLength(1);
    expect(segmentEvents[0]).toMatchObject({ type: "session.segment", sessionId: "s1", runId: "r1", segment: 3 });
    expect(JSON.stringify(segmentEvents[0])).not.toContain(secret);

    const updates = toAcpUpdates(segmentEvents[0]!, { sawDelta: false });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.update).toMatchObject({ sessionUpdate: "session_segment", segment: 3 });

    // 非 segment 元数据继续保持内部不可见
    expect(toClientEvents({ type: "session_meta_update", patch: { member: "worker-1", round: "2" } }, { sessionId: "s1", runId: "r1", ts: 11 })).toEqual([]);
  });

  it("A2A SSE 客户端中途断开立即中止 stream poll 信号，不空耗至 deadline", async () => {
    const runtime = fakeA2ARuntime();
    const handler = createA2AHandler({ runtime, streamPollMs: 50, streamDeadlineMs: 10_000 });
    let observedSignal: AbortSignal | undefined;
    let streamExited = false;
    const origStream = handler.messageStream!;
    handler.messageStream = async function* (params, opts) {
      observedSignal = opts?.signal;
      try {
        yield* origStream(params, opts);
      } finally {
        streamExited = true;
      }
    };
    const server = await serveA2AHttp({ handler });
    try {
      const url = new URL(server.url);
      await new Promise<void>((resolve, reject) => {
        const req = httpRequest({
          hostname: url.hostname,
          port: url.port,
          path: "/",
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream" },
        }, (res) => {
          res.once("data", () => {
            req.destroy();
            resolve();
          });
        });
        req.on("error", reject);
        req.end(JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "message/stream",
          params: { message: { role: "user", messageId: "m1", taskId: "stream-abort", parts: [{ kind: "text", text: "wait" }] } },
        }));
      });
      await new Promise((r) => setTimeout(r, 40));
      expect(observedSignal?.aborted).toBe(true);
      expect(streamExited).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("A2A messageSend/messageStream 校验可选 fence 且 strictMessageIdContent 拒绝同 id 改写正文", async () => {
    const runtime = fakeA2ARuntime();
    const a2a = createA2AHandler({ runtime, strictMessageIdContent: true });
    const first = await a2a.messageSend({
      message: { role: "user", messageId: "m1", taskId: "t-strict", parts: [{ kind: "text", text: "original" }] },
    });
    const same = await a2a.messageSend({
      message: { role: "user", messageId: "m1", taskId: "t-strict", parts: [{ kind: "text", text: "original" }] },
      metadata: { protocolVersion: A2A_PROTOCOL_VERSION, fence: first.metadata.fence },
    });
    expect(same.id).toBe("t-strict");

    await expect(a2a.messageSend({
      message: { role: "user", messageId: "m1", taskId: "t-strict", parts: [{ kind: "text", text: "tampered" }] },
    })).rejects.toThrow(/different content/);

    await expect(a2a.messageSend({
      message: { role: "user", messageId: "m2", taskId: "t-strict", parts: [{ kind: "text", text: "follow up" }] },
      metadata: { protocolVersion: A2A_PROTOCOL_VERSION, fence: "stale-fence" },
    })).rejects.toThrow(/stale fence/);
  });

  it("acp-stdio 在 output 流提前关闭时立即 fail-closed 拒收待决出站请求，且 AskGate 透传 timeoutMs", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let resolveReady!: (t: { request: (m: string, p: unknown, o?: { timeoutMs?: number }) => Promise<unknown> }) => void;
    const ready = new Promise<{ request: (m: string, p: unknown, o?: { timeoutMs?: number }) => Promise<unknown> }>((r) => {
      resolveReady = r;
    });
    const served = serveAcpStdio({
      client: {} as AgentClientV1,
      input,
      output,
      attach: (t) => resolveReady(t),
    });
    const transport = await ready;
    const pending = transport.request("session/request_permission", {}, { timeoutMs: 30_000 });
    // 先等出站帧写入 PassThrough，再模拟对端输出流关闭
    await new Promise((r) => setTimeout(r, 10));
    output.destroy();
    await expect(pending).rejects.toThrow(/transport output/);
    input.end();
    await served;

    // 写入阶段遇到已销毁输出流也会立即 reject 而不悬停
    const input2 = new PassThrough();
    const output2 = new PassThrough();
    let resolveReady2!: (t: { request: (m: string, p: unknown, o?: { timeoutMs?: number }) => Promise<unknown> }) => void;
    const ready2 = new Promise<{ request: (m: string, p: unknown, o?: { timeoutMs?: number }) => Promise<unknown> }>((r) => {
      resolveReady2 = r;
    });
    const served2 = serveAcpStdio({
      client: {} as AgentClientV1,
      input: input2,
      output: output2,
      attach: (t) => resolveReady2(t),
    });
    const transport2 = await ready2;
    output2.destroy();
    await expect(transport2.request("session/request_permission", {}, { timeoutMs: 30_000 })).rejects.toThrow(/transport output/);
    input2.end();
    await expect(served2).rejects.toThrow(/transport output/);

    let seenTimeout: number | undefined;
    const gate = createAcpAskGate({
      timeoutMs: 1234,
      send: async (_m, _p, opts) => {
        seenTimeout = opts?.timeoutMs;
        return { outcome: { outcome: "selected", optionId: "allow_once" } };
      },
    });
    const decision = await gate.request("write_file", { path: "x.txt", content: "ok" });
    expect(decision).toMatchObject({ outcome: "approved", scope: "once" });
    expect(seenTimeout).toBe(1234);
  });
});
