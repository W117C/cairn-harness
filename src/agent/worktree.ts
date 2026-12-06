// M3b write mode：worktree 全生命周期（agent-plan §4.4.5 / §4.4.9 / §4.3 合并控制塔）。
// spawn 批准 → git worktree add .agents/wt-<agent_id> -b agent/<slug>-<id>（base_commit 记录）
// → symlink gitignored 目录（node_modules）防重复安装（fail-visible：失败降级为警告，不阻断）
// → worker 文件工具 cwd 锁定本 worktree（worktree 对 worker 完全可写）
// → done → diff（vs base_commit，含未提交改动：git add -N . && git diff <base> 口径）
// → git 面板批准 → 系统代为 commit（message 标注 agent_id）→ merge --no-ff → 清理 worktree。
// 铁律：合并唯一出口 = git 面板，agent 无合并权（§4.3）——本模块只被编排器/主进程控制塔调用，
// 从不暴露给任何 worker 工具表；worker shell 的写向 git 子命令在 orchestrator.shell_rw 静态拦截。
import { execFile, spawn } from "node:child_process";
import { readdir, rm, symlink, lstat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { sanitizedEnv } from "../tools/process.js";
import { createChunkText, headWithinBytes } from "../tools/output-ring.js";

const exec = promisify(execFile);

/** worktree 根目录名（主 checkout 根相对；.gitignore 已收录 .agents/）。 */
export const WORKTREE_ROOT_DIR = ".agents";

/** gitignored 目录名单：worktree 内 symlink 回主 checkout，避免每 worktree 重复安装（§4.5）。 */
export const WORKTREE_SYMLINK_DIRS: readonly string[] = ["node_modules"];

/** spawn(mode=write) 拒绝原因：主 checkout 不是 git 仓库（fail-visible）。 */
export class WorktreeError extends Error {
  readonly stderr: string;
  constructor(message: string, stderr = "") {
    super(message);
    this.name = "WorktreeError";
    this.stderr = stderr;
  }
}

interface GitRun {
  stdout: string;
  stderr: string;
  code: number;
}

/** git 子进程（spawn 捕获 stdout/stderr/exit code）：不依赖 promisify(execFile) 拒绝错误携带 stderr
 *  （坑五十五：DSH Electron-as-node v24 的 execFile 拒绝错误 stderr 为空——merge 冲突信息会整体丢失）。 */
function gitRun(cwd: string, args: string[]): Promise<GitRun> {
  return new Promise((settle) => {
    // D1（审查 P1-9）：env 消毒——git 会在工作区仓库执行 .git/hooks/*，不消毒等于把
    // process.env.CAIRN_API_KEY（BYOK 明文）交给克隆来的任意 hook 脚本。
    const child = spawn("git", args, { cwd, env: sanitizedEnv() });
    // A7（审查）：输出累积设字节上限——worktreeDiff 大变更集可产出数百 MB 全驻内存；超限杀进程。
    const OUTPUT_CAP_BYTES = 32 * 1024 * 1024;
    let bytes = 0;
    // #55：逐块 `String(d)` 会把跨块的多字节字符各变成一个 U+FFFD——实测一份 1.29MB 中文 git diff 有 32 处，
    // 同一条命令一次解码到底 0 处。补丁正文是给模型读的证据，不能让解码器先改写字节。
    const outText = createChunkText();
    const errText = createChunkText();
    child.stdout?.on("data", (d: Buffer) => {
      bytes += d.length;
      outText.push(d);
      if (bytes > OUTPUT_CAP_BYTES) child.kill("SIGKILL");
    });
    child.stderr?.on("data", (d: Buffer) => {
      errText.push(d);
    });
    child.on("error", (e: Error) => settle({ stdout: "", stderr: String(e), code: 127 }));
    child.on("close", (code) => {
      if (bytes > OUTPUT_CAP_BYTES) {
        // 帽按字节判、也要按字节切：原先 `stdout.slice(0, OUTPUT_CAP_BYTES)` 切的是 UTF-16 字符
        // ⇒ 中文正文最多能交出 3 倍（96MB）却自称"超 32MB 上限"。缝合处由原语按码位回退。
        settle({ stdout: headWithinBytes(outText.text(), OUTPUT_CAP_BYTES), stderr: errText.text() + "\n[truncated: git 输出超 32MB 上限，已截断]", code: code ?? 1 });
        return;
      }
      settle({ stdout: outText.text(), stderr: errText.text(), code: code ?? 1 });
    });
  });
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await gitRun(cwd, args);
  if (r.code !== 0) {
    throw new WorktreeError(
      "git " + args.join(" ") + " 失败：" + (r.stderr.trim() || r.stdout.trim() || "exit " + String(r.code)).slice(0, 400),
      r.stderr,
    );
  }
  return r.stdout;
}

/** task → 分支 slug（分支名安全字符集；空 slug 落 "task"）。 */
export function taskSlug(task: string): string {
  const s = task
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/g, "");
  return s === "" ? "task" : s;
}

