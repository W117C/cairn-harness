// 未发出首条需求的默认作品：路径记在 userData，重启后首页还能读回同一棵树。
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import { defaultProjectsRoot } from "../../../../src/main/project-create";

export interface PendingDefaultWork {
  path: string;
  name: string;
}

const insideProjectsRoot = (path: string, home: string): boolean => {
  const root = resolve(defaultProjectsRoot(home));
  const resolved = resolve(path);
  return resolved.startsWith(root + sep);
};

export function readPendingDefaultWork(file: string, home: string = homedir()): PendingDefaultWork | null {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { path?: unknown; name?: unknown };
    if (typeof parsed.path !== "string" || typeof parsed.name !== "string") return null;
    if (parsed.path.trim() === "" || parsed.name.trim() === "") return null;
    if (!insideProjectsRoot(parsed.path, home)) return null;
    if (!existsSync(parsed.path) || !statSync(parsed.path).isDirectory()) return null;
    return { path: parsed.path, name: parsed.name };
  } catch {
    return null;
  }
}

export function writePendingDefaultWork(file: string, record: PendingDefaultWork | null): void {
  if (record === null) {
    try { unlinkSync(file); } catch { /* 没有待续作品时不必留下空文件 */ }
    return;
  }
  writeFileSync(file, JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
}
