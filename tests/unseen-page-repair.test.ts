/** 网页写完却没看：标准档也要再要一轮，让模型用 render_image 看过再收尾。 */
import { describe, expect, it } from "vitest";
import { runLoop } from "../src/agent/loop";
import { DELIVERY_GUARD_CALL_ID, UNSEEN_PAGE_DELIVERY } from "../src/agent/delivery-guard";
import type { AgentEvent } from "../src/events";
import type { ModelOutput } from "../src/providers";

async function run(script: ModelOutput[][]): Promise<{ events: AgentEvent[]; requests: number; prompts: string[] }> {
  const events: AgentEvent[] = [];
  let requests = 0;
  const prompts: string[] = [];
  await runLoop({
    workspace: "/tmp",
    userMessage: "做一页介绍自己的网页，我叫周宁",
    mode: "auto",
    interactive: true,
    maxSteps: 6,
    events: { async append(event) { events.push(event); } },
    tools: {
      write_file: {
        name: "write_file",
        async run() { return { ok: true, output: "已写入", change: "created" as const }; },
      },
      render_image: {
        name: "render_image",
        async run() { return { ok: true, output: "已渲染" }; },
      },
    } as never,
    provider: {
      async *stream(messages) {
        requests += 1;
        prompts.push(messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n"));
        const turn = script[requests - 1] ?? [{ type: "assistant_message", content: "收工" }];
        for (const out of turn) yield out;
      },
    },
  });
  return { events, requests, prompts };
}

describe("网页没看就收尾", () => {
  it("写了页面却没渲染 ⇒ 落红并再要一轮，看过之后收束", async () => {
    const { events, requests, prompts } = await run([
      [{ type: "tool_call", id: "w1", name: "write_file", args: { path: "index.html" } }],
      [{ type: "assistant_message", content: "做好了" }],
      [{ type: "tool_call", id: "r1", name: "render_image", args: { path: "index.html" } }],
      [{ type: "assistant_message", content: "看过了，称呼是周宁" }],
    ]);
    expect(requests).toBe(4);
    expect(prompts[2]).toContain(UNSEEN_PAGE_DELIVERY);
    expect(events.filter((e) => e.type === "tool_result" && e.callId === DELIVERY_GUARD_CALL_ID)).toHaveLength(1);
    expect(events.some((e) => e.type === "tool_call" && e.name === "render_image")).toBe(true);
  });

  it("返修那一轮仍不渲染 ⇒ 只多要一轮就收束", async () => {
    const { events, requests } = await run([
      [{ type: "tool_call", id: "w1", name: "write_file", args: { path: "index.html" } }],
      [{ type: "assistant_message", content: "做好了" }],
      [{ type: "assistant_message", content: "我不看" }],
    ]);
    expect(requests).toBe(3);
    expect(events.filter((e) => e.type === "tool_result" && e.callId === DELIVERY_GUARD_CALL_ID)).toHaveLength(1);
  });

  it("已经渲染过 ⇒ 不多要一轮", async () => {
    const { requests, events } = await run([
      [{ type: "tool_call", id: "w1", name: "write_file", args: { path: "index.html" } }],
      [{ type: "tool_call", id: "r1", name: "render_image", args: { path: "index.html" } }],
      [{ type: "assistant_message", content: "看过了" }],
    ]);
    expect(requests).toBe(3);
    expect(events.some((e) => e.type === "tool_result" && e.callId === DELIVERY_GUARD_CALL_ID)).toBe(false);
  });
});
