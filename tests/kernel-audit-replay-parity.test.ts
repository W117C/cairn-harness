// 内核审计 A：事件存储层的「两个入口必须给同一个裁决」。
//
// `src/events/log.ts` 自己写着这条纪律（log.ts 的 midBadLineError 注释）：
// 「replay 与 replayIncremental 必须给同一个裁决——否则同一份损坏文件在全量入口炸、
// 在增量入口静默产出错位投影（id=行号契约只在一条入口成立）」。
// `tests/events.test.ts` 已有「replayIncremental 与 replay 同判」一节钉**坏行**那一族，
// 但**完整尾记录缺换行**这一族此前没人钉：全量入口按「完整记录」收它，
// 增量入口把文件末尾那段直接丢掉 ⇒ 同一份文件，两个入口给出两份历史。
//
// 为什么这不是纯理论：`replayIncremental` 是主会话装配（src/agent/session-provider.ts
// 的 assemble）与旁路问答（src/agent/sidechat.ts）的读入口，
// 而压缩面（src/main/compact-and-report.ts）走 `replay`。
// 两边对「这条会话有第 2 条事件」这件事给出不同答案时，
// 压缩按全量算摘除集、模型按增量看历史 ⇒ 摘除集与模型可见面对不上。
import { describe, expect, it } from "vitest";
import { appendFile, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replay, replayIncremental } from "../src/events";

const user = (content: string): Record<string, unknown> => ({ type: "user_message", content });
const assistant = (content: string): Record<string, unknown> => ({ type: "assistant_message", content });

async function logFile(name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "cairn-kernel-audit-replay-"));
  return join(dir, name);
}

describe("内核审计 A：replay 与 replayIncremental 同判", () => {
  it("末尾是完整记录但缺换行时，增量入口不得把它丢掉（全量入口算它一条）", async () => {
    const logPath = await logFile("events.jsonl");
    // 缺最后一个换行：`repairPartialTail` 认它是「完整尾事件缺少换行」（保留，只补换行），
    // 所以它是**一条合法事件**，不是坏行。
    await writeFile(logPath, JSON.stringify(user("一")) + "\n" + JSON.stringify(assistant("二")), "utf8");

    const full = await replay(logPath);
    const incremental = await replayIncremental(logPath);

    expect(full).toHaveLength(2);
    expect(incremental).toEqual(full);
  });

  it("尾记录后来补上换行并接上新事件时，不得重复计数", async () => {
    const logPath = await logFile("events.jsonl");
    await writeFile(logPath, JSON.stringify(user("一")) + "\n" + JSON.stringify(assistant("二")), "utf8");
    expect(await replayIncremental(logPath)).toHaveLength(2);

    // 写方把换行补上，再接一条新事件。
    await appendFile(logPath, "\n" + JSON.stringify(user("三")) + "\n", "utf8");

    const incremental = await replayIncremental(logPath);
    expect(incremental).toHaveLength(3);
    expect(incremental.map((e) => (e as { content?: string }).content)).toEqual(["一", "二", "三"]);
    expect(incremental).toEqual(await replay(logPath));
  });

  it("半写尾行（不完整）仍然只是尾坏：两个入口都不收它，也都不炸", async () => {
    const logPath = await logFile("events.jsonl");
    await writeFile(logPath, JSON.stringify(user("一")) + "\n" + '{"type":"user_mess', "utf8");

    expect(await replay(logPath)).toHaveLength(1);
    expect(await replayIncremental(logPath)).toEqual(await replay(logPath));
  });
});
