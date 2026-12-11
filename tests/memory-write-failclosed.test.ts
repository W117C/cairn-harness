// 记忆写路径的 fail-closed（2026-12-11，mem 审计 P0）。
//
// 实测（确定性，单例）：写 keep1/keep2/keep3 → 索引 3 行；chmod 000 MEMORY.md →
// writeTopic("newtopic") **无异常返回** → 索引变 1 行，三条全丢，其余 topic 全部变成孤儿正文
//（索引是唯一地图 ⇒ 注入与 RECALL 同时看不见它们）。根因是 readOrNull 把 missing 与 error
// 一起压成 null，readIndex 再把 null 折成 ""，写路径于是在「空索引」上 upsert 并整份写回。
//
// 同族第二处：appendTopic 读不到旧正文 ⇒ 把整篇正文覆盖成只有新追加那段。
// 这里钉的是「读不到必须抛」与「文件不存在仍然正常新建」两条边界。
import { describe, expect, it } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendTopic, readTopicBody, writeTopic } from "../src/agent/memory/store";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "mem-failclosed-"));
}

describe("记忆写路径：读不到不是「没有」", () => {
  it("索引读失败 ⇒ writeTopic 必须抛，且一条都不许丢", async () => {
    const dir = tempDir();
    try {
      for (const t of ["keep1", "keep2", "keep3"]) await writeTopic(dir, t, "project", "正文 " + t, "2026-12-01T00:00:00.000Z");
      const indexPath = join(dir, "MEMORY.md");
      const before = readFileSync(indexPath, "utf8");
      expect(before.split("\n").filter(Boolean)).toHaveLength(3);
      chmodSync(indexPath, 0o000);
      try {
        await expect(writeTopic(dir, "newtopic", "project", "新正文", "2026-12-02T00:00:00.000Z")).rejects.toThrow(/读取失败/);
      } finally {
        chmodSync(indexPath, 0o644);
      }
      const after = readFileSync(indexPath, "utf8");
      // 核心断言：旧的三条一条都不许少（旧实现这里只剩 1 行 newtopic）
      for (const t of ["keep1", "keep2", "keep3"]) expect(after, t + " 被静默抹掉了").toContain(t);
      expect(after, "失败的写入不该留下半成品").not.toContain("newtopic");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("正文读失败 ⇒ appendTopic 必须抛，旧正文一字不许动", async () => {
    const dir = tempDir();
    try {
      await writeTopic(dir, "topicA", "project", "旧正文：不可丢的三条约定", "2026-12-01T00:00:00.000Z");
      const block = join(dir, "topicA.md");
      // 先让读缓存失效（缓存键是 mtimeMs+size），再断读权限——否则缓存命中会把失败路径跳过去。
      const past = new Date("2026-12-01T00:00:00.000Z");
      utimesSync(block, past, past);
      chmodSync(block, 0o000);
      try {
        await expect(appendTopic(dir, "topicA", "project", "新增的一条", "2026-12-02T00:00:00.000Z")).rejects.toThrow(/读取失败/);
      } finally {
        chmodSync(block, 0o644);
      }
      const after = await readTopicBody(dir, "topicA");
      expect(after, "旧正文被覆盖了").toContain("不可丢的三条约定");
      expect(after, "失败的追加不该留下半成品").not.toContain("新增的一条");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("文件不存在仍然正常新建（missing 与 error 必须分开）", async () => {
    const dir = tempDir();
    try {
      // 全新目录：索引不存在、正文不存在 —— 两条都必须按「首次创建」处理，不许抛。
      await expect(writeTopic(dir, "first", "project", "首条", "2026-12-01T00:00:00.000Z")).resolves.toBeTruthy();
      expect(readFileSync(join(dir, "MEMORY.md"), "utf8")).toContain("first");
      await expect(appendTopic(dir, "first", "project", "第二条", "2026-12-02T00:00:00.000Z")).resolves.toBeTruthy();
      expect(await readTopicBody(dir, "first")).toContain("第二条");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
