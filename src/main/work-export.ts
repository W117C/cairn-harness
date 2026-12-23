// 作品导出：静态页做成可双击打开的 DMG；做不成时改 zip，并说明原因。
// 目录复制仍走 exportProject（排除 node_modules/dist/.git/.agent/.DS_Store）。
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { diagnoseProjectDirectory } from "./project-templates";
import { exportProject } from "./project-export";

export type WorkExportKind = "dmg" | "zip";

export interface WorkExportDecision {
  kind: WorkExportKind;
  reason?: string;
}

export type WorkExportResult =
  | { ok: true; dest: string; copiedFiles: number; kind: WorkExportKind; reason?: string }
  | { ok: false; reason: "bad-source" | "dest-exists" | "copy-failed" | "pack-failed"; message: string };

const OPEN_NOTE = "打开方法\n\n双击这个文件夹里的 index.html（或 index.htm），用浏览器查看作品。\n不需要安装 Cairn，也不需要安装 Node。\n";
const ZIP_CHUNK = 64 * 1024;

/** 静态入口页、接收方不需要 Cairn/Node 时才能做 DMG。 */
export function decideWorkExport(projectPath: string, platform: NodeJS.Platform = process.platform): WorkExportDecision {
  const diagnosis = diagnoseProjectDirectory(projectPath);
  const staticReady = diagnosis.verdict === "supported" && diagnosis.runKind === "static";
  if (!staticReady) {
    return {
      kind: "zip",
      reason: diagnosis.verdict === "supported" && diagnosis.runKind === "vite"
        ? "这个作品需要安装依赖后才能运行，接收方不一定有 Node，因此导出为 zip。"
        : `${diagnosis.summary}。无法做成可直接打开的 DMG，已改为 zip。`,
    };
  }
  if (platform !== "darwin") {
    return { kind: "zip", reason: "当前系统做不成 DMG，已改为 zip。" };
  }
  return { kind: "dmg" };
}

function crc32Update(crc: number, buf: Buffer): number {
  let c = crc;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return c;
}

function crc32(buf: Buffer): number {
  return (crc32Update(0xffffffff, buf) ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  rel: string;
  abs: string;
  link?: string;
}

function walkFiles(root: string, dir: string, out: ZipEntry[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    const rel = relative(root, abs).split("\\").join("/");
    let st;
    try { st = lstatSync(abs); } catch { continue; }
    if (st.isSymbolicLink()) {
      out.push({ rel, abs, link: readlinkSync(abs) });
      continue;
    }
    if (st.isDirectory()) walkFiles(root, abs, out);
    else if (st.isFile()) out.push({ rel, abs });
  }
}

function writeAll(fd: number, buf: Buffer): void {
  let offset = 0;
  while (offset < buf.length) offset += writeSync(fd, buf, offset, buf.length - offset);
}

function hashFile(path: string): { crc: number; size: number } {
  const fd = openSync(path, "r");
  try {
    let crc = 0xffffffff;
    let size = 0;
    const buf = Buffer.alloc(ZIP_CHUNK);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      size += n;
      crc = crc32Update(crc, buf.subarray(0, n));
    }
    return { crc: (crc ^ 0xffffffff) >>> 0, size };
  } finally {
    closeSync(fd);
  }
}

