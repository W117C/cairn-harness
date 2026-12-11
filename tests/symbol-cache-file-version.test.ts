import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildImpact } from "../src/agent/impact/index.js";
import { buildMap, createMapBuilder } from "../src/agent/map/build.js";

const dirs: string[] = [];
const originalTime = new Date("2024-01-01T00:00:00Z");

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "symbol-cache-version-"));
  dirs.push(dir);
  const workspace = join(dir, "workspace");
  await mkdir(workspace);
  const file = join(workspace, "source.ts");
  await writeFile(file, "export function before() { return 1; }\n");
  await utimes(file, originalTime, originalTime);
  return { workspace, file, cacheDir: join(dir, "tags"), indexDir: join(dir, "index") };
}

async function changeContents(file: string): Promise<void> {
  const before = await stat(file);
  await writeFile(file, "export function afterx() { return 1; }\n");
  await utimes(file, originalTime, originalTime);
  const after = await stat(file);
  expect([after.size, after.mtimeMs]).toEqual([before.size, before.mtimeMs]);
}

function commitSource(workspace: string): void {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: workspace, stdio: "ignore" });
  git("init");
  git("add", "source.ts");
  git("-c", "user.email=judge@example.invalid", "-c", "user.name=Judge", "-c", "core.hooksPath=/dev/null",
    "commit", "--no-gpg-sign", "-m", "fixture");
}

describe("symbol cache file versions", () => {
  it("refreshes a rendered map when an edit preserves the size and mtime", async () => {
    const { workspace, file, cacheDir } = await fixture();
    const opts = { workspace, tagsCacheDir: cacheDir };
    const map = createMapBuilder();
    expect((await map.build(opts)).text).toContain("before");
    expect((await map.build(opts)).fromRenderCache).toBe(true);
    await changeContents(file);
    const next = await map.build(opts);
    expect(next.fromRenderCache).toBe(false);
    expect(next.text).toContain("afterx");
    expect(next.text).not.toContain("before");
  });

  it("refreshes on-disk tags when an edit preserves the size and mtime", async () => {
    const { workspace, file, cacheDir } = await fixture();
    const opts = { workspace, tagsCacheDir: cacheDir };
    expect((await buildMap(opts)).text).toContain("before");
    expect((await buildMap(opts)).fromTagsCache).toBe(1);
    await changeContents(file);
    const next = await buildMap(opts);
    expect(next.parsed).toBe(1);
    expect(next.text).toContain("afterx");
  });

  it("refreshes an impact index and its tags when an edit preserves the size and mtime", async () => {
    const { workspace, file, cacheDir, indexDir } = await fixture();
    commitSource(workspace);
    const opts = { workspace, cacheDir, indexDir, persistIndex: true };
    expect((await buildImpact(opts)).defs.has("before")).toBe(true);
    expect((await buildImpact(opts)).fromIndex).toBe(true);
    await changeContents(file);
    const next = await buildImpact(opts);
    expect(next.fromIndex).toBeUndefined();
    expect(next.defs.has("afterx")).toBe(true);
    expect(next.defs.has("before")).toBe(false);
    expect((await buildImpact(opts)).fromIndex).toBe(true);
  });

  it("reports the current count of files outside the cap when reusing an impact index", async () => {
    const { workspace, cacheDir, indexDir } = await fixture();
    commitSource(workspace);
    const opts = { workspace, cacheDir, indexDir, persistIndex: true, maxFiles: 1 };
    expect((await buildImpact(opts)).candidates).toBe(1);
    const older = join(workspace, "older.ts");
    await writeFile(older, "export const other = 0;\n");
    await utimes(older, 946684800, 946684800);
    const next = await buildImpact(opts);
    expect(next.fromIndex).toBe(true);
    expect(next.files).toEqual(["source.ts"]);
    expect(next.candidates).toBe(2);
  });
});
