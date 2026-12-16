import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createStateSnapshot,
  readStateSnapshot,
  rollbackStateSnapshot,
  StagedUpdateError,
  stageUpdate,
} from "../src/main/staged-update";
import { checkUpdate } from "../src/main/updater";
import { buildUpdateManifest } from "../scripts/update-manifest";

const temporary: string[] = [];
afterEach(async () => {
  for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true });
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

function sha256(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

describe("更新清单可选 sha256 字段", () => {
  it("缺省时保持旧形状；提供时小写规范化并校验 64 位十六进制", () => {
    const legacy = buildUpdateManifest({ version: "0.3.0", url: "https://example.com/Cairn.dmg" });
    expect(legacy).toEqual({ ok: true, manifest: { version: "0.3.0", url: "https://example.com/Cairn.dmg" } });
    const digest = "A".repeat(64);
    const withHash = buildUpdateManifest({ version: "0.3.0", url: "https://example.com/Cairn.dmg", sha256: digest });
    expect(withHash).toEqual({
      ok: true,
      manifest: { version: "0.3.0", url: "https://example.com/Cairn.dmg", sha256: "a".repeat(64) },
    });
    expect(buildUpdateManifest({
      version: "0.3.0", url: "https://example.com/Cairn.dmg", sha256: "not-a-hash",
    })).toEqual({ ok: false, error: expect.stringContaining("sha256") });
  });

  it("checkUpdate 接受可选 sha256 并在结果中透传，坏值判错", async () => {
    const manifest = { version: "0.3.0", url: "https://example.com/Cairn.dmg", sha256: "b".repeat(64) };
    const fetchOk = (async () => new Response(JSON.stringify(manifest), { status: 200 })) as unknown as typeof fetch;
    expect(await checkUpdate({ manifestUrl: "https://example.com/update.json", currentVersion: "0.2.0", fetchImpl: fetchOk })).toEqual({
      state: "available",
      currentVersion: "0.2.0",
      version: "0.3.0",
      url: "https://example.com/Cairn.dmg",
      sha256: "b".repeat(64),
    });
    const bad = (async () => new Response(JSON.stringify({ ...manifest, sha256: "xyz" }), { status: 200 })) as unknown as typeof fetch;
    expect(await checkUpdate({ manifestUrl: "https://example.com/update.json", currentVersion: "0.2.0", fetchImpl: bad }))
      .toMatchObject({ state: "error", message: expect.stringContaining("sha256") });
  });

  it("旧清单（无 sha256）仍可检查更新", async () => {
    const fetchLegacy = (async () => new Response(JSON.stringify({
      version: "0.3.0", url: "https://example.com/Cairn.dmg", notes: "fix",
    }), { status: 200 })) as unknown as typeof fetch;
    expect(await checkUpdate({ manifestUrl: "https://example.com/update.json", currentVersion: "0.2.0", fetchImpl: fetchLegacy })).toEqual({
      state: "available",
      currentVersion: "0.2.0",
      version: "0.3.0",
      url: "https://example.com/Cairn.dmg",
      notes: "fix",
    });
  });
});

describe("分阶段更新与迁移回滚", () => {
  async function fixture(archiveText = "update-archive-bytes") {
    const root = await tempDir("cairn-staged-update-");
    const archivePath = join(root, "Cairn.dmg");
    await writeFile(archivePath, archiveText);
    const pluginRegistry = join(root, "installed.json");
    const settings = join(root, "settings.json");
    await writeFile(pluginRegistry, JSON.stringify({ schemaVersion: 2, records: [{ id: "old-plugin" }] }));
    await writeFile(settings, JSON.stringify({ theme: "dark", version: 1 }));
    return {
      root,
      archivePath,
      expectedSha256: sha256(archiveText),
      pluginRegistry,
      settings,
      stagingDir: join(root, "staging"),
      snapshotDir: join(root, "snapshot"),
    };
  }

  it("SHA-256 通过后解包与迁移，快照保存迁移前状态", async () => {
    const fx = await fixture();
    const migrated: string[] = [];
    const result = await stageUpdate({
      ...fx,
      stateFiles: [fx.pluginRegistry, fx.settings],
      now: () => "2026-12-16T00:00:00.000Z",
      extract: async (_archive, stagingDir) => {
        await writeFile(join(stagingDir, "payload.txt"), "extracted");
      },
      migrate: async ({ stagingDir }) => {
        migrated.push(await readFile(join(stagingDir, "payload.txt"), "utf8"));
        await writeFile(fx.pluginRegistry, JSON.stringify({ schemaVersion: 2, records: [{ id: "new-plugin" }] }));
        await writeFile(fx.settings, JSON.stringify({ theme: "light", version: 2 }));
      },
    });
    expect(result.status).toBe("staged");
    expect(result.sha256).toBe(fx.expectedSha256);
    expect(migrated).toEqual(["extracted"]);
    expect(JSON.parse(await readFile(fx.settings, "utf8"))).toEqual({ theme: "light", version: 2 });
    const snapshot = await readStateSnapshot(fx.snapshotDir);
    expect(snapshot).toEqual(result.snapshot);
    expect(snapshot.createdAt).toBe("2026-12-16T00:00:00.000Z");
    expect(JSON.parse(await readFile(fx.pluginRegistry, "utf8")).records[0].id).toBe("new-plugin");
    // 快照里的副本仍是迁移前内容。
    expect(JSON.parse(await readFile(join(fx.snapshotDir, snapshot.files[1]!.backup), "utf8")))
      .toEqual({ theme: "dark", version: 1 });
  });

  it("SHA-256 不符：不进入解包/迁移并自动回滚状态", async () => {
    const fx = await fixture();
    let extracted = false;
    let migrated = false;
    await expect(stageUpdate({
      ...fx,
      expectedSha256: "0".repeat(64),
      stateFiles: [fx.pluginRegistry, fx.settings],
      extract: () => { extracted = true; },
      migrate: () => { migrated = true; },
    })).rejects.toMatchObject({ name: "StagedUpdateError", code: "sha256-mismatch", rolledBack: true });
    expect(extracted).toBe(false);
    expect(migrated).toBe(false);
    expect(existsSync(fx.stagingDir)).toBe(false);
    expect(JSON.parse(await readFile(fx.pluginRegistry, "utf8"))).toEqual({ schemaVersion: 2, records: [{ id: "old-plugin" }] });
    expect(JSON.parse(await readFile(fx.settings, "utf8"))).toEqual({ theme: "dark", version: 1 });
  });

  it("迁移中途抛错：恢复原文件、删除迁移新建文件并清理暂存区", async () => {
    const fx = await fixture();
    const createdDuringMigration = join(fx.root, "migration-marker.json");
    await expect(stageUpdate({
      ...fx,
      stateFiles: [fx.pluginRegistry, fx.settings, createdDuringMigration],
      extract: async (_archive, stagingDir) => {
        await writeFile(join(stagingDir, "payload.txt"), "extracted");
      },
      migrate: async () => {
        await writeFile(fx.pluginRegistry, JSON.stringify({ schemaVersion: 2, records: [{ id: "half" }] }));
        await writeFile(fx.settings, JSON.stringify({ theme: "broken", version: 99 }));
        await writeFile(createdDuringMigration, "new file");
        throw new Error("migration boom");
      },
    })).rejects.toMatchObject({ code: "migration-failed", rolledBack: true, message: expect.stringContaining("migration boom") });
    expect(JSON.parse(await readFile(fx.pluginRegistry, "utf8"))).toEqual({ schemaVersion: 2, records: [{ id: "old-plugin" }] });
    expect(JSON.parse(await readFile(fx.settings, "utf8"))).toEqual({ theme: "dark", version: 1 });
    expect(existsSync(createdDuringMigration)).toBe(false);
    expect(existsSync(fx.stagingDir)).toBe(false);
  });

  it("解包失败同样回滚并保留可读的错误码", async () => {
    const fx = await fixture();
    await expect(stageUpdate({
      ...fx,
      stateFiles: [fx.settings],
      extract: async () => { throw new Error("unzip failed"); },
      migrate: () => undefined,
    })).rejects.toMatchObject({ code: "migration-failed", rolledBack: true });
    expect(JSON.parse(await readFile(fx.settings, "utf8"))).toEqual({ theme: "dark", version: 1 });
  });

  it("拒绝坏哈希与不存在的归档（不留下快照目录）", async () => {
    const fx = await fixture();
    await expect(stageUpdate({
      ...fx,
      expectedSha256: "bad",
      stateFiles: [fx.settings],
      extract: () => undefined,
      migrate: () => undefined,
    })).rejects.toBeInstanceOf(StagedUpdateError);
    expect(existsSync(fx.snapshotDir)).toBe(false);
    await expect(stageUpdate({
      ...fx,
      archivePath: join(fx.root, "missing.dmg"),
      stateFiles: [fx.settings],
      extract: () => undefined,
      migrate: () => undefined,
    })).rejects.toMatchObject({ code: "archive-missing" });
    expect(existsSync(fx.snapshotDir)).toBe(false);
  });

  it("快照原子落盘且不留临时目录；可单独回滚", async () => {
    const fx = await fixture();
    const manifest = await createStateSnapshot({ snapshotDir: fx.snapshotDir, stateFiles: [fx.settings, fx.pluginRegistry] });
    expect(manifest.files.map((file) => file.existed)).toEqual([true, true]);
    expect((await readdir(fx.root)).filter((name) => name.startsWith(".cairn-update-snapshot-"))).toEqual([]);
    await writeFile(fx.settings, "mutated");
    await rm(fx.pluginRegistry);
    await rollbackStateSnapshot(fx.snapshotDir);
    expect(JSON.parse(await readFile(fx.settings, "utf8"))).toEqual({ theme: "dark", version: 1 });
    expect(JSON.parse(await readFile(fx.pluginRegistry, "utf8"))).toEqual({ schemaVersion: 2, records: [{ id: "old-plugin" }] });
  });

  it("快照目录已存在时 fail-closed，不覆盖既有备份", async () => {
    const fx = await fixture();
    await mkdir(fx.snapshotDir);
    await expect(createStateSnapshot({ snapshotDir: fx.snapshotDir, stateFiles: [fx.settings] }))
      .rejects.toMatchObject({ code: "snapshot-invalid" });
  });
});
