// M7 consolidate.ts + store.ts 强度账/索引读侧的判卷面：
// · 巩固 canary（新契约）：正文逐字不变；健康目录索引逐字不变；有残迹时只在 MEMORY.md 里
//   删幽灵行/补孤儿行（崩溃残迹确定性修复），正文不碰；
// · 衰减/休眠落账语义、陈账清理、损坏账本按空账继续；
// · 查重（同 type + 词集 Jaccard）与「合并条子」的措辞口径（只指 remember op=replace）。
import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  INDEX_MAX_LINES,
  MEMORY_INDEX,
  MEMORY_STATS_FILE,
  checkMemoryConsistency,
  indexLine,
  listTopics,
  parseIndex,
  parseIndexLine,
  deleteTopic,
  readStats,
  readTopicBody,
  updateStats,
  writeStats,
  writeTopic,
} from "../src/agent/memory/store";
import {
  DUPLICATE_JACCARD_MIN,
  consolidateMemoryDir,
  consolidationDigest,
} from "../src/agent/memory/consolidate";
import { appendTopic } from "../src/agent/memory/store";
import { anonymousMemoryPrincipal, memberMemoryPrincipal } from "../src/agent/memory/principal";
import { decayStrength } from "../src/agent/memory/strength";

const NOW = "2026-10-25T00:00:00.000Z";

async function freshDir(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "dsh-m7-"));
}

