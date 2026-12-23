// 作品导出：静态页做成可双击打开的 DMG；做不成时改 zip，并说明原因。
// 目录复制仍走 exportProject（排除 node_modules/dist/.git/.agent/.DS_Store）。
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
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

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function walkFiles(root: string, dir: string, out: { rel: string; abs: string }[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(root, abs, out);
    else if (entry.isFile()) out.push({ rel: relative(root, abs).split("\\").join("/"), abs });
  }
}

/** 无第三方依赖的 zip（store）。测试与非 macOS 都能解开。 */
export function writeZipFromDirectory(sourceDir: string, destZip: string): number {
  const files: { rel: string; abs: string }[] = [];
  walkFiles(sourceDir, sourceDir, files);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const data = readFileSync(file.abs);
    const name = Buffer.from(file.rel, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(1 << 11, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const localFull = Buffer.concat([local, name, data]);
    locals.push(localFull);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(1 << 11, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    offset += localFull.length;
  }
  const centralDir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  writeFileSync(destZip, Buffer.concat([...locals, centralDir, end]));
  return files.length;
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
      const made = (opts.makeDmg ?? tryMakeDmg)(staged.dest, dest);
      if (made) return { ok: true, dest, copiedFiles: staged.copiedFiles, kind: "dmg" };
    }
    const dest = withExt(destFile, ".zip");
    writeZipFromDirectory(staged.dest, dest);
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
