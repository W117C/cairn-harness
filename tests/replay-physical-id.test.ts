import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { closeAllEventLogs, createEventLog, replay, replayIncremental, type AgentEvent } from "../src/events";
import { findToolCallEventId } from "../src/agent/call-id-index";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "cairn-physical-row-")); });
afterEach(async () => {
  await closeAllEventLogs();
  await rm(root, { recursive: true, force: true });
});

const line = (event: AgentEvent): string => JSON.stringify(event) + "\n";
const first: AgentEvent = { type: "user_message", content: "first saved message" };

it("中间空白物理行须报出行号，冷读和暖缓存都不能移位", async () => {
  const path = join(root, "gap.jsonl");
  await writeFile(path, line(first) + " \t\r\n");
  expect(await replayIncremental(path)).toEqual([first]);
  await appendFile(path, line({ type: "user_message", content: "physical row 3" }));

  await expect(replay(path)).rejects.toThrow(/非尾部坏行（首在第 2 行）/u);
  await expect(replayIncremental(path)).rejects.toThrow(/非尾部坏行（首在第 2 行）/u);
});

it.each([
  ["普通空白", "\t \r\n\n"],
  ["跨读取块的 UTF-8 空白", "\u00a0".repeat(45_000) + "\n" + "\u2000".repeat(24_000) + "\n"],
])(
  "续写到末尾的%s所在行，保留此前的原始字节",
  async (_, padding) => {
    const sessions = join(root, "sessions");
    const alias = join(root, "session-link");
    await mkdir(sessions);
    await symlink(sessions, alias, "junction");
    const path = join(sessions, "padded.jsonl");
    const aliasPath = join(alias, "padded.jsonl");
    const original = line(first).trimEnd() + "\t\u00a0\r\n";
    const next: AgentEvent = { type: "user_message", content: "second saved message" };
    await writeFile(path, original + padding);
    expect(await replayIncremental(path)).toEqual([first]);
    expect(await replayIncremental(aliasPath)).toEqual([first]);

    await createEventLog(path).append(next);
    const content = await readFile(path, "utf8");
    const expected = original + line(next);
    expect(content.length).toBe(expected.length);
    expect(content).toBe(expected);
    expect(await replayIncremental(path)).toEqual([first, next]);
    expect(await replayIncremental(aliasPath)).toEqual([first, next]);
  },
);

it("已有完整尾事件时，不裁去它之前的空白行来改变编号", async () => {
  const path = join(root, "unclosed-gap.jsonl");
  const original = line(first) + "\n" + JSON.stringify({ type: "assistant_message", content: "already saved" });
  await writeFile(path, original);
  await expect(createEventLog(path).append({ type: "user_message", content: "new request" })).rejects.toThrow(/完整尾事件之前有空行/u);
  expect(await readFile(path, "utf8")).toBe(original);
});

it("清理日志尾部空行后，工具查找使用新记录的物理行号", async () => {
  const path = join(root, "padded-calls.jsonl");
  const call = (id: string): AgentEvent => ({ type: "tool_call", id, name: "read_file", args: { path: "config.txt" } });
  await writeFile(path, line(call("prior")) + "\n".repeat(30));
  expect(await findToolCallEventId(path, "prior")).toBe(1);
  await createEventLog(path).append(call("next"));
  expect((await replay(path)).map((event) => event.type === "tool_call" && event.id)).toEqual(["prior", "next"]);
  expect(await findToolCallEventId(path, "next")).toBe(2);
});

it("历史日志中已有坏行时，工具定位仍按实际行号计算", async () => {
  const path = join(root, "legacy-damaged-calls.jsonl");
  const call: AgentEvent = { type: "tool_call", id: "saved-call", name: "read_file", args: { path: "config.txt" } };
  await writeFile(path, line(first) + "旧日志中的损坏记录\n" + line(call));
  expect(await findToolCallEventId(path, call.id)).toBe(3);
  await expect(replay(path)).rejects.toThrow(/非尾部坏行/);
});
