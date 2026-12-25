import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runSessionEndDistill, userNotesFromEvents, writeUserNotes } from "../src/agent/memory/distill";
import { buildMemoryInjection } from "../src/agent/memory/inject";
import { createEventLog } from "../src/events";
import type { AgentEvent } from "../src/events";
import type { Tool } from "../src/tools/base";

let dir = "";
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = "";
});

async function workspace(): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), "memory-user-notes-"));
  return dir;
}

const rememberStub = { name: "remember", description: "", schema: {} } as unknown as Tool;

describe("用户问题与偏好的确定性沉淀", () => {
  it("从用户原话抽出偏好和问题，忽略 worker 子流", () => {
    const events: AgentEvent[] = [
      { type: "user_message", content: "以后都用蓝色，记住这个偏好" },
      { type: "assistant_message", content: "做好了" },
      { type: "user_message", content: "标题太大了，这里要改" },
      { type: "user_message", content: "以后都用红色", agent_id: "w1" } as AgentEvent,
    ];
    expect(userNotesFromEvents(events)).toEqual([
      { kind: "preference", text: "以后都用蓝色，记住这个偏好" },
      { kind: "problem", text: "标题太大了，这里要改" },
    ]);
  });

  it("会话结束后写入既有记忆，下一轮注入能读到", async () => {
    const ws = await workspace();
    const logPath = join(ws, "sess-notes.jsonl");
    const log = createEventLog(logPath);
    await log.append({ type: "user_message", content: "做一页介绍网页" });
    await log.append({ type: "assistant_message", content: "页面做好了" });
    await log.append({ type: "user_message", content: "以后标题都用蓝色，记住" });
    await log.append({ type: "user_message", content: "按钮太小了，这里要改" });
    await log.close?.();

    const outcome = await runSessionEndDistill({
      enabled: true,
      logPath,
      workspace: ws,
      provider: { async *stream() { yield { type: "assistant_message", content: "无" }; } },
      rememberTool: rememberStub,
      emit: async () => undefined,
    });
    expect(outcome.kind === "no_content" || outcome.kind === "saved").toBe(true);

    const inj = await buildMemoryInjection({ workspace: ws, globalRoot: join(ws, "global-memory") });
    expect(inj.project ?? "").toContain("[PREFERENCES]");
    expect(inj.project ?? "").toContain("以后标题都用蓝色");
    expect(inj.project ?? "").toContain("按钮太小了");
  });

  it("同一句不重复追加", async () => {
    const ws = await workspace();
    const events: AgentEvent[] = [{ type: "user_message", content: "以后都用蓝色，记住这个偏好" }];
    const first = await writeUserNotes({ events, workspace: ws, emit: async () => undefined });
    const second = await writeUserNotes({ events, workspace: ws, emit: async () => undefined });
    expect(first.written).toEqual(["preference"]);
    expect(second.written).toEqual([]);
  });
});
