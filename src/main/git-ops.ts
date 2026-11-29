// v11 主界面批：git 两闸（项目 chip 的"在场景"读数 + 从 Git 仓库克隆）。
// core 层、electron-free；execFile 无 shell（URL 已白名单，参数不经 shell 解释）。
// 口径：一切失败进 ok:false（不抛）——git 缺席、非仓库、detached 分别可辨。
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { repoNameFromUrl } from "../git-url";

const pexec = promisify(execFile);

/**
 * 克隆时的 git 侧加固参数（与 `src/main/plugin-git-stage.ts` 的 cloneArgs 同一口径）。
 *
 * 为什么 clone 也需要：`gitStatus` 已经带了 `core.fsmonitor=false`，但 clone 以前是裸的。
 * 裸 clone 的风险面：`core.hooksPath` 指向仓库里的钩子（克隆后首次 checkout 就跑）、
 * `protocol.file.allow` 允许仓库用 submodule 拉本地路径、`credential.helper` 把凭据写盘。
 * `--recurse-submodules=no` 与 `--no-tags` 同时减少可控面与耗时。
 *
 * 注：这里**不**做 DNS pinning。克隆源是用户自己在「从 Git 仓库克隆」里输入的地址，
 * 不是插件市场里的第三方 URL（那条在 plugin-git-stage.ts，那里 pin 了 IP）。
 */
const HARDENED_CLONE_ARGS = [
  "-c", "protocol.file.allow=never",
  "-c", "protocol.ext.allow=never",
  "-c", "core.hooksPath=/dev/null",
  "-c", "core.fsmonitor=false",
  "-c", "credential.helper=",
];

/** 子进程环境：禁掉系统/全局 git 配置与交互提示（同 plugin-git-stage.ts 的 hardenedGitEnvironment）。 */
function hardenedGitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_LFS_SKIP_SMUDGE: "1",
    GCM_INTERACTIVE: "never",
  };
}

/** 远端 URL 最小白名单：https:// / ssh:// / git@host:path。file:// 与本地路径拒（克隆源必须是远端）。 */
export function isCloneableUrl(url: string): boolean {
  if (url === "" || /\s/.test(url)) return false;
  return /^https:\/\/[^\s]+$/.test(url) || /^ssh:\/\/[^\s]+$/.test(url) || /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:[^\s]+$/.test(url);
}

/** URL → 仓库目录名：剥尾斜杠与 .git。认不出合法名 = null（调用方 fail-visible）。 */
/** 仓库名解析的唯一实现在 `src/git-url.ts`（渲染层的「将克隆到」预览读同一份）。 */
export { repoNameFromUrl } from "../git-url";

export type GitStatusResult = { ok: true; branch: string | null; dirtyFiles: number } | { ok: false; error: string };

/** 读工作区 git 在场信息（分支 + 未提交条目数）。
 *  分支用 symbolic-ref（无提交的新仓库也有名）；detached = null（如实，不拿 "HEAD" 冒充）。
 *  非仓库/git 缺席分别可辨；一切失败进 ok:false。 */
export async function gitStatus(workspace: string): Promise<GitStatusResult> {
  let porcelainOut: string;
  try {
    porcelainOut = (await pexec("git", ["-c", "core.fsmonitor=false", "-C", workspace, "status", "--porcelain"], { timeout: 10_000 })).stdout;
  } catch (err) {
    const e = err as { code?: string | number; stderr?: string; message?: string };
    if (e.code === "ENOENT") return { ok: false, error: "未找到 git（检查 PATH）" };
    const stderr = String(e.stderr ?? e.message ?? "").trim();
    if (stderr.includes("not a git repository")) return { ok: false, error: "不是 git 仓库" };
    return { ok: false, error: stderr.split("\n")[0] || "git 命令失败" };
  }
  let branch: string | null = null;
  try {
    const b = (await pexec("git", ["-c", "core.fsmonitor=false", "-C", workspace, "symbolic-ref", "--short", "HEAD"], { timeout: 5000 })).stdout.trim();
    branch = b === "" ? null : b;
  } catch {
    branch = null; // detached HEAD 或读不到——如实报 null
  }
  const dirtyFiles = porcelainOut.split("\n").filter((l) => l.trim() !== "").length;
  return { ok: true, branch, dirtyFiles };
}

export type GitCloneResultT = { ok: true; path: string } | { ok: false; error: string };

/** 克隆到 parentDir/<repoName>（全量）。目标已存在即拒（不合并不覆盖）；失败不删半成品（交用户处置）。 */
export async function gitClone(url: string, parentDir: string): Promise<GitCloneResultT> {
  if (!isCloneableUrl(url)) return { ok: false, error: "只支持 https / ssh / git@ 形式的仓库地址" };
  const name = repoNameFromUrl(url);
  if (name === null) return { ok: false, error: "从地址里认不出仓库名" };
  const dest = join(parentDir, name);
  if (existsSync(dest)) return { ok: false, error: `目标已存在：${dest}——换个位置或先移除它` };
  try {
    // 加固参数在前，`clone` 在后（`-c` 必须出现在子命令前才生效）。
    await pexec(
      "git",
      [...HARDENED_CLONE_ARGS, "clone", "--no-tags", "--recurse-submodules=no", "--", url, dest],
      { timeout: 600_000, maxBuffer: 8 * 1024 * 1024, env: hardenedGitEnv() },
    );
    return { ok: true, path: dest };
  } catch (err) {
    const e = err as { code?: string | number; stderr?: string; message?: string };
    if (e.code === "ENOENT") return { ok: false, error: "未找到 git（检查 PATH）" };
    const stderr = String(e.stderr ?? e.message ?? "").trim();
    return { ok: false, error: stderr.split("\n").slice(-3).join("；") || "克隆失败" };
  }
}
