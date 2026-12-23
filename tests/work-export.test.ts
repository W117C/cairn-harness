import { lstatSync, mkdtempSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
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

  it("writeZipFromDirectory 写出可识别的 zip，并保留符号链接", () => {
    const src = tmp();
    writeFileSync(join(src, "index.html"), "<h1>hi</h1>", "utf8");
    symlinkSync("index.html", join(src, "alias.html"));
    const zip = join(tmp(), "a.zip");
    expect(writeZipFromDirectory(src, zip)).toBe(2);
    expect(zipContains(zip, "index.html")).toBe(true);
    expect(zipContains(zip, "alias.html")).toBe(true);
    const listed = spawnSync("python3", ["-c", "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); i=z.getinfo('alias.html'); print(i.external_attr >> 16); print(z.read('alias.html').decode())", zip], { encoding: "utf8" });
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain("41471");
    expect(listed.stdout).toContain("index.html");
  });

  it("改写后的落点若已存在且不是用户确认的路径，拒绝覆盖", () => {
    const src = tmp();
    writeFileSync(join(src, "index.html"), "<h1>hi</h1>", "utf8");
    const dir = tmp();
    const confirmed = join(dir, "site.dmg");
    const rewritten = join(dir, "site.zip");
    writeFileSync(rewritten, "keep-me", "utf8");
    const r = exportWorkArchive(src, confirmed, { platform: "linux" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toBe("dest-exists");
    expect(readFileSync(rewritten, "utf8")).toBe("keep-me");
  });

  it("导出 zip 时作品里的内部链接还在", () => {
    const src = tmp();
    writeFileSync(join(src, "index.html"), "<h1>hi</h1>", "utf8");
    writeFileSync(join(src, "style.css"), "h1{color:red}", "utf8");
    symlinkSync("style.css", join(src, "theme.css"));
    const dest = join(tmp(), "out.zip");
    const r = exportWorkArchive(src, dest, { platform: "linux" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(zipContains(r.dest, "theme.css")).toBe(true);
    const extracted = tmp();
    const unzip = spawnSync("unzip", ["-q", r.dest, "-d", extracted], { encoding: "utf8" });
    if (unzip.status === 0) {
      expect(lstatSync(join(extracted, "theme.css")).isSymbolicLink()).toBe(true);
      expect(readlinkSync(join(extracted, "theme.css"))).toBe("style.css");
    }
  });
});
