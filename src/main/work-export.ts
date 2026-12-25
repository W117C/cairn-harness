// 作品导出：源码压缩包给会改代码的人；静态网页另打一份打开即用的 DMG。
// 接收方不必安装 Cairn，也不必自备 Node/pnpm。做不成 DMG 时只给压缩包并说明原因。
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportProject } from "./project-export";
import { diagnoseProjectDirectory } from "./project-templates";

export interface WorkExportClass {
  zip: true;
  dmg: boolean;
  reason: string | null;
}

export type WorkExportOk = { ok: true; dest: string };
export type WorkExportFail = { ok: false; message: string; zipOnly?: true };

const ZIP_ONLY_VITE = "这个项目需要开发环境才能运行，做不成打开即用的安装包。请改用源码压缩包，并让对方自行准备 Node 与 pnpm。";
const ZIP_ONLY_OTHER = "这个项目做不成打开即用的安装包，已改为只提供源码压缩包。";

export function classifyWorkExport(projectDir: string): WorkExportClass {
  const diagnosis = diagnoseProjectDirectory(projectDir);
  if (diagnosis.verdict === "supported" && diagnosis.runKind === "static" && existsSync(join(projectDir, "index.html"))) {
    return { zip: true, dmg: true, reason: null };
  }
  if (diagnosis.runKind === "vite" || diagnosis.form === "vite" || diagnosis.form === "react-vite") {
    return { zip: true, dmg: false, reason: ZIP_ONLY_VITE };
  }
  return { zip: true, dmg: false, reason: diagnosis.hint ?? diagnosis.summary ?? ZIP_ONLY_OTHER };
}

function copyCleanTree(projectDir: string): { ok: true; dir: string; parent: string } | WorkExportFail {
  const parent = mkdtempSync(join(tmpdir(), "cairn-export-"));
  const copied = exportProject(projectDir, parent, { name: "作品" });
  if (!copied.ok) {
    rmSync(parent, { recursive: true, force: true });
    return { ok: false, message: copied.message };
  }
  return { ok: true, dir: copied.dest, parent };
}

export function exportWorkZip(projectDir: string, destZipPath: string): WorkExportOk | WorkExportFail {
  const staged = copyCleanTree(projectDir);
  if (!staged.ok) return staged;
  try {
    const packed = spawnSync("ditto", ["-c", "-k", "--keepParent", staged.dir, destZipPath], { encoding: "utf8" });
    if (packed.status !== 0) {
      return { ok: false, message: `源码压缩包未能生成：${String(packed.stderr ?? packed.stdout ?? "").trim() || "ditto 失败"}` };
    }
    return { ok: true, dest: destZipPath };
  } finally {
    rmSync(staged.parent, { recursive: true, force: true });
  }
}

function writeLauncher(appDir: string): void {
  const macOs = join(appDir, "Contents", "MacOS");
  mkdirSync(macOs, { recursive: true });
  writeFileSync(join(appDir, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>打开作品</string>
  <key>CFBundleIdentifier</key><string>local.cairn.work-launcher</string>
  <key>CFBundleExecutable</key><string>launch</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`);
  const launch = join(macOs, "launch");
  writeFileSync(launch, `#!/bin/bash
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
open "$ROOT/作品/index.html"
`);
  chmodSync(launch, 0o755);
}

export function exportWorkDmg(projectDir: string, destDmgPath: string): WorkExportOk | WorkExportFail {
  const classified = classifyWorkExport(projectDir);
  if (!classified.dmg) {
    return { ok: false, zipOnly: true, message: classified.reason ?? ZIP_ONLY_OTHER };
  }
  const staged = copyCleanTree(projectDir);
  if (!staged.ok) return staged;
  const dmgRoot = mkdtempSync(join(tmpdir(), "cairn-dmg-"));
  try {
    const moved = spawnSync("ditto", [staged.dir, join(dmgRoot, "作品")], { encoding: "utf8" });
    if (moved.status !== 0) {
      return { ok: false, zipOnly: true, message: `作品文件未能装进安装包：${String(moved.stderr ?? "").trim()}` };
    }
    writeLauncher(join(dmgRoot, "打开作品.app"));
    writeFileSync(join(dmgRoot, "打开说明.txt"), [
      "打开这份作品：",
      "1. 若系统提示无法验证开发者，请在「系统设置 → 隐私与安全性」里选择仍要打开。",
      "2. 双击「打开作品」。",
      "3. 也可以直接打开「作品」文件夹里的 index.html。",
      "",
    ].join("\n"));
    if (existsSync(destDmgPath)) rmSync(destDmgPath, { force: true });
    const created = spawnSync("hdiutil", ["create", "-volname", "作品", "-srcfolder", dmgRoot, "-ov", "-format", "UDZO", destDmgPath], { encoding: "utf8" });
    if (created.status !== 0) {
      return { ok: false, zipOnly: true, message: `安装包未能生成：${String(created.stderr ?? created.stdout ?? "").trim() || "hdiutil 失败"}。请改用源码压缩包。` };
    }
    return { ok: true, dest: destDmgPath };
  } finally {
    rmSync(staged.parent, { recursive: true, force: true });
    rmSync(dmgRoot, { recursive: true, force: true });
  }
}
