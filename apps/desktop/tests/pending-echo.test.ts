// v4.2：用户消息先行回显的纯函数判卷。发送链路只负责调用；这里钉「谁能上屏、谁被真实事件吃掉」。
import { describe, expect, it } from "vitest";
import { clearPendingEcho, echoAsEvent, settlePendingEcho, visibleEchoes, type PendingEcho } from "../src/renderer/state/pending-echo";

const echo = (over: Partial<PendingEcho> = {}): PendingEcho => ({
  sessionId: "s1", workspace: "/ws", text: "你好", attachments: [], ts: 1, ...over,
});

describe("用户消息先行回显", () => {
  it("只显示当前会话、当前工作区的回显（同名 id 的另一棵根不许串台）", () => {
    const list = [echo(), echo({ sessionId: "s2" }), echo({ workspace: "/other" }), echo({ workspace: null })];
    expect(visibleEchoes(list, "s1", "/ws").map((e) => e.workspace)).toEqual(["/ws", null]);
    expect(visibleEchoes(list, null, "/ws")).toEqual([]);
  });

  it("回显折成 user_message：内容/时间/附件同形，带 local_echo 识别位", () => {
    const event = echoAsEvent(echo({ text: "跑测试", attachments: [{ path: "/tmp/a.png", kind: "image" } as never] })) as unknown as Record<string, unknown>;
    expect(event.type).toBe("user_message");
    expect(event.content).toBe("跑测试");
    expect(event.ts).toBe(1);
    expect(event.local_echo).toBe(true);
    expect((event.attachments as unknown[]).length).toBe(1);
  });

  it("真实 user_message 吃掉最早一枚（FIFO）；插话不吃", () => {
    const list = [echo({ text: "第一条" }), echo({ text: "第二条" })];
    expect(settlePendingEcho(list, "s1").map((e) => e.text)).toEqual(["第二条"]);
    expect(settlePendingEcho(list, "s1", "steering").map((e) => e.text)).toEqual(["第一条", "第二条"]);
  });

  it("发送失败只撤这一条，同会话的其它回显不动", () => {
    const list = [echo({ text: "A" }), echo({ text: "B" })];
    expect(clearPendingEcho(list, "s1", "A").map((e) => e.text)).toEqual(["B"]);
    expect(clearPendingEcho(list, "s1", "missing")).toHaveLength(2);
  });
});
