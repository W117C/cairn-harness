import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { Orchestrator } from "../src/agent/orchestrator";
import type { WorkerModel } from "../src/agent/worker-model";
import type { AgentEvent } from "../src/events";
import type { GlmMessage } from "../src/providers/glm";

it("子代理读图后只在下一次模型请求发送图片，并且不把图片载荷写入事件", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "worker-read-image-"));
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1cAAAAASUVORK5CYII=";
  const url = "data:image/png;base64," + image;
  const logPath = join(workspace, "session.jsonl");
  const requests: GlmMessage[][] = [];
  const events: AgentEvent[] = [];
  try {
    await writeFile(join(workspace, "sample.png"), Buffer.from(image, "base64"));
    await writeFile(logPath, "");
    const model: WorkerModel = async function* (messages, tools) {
      requests.push(messages);
      if (requests.length === 1) {
        expect(tools.some((tool) => tool.function.name === "read_image")).toBe(true);
        yield { type: "tool_call", id: "image", name: "read_image", args: { path: "sample.png" } };
      } else if (requests.length === 2) {
        yield { type: "tool_call", id: "calc", name: "calc", args: { expression: "1+1" } };
      } else {
        yield { type: "assistant_message", content: "## 结论\n完成。\n## 证据路径\nsample.png\n## 风险\n低。\n## 未决问题\n无。" };
      }
    };
    const orch = new Orchestrator({
      workspace,
      logPath,
      parentMode: "default",
      emit: async (event) => { events.push(event); },
      modelFor: () => model,
    });
    expect((await orch.spawn({ mode: "read", task: "查看 sample.png" }, { callId: "spawn" })).ok).toBe(true);
    await vi.waitFor(() => expect(events.some((event) => event.type === "agent_result")).toBe(true));
    expect(events.find((event) => event.type === "tool_result" && event.callId === "image")).toMatchObject({ ok: true });
    expect(requests.map((messages) => messages.flatMap((message) => message.contentParts ?? []))).toEqual([
      [], [{ type: "image", dataUrl: url }], [],
    ]);
    expect(requests[1]?.at(-1)).toMatchObject({ role: "user" });
    expect(JSON.stringify(events)).not.toContain(image);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
