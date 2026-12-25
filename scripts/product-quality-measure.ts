// 阶段 2 固定任务对照脚本。有 provider key 才真跑；没有 key 只写下 skipped 记录，不假装测过。
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replay } from "../src/events";
import { handleAgentRun, waitForSessionTailWork } from "../src/main/agent-runner";
import {
  PRODUCT_QUALITY_TASKS,
  recordQualityFromEvents,
  skippedQualityRecord,
  usableProviderKeyPresent,
  writeQualityReport,
  type ProductQualityRecord,
} from "../src/main/product-quality-measure";
import { initSettingsStore, setSettings } from "../src/main/settings-handlers";

const outPath = process.argv[2] ?? join(process.cwd(), ".tmp", "product-quality-measure.json");

async function main(): Promise<void> {
  const records: ProductQualityRecord[] = [];
  if (!usableProviderKeyPresent()) {
    for (const task of PRODUCT_QUALITY_TASKS) {
      records.push(skippedQualityRecord(task, "no-provider-key"));
    }
    await writeQualityReport(outPath, records);
    process.stdout.write("skipped: no provider key; wrote " + outPath + "\n");
    return;
  }

  const root = await mkdtemp(join(tmpdir(), "cairn-quality-"));
  try {
    initSettingsStore(join(root, "settings.json"));
    await setSettings({ autoMemory: false });
    for (const task of PRODUCT_QUALITY_TASKS) {
      const workspace = join(root, task.id);
      await mkdir(workspace, { recursive: true });
      const logPath = join(root, task.id + ".jsonl");
      const started = Date.now();
      const result = await handleAgentRun(
        { message: task.prompt, mode: "full-access", requestId: "quality-" + task.id },
        { workspace, logPath, unattended: true },
      );
      await waitForSessionTailWork(logPath);
      const events = await replay(logPath).catch(() => []);
      records.push(recordQualityFromEvents(task, events, Date.now() - started, result.ok === true));
    }
    await writeQualityReport(outPath, records);
    process.stdout.write("recorded " + String(records.length) + " tasks → " + outPath + "\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

await main();
