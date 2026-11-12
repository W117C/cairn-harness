import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readWorkspaceConfig, writeWorkspaceConfig } from "../src/workspace-config";

it("同一进程并发更新不同设置时，每笔修改都从最新配置合并", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "workspace-config-write-"));
  try {
    const changes = Array.from({ length: 6 }, (_, i) => ["setting" + i, i] as const);
    const results = await Promise.all(changes.map(([key, value]) =>
      writeWorkspaceConfig(workspace, (current) => ({ ...current, [key]: value })),
    ));
    expect(results.every((result) => result.ok)).toBe(true);
    expect((await readWorkspaceConfig(workspace)).root).toEqual(Object.fromEntries(changes));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
