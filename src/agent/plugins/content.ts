// 插件内容目录的共用读取器：容器插件与外部声明式来源（opencode / pi）走同一套解析。
// 分出来是为了不出现第二份「怎么读 commands/*.md、agents/*.md」——外部来源多抄一份，
// 两边的 frontmatter 默认值（name 回退文件名、description 缺省空串）迟早漂。
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { snapshotListDirectory, snapshotReadBytes, snapshotReadText, type PluginSnapshot } from "./snapshot";
import { fmString, parseFrontmatter } from "./frontmatter";
import type { AgentRoleEntry, PromptCommandEntry, SkillEntry } from "./types";

export async function dirExists(p: string): Promise<boolean> {
  try { return (await stat(p)).isDirectory(); } catch { return false; }
}

/** 装载一个 skill 条目（容器内或散装）；frontmatter name/description 缺省回退目录名。 */
export async function loadSkillEntry(
  plugin: string | null,
  root: string,
  dirName: string,
  dir: string,
  snapshot?: PluginSnapshot,
): Promise<SkillEntry | null> {
  const path = join(dir, "SKILL.md");
  let text: string | null;
  if (snapshot) {
    text = snapshotReadText(root, path, snapshot);
    if (text === null) return null;
  } else {
    try {
      text = await readFile(path, "utf8");
    } catch {
      return null;
    }
  }
  const { frontmatter, body } = parseFrontmatter(text);
  const resources = await readSkillResources(root, dir, snapshot?.bounded === false ? snapshot : undefined);
  return {
    plugin,
    name: fmString(frontmatter, "name") ?? dirName,
    description: fmString(frontmatter, "description") ?? "",
    path,
    frontmatter,
    body,
    ...(resources.length > 0 ? { resources } : {}),
  };
}

/** L2 资源索引最多 60 个，优先使用已绑定的完整快照。
 *  顶层只下探约定目录（references/scripts/assets/templates），顶层散文件也登记；
 *  更深层目录允许下探到 RESOURCE_MAX_DEPTH，避免把 node_modules/隐藏目录带进来。 */
const RESOURCE_MAX_FILES = 60;
const RESOURCE_MAX_DEPTH = 3;
const RESOURCE_TOP_DIRS = new Set(["references", "scripts", "assets", "templates"]);

async function readSkillResources(root: string, dir: string, snapshot?: PluginSnapshot): Promise<{ path: string; bytes: number }[]> {
  const out: { path: string; bytes: number }[] = [];
  const walk = async (current: string, prefix: string, depth: number): Promise<void> => {
    if (out.length >= RESOURCE_MAX_FILES) return;
    const entries: { name: string; directory: boolean; size?: number }[] = snapshot
      ? snapshotListDirectory(root, current, snapshot).map((name) => {
          const content = snapshotReadBytes(root, join(current, name), snapshot);
          return { name, directory: content === null, size: content?.length };
        })
      : (await readdir(current, { withFileTypes: true }).catch(() => []))
          .filter((ent) => ent.isDirectory() || ent.isFile())
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((ent) => ({ name: ent.name, directory: ent.isDirectory() }));
    for (const ent of entries) {
      if (out.length >= RESOURCE_MAX_FILES) break;
      if (ent.name === "SKILL.md" || ent.name.startsWith(".") || ent.name === "node_modules") continue;
      const rel = prefix === "" ? ent.name : prefix + "/" + ent.name;
      const abs = join(current, ent.name);
      if (ent.directory) {
        if (depth === 0 && !RESOURCE_TOP_DIRS.has(ent.name)) continue;
        if (depth + 1 > RESOURCE_MAX_DEPTH) continue;
        await walk(abs, rel, depth + 1);
        continue;
      }
      const bytes = ent.size ?? (await stat(abs).catch(() => null))?.size;
      if (bytes !== undefined) out.push({ path: rel, bytes });
    }
  };
  await walk(dir, "", 0);
  return out;
}

