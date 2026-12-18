import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildEvolveReport, formatEvolveReport } from "../src/main/evolve/report";
import { ModuleRegistry } from "../src/main/evolution/registry";

const GATES = new Set(["typecheck", "tools-check"]);
const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((workspace) => rm(workspace, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "evolve-modules-"));
  workspaces.push(root);
  return root;
}

async function stage(
  root: string,
  version: string,
  permissions: string[],
): Promise<ModuleRegistry> {
  const registry = new ModuleRegistry(root, { knownGates: GATES });
  const dir = registry.stagingDir("tool.demo-fetch", version);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "manifest.json"), JSON.stringify({
    id: "tool.demo-fetch",
    version,
    kind: "tool",
    entry: "tool.mjs",
    permissions,
    gates: ["typecheck", "tools-check"],
  }));
  await registry.registerStaged("tool.demo-fetch", version, "evo-pipeline");
  return registry;
}

describe("Evolve 报告里的模块包快照", () => {
  it("没装模块包与坏账本不会折成同一个空列表", async () => {
    const absent = await workspace();
    const absentReport = await buildEvolveReport(absent, 1_000);
    expect(absentReport.modules).toEqual({ state: "absent", detail: null, bundles: [] });
    expect(formatEvolveReport(absentReport)).toContain("未安装（无 modules/）");

    const broken = await workspace();
    await mkdir(join(broken, "modules"), { recursive: true });
    await writeFile(join(broken, "modules", "registry.jsonl"), "{broken ledger line}\n", "utf8");
    const brokenReport = await buildEvolveReport(broken, 1_000);
    expect(brokenReport.modules.state).toBe("broken");
    expect(brokenReport.modules.detail).toContain("RegistryLogCorruptError");
    expect(brokenReport.modules.bundles).toEqual([]);
    expect(formatEvolveReport(brokenReport)).toContain("账本读不动");
  });

  it("逐包列出 active/previous/staged、闸门和 manifest 级执行权限", async () => {
    const root = await workspace();

    let registry = await stage(root, "0.1.0", ["shell.exec"]);
    await registry.recordGate("tool.demo-fetch", "0.1.0", "typecheck", true, "gate-runner");
    await registry.recordGate("tool.demo-fetch", "0.1.0", "tools-check", true, "gate-runner");
    await registry.activate("tool.demo-fetch", "0.1.0", "human");

    registry = await stage(root, "0.2.0", ["fs.write"]);
    await registry.recordGate("tool.demo-fetch", "0.2.0", "typecheck", true, "gate-runner");
    await registry.recordGate("tool.demo-fetch", "0.2.0", "tools-check", true, "gate-runner");
    await registry.activate("tool.demo-fetch", "0.2.0", "human");

    registry = await stage(root, "0.3.0", ["shell.exec"]);
    await registry.recordGate("tool.demo-fetch", "0.3.0", "typecheck", false, "gate-runner", "TS2322");

    const report = await buildEvolveReport(root, 2_000);
    expect(report.modules.state).toBe("ok");
    expect(report.modules.bundles).toHaveLength(1);
    const bundle = report.modules.bundles[0]!;
    expect(bundle.id).toBe("tool.demo-fetch");
    expect(bundle.activeVersion).toBe("0.2.0");
    expect(bundle.previousVersion).toBe("0.1.0");
    expect(bundle.versions.map((version) => [version.version, version.state])).toEqual([
      ["0.2.0", "active"],
      ["0.1.0", "previous"],
      ["0.3.0", "staged"],
    ]);
    const active = bundle.versions[0]!;
    expect(active.loadable).toBe(true);
    expect(active.execution).toEqual({
      eligible: false,
      reason: "包未声明 shell.exec（跑本机代码必须有这条权限）——拒载，不是默认允许",
    });
    expect(bundle.versions[1]!.execution).toEqual({ eligible: true, reason: null });
    expect(bundle.versions[2]!.gates).toEqual([
      { name: "tools-check", result: "pending" },
      { name: "typecheck", result: "fail" },
    ]);

    const rendered = formatEvolveReport(report);
    expect(rendered).toContain("模块包：总数 1｜已生效 1");
    expect(rendered).toContain("运行权限不足");
    expect(rendered).toContain("tools-check 待验证");
    expect(rendered).toContain("typecheck 未通过");
  });

  // 2026-12-18：`desktop-panel` 能过管线、能装进 modules/installed，但桌面渲染层没有任何
  // 消费方 ⇒ 账本会写「已生效」而屏幕毫无变化。报告必须把这一格标成「不会生效」，
  // 不能让它和真正生效的 tool 包长得一样。
  it("没有消费方的 kind：账本可写已生效，但报告点名「不会生效」", async () => {
    const root = await workspace();
    const registry = new ModuleRegistry(root, { knownGates: GATES });
    const dir = registry.stagingDir("desktop-panel.demo", "0.1.0");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "manifest.json"), JSON.stringify({
      id: "desktop-panel.demo",
      version: "0.1.0",
      kind: "desktop-panel",
      entry: "panel.js",
      deps: ["apps/desktop/src/renderer/App.tsx"],
      permissions: [],
      gates: ["typecheck"],
    }));
    await registry.registerStaged("desktop-panel.demo", "0.1.0", "evo-pipeline");
    await registry.recordGate("desktop-panel.demo", "0.1.0", "typecheck", true, "gate-runner");
    await registry.activate("desktop-panel.demo", "0.1.0", "human");

    const report = await buildEvolveReport(root, 1_000);
    const bundle = report.modules.bundles[0]!;
    expect(bundle.activeVersion).toBe("0.1.0");
    const active = bundle.versions[0]!;
    expect(active.loadable).toBe(false);
    expect(active.unconsumedReason).toContain("还没有加载它的入口");
    expect(active.execution).toBeNull();
    // 人读行直接带原因整句（不再另写一句「｜不会生效：」的短前缀）。
    expect(formatEvolveReport(report)).toContain("还没有加载它的入口");
  });

  it("只读面不落缓存、也不改写账本（看一眼账本不该留下写痕迹）", async () => {
    const root = await workspace();
    const registry = await stage(root, "0.1.0", ["shell.exec"]);
    await registry.recordGate("tool.demo-fetch", "0.1.0", "typecheck", true, "gate-runner");
    const indexPath = join(root, "modules", "registry.index.json");
    const logPath = join(root, "modules", "registry.jsonl");
    await rm(indexPath, { force: true });
    const logBefore = await readFile(logPath, "utf8");

    const report = await buildEvolveReport(root, 1_000);
    expect(report.modules.state).toBe("ok");
    expect(report.modules.bundles[0]!.activeVersion).toBeNull();
    await expect(stat(indexPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(logPath, "utf8")).toBe(logBefore);

    // 尾部半写行：只读面按「未成行」丢弃（与写侧修复后的可见结果一致），但不截文件。
    const torn = logBefore + '{"op":"activate","ts":"2026-01-01T00:00:00.000Z","id":"tool.demo-fe';
    await writeFile(logPath, torn, "utf8");
    const tornReport = await buildEvolveReport(root, 1_000);
    expect(tornReport.modules.state).toBe("ok");
    expect(tornReport.modules.bundles[0]!.versions[0]!.state).toBe("staged");
    expect(await readFile(logPath, "utf8")).toBe(torn);
    await expect(stat(indexPath)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
