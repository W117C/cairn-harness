// M2e：信任门（§9.8）。项目级插件（.agent/plugins/）首次加载出信任卡；未信任只列出、
// hook/MCP/LSP 一律不激活；信任决议持久化（tmp+rename 原子写，仿 SettingsStore）。
// 用户级插件免信任（用户自己装的）；散装 skill 免信任（纯 markdown，无执行面）。
import { createHash } from "node:crypto";
import { readFile, rm, readdir, stat, lstat } from "node:fs/promises";
import { readFileBounded } from "../../fs-safe-read.js";
import { basename, dirname, join, relative, resolve } from "node:path";
import { writeFileAtomic } from "../../atomic-write";
import { enqueueByKey } from "../../keyed-queue";
import { withProcessLockFile } from "../../main/lock-file";
import { pluginSnapshot } from "./snapshot";

export type TrustState = "trusted" | "declined" | "pending";

interface TrustFile {
  trusted: string[];
  declined: string[];
}

/** 信任表那份文本的**唯一**读取口径（第 432 页给 `--doctor` 用，装载路径 `TrustStore.load` 走同一个函数）。
 *  返回**条目数组**而不是计数：doctor 报的数字就是装载时真正在用的那份表取 `length`，
 *  不是它自己按另一套口径数出来的第二份事实（本仓点名的「登记表与表所指的行为各算一次 ⇒ 表退化成注释」）。
 *  返回值 `null` ＝「读不出」（JSON 坏、顶层不是对象）——调用方必须把它当第三态，
 *  不许折成「0 条已批准」：那等于把「没尺」报成「干净」。
 *  数组里非字符串的条目按既有口径丢掉（不因为脏条目让整份表失效）。 */
export function parseTrustFile(text: string): { trusted: string[]; declined: string[] } | null {
  let parsed: Partial<TrustFile> | null = null;
  try {
    parsed = JSON.parse(text) as Partial<TrustFile>;
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const of = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s) => typeof s === "string") : []);
  return { trusted: of(parsed.trusted), declined: of(parsed.declined) };
}

// 单目录子集仍沿用既有指纹，整包指纹与装载共享 pluginSnapshot。
const FP_MAX_FILES = 5_000;
const FP_MAX_FILE_BYTES = 8 * 1024 * 1024;

/** 指纹结果（E1/E2，审查 P1-11/P1-12）：bounded=true 表示本指纹**不能**完整绑定插件内容
 *  （文件数超帽 / 单文件超大 / 目录内存在软链）——信任判定必须 fail-closed（视为 pending），
 *  不允许复用旧信任记录：帽外新增或改写的恶意 hooks/MCP 配置在截断指纹下逐字不变。 */
export interface PluginFingerprint {
  fp: string;
  bounded: boolean;
}

/** 完整插件的指纹和装载内容来自同一份快照。 */
export async function pluginFingerprintEx(root: string): Promise<PluginFingerprint> {
  const snapshot = await pluginSnapshot(root);
  return { fp: snapshot.fp, bounded: snapshot.bounded };
}

/** 只绑定根下若干相对目录的指纹（外部声明式来源用）：opencode/pi 的根目录里还可能有
 *  `plugins/`、`extensions/` 这类**不导入**的代码面；把它们算进指纹会让改一个无关代码插件
 *  也触发重新信任。相对路径仍从 `root` 起算（`skills/x/SKILL.md`），与完整指纹同一套命名。 */
export async function pluginFingerprintSubsetEx(root: string, relDirs: readonly string[]): Promise<PluginFingerprint> {
  const dirs = relDirs.map((d) => join(root, d)).sort();
  let bounded = false;
  const real: string[] = [];
  for (const dir of dirs) {
    const st = await lstat(dir).catch(() => null);
    if (st === null) continue;
    if (st.isSymbolicLink()) { bounded = true; continue; } // 与 walk 同口径：软链 fail-closed
    if (st.isDirectory()) real.push(dir);
  }
  const res = await fingerprintDirs(root, real);
  return bounded ? { ...res, bounded: true } : res;
}

