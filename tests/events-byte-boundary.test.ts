// 字节边界判卷（2026-12）：`replayIncremental` 的缓存键是 (ino, **完整行字节偏移**)。
//
// 改前实现把「读一块 → 解析」写成三步：整块 `toString("utf8")` → `split("\n")` →
// 逐行 `Buffer.byteLength(rawLine, "utf8") + 1` 重算 consumed。这条式子在**字节层面不等价**：
// decode 会把非法 UTF-8 字节替换成 U+FFFD（编码 3 字节），重编码比真实字节长 ⇒ consumed 偏高
// ⇒ `cached.offset` 落到下一行中间 ⇒ 下一批读到的是「半行」⇒ 一条**完全合法**的事件被静默吞掉。
//
// 这不是构造出来的奇技，是生产里真实会出现的形状（不是「整行 JSON 坏掉」，那反而安全）：
//   * 硬杀/断电把一行写成中间截断，某个多字节字符只剩前 1~2 个字节；
//   * 文件系统掉电丢了中间一个扇区，单字节损坏；
// 只要该行其余字节仍能被 JSON.parse 接受（非法字节落在字符串字面量内就必然如此），
// 这一行**既不是坏行（不告警、不触发任何裁决）**，又让偏移静默漂移——
// 于是「事件 id = 1-based 行号」这条跨文件契约跟着失准，且两个入口给出两份历史。
//
// 本文件钉两件事：① 漂移不存在（坏字节行之后的事件一条不丢，增量 ≡ 全量）；
// ② 多字节序列在**任意字节处**被批次切开时同样一条不丢（0x0a 绝不落在多字节序列内部，
//    所以按 0x0a 边界扫完整行天然免疫这类切分）。

import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replay, replayIncremental, type AgentEvent } from "../src/events";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cairn-byte-boundary-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const contentOf = (events: readonly AgentEvent[]): (string | undefined)[] =>
  events.map((event) => (event as { content?: string }).content);

/** 一行 JSONL（含换行）的字节；`inject` 用于把原始非法字节塞进字符串字面量。 */
function jsonLine(event: Record<string, unknown>, inject?: readonly number[]): Buffer {
  const body = JSON.stringify(event);
  if (inject === undefined) return Buffer.from(body + "\n", "utf8");
  // 把非法字节塞在 content 的字符串字面量里：decode 成 U+FFFD 后 JSON.parse 仍然成功。
  const at = body.indexOf('"', body.indexOf('"content":') + '"content":'.length) + 1;
  return Buffer.concat([
    Buffer.from(body.slice(0, at), "utf8"),
    Buffer.from(inject),
    Buffer.from(body.slice(at) + "\n", "utf8"),
  ]);
}

describe("增量重放的字节偏移按 0x0a 边界推进（不随 decode 后的字符长度漂移）", () => {
  it("含非法 UTF-8 字节的行之后：合法事件不得被静默吞掉，增量与全量必须同一份历史", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const logPath = join(dir, "events.jsonl");
      const line1 = jsonLine({ type: "user_message", content: "甲", ts: 1 });
      // 只有一个 0xff：decode 后是 1 个 U+FFFD（3 字节）⇒ 重算长度比真实字节多 2。
      const line2 = jsonLine({ type: "user_message", content: "", ts: 2 }, [0xff]);
      const line3 = jsonLine({ type: "assistant_message", content: "丙", ts: 3 });

      // 漂移量 = 2 字节；第一批只落 line3 的头 2 字节，正好把这 2 字节吸收进文件大小，
      // 于是 cached.offset 停在 EOF（而不是越过它 → 那样会触发「退化成全量重建」把 bug 掩盖掉）。
      const drift = Buffer.byteLength("�", "utf8") - 1;
      expect(drift).toBe(2);
      await writeFile(logPath, Buffer.concat([line1, line2, line3.subarray(0, drift)]), "utf8");

      // ① 首访走全量重建分支：两行都 parse 得开（第 2 行不是坏行），历史 = 2 条。
      const primed = await replayIncremental(logPath);
      expect(contentOf(primed)).toEqual(["甲", "\uFFFD"]);
      expect(contentOf(await replay(logPath))).toEqual(contentOf(primed)); // 此刻两入口一致

      // ② 收尾 line3 的其余字节：此后只走增量分支。
      await appendFile(logPath, line3.subarray(drift));

      // 全量入口一直是 3 条（3 行都是合法事件）。
      expect(contentOf(await replay(logPath))).toEqual(["甲", "\uFFFD", "丙"]);

      // 增量入口：改前 offset 漂到 line3 中间 ⇒ 读到半行 `type":"assistant_message",…}`
      // ⇒ 判成「尾部坏行」静默跳过 ⇒ 只剩 2 条，而且没有任何告警之外的声响。
      const incremental = await replayIncremental(logPath);
      expect(contentOf(incremental)).toEqual(["甲", "\uFFFD", "丙"]);
      expect(incremental).toEqual(await replay(logPath));
    } finally {
      warn.mockRestore();
    }
  });

  it("多字节 UTF-8 在任意字节处被批次切开：一条事件都不丢、顺序不变", async () => {
    const logPath = join(dir, "events.jsonl");
    const expected = [
      "中文内容：反重力与内核加固",
      "emoji 🧗‍♀️🚀 混排",
      "尾部单字：尾",
    ];
    const payload = Buffer.from(
      expected
        .map((content, index) => {
          const type = index % 2 === 0 ? "user_message" : "assistant_message";
          return JSON.stringify({ type, content, ts: index + 1 }) + "\n";
        })
        .join(""),
      "utf8",
    );
    await writeFile(logPath, Buffer.alloc(0));

    // 逐字节喂：切点必然落在多字节序列内部（0x0a 是单字节，永远切不到它）。
    let previous = 0;
    for (let end = 1; end <= payload.length; end++) {
      await appendFile(logPath, payload.subarray(end - 1, end));
      const incremental = await replayIncremental(logPath);
      // 每轮都必须是「全量历史的严格前缀」：不许重复、不许乱序、不许凭空多出事件。
      expect(contentOf(incremental)).toEqual(expected.slice(0, incremental.length));
      expect(incremental.length).toBeGreaterThanOrEqual(previous);
      previous = incremental.length;
    }

    expect(previous).toBe(expected.length);
    expect(await replayIncremental(logPath)).toEqual(await replay(logPath));
  });
});
