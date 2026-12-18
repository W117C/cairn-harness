// evolve-install CLI：staging 包「跑门 → 人工批准 → 安装」的产线出口。
// 这条链此前没有调用方（GateRunner / installApprovedProposal 只有判卷在调），
// evolve-promote 写进 staging 的包永远停在那儿。判卷钉住四件事：
//  · 默认 dry-run 只跑门、不安装；
//  · --approve 才安装并激活；
//  · 自审批（approvedBy = CLI 自己的 actor）被拒；
//  · 门红了就不进安装序（缺席/失败都不当通过）。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openEvolutionRegistry } from "../src/main/evolution/activation-host";
import { ModuleRegistry } from "../src/main/evolution/registry";
import { DRY_RUN_DETAIL, INSTALL_ACTOR, runEvolveInstall, runEvolveInstallList } from "../scripts/evolve-install";

const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((workspace) => rm(workspace, { recursive: true, force: true })));
});

async function stage(version: string, gates: readonly string[]): Promise<{ workspace: string; spec: string }> {
  const workspace = await mkdtemp(join(tmpdir(), "evolve-install-cli-"));
  workspaces.push(workspace);
  const id = "content-pack.demo";
  const dir = join(workspace, "modules", "staging", id, version);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "manifest.json"),
    JSON.stringify({ id, version, kind: "content-pack", entry: "prompt.md", permissions: [], gates }),
    "utf8",
  );
  await writeFile(join(dir, "prompt.md"), "demo pack\n", "utf8");
  const registry = new ModuleRegistry(workspace, { knownGates: new Set(gates) });
  await registry.registerStaged(id, version, "test");
  return { workspace, spec: `${id}@${version}` };
}

describe("evolve-install CLI", () => {
  it("dry-run 跑门落账但不安装；--approve 才安装并激活", async () => {
    const { workspace, spec } = await stage("0.1.0", ["prune-check"]);
    const dry = await runEvolveInstall([spec, "--workspace", workspace]);
    expect(dry.gates).toEqual([{ gate: "prune-check", passed: true }]);
    expect(dry.installed).toBe(false);
    expect(dry.detail).toBe(DRY_RUN_DETAIL);
    let opened = await openEvolutionRegistry(workspace, ["prune-check"]);
    expect(opened.kind).toBe("ok");
    if (opened.kind !== "ok") return;
    expect(opened.index.bundles["content-pack.demo"]?.active).toBeUndefined();
    expect(opened.index.bundles["content-pack.demo"]?.versions["0.1.0"]?.gates["prune-check"]).toBe("pass");

    const approver = "owner";
    const installed = await runEvolveInstall([spec, "--workspace", workspace, "--approve", approver]);
    expect(installed.installed).toBe(true);
    expect(installed.detail).toContain(approver);
    opened = await openEvolutionRegistry(workspace, ["prune-check"]);
    if (opened.kind !== "ok") throw new Error("ledger unreadable");
    expect(opened.index.bundles["content-pack.demo"]?.active?.version).toBe("0.1.0");
  });

  it("自审批被拒：approvedBy 不得等于 CLI 自己的 actor", async () => {
    const { workspace, spec } = await stage("0.2.0", ["prune-check"]);
    const out = await runEvolveInstall([spec, "--workspace", workspace, "--approve", INSTALL_ACTOR]);
    expect(out.installed).toBe(false);
    expect(out.detail).toContain("自审批");
  });

  it("门红了（scripts 里没有这道门）⇒ 不安装，理由点名是哪道门", async () => {
    const { workspace, spec } = await stage("0.3.0", ["no-such-gate-check"]);
    const out = await runEvolveInstall([spec, "--workspace", workspace, "--approve", "owner"]);
    expect(out.gates.map((gate) => [gate.gate, gate.passed])).toEqual([["no-such-gate-check", false]]);
    expect(out.installed).toBe(false);
    expect(out.detail).toContain("no-such-gate-check");
    const opened = await openEvolutionRegistry(workspace, ["no-such-gate-check"]);
    if (opened.kind !== "ok") throw new Error("ledger unreadable");
    expect(opened.index.bundles["content-pack.demo"]?.active).toBeUndefined();
  });

  it("list 列出账上每个版本与每道门的结论", async () => {
    const { workspace, spec } = await stage("0.4.0", ["prune-check"]);
    await runEvolveInstall([spec, "--workspace", workspace]);
    const listed = await runEvolveInstallList(["list", "--workspace", workspace]);
    expect(listed.entries).toEqual([
      {
        id: "content-pack.demo",
        version: "0.4.0",
        kind: "content-pack",
        active: null,
        gates: [{ name: "prune-check", result: "pass" }],
      },
    ]);
  });
});
