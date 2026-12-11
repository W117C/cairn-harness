// 回归判卷：巩固 pass 的休眠判定不得把已衰减值喂回 shouldDormant。
// strength.ts 顶部常量：半衰期 29 天、休眠线 0.25、连续 45 天未命中才允许休眠。
// strength=1、锚点在 51 天前：单次衰减 0.5^(51/29) ≈ 0.2955（高于 0.25，不休眠）；
// 若已衰减值再按同一锚点衰减一次则 ≈ 0.0873，低于阈值并被提前误判休眠。
import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readStats, writeStats, writeTopic } from "../src/agent/memory/store";
import { consolidateMemoryDir } from "../src/agent/memory/consolidate";
import {
  DORMANT_AFTER_DAYS,
  DORMANT_STRENGTH,
  decayStrength,
} from "../src/agent/memory/strength";

const NOW = "2026-10-25T00:00:00.000Z";

async function freshDir(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "dsh-m7-dormant-"));
}

describe("consolidateMemoryDir 休眠判定单次衰减", () => {
  it("巩固休眠判定只按锚点衰减一次：51 天、强度 1 不进 dormantMarked 且落账无 dormant", async () => {
    const dir = await freshDir();
    try {
      const anchorDays = 51;
      const anchor = new Date(Date.parse(NOW) - anchorDays * 86_400_000).toISOString();
      await writeTopic(dir, "borderline", "project", "临界条目正文", anchor);
      await writeStats(dir, {
        borderline: { topic: "borderline", hits: 1, lastRetrieved: anchor, strength: 1 },
      });

      const single = decayStrength(1, anchor, NOW);
      expect(anchorDays).toBeGreaterThan(DORMANT_AFTER_DAYS);
      expect(single).toBeGreaterThan(DORMANT_STRENGTH);
      expect(single).toBeLessThan(0.3);
      // 第二次衰减会跌破阈值——这正是双重衰减误判的数值证据。
      expect(decayStrength(single, anchor, NOW)).toBeLessThan(DORMANT_STRENGTH);

      const report = await consolidateMemoryDir({ dir, nowISO: NOW });
      expect(report.dormantMarked).toEqual([]);
      const stats = await readStats(dir);
      expect(stats["borderline"]!.dormant).toBeUndefined();
      // 账上仍是锚点时刻强度与锚点（巩固不写回衰减值）。
      expect(stats["borderline"]!.strength).toBe(1);
      expect(stats["borderline"]!.lastRetrieved).toBe(anchor);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
