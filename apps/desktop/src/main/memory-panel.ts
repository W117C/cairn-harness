// 记忆面板的服务端一半：把三层目录数出来（主题数 + 字节），交给核心的纯投影折成行。
//
// 只读、只数：不写、不建目录、不猜（目录不存在 ⇒ 0）。
// 主题 = `<dir>/<name>.md`；真实索引 MEMORY.md 与强度账都不是主题。
import { lstat, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { memoryPanelView, type MemoryPanelView } from "../../../../src/agent/memory/panel";
import { memberMemoryDir } from "../../../../src/agent/memory/scope";
import { memberMemoryGuard, MEMORY_INDEX, MEMORY_STATS_FILE } from "../../../../src/agent/memory/store";

export async function dirStat(dir: string, opts: { guard?: () => Promise<void>; noFollow?: boolean } = {}): Promise<{ dir: string; topics: number; bytes: number }> {
  let names: string[] = [];
  try {
    await opts.guard?.();
    names = await readdir(dir);
  } catch {
    return { dir, topics: 0, bytes: 0 };
  }
  const topics = names.filter((name) => name.endsWith(".md") && name !== MEMORY_INDEX && name !== MEMORY_STATS_FILE);
  let bytes = 0;
  let counted = 0;
  for (const name of topics) {
    try {
      await opts.guard?.();
      const st = opts.noFollow === true ? await lstat(join(dir, name)) : await stat(join(dir, name));
      if (opts.noFollow === true && !st.isFile()) continue;
      bytes += st.size;
      counted += 1;
    } catch { /* 数不出来就当 0，不假装有 */ }
  }
  return { dir, topics: opts.noFollow === true ? counted : topics.length, bytes };
}

export async function memoryPanelFor(input: {
  projectDir: string;
  teamDir: string;
  memoryHome: string;
  members: readonly { id: string; memoryGeneration?: string }[];
}): Promise<MemoryPanelView> {
  const project = await dirStat(input.projectDir);
  const team = await dirStat(input.teamDir);
  const resolved = await Promise.all(input.members.map(async (member) => {
    let dir: string;
    try {
      dir = memberMemoryDir(input.memoryHome, member.id, member.memoryGeneration);
    } catch {
      // 档案可保留 legacy Unicode id；非法记忆身份只跳过这一行，不拖垮整个面板。
      return null;
    }
    const guard = memberMemoryGuard(input.memoryHome, member.id, member.memoryGeneration ?? "legacy");
    return { memberId: member.id, ...(await dirStat(dir, { guard, noFollow: true })) };
  }));
  const members = resolved.filter((member): member is NonNullable<typeof member> => member !== null);
  return memoryPanelView({ project, team, members });
}