async function fingerprintDirs(root: string, startDirs: readonly string[]): Promise<PluginFingerprint> {
  const parts: string[] = [];
  let count = 0;
  let bounded = false;
  const walk = async (dir: string): Promise<void> => {
    if (count >= FP_MAX_FILES) {
      bounded = true; // E1：超帽不再静默截断——剩余内容未入指纹 = 绑定不完整
      return;
    }
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      bounded = true; // 读不出 = 这部分内容没绑定（旧实现静默 return）
      return;
    }
    for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (count >= FP_MAX_FILES) {
        bounded = true;
        return;
      }
      const abs = join(dir, ent.name);
      if (ent.isSymbolicLink()) {
        bounded = true; // E2：软链（文件或目录）一律 fail-closed——加载侧会 follow 而指纹不跟
        continue;
      }
      if (ent.isDirectory()) {
        if (ent.name === ".git") {
          // 版本库元数据不整体入指纹（churn 大），但**可执行面**必须绑定：
          // manifest 可以把 hooks 指向 `.git/hooks.json`，整目录跳过会让批准后替换 hook 指纹不变。
          await walkGitMeta(abs);
          continue;
        }
        await walk(abs);
        continue;
      }
      if (!ent.isFile()) continue;
      // 同一句柄上量、读：超大/读不到都按「绑定不完整」处理（信任会被拒绝），语义与原实现一致。
      const read = await readFileBounded(abs, FP_MAX_FILE_BYTES);
      if (!read.ok) { bounded = true; continue; }
      count++;
      parts.push(relative(root, abs).replaceAll("\\", "/") + ":" + createHash("sha1").update(read.bytes).digest("hex"));
    }
  };
  /** `.git` 里只绑定会参与执行的两处：config（可重定向 hooksPath）与 hooks/ 下的全部文件。 */
  const walkGitMeta = async (gitDir: string): Promise<void> => {
    const config = await readFile(join(gitDir, "config")).catch(() => null);
    if (config !== null) {
      count++;
      parts.push(relative(root, join(gitDir, "config")).replaceAll("\\", "/") + ":" + createHash("sha1").update(config).digest("hex"));
    }
    const hooksDir = join(gitDir, "hooks");
    let hooks;
    try { hooks = await readdir(hooksDir, { withFileTypes: true }); }
    catch { return; } // 没有 hooks 目录是常态
    for (const ent of hooks.sort((a, b) => a.name.localeCompare(b.name))) {
      if (ent.isSymbolicLink()) { bounded = true; continue; }
      if (!ent.isFile()) continue;
      const abs = join(hooksDir, ent.name);
      const content = await readFile(abs).catch(() => null);
      if (content === null) { bounded = true; continue; }
      count++;
      parts.push(relative(root, abs).replaceAll("\\", "/") + ":" + createHash("sha1").update(content).digest("hex"));
    }
  };
  for (const dir of startDirs) {
    if (dir !== root && !(await stat(dir).then((s) => s.isDirectory(), () => false))) continue;
    await walk(dir);
  }
  return {
    fp: createHash("sha256").update(parts.sort().join("\n")).digest("hex").slice(0, 32),
    bounded,
  };
}

/** 兼容口径（既有调用点）：只取指纹串。信任判定面请用 pluginFingerprintEx（bounded 须 fail-closed）。 */
export async function pluginFingerprint(root: string): Promise<string> {
  return (await pluginFingerprintEx(root)).fp;
}

const trustWrites = new Map<string, Promise<void>>();

export class TrustStore {
  private cache: TrustFile | null = null;

  constructor(private readonly file: string) {}

