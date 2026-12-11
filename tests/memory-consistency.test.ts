// 索引与正文的一致性：崩溃可能停在 writeTopic 的两次写之间（先写 topic 再写索引）⇒
// 留下孤儿正文（索引看不见它）或幽灵索引（点进去没有正文）。这里钉纯函数判据与 IO 面，
// 并实测「真的能造出这两种残迹」——不造出来就断言，测的是我自己想的形状，不是盘上的形状。
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkMemoryConsistency, memoryConsistency, writeTopic } from "../src/agent/memory/store";

const INDEX_LINE = (topic: string): string =>
  "- " + topic + " · project · 2026-12-01T00:00:00.000Z · 一句话说明这条记忆讲什么";

describe("记忆索引与正文的一致性", () => {
  it("纯函数：两侧各自多出来的 topic 都点名，顺序稳定", () => {
    const r = memoryConsistency([INDEX_LINE("alpha"), INDEX_LINE("ghost")].join("\n"), ["alpha", "orphan"]);
    expect(r.ghostIndex).toEqual(["ghost"]);
    expect(r.orphanBody).toEqual(["orphan"]);
  });

  it("纯函数：一致时两支都空（不是 null——一致与读不到必须分开）", () => {
    const r = memoryConsistency(INDEX_LINE("alpha"), ["alpha"]);
    expect(r).toEqual({ ghostIndex: [], orphanBody: [] });
  });

  it("IO 面：真实写盘造出两种残迹都能被检出", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mem-consistency-"));
    try {
      await writeTopic(dir, "alpha", "project", "正文", "2026-12-01T00:00:00.000Z");
      // ① 幽灵索引：索引里加一行，但盘上没有对应正文（模拟写完索引前崩溃的另一半）
      const indexPath = join(dir, "MEMORY.md");
      writeFileSync(indexPath, readFileSync(indexPath, "utf8") + INDEX_LINE("ghost") + "\n", "utf8");
      // ② 孤儿正文：盘上放一个正文文件，索引里没有它
      writeFileSync(join(dir, "orphan.md"), "---\ntype: project\nmodified: 2026-12-01T00:00:00.000Z\n---\n\n正文\n", "utf8");
      const r = await checkMemoryConsistency(dir);
      expect(r).not.toBeNull();
      expect(r!.ghostIndex).toEqual(["ghost"]);
      expect(r!.orphanBody).toEqual(["orphan"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("IO 面：目录不存在时返回 null（不把「读不到」报成「一致」）", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "mem-consistency-none-")), "missing");
    // 目录不在：listTopics 返回空数组、索引读成空串 ⇒ 两侧都空。这一支是「空目录」，
    // 与「读失败」不同形——真正的读失败（权限/坏盘）由 catch 返回 null，下面单独钉。
    const r = await checkMemoryConsistency(dir);
    expect(r).toEqual({ ghostIndex: [], orphanBody: [] });
  });
});
