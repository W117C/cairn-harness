import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEvolveIpcHandlers } from "../src/main/evolve-ipc";
import { evolveStopPathFor } from "../../../src/main/evolve/governance";
import { globalEvolveStopPath } from "../../../src/main/evolve/global-playbook-store";

const dirs: string[] = [];
const previousEvolveHome = process.env.CAIRN_EVOLVE_HOME;

afterEach(async () => {
  if (previousEvolveHome === undefined) delete process.env.CAIRN_EVOLVE_HOME;
  else process.env.CAIRN_EVOLVE_HOME = previousEvolveHome;
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("进化 IPC 不在无作品时新建工作区", () => {
  it("没有打开作品时，报告和全局冻结不落 STOP 到占位目录，作品冻结直接拒绝", async () => {
    const unbound = await tempDir("cairn-evolve-unbound-");
    const evolveHome = await tempDir("cairn-evolve-home-");
    process.env.CAIRN_EVOLVE_HOME = evolveHome;
    const handlers = createEvolveIpcHandlers(() => null, unbound);

    const report = await handlers.evolveReport();
    expect(report.frozen).toBe(false);
    await expect(stat(evolveStopPathFor(unbound))).rejects.toThrow();

    await expect(handlers.evolveSetFrozen(true)).rejects.toThrow("先打开一件作品");
    await expect(stat(evolveStopPathFor(unbound))).rejects.toThrow();

    const frozen = await handlers.evolveGlobalSetFrozen(true);
    expect(frozen.global.frozen).toBe(true);
    expect((await stat(globalEvolveStopPath())).isFile()).toBe(true);
    await expect(stat(evolveStopPathFor(unbound))).rejects.toThrow();

    const thawed = await handlers.evolveGlobalSetFrozen(false);
    expect(thawed.global.frozen).toBe(false);
  });

  it("已打开作品时，冻结写入该作品的 STOP，解冻删除", async () => {
    const workspace = await tempDir("cairn-evolve-ws-");
    await mkdir(join(workspace, ".agent"), { recursive: true });
    const handlers = createEvolveIpcHandlers(() => workspace, join(workspace, "unused-unbound"));
    const frozen = await handlers.evolveSetFrozen(true);
    expect(frozen.frozen).toBe(true);
    expect((await stat(evolveStopPathFor(workspace))).isFile()).toBe(true);
    const thawed = await handlers.evolveSetFrozen(false);
    expect(thawed.frozen).toBe(false);
    await expect(stat(evolveStopPathFor(workspace))).rejects.toThrow();
  });
});
