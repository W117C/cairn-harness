import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { classifyWorkExport, exportWorkDmg, exportWorkZip } from "../src/main/work-export";

const dirs: string[] = [];

function makeDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function writeStaticSite(root: string): void {
  writeFileSync(join(root, "index.html"), "<!doctype html><title>介绍</title><h1>你好</h1>\n");
}

function writeViteSite(root: string): void {
  writeFileSync(join(root, "index.html"), "<!doctype html><title>vite</title>\n");
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "vite-app", dependencies: { vite: "5.0.0" } }));
}

describe("classifyWorkExport", () => {
  it("静态页可 DMG", () => {
    const root = makeDir("cairn-static-");
    writeStaticSite(root);
    expect(classifyWorkExport(root)).toEqual({ zip: true, dmg: true, reason: null });
  });

  it("vite 项目只能 zip", () => {
    const root = makeDir("cairn-vite-");
    writeViteSite(root);
    const got = classifyWorkExport(root);
    expect(got.zip).toBe(true);
    expect(got.dmg).toBe(false);
    expect(got.reason ?? "").toMatch(/开发环境|Node|pnpm|源码/);
  });
});

describe("exportWorkZip", () => {
  it("zip 不含 node_modules 与 .agent", () => {
    const root = makeDir("cairn-zip-src-");
    writeStaticSite(root);
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "node_modules", "x.js"), "secret");
    mkdirSync(join(root, ".agent"));
    writeFileSync(join(root, ".agent", "sessions.json"), "session");
    const destDir = makeDir("cairn-zip-dest-");
    const dest = join(destDir, "work.zip");
    const result = exportWorkZip(root, dest);
    expect(result.ok).toBe(true);
    const listed = spawnSync("unzip", ["-l", dest], { encoding: "utf8" });
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain("index.html");
    expect(listed.stdout).not.toContain("node_modules");
    expect(listed.stdout).not.toContain(".agent");
  });
});

describe("exportWorkDmg", () => {
  it("静态页打出含启动器的 DMG", () => {
    const root = makeDir("cairn-dmg-src-");
    writeStaticSite(root);
    const destDir = makeDir("cairn-dmg-dest-");
    const dest = join(destDir, "work.dmg");
    const result = exportWorkDmg(root, dest);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dest).toBe(dest);
    const mount = makeDir("cairn-dmg-mnt-");
    const attached = spawnSync("hdiutil", ["attach", dest, "-mountpoint", mount, "-nobrowse"], { encoding: "utf8" });
    try {
      expect(attached.status).toBe(0);
      const listing = spawnSync("ls", [mount], { encoding: "utf8" }).stdout;
      expect(listing).toContain("打开作品.app");
      expect(listing).toContain("打开说明.txt");
      expect(readFileSync(join(mount, "作品", "index.html"), "utf8")).toContain("你好");
    } finally {
      spawnSync("hdiutil", ["detach", mount, "-quiet"]);
    }
  });

  it("vite 项目拒绝 DMG 并说明原因", () => {
    const root = makeDir("cairn-dmg-vite-");
    writeViteSite(root);
    const dest = join(makeDir("cairn-dmg-vite-dest-"), "work.dmg");
    const result = exportWorkDmg(root, dest);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.zipOnly).toBe(true);
    expect(result.message).toMatch(/开发环境|Node|pnpm|源码/);
  });
});