function copyFileToFd(path: string, destFd: number): void {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(ZIP_CHUNK);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      writeAll(destFd, buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
}

/** 无第三方依赖的 zip（store）。逐文件流式写入，并保留符号链接。 */
export function writeZipFromDirectory(sourceDir: string, destZip: string): number {
  const files: ZipEntry[] = [];
  walkFiles(sourceDir, sourceDir, files);
  mkdirSync(dirname(destZip), { recursive: true });
  const fd = openSync(destZip, "w");
  const centrals: Buffer[] = [];
  let offset = 0;
  try {
    for (const file of files) {
      const hashed = file.link !== undefined
        ? { crc: crc32(Buffer.from(file.link, "utf8")), size: Buffer.byteLength(file.link, "utf8") }
        : hashFile(file.abs);
      const name = Buffer.from(file.rel, "utf8");
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(1 << 11, 6);
      local.writeUInt16LE(0, 8);
      local.writeUInt16LE(0, 10);
      local.writeUInt16LE(0, 12);
      local.writeUInt32LE(hashed.crc, 14);
      local.writeUInt32LE(hashed.size, 18);
      local.writeUInt32LE(hashed.size, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28);
      writeAll(fd, local);
      writeAll(fd, name);
      if (file.link !== undefined) writeAll(fd, Buffer.from(file.link, "utf8"));
      else copyFileToFd(file.abs, fd);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(file.link !== undefined ? 0x0314 : 20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(1 << 11, 8);
      central.writeUInt16LE(0, 10);
      central.writeUInt16LE(0, 12);
      central.writeUInt16LE(0, 14);
      central.writeUInt32LE(hashed.crc, 16);
      central.writeUInt32LE(hashed.size, 20);
      central.writeUInt32LE(hashed.size, 24);
      central.writeUInt16LE(name.length, 28);
      central.writeUInt16LE(0, 30);
      central.writeUInt16LE(0, 32);
      central.writeUInt16LE(0, 34);
      central.writeUInt16LE(0, 36);
      central.writeUInt32LE(file.link !== undefined ? 0xa1ff0000 : 0, 38);
      central.writeUInt32LE(offset, 42);
      centrals.push(Buffer.concat([central, name]));
      offset += 30 + name.length + hashed.size;
    }
    const centralDir = Buffer.concat(centrals);
    writeAll(fd, centralDir);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(centralDir.length, 12);
    end.writeUInt32LE(offset, 16);
    end.writeUInt16LE(0, 20);
    writeAll(fd, end);
  } finally {
    closeSync(fd);
  }
  return files.length;
}

function zipWithSystemTool(sourceDir: string, destZip: string): boolean {
  mkdirSync(dirname(destZip), { recursive: true });
  if (existsSync(destZip)) rmSync(destZip, { force: true });
  const absDest = resolve(destZip);
  const zip = spawnSync("zip", ["-r", "-y", "-q", absDest, "."], { cwd: sourceDir, encoding: "utf8" });
  if (zip.status === 0 && existsSync(absDest)) return true;
  const ditto = spawnSync("ditto", ["-c", "-k", sourceDir, absDest], { encoding: "utf8" });
  return ditto.status === 0 && existsSync(absDest);
}

function packZip(sourceDir: string, destZip: string): void {
  if (zipWithSystemTool(sourceDir, destZip)) return;
  writeZipFromDirectory(sourceDir, destZip);
}

function tryMakeDmg(stageDir: string, destDmg: string): boolean {
  mkdirSync(dirname(destDmg), { recursive: true });
  const diskutil = spawnSync("diskutil", ["image", "create", "from", "--format", "UDZO", "--volumeName", basename(stageDir), stageDir, destDmg], { encoding: "utf8" });
  if (diskutil.status === 0) return true;
  const hdiutil = spawnSync("hdiutil", ["create", "-volname", basename(stageDir), "-srcfolder", stageDir, "-ov", "-format", "UDZO", destDmg], { encoding: "utf8" });
  return hdiutil.status === 0;
}

function withExt(dest: string, ext: ".zip" | ".dmg"): string {
  return dest.toLowerCase().endsWith(ext) ? dest : dest.replace(/\.(zip|dmg)$/i, "") + ext;
}

function refuseUnconfirmed(dest: string, confirmed: string): WorkExportResult | null {
  if (resolve(dest) === resolve(confirmed)) return null;
  if (!existsSync(dest)) return null;
  return { ok: false, reason: "dest-exists", message: `目标已存在：${dest}——保存对话框确认的是 ${confirmed}，没有覆盖这份文件` };
}

/** 把作品打成 zip 或 DMG。destFile 是用户在保存对话框里选的路径。 */
export function exportWorkArchive(
  sourceDir: string,
  destFile: string,
  opts: { platform?: NodeJS.Platform; makeDmg?: (stageDir: string, destDmg: string) => boolean } = {},
): WorkExportResult {
  const platform = opts.platform ?? process.platform;
  const decision = decideWorkExport(sourceDir, platform);
  const stageParent = mkdtempSync(join(tmpdir(), "cairn-work-export-"));
  try {
    const staged = exportProject(sourceDir, stageParent, { name: basename(sourceDir) || "work" });
    if (!staged.ok) return staged;
    const wantDmg = decision.kind === "dmg";
    if (wantDmg) {
      writeFileSync(join(staged.dest, "打开说明.txt"), OPEN_NOTE, "utf8");
      const dest = withExt(destFile, ".dmg");
      const blocked = refuseUnconfirmed(dest, destFile);
      if (blocked !== null) return blocked;
      const made = (opts.makeDmg ?? tryMakeDmg)(staged.dest, dest);
      if (made) return { ok: true, dest, copiedFiles: staged.copiedFiles, kind: "dmg" };
    }
    const dest = withExt(destFile, ".zip");
    const blocked = refuseUnconfirmed(dest, destFile);
    if (blocked !== null) return blocked;
    packZip(staged.dest, dest);
    const reason = wantDmg
      ? "这台 Mac 没能做成 DMG，已改为 zip。"
      : decision.reason;
    return { ok: true, dest, copiedFiles: staged.copiedFiles, kind: "zip", ...(reason !== undefined ? { reason } : {}) };
  } catch (err) {
    return { ok: false, reason: "pack-failed", message: `导出失败：${err instanceof Error ? err.message : String(err)}` };
  } finally {
    rmSync(stageParent, { recursive: true, force: true });
  }
}

export function zipContains(zipPath: string, name: string): boolean {
  return readFileSync(zipPath).includes(Buffer.from(name, "utf8"));
}