  private async load(): Promise<TrustFile> {
    const raw = await readFile(this.file, "utf8").catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    });
    return parseTrustFile(raw) ?? { trusted: [], declined: [] };
  }

  private async persist(state: TrustFile): Promise<void> {
    // 临时名由目标文件名派生（见 src/atomic-write），清理前缀同样派生：写死的名字在
    // trustFile 被换掉时清不到自己留下的残留。
    const dir = dirname(this.file);
    const prefix = basename(this.file) + ".tmp-";
    try {
      for (const name of await readdir(dir)) {
        if (name.startsWith(prefix)) await rm(join(dir, name), { force: true });
      }
    } catch {
      /* 清理失败不阻塞主写入 */
    }
    await writeFileAtomic(this.file, JSON.stringify(state, null, 2) + "\n");
  }

  private async update(mutate: (previous: TrustFile) => TrustFile): Promise<void> {
    const key = resolve(this.file);
    // Desktop and kernel processes read the latest state while holding the same lock.
    await enqueueByKey(trustWrites, key, () => withProcessLockFile(key + ".lock", async () => {
      const previous = await this.load();
      const next = mutate(previous);
      if (next !== previous) await this.persist(next);
      this.cache = next;
    }, { mode: 0o600, unavailableMessage: "其他进程正在更新插件信任记录，请稍后重试" }));
  }

  /** 有界指纹的拒绝单独登记，完整内容以后仍可重新审批。 */
  private entryKey(absRoot: string, fingerprint: string, bounded: boolean): string {
    return absRoot + "@" + fingerprint + (bounded ? "+b" : "");
  }

  /** 决议查询：未记录 = pending（首次加载出信任卡）。
   *  bounded 指纹**不可批准**：它没绑定软链目标/超帽/读不出的那部分内容，批准后替换那些内容
   *  指纹逐字不变 ⇒ 等于授权绑路径。bounded 只允许 declined（明确拒绝）。 */
  async status(absRoot: string, fingerprint: string, bounded = false): Promise<TrustState> {
    await this.warm();
    return this.statusSync(absRoot, fingerprint, bounded);
  }

  /** 同步查询（发现器 trustStatus 回调是同步口；以已加载缓存为准）。 */
  statusSync(absRoot: string, fingerprint: string, bounded = false): TrustState {
    if (!this.cache) return "pending";
    const key = this.entryKey(absRoot, fingerprint, bounded);
    if (!bounded && this.cache.trusted.includes(key)) return "trusted";
    if (this.cache.declined.includes(key)) return "declined";
    return "pending";
  }

  /** 预热缓存（发现器同步口之前调用一次）。 */
  async warm(): Promise<void> {
    this.cache = await this.load().catch(() => null);
  }

  /** 按内容指纹登记用户决议。 */
  async decide(absRoot: string, trusted: boolean, fingerprint: string, bounded = false): Promise<void> {
    if (trusted && bounded) {
      throw new Error(
        "插件内容指纹不完整（含软链 / 超出指纹上限 / 有文件读不出），不能批准："
        + "那部分内容没有绑定，批准后可以不经重新授权被替换。请把插件改成普通文件布局后重试。",
      );
    }
    await this.update((s) => {
      const entry = this.entryKey(absRoot, fingerprint, bounded);
      const other = this.entryKey(absRoot, fingerprint, !bounded);
      const keep = (key: string) => key !== absRoot && key !== entry && key !== other;
      const next: TrustFile = {
        // 清掉同路径同指纹的旧决议（两种有界形态 + 旧版裸路径一并移除，避免残留相反决议）
        trusted: s.trusted.filter(keep),
        declined: s.declined.filter(keep),
      };
      (trusted ? next.trusted : next.declined).push(entry);
      return next;
    });
  }

  /** 卸载时移除该路径的全部历史指纹决议；只匹配精确根或其 `@指纹` 条目。 */
  async forget(absRoot: string): Promise<void> {
    await this.update((s) => {
      const matches = (entry: string): boolean => entry === absRoot || entry.startsWith(absRoot + "@");
      const trusted = s.trusted.filter((entry) => !matches(entry));
      const declined = s.declined.filter((entry) => !matches(entry));
      return trusted.length === s.trusted.length && declined.length === s.declined.length ? s : { trusted, declined };
    });
  }
}
