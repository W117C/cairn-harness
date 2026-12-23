// 未选文件夹就开做：作品落到 ~/CairnProjects，名字来自首条需求。
import { existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { defaultProjectsRoot } from "./project-create";
import { PROJECT_NAME_BAD_CHARS, validateProjectFolderName } from "../project-name";

const NAME_MAX = 40;

function stampName(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `作品 ${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** 首条用户需求 → 合法文件夹名。空、全是非法字符时回落到带日期的「作品」。 */
export function workNameFromPrompt(text: string, now: Date = new Date()): string {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  const cleaned = first.replace(new RegExp(PROJECT_NAME_BAD_CHARS.source, "g"), " ").replace(/\s+/g, " ").trim().slice(0, NAME_MAX).trim();
  const checked = validateProjectFolderName(cleaned);
  if (checked.ok) return checked.name;
  return stampName(now);
}

/** 在 CairnProjects 下建一个尚不存在的作品目录，重名时加序号。 */
export function createDefaultWorkFolder(
  nameHint: string | undefined,
  home: string = homedir(),
  now: Date = new Date(),
): { name: string; path: string } {
  const base = workNameFromPrompt(nameHint ?? "", now);
  const root = defaultProjectsRoot(home);
  mkdirSync(root, { recursive: true });
  for (let n = 1; n < 1000; n++) {
    const name = n === 1 ? base : `${base} ${String(n)}`;
    const checked = validateProjectFolderName(name);
    if (!checked.ok) continue;
    const path = join(root, checked.name);
    if (existsSync(path)) continue;
    mkdirSync(path);
    return { name: checked.name, path };
  }
  throw new Error(`无法在 ${root} 下创建作品目录`);
}

/** 还没写入任何文件的默认作品，首条需求仍可改用需求名。 */
export function defaultWorkIsEmpty(path: string): boolean {
  try { return readdirSync(path).length === 0; } catch { return false; }
}

/** 把空的默认作品目录改成首条需求的名字。目标名已被占用时加序号。 */
export function renameDefaultWorkFolder(
  path: string,
  nameHint: string,
  home: string = homedir(),
  now: Date = new Date(),
): { name: string; path: string } {
  const base = workNameFromPrompt(nameHint, now);
  const root = defaultProjectsRoot(home);
  if (basename(path) === base) return { name: base, path };
  for (let n = 1; n < 1000; n++) {
    const name = n === 1 ? base : `${base} ${String(n)}`;
    const checked = validateProjectFolderName(name);
    if (!checked.ok) continue;
    const next = join(root, checked.name);
    if (next === path) return { name: checked.name, path };
    if (existsSync(next)) continue;
    renameSync(path, next);
    return { name: checked.name, path: next };
  }
  throw new Error(`无法把作品目录改名为 ${base}`);
}
