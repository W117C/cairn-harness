import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadPluginFromSnapshot } from "../src/agent/plugins/discover";
import { pluginSnapshot } from "../src/agent/plugins/snapshot";

it("技能正文和资料目录来自同一份插件快照", async () => {
  const root = await mkdtemp(join(tmpdir(), "plugin-resource-snapshot-"));
  const skill = join(root, "skills", "report");
  const refs = join(skill, "references");
  const original = "Initial report.";
  try {
    await mkdir(join(root, ".claude-plugin"));
    await mkdir(refs, { recursive: true });
    await writeFile(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "report" }));
    await writeFile(join(skill, "SKILL.md"), "Check the source before quoting the report.");
    await writeFile(join(refs, "summary.md"), original);
    const snapshot = await pluginSnapshot(root);
    expect(snapshot.bounded).toBe(false);
    await writeFile(join(refs, "summary.md"), "Revised and expanded report since the last scan.");
    await writeFile(join(refs, "new.md"), "Added after the snapshot.");

    const plugin = await loadPluginFromSnapshot(root, "project", "trusted", snapshot);
    expect(plugin.skills).toHaveLength(1);
    expect(plugin.skills[0]?.resources).toEqual([{ path: "references/summary.md", bytes: Buffer.byteLength(original) }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