/** agent 分支名（与投影侧共用同一推导，事件契约只存 worktree/base_commit）。 */
export function branchForAgent(task: string, agentId: string): string {
  return "agent/" + taskSlug(task) + "-" + agentId;
}

export function worktreePathFor(root: string, agentId: string): string {
  return join(root, WORKTREE_ROOT_DIR, "wt-" + agentId);
}

export interface CreatedWorktree {
  /** 主 checkout 根相对路径（.agents/wt-<agent_id>）。 */
  worktree: string;
  branch: string;
  baseCommit: string;
  /** symlink 降级警告（成功 = 空数组）。 */
  symlinkWarnings: string[];
}

export interface CreateWorktreeOptions {
  /** 同名分支已存在时是否挂载它（缺省 **false**）。
   *
   *  为什么缺省不许复用：worker 的 agentId 是**进程内**序列（`worker-1`、`worker-2`…，
   *  `orchestrator.ts#nextAgentId`），进程重启后从 1 重来；而分支是**跨进程**留在仓库里的。
   *  同一条任务文本再跑一次 ⇒ `agent/<slug>-worker-1` 撞上上次留下的同名分支：
   *  挂载它会让 worker 在**旧提交**上干活，而 `baseCommit` 取的是此刻 HEAD ⇒ 产出的 diff 把
   *  两次之间所有别人的提交都“反向”算进本次改动（合并即回滚），或在该分支仍被别的 worktree
   *  占用时直接 `already checked out` 失败。两种都比“换一个分支名”坏。
   *  ⇒ 缺省改为**给撞名的树换一个未占用的分支名**（`-2`/`-3`…），新树恒从当前 HEAD 起。
   *
   *  会话级 worktree 是另一回事：`s-<sessionId>` 是**稳定身份**，调用方明确要“找回自己那棵”
   *  时才传 true（见 `session-worktree.ts`）。 */
  reuseExistingBranch?: boolean;
}

/** 同路径残留下的现状：none＝什么都没有；clean＝可安全清掉；dirty＝有未提交改动（含未跟踪）；
 *  unrecognized＝目录在但不是可识别的 worktree（可能是用户自己的目录）。
 *
 *  为什么要在 `worktree remove --force` 之前问：worker 的 agentId 是进程内序列，重启后重号 ⇒
 *  上一次崩溃留下的 `.agents/wt-worker-1` 会在下一次 spawn 被同路径删掉。孤儿面板的本意是
 *  「列出来让用户决定」，而 spawn 静默 `rm -rf` 会把那棵树里未提交的改动整片抹掉——commit 过的
 *  还在分支上，未提交的没有第二份。所以脏残留一律 fail-visible，不自动清。 */
async function residueState(wtPath: string): Promise<{ state: "none" | "clean" | "dirty" | "unrecognized"; detail?: string }> {
  try {
    await lstat(wtPath);
  } catch {
    return { state: "none" };
  }
  if (await isWorktreeRoot(wtPath)) {
    try {
      const out = await git(wtPath, "status", "--porcelain");
      return out.trim() === "" ? { state: "clean" } : { state: "dirty" };
    } catch (err) {
      return { state: "dirty", detail: err instanceof Error ? err.message : String(err) };
    }
  }
  const entries = await readdir(wtPath).catch(() => []);
  return entries.length === 0 ? { state: "clean" } : { state: "unrecognized" };
}

/** spawn 批准后的 worktree 创建：base = 当前 HEAD → worktree add -b → symlink gitignored 目录。
 *  幂等加固：同路径残留（同 id 撞车/上次清理失败）先清 git 注册与目录再建；同名分支按
 *  `CreateWorktreeOptions.reuseExistingBranch` 决定“挂载”还是“换名新建”（缺省后者）。 */
