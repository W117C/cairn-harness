// 模块包人工回滚（v59）：设置面那句「出问题可回滚到 x」的**动作面**。
// 这一支只判三件事：指针真的对换、版本对不上就拒绝、目标不在盘上就拒绝。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ModuleRegistry } from "../src/main/evolution/registry";
import { rollbackModuleBundle } from "../src/main/evolve/module-rollback";

const GATES = new Set(["typecheck"]);
const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((workspace) => rm(workspace, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "module-rollback-"));
  workspaces.push(root);
  return root;
}

async function stageAndInstall(
  registry: ModuleRegistry,
  version: string,
  opts: { deploy: boolean } = { deploy: true },
): Promise<void> {
  const dir = registry.stagingDir("tool.demo", version);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "manifest.json"), JSON.stringify({
    id: "tool.demo", version, kind: "tool", entry: "tool.mjs",
    permissions: [], gates: ["typecheck"],
  }));
  await registry.registerStaged("tool.demo", version, "evo-pipeline");
  await registry.recordGate("tool.demo", version, "typecheck", true, "gate-runner");
  if (opts.deploy) {
    // 回滚只切指针，但目标目录必须在盘上——直接摆一份，不走安装器（这里判的是回滚面）。
    const installed = join(registry.paths.installed, "tool.demo", version);
    await mkdir(installed, { recursive: true });
    await writeFile(join(installed, "tool.mjs"), "export const ok = true;\n");
  }
  await registry.activate("tool.demo", version, "human");
}

describe("模块包人工回滚", () => {
  it("指针真的对换：active 0.2.0 → 0.1.0，报告随即反映新指针", async () => {
    const root = await workspace();
    const registry = new ModuleRegistry(root, { knownGates: GATES });
    await stageAndInstall(registry, "0.1.0");
    await stageAndInstall(registry, "0.2.0");

    const result = await rollbackModuleBundle(root, "tool.demo", "0.1.0");
    expect(result).toEqual({ ok: true, id: "tool.demo", from: "0.2.0", to: "0.1.0" });

    const index = await new ModuleRegistry(root, { knownGates: GATES }).readIndex();
    expect(index.bundles["tool.demo"]?.active?.version).toBe("0.1.0");
    expect(index.bundles["tool.demo"]?.previous?.version).toBe("0.2.0");
  });

  it("版本对不上就拒绝（期间被别人装过/回滚过），且指针一动不动", async () => {
    const root = await workspace();
    const registry = new ModuleRegistry(root, { knownGates: GATES });
    await stageAndInstall(registry, "0.1.0");
    await stageAndInstall(registry, "0.2.0");

    const result = await rollbackModuleBundle(root, "tool.demo", "0.9.9");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("0.9.9");
    expect(result.reason).toContain("0.1.0");

    const index = await new ModuleRegistry(root, { knownGates: GATES }).readIndex();
    expect(index.bundles["tool.demo"]?.active?.version).toBe("0.2.0");
  });

  it("目标不在盘上就拒绝：不把指针切向缺失的文件", async () => {
    const root = await workspace();
    const registry = new ModuleRegistry(root, { knownGates: GATES });
    // 回滚**目标**（0.1.0）的 installed 目录刻意不摆（模拟被清退/手工删掉）。
    await stageAndInstall(registry, "0.1.0", { deploy: false });
    await stageAndInstall(registry, "0.2.0");

    const result = await rollbackModuleBundle(root, "tool.demo", "0.1.0");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("未部署在盘上");
    const index = await new ModuleRegistry(root, { knownGates: GATES }).readIndex();
    expect(index.bundles["tool.demo"]?.active?.version).toBe("0.2.0");
  });

  it("没有 modules/ 时给出「没有可回滚的包」，不是抛错也不是假装成功", async () => {
    const root = await workspace();
    const result = await rollbackModuleBundle(root, "tool.demo", "0.1.0");
    expect(result).toEqual({ ok: false, reason: "这个工作区没有 modules/——没有可回滚的模块包" });
  });
});
