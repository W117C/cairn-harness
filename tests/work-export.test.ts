import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decideWorkExport, exportWorkArchive, writeZipFromDirectory, zipContains } from "../src/main/work-export";

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "cairn-work-exp-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("decideWorkExport", () => {
  it("静态入口页在 macOS 上可以做 DMG", () => {
    const src = tmp();
    writeFileSync(join(src, "index.html"), "<h1>hi</h1>", "utf8");
    expect(decideWorkExport(src, "darwin")).toEqual({ kind: "dmg" });
  });

  it("Vite 项目不能做成免 Node 的 DMG，改 zip 并说明原因", () => {
    const src = tmp();
    writeFileSync(join(src, "index.html"), "<h1>hi</h1>", "utf8");
    writeFileSync(join(src, "package.json"), JSON.stringify({ dependencies: { vite: "1.0.0" } }), "utf8");
    const d = decideWorkExport(src, "darwin");
    expect(d.kind).toBe("zip");
    expect(d.reason).toMatch(/zip/);
  });

  it("没有入口页时改 zip", () => {
    const src = tmp();
    writeFileSync(join(src, "notes.txt"), "x", "utf8");
    expect(decideWorkExport(src, "darwin").kind).toBe("zip");
  });
});

describe("exportWorkArchive", () => {
  it("非 macOS 导出 zip，并带上原因", () => {
    const src = tmp();
    writeFileSync(join(src, "index.html"), "<h1>hi</h1>", "utf8");
    mkdirSync(join(src, "node_modules"));
    writeFileSync(join(src, "node_modules", "x.js"), "1", "utf8");
    const dest = join(tmp(), "out");
    const r = exportWorkArchive(src, dest, { platform: "linux" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kind).toBe("zip");
    expect(r.dest.endsWith(".zip")).toBe(true);
    expect(r.reason).toMatch(/DMG/);
    expect(zipContains(r.dest, "index.html")).toBe(true);
    expect(zipContains(r.dest, "node_modules")).toBe(false);
  });

  it("macOS 上 DMG 失败时回退 zip", () => {
    const src = tmp();
    writeFileSync(join(src, "index.html"), "<h1>hi</h1>", "utf8");
    const dest = join(tmp(), "site.dmg");
    const r = exportWorkArchive(src, dest, { platform: "darwin", makeDmg: () => false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kind).toBe("zip");
    expect(r.reason).toMatch(/zip/);
    expect(readFileSync(r.dest).subarray(0, 2).toString()).toBe("PK");
  });

  it("writeZipFromDirectory 写出可识别的 zip", () => {
    const src = tmp();
    writeFileSync(join(src, "index.html"), "<h1>hi</h1>", "utf8");
    const zip = join(tmp(), "a.zip");
    expect(writeZipFromDirectory(src, zip)).toBe(1);
    expect(zipContains(zip, "index.html")).toBe(true);
  });
});