export async function createWorktree(
  root: string,
  agentId: string,
  task: string,
  /** 额外要链回主 checkout 的目录（会话层用它链 `.agent`：配置/权限/记忆/会话根必须同源）。 */
  extraSymlinks: readonly string[] = [],
  opts: CreateWorktreeOptions = {},
): Promise<CreatedWorktree> {
  const baseCommit = (await git(root, "rev-parse", "HEAD")).trim();
  const rel = join(WORKTREE_ROOT_DIR, "wt-" + agentId);
  const wtPath = worktreePathFor(root, agentId);
  // 同路径残留：脏的/认不出的 fail-visible，绝不自动覆盖（见 residueState 的注释）。
  const residue = await residueState(wtPath);
  if (residue.state === "dirty") {
    throw new WorktreeError(
      `残留 worktree 有未提交改动，拒绝自动清掉：${wtPath}（先合并/丢弃或人工检查；spawn 不会覆盖未提交的工作）` +
        (residue.detail ? `｜状态读不出：${residue.detail}` : ""),
    );
  }
  if (residue.state === "unrecognized") {
    throw new WorktreeError(`路径已存在但不是可识别的 git worktree，拒绝自动清掉：${wtPath}（先人工检查/移走）`);
  }
  // 残留自愈（fail-visible 于 add 失败）：先清 git 注册（ignore 失败）再清目录
  await git(root, "worktree", "remove", "--force", rel).catch(() => {});
  await rm(wtPath, { recursive: true, force: true });
  const preferred = branchForAgent(task, agentId);
  const exists = async (name: string): Promise<boolean> =>
    git(root, "rev-parse", "--verify", "--quiet", name).then(() => true, () => false);
  let branch = preferred;
  if (await exists(preferred)) {
    if (opts.reuseExistingBranch === true) {
      await git(root, "worktree", "add", rel, preferred);
    } else {
      // 撞名 ⇒ 换一个没被占用的分支名（不挂载旧分支：见 CreateWorktreeOptions 的注释）。
      // 序号插在 **slug 之后、agentId 之前**（`agent/<slug>-2-worker-1`），不是追加在 id 后面：
      // 孤儿清理按 `agent/*-<agentId>` 扫并过滤 `endsWith("-" + agentId)`，名字仍以 id 结尾才收得走。
      const idTail = "-" + agentId;
      const stem = preferred.endsWith(idTail) ? preferred.slice(0, -idTail.length) : preferred;
      let n = 2;
      while (await exists(stem + "-" + String(n) + idTail)) n++;
      branch = stem + "-" + String(n) + idTail;
      await git(root, "worktree", "add", rel, "-b", branch);
    }
  } else {
    await git(root, "worktree", "add", rel, "-b", branch);
  }
  const symlinkWarnings = await linkGitignoredDirs(root, worktreePathFor(root, agentId), extraSymlinks);
  await ensureGitignoreAgents(root);
  return { worktree: rel, branch, baseCommit, symlinkWarnings };
}

/** symlink gitignored 目录（node_modules 等）：主 checkout 存在才链；失败降级为警告不阻断（fail-visible）。 */
export async function linkGitignoredDirs(
  root: string,
  wtPath: string,
  extra: readonly string[] = [],
): Promise<string[]> {
  const warnings: string[] = [];
  for (const name of [...WORKTREE_SYMLINK_DIRS, ...extra]) {
    const src = join(root, name);
    const dst = join(wtPath, name);
    try {
      await lstat(src);
    } catch {
      continue; // 主 checkout 没有该目录（如尚未安装依赖）→ 静默跳过
    }
    try {
      await lstat(dst);
      warnings.push("worktree 内已存在 " + name + "，跳过 symlink");
      continue;
    } catch {
      /* 目标不存在 = 期望路径 */
    }
    try {
      await symlink(src, dst, "dir");
    } catch (err) {
      warnings.push("symlink " + name + " 失败（降级为不链，不阻断）：" + (err instanceof Error ? err.message : String(err)));
    }
  }
  return warnings;
}

/** 确保 .gitignore 含 .agents/（用户工作区运行时自愈；本仓库自己的 .gitignore 已显式提交该行）。 */
async function ensureGitignoreAgents(root: string): Promise<void> {
  try {
    const r = await exec("git", ["check-ignore", "-q", WORKTREE_ROOT_DIR], { cwd: root }).catch(() => null);
    if (r !== null) return; // 已被忽略（本仓库提交的 .agents/ 行或用户自配）
    const { readFile, writeFile, appendFile } = await import("node:fs/promises");
    const p = join(root, ".gitignore");
    let text = "";
    try {
      text = await readFile(p, "utf8");
    } catch {
      /* 无 .gitignore */
    }
    if (text.split("\n").some((l) => l.trim() === WORKTREE_ROOT_DIR)) {
      await writeFile(p, text, "utf8");
      return;
    }
    await appendFile(p, (text.endsWith("\n") || text === "" ? "" : "\n") + ".agents/\n", "utf8");
  } catch {
    /* 自愈失败不阻断（worktree 已建成功；git status 噪音属可见失败面） */
  }
}