/** skills/<name>/SKILL.md 整个目录的条目（目录不存在 = 空表）。 */
export async function readSkillEntries(
  root: string,
  dirName: string,
  plugin: string | null,
  snapshot?: PluginSnapshot,
): Promise<SkillEntry[]> {
  const skillsRoot = join(root, dirName);
  const names = snapshot
    ? snapshotListDirectory(root, skillsRoot, snapshot)
    : (await dirExists(skillsRoot) ? await readdir(skillsRoot) : []);
  const out: SkillEntry[] = [];
  for (const dir of names.sort()) {
    const abs = join(skillsRoot, dir);
    if (!snapshot && !(await dirExists(abs))) continue;
    const entry = await loadSkillEntry(plugin, root, dir, abs, snapshot);
    if (entry) out.push(entry);
  }
  return out;
}

/** commands/*.md → PromptCommandEntry（模板正文与 frontmatter 均为插件契约原样）。 */
export async function readCommandEntries(
  root: string,
  dirName: string,
  plugin: string | null,
  snapshot?: PluginSnapshot,
): Promise<PromptCommandEntry[]> {
  const commandsRoot = join(root, dirName);
  const names = snapshot
    ? snapshotListDirectory(root, commandsRoot, snapshot)
    : (await dirExists(commandsRoot) ? await readdir(commandsRoot) : []);
  const out: PromptCommandEntry[] = [];
  for (const f of names.sort()) {
    if (!f.endsWith(".md")) continue;
    const entry = await readCommandFile(root, join(commandsRoot, f), f.slice(0, -3), plugin, snapshot);
    if (entry) out.push(entry);
  }
  return out;
}

/** 递归读命令目录（Claude / Qoder 允许 `commands/<ns>/<name>.md`）。
 *  命令名取相对路径、`/` 换成 `:`：`opsx/new.md` → `opsx:new`（调用名 `/plugin:opsx:new`）。
 *  软链目录不跟随（Dirent 不是目录 ⇒ 跳过），与插件内容的软链 fail-closed 口径一致。 */
export async function readCommandEntriesDeep(root: string, dirName: string, plugin: string | null): Promise<PromptCommandEntry[]> {
  const commandsRoot = join(root, dirName);
  if (!(await dirExists(commandsRoot))) return [];
  const out: PromptCommandEntry[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(abs, prefix + ent.name + ":");
        continue;
      }
      if (!ent.isFile() || !ent.name.endsWith(".md")) continue;
      const entry = await readCommandFile(root, abs, prefix + ent.name.slice(0, -3), plugin);
      if (entry) out.push(entry);
    }
  };
  await walk(commandsRoot, "");
  return out;
}

async function readCommandFile(
  root: string,
  abs: string,
  name: string,
  plugin: string | null,
  snapshot?: PluginSnapshot,
): Promise<PromptCommandEntry | null> {
  const text = snapshot ? snapshotReadText(root, abs, snapshot) : await readFile(abs, "utf8").catch(() => null);
  if (text === null) return null;
  const { frontmatter, body } = parseFrontmatter(text);
  return {
    plugin,
    name,
    description: fmString(frontmatter, "description") ?? "",
    path: abs,
    frontmatter,
    body,
  };
}

/** agents/*.md → AgentRoleEntry（name 缺省回退文件名）。 */
export async function readAgentEntries(
  root: string,
  dirName: string,
  plugin: string,
  snapshot?: PluginSnapshot,
): Promise<AgentRoleEntry[]> {
  const agentsRoot = join(root, dirName);
  const names = snapshot
    ? snapshotListDirectory(root, agentsRoot, snapshot)
    : (await dirExists(agentsRoot) ? await readdir(agentsRoot) : []);
  const out: AgentRoleEntry[] = [];
  for (const f of names.sort()) {
    if (!f.endsWith(".md")) continue;
    const abs = join(agentsRoot, f);
    const text = snapshot ? snapshotReadText(root, abs, snapshot) ?? "" : await readFile(abs, "utf8").catch(() => "");
    const { frontmatter, body } = parseFrontmatter(text);
    out.push({
      plugin,
      name: fmString(frontmatter, "name") ?? f.slice(0, -3),
      description: fmString(frontmatter, "description") ?? "",
      path: abs,
      frontmatter,
      body,
    });
  }
  return out;
}
