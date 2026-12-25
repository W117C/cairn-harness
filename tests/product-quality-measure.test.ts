import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/events";
import {
  PRODUCT_QUALITY_TASKS,
  recordQualityFromEvents,
  skippedQualityRecord,
  usableProviderKeyPresent,
  writeQualityReport,
} from "../src/main/product-quality-measure";

let dir = "";
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = "";
});

describe("阶段 2 固定任务记账", () => {
  it("假 provider 用量能记下 token 与耗时", () => {
    const events: AgentEvent[] = [
      { type: "usage", inputTokens: 120, outputTokens: 40 },
      { type: "usage", inputTokens: 30, outputTokens: 10 },
    ];
    const rec = recordQualityFromEvents(PRODUCT_QUALITY_TASKS[0], events, 1500, true);
    expect(rec.skipped).toBe(false);
    expect(rec.elapsedMs).toBe(1500);
    expect(rec.inputTokens).toBe(150);
    expect(rec.outputTokens).toBe(50);
    expect(rec.ok).toBe(true);
  });

  it("没有钥匙时只记 skipped，不编造用量", async () => {
    expect(usableProviderKeyPresent({})).toBe(false);
    expect(usableProviderKeyPresent({ DEEPSEEK_API_KEY: "   " })).toBe(false);
    expect(usableProviderKeyPresent({ DEEPSEEK_API_KEY: "present" })).toBe(true);
    dir = await mkdtemp(join(tmpdir(), "quality-measure-"));
    const path = join(dir, "report.json");
    const records = PRODUCT_QUALITY_TASKS.map((task) => skippedQualityRecord(task, "no-provider-key"));
    await writeQualityReport(path, records);
    const raw = JSON.parse(await readFile(path, "utf8")) as { records: { skipped: boolean; inputTokens: null }[] };
    expect(raw.records).toHaveLength(PRODUCT_QUALITY_TASKS.length);
    expect(raw.records.every((r) => r.skipped && r.inputTokens === null)).toBe(true);
  });
});