/** `diff_ref`（`<worktree>@<baseCommit>`）的解析：路径只认 `.agents/wt-<id>`，base 只认 hex。
 *  这是渲染层要求「查看 worker 改动」时的入口；路径进 git 前必须过这道形状闸，别让
 *  一个任意字符串变成任意目录读。 */
export interface WorktreeRef { worktree: string; baseCommit: string }
export function parseWorktreeRef(ref: string): WorktreeRef | null {
  const m = /^(\.agents\/wt-[A-Za-z0-9_-]+)@([0-9a-f]{7,40})$/.exec(ref);
  return m === null ? null : { worktree: m[1]!, baseCommit: m[2]! };
}

/** worker 产出 diff（裁决 3 口径：worktree 工作树 vs base_commit，含未提交改动）。
 *  先 `git add -N .`（intent-to-add 让未跟踪文件进 diff），再 `git diff <base>`。 */
export async function worktreeDiff(wtPath: string, baseCommit: string): Promise<{ stat: string; patch: string; files: string[] }> {
  await git(wtPath, "add", "-N", ".").catch(() => {}); // 无改动时 add -N 也可能非零：吞掉，diff 兜底
  // symlink 目录（node_modules 等）是安装共享面不是产出：diff 一律排除
  const excludes = WORKTREE_SYMLINK_DIRS.map((d) => ":(exclude)" + d);
  const stat = (await git(wtPath, "diff", baseCommit, "--stat", ".", ...excludes)).trim();
  const patch = (await git(wtPath, "diff", baseCommit, ".", ...excludes)).trimEnd();
  const files =
    stat === ""
      ? []
      : stat
          .split("\n")
          .filter((l) => l.includes("|"))
          .map((l) => l.trim().split(/\s+\|/)[0]!.replace(/"/g, ""));
  return { stat, patch, files };
}

export interface MergeOutcome {
  ok: boolean;
  mergeCommit?: string;
  conflict?: boolean;
  conflictedFiles?: string[];
  error?: string;
}

/** 合并控制塔唯一写主分支通道（§4.3）：系统代为 commit（message 标注 agent_id，author 沿仓库配置）
 *  → merge --no-ff。冲突 → abort 恢复主 checkout 干净态 + 冲突清单（人工介入，不自动解）。 */
export async function commitAndMerge(
  root: string,
  wtPath: string,
  branch: string,
  agentId: string,
  task: string,
): Promise<MergeOutcome> {
  const dirty = (await git(wtPath, "status", "--porcelain")).trim();
  if (dirty !== "") {
    await git(wtPath, "add", "-A");
    await git(wtPath, "commit", "-m", "M3b(agent " + agentId + "): " + taskSlug(task) + "\n\nAgent-Id: " + agentId);
  }
  try {
    await git(root, "merge", "--no-ff", branch, "-m", "Merge branch '" + branch + "' (agent " + agentId + ")");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // 冲突清单以 git 的权威输出为准（`--diff-filter=U` = 未合并项），且必须在 merge --abort 之前取
    // （abort 会清掉冲突状态）。旧实现从 git 文案 `CONFLICT (content): Merge conflict in <path>` 里
    // 取第一个空白分词 → 恒得 "Merge"，用户看到的是假清单（测试只断言 length > 0，故漏过）。
    const unmerged = (await git(root, "diff", "--name-only", "--diff-filter=U").catch(() => "")).trim();
    const conflicted = unmerged.split("\n").map((s) => s.trim()).filter((s) => s !== "");
    if (conflicted.length > 0) {
      await git(root, "merge", "--abort").catch(() => {}); // 恢复主 checkout 干净态（人工介入前零半合并态）
      return { ok: false, conflict: true, conflictedFiles: [...new Set(conflicted)], error: "合并冲突（人工介入，主 checkout 已恢复干净态）" };
    }
    // 兜底：diff 无 U 项但文案含 CONFLICT（如 modify/delete 类）——按「Merge conflict in <path>」取路径，
    // 并显式滤掉旧实现那个恒真的 "Merge" 伪路径。
    const fromText = [...msg.matchAll(/CONFLICT \([^)]*\):\s*(?:Merge conflict in\s+)?(\S+)/g)]
      .map((m) => m[1]!)
      .filter((f) => f !== "Merge");
    if (fromText.length > 0) {
      await git(root, "merge", "--abort").catch(() => {});
      return { ok: false, conflict: true, conflictedFiles: [...new Set(fromText)], error: "合并冲突（人工介入，主 checkout 已恢复干净态）" };
    }
    return { ok: false, error: msg.slice(0, 400) };
  }
  const mergeCommit = (await git(root, "rev-parse", "HEAD")).trim();
  return { ok: true, mergeCommit };
}

export interface WorktreeCleanupResult {
  removed: boolean;
  branchDeleted: boolean;
  error?: string;
}

/** 清理 worktree（+可选删分支）。分支删除失败不掩盖 worktree 清理结果（分别可见）。 */
export async function removeWorktree(root: string, agentId: string, opts: { keepBranch?: boolean; branch?: string } = {}): Promise<WorktreeCleanupResult> {
  const rel = join(WORKTREE_ROOT_DIR, "wt-" + agentId);
  let removed = false;
  let error: string | undefined;
  try {
    await git(root, "worktree", "remove", "--force", rel);
    removed = true;
  } catch (err) {
    // 物理删除兜底前必须确认这**真的是一棵 worktree**：listWorktreeDirs 只按 `wt-` 前缀收目录，
    // 用户自己在 .agents/wt-<id> 放的普通目录也会被孤儿扫描列出来。没有这道闸，点一次「清理」
    // 就会 rm -rf 掉不属于我们的文件。
    const wtPath = worktreePathFor(root, agentId);
    if (!(await isWorktreeRoot(wtPath))) {
      return {
        removed: false,
        branchDeleted: false,
        error: (err instanceof Error ? err.message : String(err)) + " / 该目录不是已登记的 git worktree，拒绝物理删除：" + wtPath,
      };
    }
    // git 不认的残留（目录还在但 worktree 元数据已丢）→ 物理删除兜底（fail-visible）
    try {
      await rm(wtPath, { recursive: true, force: true });
      await git(root, "worktree", "prune").catch(() => {});
      removed = true;
    } catch (err2) {
      error = (err instanceof Error ? err.message : String(err)) + " / " + (err2 instanceof Error ? err2.message : String(err2));
    }
  }
  let branchDeleted = false;
  if (removed && !opts.keepBranch && opts.branch) {
    try {
      await git(root, "branch", "-D", opts.branch);
      branchDeleted = true;
    } catch {
      branchDeleted = false; // 分支删除失败不阻断（worktree 已清，分支可手动删）
    }
  }
  return { removed, branchDeleted, ...(error ? { error } : {}) };
}

/** 这个路径本身是不是一棵已登记的 worktree 的根（而不是主 checkout 里的普通子目录）。
 *
 *  为什么不能只看 `currentBranch`：它跑 `git rev-parse --abbrev-ref HEAD`，而 git 会**向上找**仓库根——
 *  一个位于主 checkout 内、没登记为 worktree 的普通目录，照样能读出主分支名（实测返回 `main`）。
 *  拿它当「这是我们的隔离树」的证据，就等于把用户随手建的目录认成自己的（随后可能被重建删掉）。
 *  ⇒ 用 `--show-toplevel` 与实际路径比：普通子目录会得到主 checkout 根，两者不等。 */
export async function isWorktreeRoot(wtPath: string): Promise<boolean> {
  try {
    const { realpath } = await import("node:fs/promises");
    const top = (await git(wtPath, "rev-parse", "--show-toplevel")).trim();
    return top !== "" && (await realpath(top)) === (await realpath(wtPath));
  } catch {
    return false;
  }
}

/** worktree 当前分支（会话合并卡用：分支名里带任务 slug，记不住就别猜——从树自己读）。
 *  读不到（detached/目录没了）⇒ null，调用方按失败处理，不拿主 checkout 的分支顶上。 */
/** 这个目录是不是 git 仓库（含子目录向上找根）。隔离工作树的前置条件——
 *  不是仓库时 UI 在入口处就置灰并说明，不必等点了才吃 git 的英文 fatal。
 *  判据走 `--show-toplevel`：非仓库时 git 退出非零 ⇒ false。 */
export async function isGitRepository(dir: string): Promise<boolean> {
  try {
    const top = (await git(dir, "rev-parse", "--show-toplevel")).trim();
    return top !== "";
  } catch {
    return false;
  }
}

export async function currentBranch(wtPath: string): Promise<string | null> {
  try {
    const name = (await git(wtPath, "rev-parse", "--abbrev-ref", "HEAD")).trim();
    return name === "" || name === "HEAD" ? null : name;
  } catch {
    return null;
  }
}

/** 扫描 worktree 目录（孤儿扫描的目录侧输入）。 */
export async function listWorktreeDirs(root: string): Promise<string[]> {
  const dir = join(root, WORKTREE_ROOT_DIR);
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  return names.filter((n) => n.startsWith("wt-")).sort();
}

/** 孤儿 worktree（§4.4.9）：目录存在、但事件流里该 agent 无终态（done/failed/cancelled 的 agent_status）
 *  **且** 无合并控制塔收尾记录（merge/cleanup tool_result）——进程被杀遗留，列「可清理」，不自动删。 */
export function orphanWorktrees(
  dirNames: string[],
  events: { type: string; agent_id?: string; status?: string; callId?: string }[],
  /** 进程内仍有归属的 agent id（见 `ownedWorktreeAgentIds`）：运行中/待合并的树不进清理面板。 */
  ownedAgentIds: ReadonlySet<string> = new Set(),
): string[] {
  const terminalAgents = new Set<string>();
  for (const e of events) {
    if (e.type === "agent_status" && (e.status === "done" || e.status === "failed" || e.status === "cancelled") && typeof e.agent_id === "string") {
      terminalAgents.add(e.agent_id);
    }
    if (e.type === "tool_result" && typeof e.callId === "string" && (e.callId.startsWith("merge-") || e.callId.startsWith("wt-cleanup-"))) {
      terminalAgents.add(e.callId.replace(/^(merge|wt-cleanup)-/, ""));
    }
  }
  return dirNames
    .map((n) => n.slice("wt-".length))
    .filter((agentId) => !ownedAgentIds.has(agentId) && !terminalAgents.has(agentId));
}

/** 孤儿树是否有未提交改动（含未跟踪）：给清理面板显示「会丢什么」。
 *  读不出（目录不在/不是 worktree/git 失败）按 true 处理——看不见就不许说干净。 */
export async function worktreeDirty(root: string, agentId: string): Promise<boolean> {
  const wt = worktreePathFor(root, agentId);
  try {
    const out = await git(wt, "status", "--porcelain");
    return out.trim() !== "";
  } catch {
    return true;
  }
}

/** 孤儿手动清理（§4.4.9：面板只列不自动删，清理 = 用户显式动作）：移除 worktree + 按后缀删 agent/*-<id> 分支。
 *  A6（审查）：agentId 先过字符白名单——目录名含 glob 元字符（[ ? *）拼进 `branch --list`
 *  会匹配全部 agent 分支并循环删除；列出的分支名还须**精确以后缀 -<id> 结尾**才删（双保险）。 */
export async function cleanOrphanWorktree(
  root: string,
  agentId: string,
  opts: { ownedAgentIds?: ReadonlySet<string> } = {},
): Promise<WorktreeCleanupResult> {
  if (!/^[A-Za-z0-9_-]+$/.test(agentId)) {
    return { removed: false, branchDeleted: false, error: "agentId 含非法字符（只允许 [A-Za-z0-9_-]），已拒绝清理" };
  }
  // 归属仍在（运行中/待合并）⇒ 显式清理也必须拒绝：这是最后一道闸，不假定调用方已经筛过。
  // 第 687 页把「活树不进面板」修了，但 clean 是一个可被旧界面/脚本直接调的动作；只靠展示层过滤
  // 等于把删除决策押在「没人绕过 UI」上。名字白名单先跑：非法 id 的拒绝理由不能被归属盖掉。
  if (opts.ownedAgentIds?.has(agentId)) {
    return { removed: false, branchDeleted: false, error: "该 worktree 仍有归属（运行中/待合并），拒绝清理：" + agentId };
  }
  const r = await removeWorktree(root, agentId);
  if (r.removed) {
    try {
      const out = await exec("git", ["branch", "--list", "agent/*-" + agentId], { cwd: root, maxBuffer: 1024 * 1024 });
      for (const line of out.stdout.split("\n")) {
        const name = line.replace(/^\*?\s*/, "").trim();
        if (name !== "" && name.endsWith("-" + agentId)) await git(root, "branch", "-D", name).catch(() => {});
      }
    } catch {
      /* 分支清点失败不掩盖 worktree 清理结果 */
    }
  }
  return r;
}