describe("store：索引读侧与强度账 IO", () => {
  it("parseIndexLine 与 indexLine 往返；digest 含「·」也不劈开（最后一段整段归 digest）", () => {
    const line = indexLine("deploy-policy", "project", NOW, "部署策略 · 超时阈值");
    const parsed = parseIndexLine(line);
    expect(parsed).toEqual({ topic: "deploy-policy", type: "project", modified: NOW, digest: "部署策略 · 超时阈值" });
  });
  it("parseIndex 只收认得出的行，非索引行不进条目表", () => {
    const raw = ["# 标题", "- topic-a · project · 2026-10-25T00:00:00.000Z · 摘要", "杂行"].join("\n");
    expect(parseIndex(raw).map((e) => e.topic)).toEqual(["topic-a"]);
  });
  it("readStats/writeStats 往返；缺失 = 空账；损坏 = onCorrupt + 空账（fail-visible 继续）", async () => {
    const dir = await freshDir();
    try {
      expect(await readStats(dir)).toEqual({});
      await writeStats(dir, { t: { topic: "t", hits: 2, lastRetrieved: NOW, strength: 0.5, dormant: true } });
      const back = await readStats(dir);
      expect(back["t"]).toEqual({ topic: "t", hits: 2, lastRetrieved: NOW, strength: 0.5, dormant: true });
      await rm(join(dir, MEMORY_STATS_FILE));
      await mkdir(dir, { recursive: true });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(join(dir, MEMORY_STATS_FILE), "{oops", "utf8");
      const warns: string[] = [];
      const empty = await readStats(dir, (w) => warns.push(w));
      expect(empty).toEqual({});
      expect(warns.length).toBe(1);
      expect(warns[0]).toContain("损坏");
      // 损坏时的承诺是「只丢命中计数，正文不受影响」——这是 fail-visible 的边界，必须逐字有观测者。
      expect(warns[0]).toContain("记忆正文不受影响");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("updateStats：next=null 一个字节都不写；next 非空落盘", async () => {
    const dir = await freshDir();
    try {
      await writeStats(dir, { a: { topic: "a", hits: 1, lastRetrieved: NOW, strength: 1 } });
      const before = await readFile(join(dir, MEMORY_STATS_FILE), "utf8");
      await updateStats(dir, async () => ({ value: 1, next: null }));
      expect(await readFile(join(dir, MEMORY_STATS_FILE), "utf8")).toBe(before);
      const v = await updateStats(dir, async (stats) => {
        stats["b"] = { topic: "b", hits: 1, lastRetrieved: NOW, strength: 1 };
        return { value: stats["b"]!.hits, next: stats };
      });
      expect(v).toBe(1);
      expect((await readStats(dir))["b"]).toBeDefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("consolidateMemoryDir（睡眠 pass）", () => {
  it("新建账：强度 1、锚点取 modified；正文与索引 canary 逐字不变", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "young-one", "project", "年轻条目正文", NOW);
      const beforeIndex = await readFile(join(dir, MEMORY_INDEX), "utf8");
      const beforeBody = await readTopicBody(dir, "young-one");
      const report = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(report.topics).toBe(1);
      expect(report.tracked).toBe(1);
      expect(report.dormantMarked).toEqual([]);
      const stats = await readStats(dir);
      expect(stats["young-one"]).toEqual({ topic: "young-one", hits: 0, lastRetrieved: NOW, strength: 1 });
      // 巩固绝不触碰用户可见文件（正文/索引 canary）。
      expect(await readFile(join(dir, MEMORY_INDEX), "utf8")).toBe(beforeIndex);
      expect(await readTopicBody(dir, "young-one")).toBe(beforeBody);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("强度按锚点惰性衰减：巩固不写回衰减值（同一段天数不许在账上重复计）", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "stale", "project", "旧条目正文", "2026-09-25T00:00:00.000Z");
      await writeStats(dir, {
        stale: { topic: "stale", hits: 1, lastRetrieved: "2026-09-25T00:00:00.000Z", strength: 0.8 },
      });
      const first = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(first.decayed).toBe(1);
      const once = await readStats(dir);
      // 账上仍是锚点时刻的值；当前强度由读者按 now 惰性算。
      expect(once["stale"]!.strength).toBe(0.8);
      expect(decayStrength(once["stale"]!.strength, once["stale"]!.lastRetrieved, NOW)).toBeLessThan(0.8);
      await consolidateMemoryDir({ dir, nowISO: NOW });
      const twice = await readStats(dir);
      // 同一锚点、同一 now：再巩固一次不改变账上值，也不叠加半衰期。
      expect(twice["stale"]!.strength).toBe(0.8);
      expect(twice["stale"]!.lastRetrieved).toBe("2026-09-25T00:00:00.000Z");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("重写/追加过的休眠条目在巩固时被唤醒（modified 新于检索锚）", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "revived", "project", "新证据写进来了", NOW);
      await writeStats(dir, {
        revived: { topic: "revived", hits: 2, lastRetrieved: "2020-01-01T00:00:00.000Z", strength: 0.01, dormant: true },
      });
      await consolidateMemoryDir({ dir, nowISO: NOW });
      const stats = await readStats(dir);
      expect(stats["revived"]!.dormant).toBeUndefined();
      expect(stats["revived"]!.lastRetrieved).toBe(NOW);
      expect(stats["revived"]!.strength).toBeGreaterThanOrEqual(0.3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("又弱又久没用过的条目被标休眠；近期命中的不标", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "old-weak", "project", "老旧条目", "2026-01-01T00:00:00.000Z");
      await writeTopic(dir, "old-but-hit", "project", "近期命中条目", "2026-01-01T00:00:00.000Z");
      // 预置账：两者都放了 300 天，但 old-but-hit 的锚点在昨天（近期命中过 ⇒ 衰减锚点新）。
      await writeStats(dir, {
        "old-weak": { topic: "old-weak", hits: 1, lastRetrieved: "2026-01-01T00:00:00.000Z", strength: 0.05 },
        "old-but-hit": { topic: "old-but-hit", hits: 4, lastRetrieved: "2026-10-24T00:00:00.000Z", strength: 0.9 },
      });
      const report = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(report.dormantMarked).toEqual(["old-weak"]);
      const stats = await readStats(dir);
      expect(stats["old-weak"]!.dormant).toBe(true);
      expect(stats["old-but-hit"]!.dormant).toBeUndefined();
      // 已休眠的再跑一遍不重复计（幂等）。
      const again = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(again.dormantMarked).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("append 后索引摘要带上新事实（尾部追加不再只在正文里看不见）", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "deploy-conventions", "project", "部署发布约定", NOW);
      await appendTopic(dir, "deploy-conventions", "project", "冷启动预热需要 45 秒", "2026-10-26T00:00:00.000Z");
      const index = await readFile(join(dir, MEMORY_INDEX), "utf8");
      expect(index).toContain("冷启动预热需要 45 秒");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("删除 topic 同时清统计账（否则同名重建继承 dormant，新内容不可召回）", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "gone", "project", "旧内容", NOW);
      await writeStats(dir, {
        gone: { topic: "gone", hits: 3, lastRetrieved: "2020-01-01T00:00:00.000Z", strength: 0.01, dormant: true },
      });
      expect(await deleteTopic(dir, "gone")).toBe(true);
      expect((await readStats(dir))["gone"]).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("已删 topic 的陈账不进新账（列表收敛）；纯读会话（无变化）不 touch 盘", async () => {
    const dir = await freshDir();
    try {
      // 陈账：ghost 已无对应文件。
      await writeStats(dir, { ghost: { topic: "ghost", hits: 9, lastRetrieved: "2020-01-01T00:00:00.000Z", strength: 0.01 } });
      const report = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(report.topics).toBe(0);
      expect(report.tracked).toBe(0);
      // 陈账清理触发写（1 > 0×2）⇒ 盘上账已收敛为空。
      expect(await readStats(dir)).toEqual({});
      // 再跑一遍：无变化、无陈账 ⇒ 不写（mtime/内容不变由 next=null 保证，这里用内容一致断言）。
      await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(await readStats(dir)).toEqual({});
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("查重：同 type 近重复报对（≥阈值），不同 type 不报", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "deploy-a", "project", "部署超时阈值策略：网关超时统一 30 秒，重试两次", NOW);
      await writeTopic(dir, "deploy-b", "project", "部署超时阈值策略：网关超时统一 30 秒，重试三次", NOW);
      await writeTopic(dir, "deploy-c", "reference", "部署超时阈值策略：网关超时统一 30 秒，重试两次", NOW);
      const report = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(report.duplicates.length).toBe(1);
      expect(report.duplicates[0]!.a).toBe("deploy-a");
      expect(report.duplicates[0]!.b).toBe("deploy-b");
      expect(report.duplicates[0]!.score).toBeGreaterThanOrEqual(DUPLICATE_JACCARD_MIN);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("consolidationDigest（合并条子）", () => {
  it("无重复 → 空串（指令逐字不变）；有重复 → 带层标注、只指 remember op=replace、不替模型下删令", () => {
    expect(consolidationDigest([{ scope: "project", report: { dir: "/x", topics: 2, tracked: 2, decayed: 0, dormantMarked: [], duplicates: [] } }])).toBe("");
    const digest = consolidationDigest([
      { scope: "project", report: { dir: "/x", topics: 2, tracked: 2, decayed: 0, dormantMarked: [], duplicates: [{ a: "deploy-a", b: "deploy-b", score: 0.82 }] } },
      { scope: "global", report: { dir: "/y", topics: 0, tracked: 0, decayed: 0, dormantMarked: [], duplicates: [] } },
    ]);
    expect(digest).toContain("[巩固报告·疑似重复主题]");
    expect(digest).toContain("项目层");
    expect(digest).toContain("deploy-a ↔ deploy-b");
    expect(digest).toContain("0.82");
    expect(digest).toContain("op=replace");
    expect(digest).not.toContain("全局层"); // 全局层无重复不点名
  });

  it("member duplicates are labelled and guidance names member only for a member principal", () => {
    const member = memberMemoryPrincipal("m1", "11111111-1111-4111-8111-111111111111", "session");
    const report = {
      scope: "member" as const,
      report: { dir: "/member", topics: 2, tracked: 2, decayed: 0, dormantMarked: [], duplicates: [{ a: "private-a", b: "private-b", score: 0.91 }] },
    };
    const memberDigest = consolidationDigest([report], member);
    expect(memberDigest).toContain("成员私有层");
    expect(memberDigest).toContain("private-a ↔ private-b");
    expect(memberDigest).toContain("scope 只能取以下可写作用域 project|global|member");

    const anonymousDigest = consolidationDigest([report], anonymousMemoryPrincipal("session"));
    expect(anonymousDigest).toBe("");
  });

  it("omitted principal defaults to anonymous session scopes and excludes member reports", () => {
    const memberReport = {
      scope: "member" as const,
      report: { dir: "/member", topics: 2, tracked: 2, decayed: 0, dormantMarked: [], duplicates: [{ a: "private-a", b: "private-b", score: 0.91 }] },
    };
    expect(consolidationDigest([memberReport])).toBe("");

    const digest = consolidationDigest([
      { scope: "project", report: { dir: "/p", topics: 2, tracked: 2, decayed: 0, dormantMarked: [], duplicates: [{ a: "project-a", b: "project-b", score: 0.8 }] } },
      { scope: "global", report: { dir: "/g", topics: 2, tracked: 2, decayed: 0, dormantMarked: [], duplicates: [{ a: "global-a", b: "global-b", score: 0.8 }] } },
      memberReport,
    ]);
    expect(digest).toContain("项目层");
    expect(digest).toContain("project-a ↔ project-b");
    expect(digest).toContain("全局层");
    expect(digest).toContain("global-a ↔ global-b");
    expect(digest).toContain("scope 只能取以下可写作用域 project|global");
    expect(digest).not.toContain("成员私有层");
    expect(digest).not.toContain("private-a");
    expect(digest).not.toContain("private-b");
    expect(digest).not.toContain("|member");
  });

  it("digest filters reports and guidance to the principal's writable scopes", () => {
    const projectOnly = { ...anonymousMemoryPrincipal("session"), scopes: ["project"] as const };
    const reports = [
      { scope: "project" as const, report: { dir: "/p", topics: 2, tracked: 2, decayed: 0, dormantMarked: [], duplicates: [{ a: "project-a", b: "project-b", score: 0.8 }] } },
      { scope: "global" as const, report: { dir: "/g", topics: 2, tracked: 2, decayed: 0, dormantMarked: [], duplicates: [{ a: "global-a", b: "global-b", score: 0.8 }] } },
    ];
    const digest = consolidationDigest(reports, projectOnly);
    expect(digest).toContain("project-a ↔ project-b");
    expect(digest).not.toContain("global-a ↔ global-b");
    expect(digest).toContain("scope 只能取以下可写作用域 project");
    expect(digest).not.toContain("global");
  });
});

describe("listTopics 不把强度账当主题", () => {
  it("memory-stats.json 不是 .md ⇒ 不进主题列表", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "real", "project", "正文", NOW);
      await writeStats(dir, { real: { topic: "real", hits: 1, lastRetrieved: NOW, strength: 1 } });
      const topics = await listTopics(dir);
      expect(topics.map((t) => t.topic)).toEqual(["real"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});


// ── 查重的极性隔离（2026-12-04）──
// 词集 Jaccard 看不见否定：「必须 X」与「禁止 X」词面重合度极高，会被报成「同一件事沉淀了两次」。
// 但它们在语义上是两条相反的决议——合并它会直接抹掉一条安全边界。
describe("查重：相反极性的决议不报成可合并重复", () => {
  it("明确矛盾的事实不报成可合并重复", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "deploy-allow", "project", "部署超时阈值策略：网关超时必须统一 30 秒，重试两次，超时后立即切换备用网关并记录审计日志", NOW);
      await writeTopic(dir, "deploy-deny", "project", "部署超时阈值策略：网关超时禁止统一 30 秒，重试两次，超时后立即切换备用网关并记录审计日志", NOW);
      const report = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(report.duplicates).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("同一主语上的必须/禁止互换不能被其他同向极性句掩盖", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "deploy-allow", "project", "网关超时必须统一 30 秒；必须记录审计日志；禁止删除日志", NOW);
      await writeTopic(dir, "deploy-deny", "project", "网关超时禁止统一 30 秒；必须记录审计日志；禁止删除日志", NOW);
      const report = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(report.duplicates).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("并列子句里的相反极性不被整体跳过", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "retry-allow", "project", "必须重试且禁止删除日志", NOW);
      await writeTopic(dir, "retry-deny", "project", "禁止重试且禁止删除日志", NOW);
      const report = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(report.duplicates).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("同向必须事实仍报为疑似重复（极性隔离不能把真重也吞掉）", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "deploy-a", "project", "网关超时必须统一 30 秒；必须记录审计日志；禁止删除日志", NOW);
      await writeTopic(dir, "deploy-b", "project", "网关超时必须统一 30 秒；必须记录审计日志；禁止删除日志", NOW);
      const report = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(report.duplicates).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("同向并列极性句仍报为疑似重复", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "retry-a", "project", "必须重试且禁止删除日志", NOW);
      await writeTopic(dir, "retry-b", "project", "必须重试且禁止删除日志", NOW);
      const report = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(report.duplicates).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("consolidateMemoryDir：崩溃残迹确定性修复（修索引地图、正文不碰）", () => {
  it("幽灵行删、孤儿补行、正常正文逐字不变、报告点名；第二遍零改动", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "keep-a", "project", "正常条目甲正文", NOW);
      await writeTopic(dir, "keep-b", "project", "正常条目乙正文", NOW);
      await writeTopic(dir, "gone-ghost", "project", "将被手工删掉正文的条目", NOW);
      const keepA = await readFile(join(dir, "keep-a.md"), "utf8");
      const keepB = await readFile(join(dir, "keep-b.md"), "utf8");
      const orphanDoc = "---\ntype: project\nmodified: " + NOW + "\n---\n\n孤儿正文首行要进索引摘要\n正文第二行";
      await rm(join(dir, "gone-ghost.md"));
      await writeFile(join(dir, "orphan-one.md"), orphanDoc, "utf8");
      const beforeConsistency = await checkMemoryConsistency(dir);
      expect(beforeConsistency).toEqual({ ghostIndex: ["gone-ghost"], orphanBody: ["orphan-one"] });

      const report = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(report.ghostIndexRemoved).toEqual(["gone-ghost"]);
      expect(report.orphanIndexed).toEqual(["orphan-one"]);
      expect(report.unrepaired).toEqual([]);

      const index = await readFile(join(dir, MEMORY_INDEX), "utf8");
      expect(parseIndex(index).map((e) => e.topic)).not.toContain("gone-ghost");
      expect(parseIndex(index).map((e) => e.topic)).toContain("orphan-one");
      expect(parseIndex(index).find((e) => e.topic === "orphan-one")?.digest).toContain("孤儿正文首行要进索引摘要");
      expect(await readFile(join(dir, "orphan-one.md"), "utf8")).toBe(orphanDoc);
      expect(await readFile(join(dir, "keep-a.md"), "utf8")).toBe(keepA);
      expect(await readFile(join(dir, "keep-b.md"), "utf8")).toBe(keepB);
      expect((await listTopics(dir)).map((t) => t.topic)).toEqual(["keep-a", "keep-b", "orphan-one"]);
      expect(await checkMemoryConsistency(dir)).toEqual({ ghostIndex: [], orphanBody: [] });

      const afterFirst = await readFile(join(dir, MEMORY_INDEX), "utf8");
      const again = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(again.ghostIndexRemoved).toEqual([]);
      expect(again.orphanIndexed).toEqual([]);
      expect(again.unrepaired).toEqual([]);
      expect(await readFile(join(dir, MEMORY_INDEX), "utf8")).toBe(afterFirst);
      expect(await readFile(join(dir, "orphan-one.md"), "utf8")).toBe(orphanDoc);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("补行会超索引硬上限 ⇒ 整段修复放弃、索引字节不变、报告如实点名", async () => {
    const dir = await freshDir();
    try {
      await writeTopic(dir, "keep-a", "project", "正常条目甲正文", NOW);
      const filler = Array.from({ length: INDEX_MAX_LINES - 2 }, (_, i) => indexLine("filler-" + i, "project", NOW, "填充行".repeat(25)));
      for (let i = 0; i < INDEX_MAX_LINES - 2; i++) {
        await writeFile(join(dir, "filler-" + i + ".md"), "---\ntype: project\nmodified: " + NOW + "\n---\n填充行", "utf8");
      }
      await writeFile(join(dir, MEMORY_INDEX), [...filler, indexLine("keep-a", "project", NOW, "正常条目甲正文"), indexLine("gone-ghost", "project", NOW, "幽灵行")].join("\n") + "\n", "utf8");
      await writeFile(join(dir, "orphan-one.md"), "---\ntype: project\nmodified: " + NOW + "\n---\n\n孤儿正文", "utf8");
      const before = await readFile(join(dir, MEMORY_INDEX), "utf8");

      const report = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(report.ghostIndexRemoved).toEqual([]);
      expect(report.orphanIndexed).toEqual([]);
      expect(report.unrepaired).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ topic: "gone-ghost", kind: "ghostIndex" }),
          expect.objectContaining({ topic: "orphan-one", kind: "orphanBody" }),
        ]),
      );
      expect(await readFile(join(dir, MEMORY_INDEX), "utf8")).toBe(before);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
