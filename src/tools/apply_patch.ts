// 补丁级输入：一次调用落多处、跨文件，失败逐 hunk 归因。
//
// 存在的理由按基线读数排（`outputs/m2-apply-patch-2026-10-01/readings.md`）：
// ① 本仓真实提交里「一笔改动 = 中位 3–10 处 hunk」，edit_file 的形状是**一处一次调用**（n=60：680 次 vs 60 次）；
// ② 跨文件的改动没有原子性——逐处替换写到第 5 处失败时，前 4 处已经在盘上；
// ③ 源码侧字符省 11–16%（上下文只抄一遍），但这不是主打，主打是①②；
// ④ 行数读数用 hunk 声明的 +/- 计数，与 `git diff --stat` 同口径（现 `lineDelta` 是多重集差，实测 2.7–3.6% 的文件差 1–2 行）。
//
// 写盘纪律全部复用 `base.ts` 的四道闸 + `snapshot.ts` + `lsp.ts` + 影响面回注：本工具不另立第二套。
import { constants } from "node:fs";
import { mkdir, open, unlink } from "node:fs/promises";
import { dirname, posix } from "node:path";
import {
  appendImpact,
  assertContainedPathIdentity,
  assertWritablePath,
  captureContainedPath,
  IncompleteRollbackError,
  resolveFileWritePath,
  ToolError,
  type Tool,
  type ToolContext,
  type ToolResult,
} from "./base.js";
import { collectDiagnostics } from "./lsp.js";
import { snapshotBeforeOverwrite, snapshotNote } from "./snapshot.js";
import { contentLines } from "./line-delta.js";
import { publishStagedFile, tmpPathFor, writeFileAtomic } from "../atomic-write.js";
import { fileWriteKey, withFileWriteLocks } from "./file-write-lock.js";
import { assertFileWriteVersion, FileWriteConflict, fileWriteVersion, readFileWriteBaseline, type FileWriteVersion } from "./file-write-version.js";
import { parsePatch, PatchParseError, type PatchFile, type PatchHunk } from "./patch-parse.js";

/** 补丁正文上限：比 write_file 的单文件 50KB 宽（补丁天然跨文件），但必须有界——
 *  没有上限的入参会让一次调用把上下文面撑爆，且报错文本也跟着无界。
 *  导出给验收探针：超限是**设计边界**（与删除/改名/二进制同类），探针要按同一事实源分类，
 *  抄第二份魔数就又是两处会漂的真相。 */
export const PATCH_LIMIT_BYTES = 256 * 1024;
/** 行号漂移时的搜索半径：git apply 的 fuzz 也是有限窗口，全文无约束搜索会把「改错地方」变成概率事件。 */
const SEARCH_WINDOW = 400;
/** 逐文件清单的打印上限（报错与回执都要有界，超了只点名前若干处并如实报余数）。 */
const LIST_CAP = 20;
/** 单条归因里期望/实际文本的截断长度（沿用 edit_file 的「失败路径也不能把上下文撑爆」口径）。 */
const SNIPPET_CAP = 120;

const clip = (s: string): string => (s.length > SNIPPET_CAP ? s.slice(0, SNIPPET_CAP) + "…" : s);

/** 一份文件内容拆成「行 + 结尾有没有换行」。`contentLines` 已经把尾部空元素去掉了，
 *  但「结尾有换行」这件事只有这里能恢复出来，`\ No newline at end of file` 必须靠它判。 */
interface FileText {
  lines: string[];
  endsWithNewline: boolean;
}
const toText = (raw: string): FileText => ({
  lines: contentLines(raw),
  endsWithNewline: raw !== "" && raw.endsWith("\n"),
});
const fromText = (t: FileText): string => (t.lines.length === 0 ? "" : t.lines.join("\n") + (t.endsWithNewline ? "\n" : ""));

const beforeOf = (h: PatchHunk): string[] => h.lines.filter((l) => l.mark !== "+").map((l) => l.text);
const afterOf = (h: PatchHunk): string[] => h.lines.filter((l) => l.mark !== "-").map((l) => l.text);

interface Placement {
  hunk: PatchHunk;
  /** 旧文件里这一段的起始下标（0-based）。 */
  at: number;
  /** 与补丁声明行的偏差（0 = 行号准）：非 0 要报出来，模型得知道补丁是从哪个版本抄的。 */
  offset: number;
}

/** 一个 hunk 的失败归因：位置 + 期望首行 + 该处实际首行。光说「对不上」等于让模型重读整个文件。
 *  末尾追加「最像的位置」提示（edit_file 的 nearestHint 同族，只定位不替换）：缩进漂移是 hunk
 *  失配的主成因（Aider 实测 hunk 病之首）。SWE-agent 实测失败编辑级联占总失败 23.4%、
 *  首败后成功率 90.5%→57.2% ⇒ 失败回执必须设计成「可恢复」——把下一步直接放进报错里，
 *  而不是让模型重读整个文件再猜。刻意**不静默放宽匹配**：空白模糊匹配被本仓既有裁决否过
 *  （locate 的注释），这里只给定位信息，语义与逐字纪律不变。 */
function hunkNearHint(lines: string[], expect: string): string {
  const want = expect.trim();
  if (want === "") return "";
  const idx = lines.findIndex((l) => l.trim() === want);
  if (idx < 0) return "";
  // 只在「该行真实存在空白漂移」时出声：trim 相等但逐字不等 ⇒ 缩进确实变了，提示才有信息量；
  // 逐字相等的行不值得指认（漂移在别的行，指这里就是把模型指去一处没病的地方）。
  if (lines[idx] === expect) return "";
  return `｜提示：文件第 ${String(idx + 1)} 行去掉缩进后与补丁上下文首行逐字相同——多半是缩进漂移：` +
    `修补丁里这一段的缩进，或核对 @@ 旧侧行号是否声明在漂移前的版本上；别改文件去凑补丁。`;
}

function mismatchError(f: PatchFile, h: PatchHunk, seq: number, actual: string | undefined, lines: string[]): string {
  const expect = beforeOf(h)[0] ?? afterOf(h)[0] ?? "";
  const where = actual === undefined ? "文件到这里已经结束了" : `实际是 ${JSON.stringify(clip(actual))}`;
  return (
    `${f.path} 第 ${String(seq)} 个 hunk（补丁第 ${String(h.declaredAt)} 行，声明旧侧第 ${String(h.oldStart)} 行起）上下文对不上：` +
    `期望 ${JSON.stringify(clip(expect))}，${where}` +
    // 纯新增 hunk（before 为空）时 expect 取的是新增侧首行，在旧文件里找它只会误导——不加提示。
    (beforeOf(h).length > 0 ? hunkNearHint(lines, expect) : "")
  );
}

/** 在窗口内找这一段的落点：先试声明行号，再按上下文中轴向外扩。要求**逐字**相同（不做空白模糊匹配，
 *  静默改到别处比改不动危险得多——与 edit_file 的「只定位不替换」同一条纪律）。 */
function locate(f: PatchFile, h: PatchHunk, seq: number, lines: string[]): Placement | string {
  const before = beforeOf(h);
  const declared = h.oldStart - 1;
  const matches = (at: number): boolean => {
    if (at < 0 || at + before.length > lines.length) return false;
    for (let i = 0; i < before.length; i++) if (lines[at + i] !== before[i]) return false;
    return true;
  };
  if (before.length === 0) {
    // 纯新增 hunk（`-0,0` 或前后都无上下文时）：只能按声明行号插，越界就报。
    // **纯新增时 oldStart 是"插在旧文件第几行之后"**（git 口径：`@@ -2,0 +3 @@` 的新内容跟在
    // 旧第 2 行后面）。0-based 落点因此是 `oldStart`，不是 `oldStart - 1`——后者会让每一次
    // 中间插入都整体早一行（往文件尾追加时甚至插到末行之前），而回执照报 `ok: true`：
    // 静默改错地方比改不动危险得多。`@@ -0,0`（新建）两式都落到 0，行为不变。
    const at = Math.min(Math.max(h.oldStart, 0), lines.length);
    if (h.oldStart > lines.length) return mismatchError(f, h, seq, undefined, lines);
    return { hunk: h, at, offset: 0 };
  }
  if (matches(declared)) return { hunk: h, at: declared, offset: 0 };
  const lo = Math.max(0, declared - SEARCH_WINDOW);
  const hi = Math.min(lines.length - before.length, declared + SEARCH_WINDOW);
  let found = -1;
  let ambiguous = 0;
  for (let i = lo; i <= hi; i++) {
    if (!matches(i)) continue;
    if (found === -1) found = i;
    ambiguous++;
  }
  if (found === -1) {
    const actual = lines[declared] === undefined ? undefined : lines[declared];
    return mismatchError(f, h, seq, actual, lines);
  }
  // 多处一样：不猜。上下文本就不足以唯一定位，猜中是运气，猜错是静默改错地方。
  if (ambiguous > 1) {
    return (
      `${f.path} 第 ${String(seq)} 个 hunk（补丁第 ${String(h.declaredAt)} 行）在声明行号 ±${String(SEARCH_WINDOW)} 行内匹配到 ${String(ambiguous)} 处，` +
      `无法唯一定位：请多带几行上下文，或改用 edit_file 显式指定`
    );
  }
  return { hunk: h, at: found, offset: found - declared };
}

/** 校验 + 生成新内容（不写盘）。返回 string[] 失败清单，空数组 = 可以写。 */
function buildFile(f: PatchFile, raw: string): { text: FileText; offsets: number[]; add: number; rem: number } | string[] {
  const text = toText(raw);
  const failures: string[] = [];
  const placements: Placement[] = [];
  for (let i = 0; i < f.hunks.length; i++) {
    const r = locate(f, f.hunks[i], i + 1, text.lines);
    if (typeof r === "string") failures.push(r);
    else placements.push(r);
  }
  if (failures.length > 0) return failures;

  const out: string[] = [];
  let cursor = 0;
  let coversEof = false;
  let lastNewNoNewline = false;
  let lastOldNoNewline = false;
  let add = 0;
  let rem = 0;
  const offsets: number[] = [];
  for (const p of placements) {
    if (p.at < cursor) {
      failures.push(`${f.path} 第 hunk（补丁第 ${String(p.hunk.declaredAt)} 行）与上一处重叠（声明旧侧第 ${String(p.hunk.oldStart)} 行落在已用区间内）`);
      continue;
    }
    for (let i = cursor; i < p.at; i++) out.push(text.lines[i]);
    out.push(...afterOf(p.hunk));
    cursor = p.at + beforeOf(p.hunk).length;
    coversEof = cursor >= text.lines.length;
    lastNewNoNewline = p.hunk.newNoNewline;
    lastOldNoNewline = p.hunk.oldNoNewline;
    offsets.push(p.offset);
    for (const l of p.hunk.lines) {
      if (l.mark === "+") add++;
      else if (l.mark === "-") rem++;
    }
  }
  if (failures.length > 0) return failures;
  for (let i = cursor; i < text.lines.length; i++) out.push(text.lines[i]);

  // 结尾换行：只有覆盖到文件末的那一个 hunk 说话才算（`\ No newline` 在中间段是补丁自身的形状，不是文件末的形状）。
  //
  // **不能只看新侧就完事**：补丁完全不带 `\ No newline` 标记是常见形状（手写补丁、别处抄来的），
  // 那时 `newNoNewline` 恒为 false，只看它就会给一个本来没有行尾换行的文件强加 `\n`——
  // git apply 在这一格的真值是保持原样。
  //
  // git 的记法实测（`git diff` 自己产的两种补丁）：
  //   · 结果无换行 ⇒ 标记跟在**新侧**末行之后（`newNoNewline = true`）；
  //   · 结果有换行、而原文件末行没有 ⇒ 标记跟在**旧侧**末行之后（`oldNoNewline = true`）。
  // 所以 `oldNoNewline` **不是**"不参与结果形状"：它恰恰说明新结果**有**行尾换行。
  // 旧实现完全忽略它 ⇒「无换行 → 有换行」的补丁被反向执行成仍然无换行（与 git apply 相反）。
  // 判据是：
  //   ① 新侧标了     ⇒ 无换行（git 常规形状，也是既有测试钉的那两格）
  //   ② 旧侧标了     ⇒ 有换行（原文件无、结果有）
  //   ③ 两侧都没标   ⇒ 原文件怎样就怎样（不替用户决定要不要行尾换行）
  // 例外是**新建文件**（`--- /dev/null`）：没有"原文件"可保持，而 git 对这一族补丁从不放
  // `\ No newline` 标记、产出的却是带行尾换行的文件（POSIX 文本文件也以换行结尾）
  // ⇒ 新建的缺省就是有换行。少了这一支，新建文件会写成无行尾换行。
  const endsWithNewline = f.op === "create" ? !lastNewNoNewline
    : coversEof && lastNewNoNewline ? false
      : coversEof && lastOldNoNewline ? true
        : text.endsWithNewline;
  return { text: { lines: out, endsWithNewline }, offsets, add, rem };
}

interface Prepared {
  file: PatchFile;
  rel: string;
  abs: string;
  requested: string;
  result: { text: FileText; offsets: number[]; add: number; rem: number };
  /** 落盘后的文件模式：new mode 优先，否则沿用原文件（新建未指定 = undefined）。 */
  mode?: number;
  /** 覆盖前快照 id（没拍 / 关着快照 = null）。回执用它，所以挂在数据结构上而不是局部变量。
   *  **不用于回滚**：快照是 best-effort 且可被 `ctx.snapshot === false` 关掉，回滚不能依赖它。 */
  snap: string | null;
  /** 原文件内容（新建 = null）。多文件写入中途失败时靠它把已落盘的恢复回去。 */
  original: string | null;
  baseline: FileWriteVersion | null;
}

interface Staged {
  prepared: Prepared;
  tmp: string;
  parent: string;
  parentIdentity: Awaited<ReturnType<typeof captureContainedPath>>;
  version: FileWriteVersion;
}

async function assertPatchPath(ctx: ToolContext, stage: Staged): Promise<void> {
  await assertContainedPathIdentity(ctx.workspace, stage.parent, "apply_patch", stage.parentIdentity);
  await assertWritablePath(ctx.workspace, stage.prepared.abs, "apply_patch");
}

async function stagePatchFile(ctx: ToolContext, prepared: Prepared): Promise<Staged> {
  const parent = dirname(prepared.abs);
  await mkdir(parent, { recursive: true });
  const parentIdentity = await captureContainedPath(ctx.workspace, parent, "apply_patch");
  await assertContainedPathIdentity(ctx.workspace, parent, "apply_patch", parentIdentity);
  await assertWritablePath(ctx.workspace, prepared.abs, "apply_patch");
  const tmp = tmpPathFor(prepared.abs);
  const fh = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o666);
  try {
    const data = fromText(prepared.result.text);
    await fh.writeFile(data, "utf8");
    if (prepared.mode !== undefined) await fh.chmod(prepared.mode).catch(() => undefined);
    const version = fileWriteVersion(await fh.stat(), data);
    return { prepared, tmp, parent, parentIdentity, version };
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

async function rollbackPatchFile(ctx: ToolContext, stage: Staged): Promise<void> {
  const { abs, requested, original, baseline } = stage.prepared;
  const guard = () => assertPatchPath(ctx, stage);
  // Cancellation stops publication. Rollback still needs to restore any files
  // this call already wrote, while preserving any subsequent external edits.
  const check = () => assertFileWriteVersion({ workspace: ctx.workspace }, requested, abs, "apply_patch", stage.version);
  if (original === null || baseline === null) {
    await guard();
    await check();
    await unlink(abs);
  } else {
    await writeFileAtomic(abs, original, { mode: baseline.mode & 0o777, guard, beforePublish: check });
  }
}

async function writePreparedPatch(ctx: ToolContext, prepared: readonly Prepared[]): Promise<string | undefined> {
  return withFileWriteLocks(prepared.map((file) => file.abs), ctx.signal, async () => {
    const check = (p: Prepared) => assertFileWriteVersion(ctx, p.requested, p.abs, "apply_patch", p.baseline);
    const staged: Staged[] = [];
    let snapshotId: string | undefined;
    try {
      for (const p of prepared) await check(p);
      for (const p of prepared) {
        p.snap = ctx.snapshot === false || p.baseline === null ? null : await snapshotBeforeOverwrite(ctx.workspace, p.abs, p.rel, ctx.callId);
        staged.push(await stagePatchFile(ctx, p));
        if (p.snap !== null && snapshotId === undefined) snapshotId = p.snap;
      }
      // Validate the whole batch against changes during staging before changing any target.
      for (const stage of staged) {
        await assertPatchPath(ctx, stage);
        await check(stage.prepared);
      }
      const written: Staged[] = [];
      for (const stage of staged) {
        const p = stage.prepared;
        try {
          await assertPatchPath(ctx, stage);
          await check(p);
          await publishStagedFile(stage.tmp, p.abs, p.baseline === null);
          written.push(stage);
        } catch (error) {
          const preserved: string[] = [];
          const stuck: string[] = [];
          let restored = 0;
          for (const previous of written.reverse()) {
            try {
              await rollbackPatchFile(ctx, previous);
              restored++;
            } catch (failure) {
              (failure instanceof FileWriteConflict ? preserved : stuck).push(previous.prepared.rel);
            }
          }
          const conflict = p.baseline === null && (error as NodeJS.ErrnoException).code === "EEXIST";
          const why = conflict ? new FileWriteConflict(p.rel).message : error instanceof Error ? error.message : String(error);
          let detail = `，已回滚 ${String(restored)} 个`;
          if (preserved.length > 0) detail += `，${preserved.join("、")} 后来已被修改，已保留其当前内容`;
          if (stuck.length > 0) {
            const recovery = snapshotId !== undefined
              ? `请用覆盖前快照取回（${snapshotId}），或走 git`
              : "本轮没有覆盖前快照，请走 git 取回";
            detail += `，${stuck.join("、")} 没能恢复，请先核对文件状态，${recovery}`;
          }
          const message = `apply_patch: 写入 ${p.rel} 失败（${why}）${detail}`;
          if (preserved.length > 0 || stuck.length > 0) throw new IncompleteRollbackError(message);
          throw new ToolError(`${message}，本次写入已全部撤回，整笔未写盘`);
        }
      }
      return snapshotId;
    } catch (error) {
      if (error instanceof ToolError) throw error;
      const why = error instanceof Error ? error.message : String(error);
      throw new ToolError(`apply_patch: 预写阶段失败（${why}）——目标文件一个都没有改动，整笔未写盘`);
    } finally {
      for (const { tmp } of staged) await unlink(tmp).catch(() => undefined);
    }
  });
}

export const apply_patch: Tool = {
  name: "apply_patch",
  async run(args, ctx): Promise<ToolResult> {
    const patch = args.patch;
    if (typeof patch !== "string") throw new ToolError("apply_patch: patch 必须是字符串（统一 diff 全文）");
    if (patch.trim() === "") throw new ToolError("apply_patch: 补丁为空，没有任何内容改动");
    const bytes = Buffer.byteLength(patch, "utf8");
    if (bytes > PATCH_LIMIT_BYTES) {
      throw new ToolError(`apply_patch: 补丁 ${String(bytes)} 字节，超过 ${String(PATCH_LIMIT_BYTES / 1024)}KB 上限，已拒绝（请拆成多笔或整文件 write_file）`);
    }

    let files: PatchFile[];
    try {
      files = parsePatch(patch);
    } catch (e) {
      if (e instanceof PatchParseError) throw new ToolError(`apply_patch: ${e.message}`);
      throw e;
    }
    if (files.length === 0) throw new ToolError("apply_patch: 补丁里找不到任何 `diff --git` 段，没有任何内容改动");

    // —— 第一趟：所有段先过闸与可应用性，任何一处不过就整笔不写盘。
    const failures: string[] = [];
    const prepared: Prepared[] = [];
    const skipped: string[] = [];
    // 同一路径被拆成多段：每段都基于同一份旧内容各自构造结果，逐个 rename 时后者胜、
    // 前一段改动静默消失（git apply 对同形输入直接报 corrupt patch）。
    const seenPaths = new Map<string, number>();
    /** 去除对象文件和其目录软链等指向同一真实路径的重复段。 */
    const resolvedPaths = new Map<string, string>();
    for (const f of files) {
      if (f.path === "") continue;
      const key = posix.normalize(f.path.split("\\").join("/").replace(/^\.\//, ""));
      const prev = seenPaths.get(key);
      if (prev !== undefined) {
        failures.push(`${f.path}（补丁第 ${String(f.headerLine)} 行）与第 ${String(prev)} 行是同一路径的两段：逐段写会静默丢掉前一段，请合并成一段，或拆成两次 apply_patch`);
      } else {
        seenPaths.set(key, f.headerLine);
      }
    }
    for (const f of files) {
      if (f.op === "binary") {
        failures.push(`${f.path}（补丁第 ${String(f.headerLine)} 行）是二进制文件，统一 diff 里没有可应用的内容，已拒绝`);
        continue;
      }
      if (f.op === "delete") {
        failures.push(`${f.path}（补丁第 ${String(f.headerLine)} 行）要求删除文件，本工具只应用内容改动：删除请显式逐笔做`);
        continue;
      }
      if (f.op === "rename") {
        failures.push(`${f.path}（补丁第 ${String(f.headerLine)} 行）要求改名/移动，本工具只应用内容改动：移动请显式逐笔做`);
        continue;
      }
      if (f.op === "mode" || f.hunks.length === 0) {
        skipped.push(`${f.path}（仅模式变更，无内容改动）`);
        continue;
      }
      if (f.path === "") {
        failures.push(`补丁第 ${String(f.headerLine)} 行的段没有可识别的目标路径`);
        continue;
      }
      let abs: string;
      let requested: string;
      try {
        ({ target: abs, requested } = await resolveFileWritePath(ctx.workspace, f.path, "apply_patch"));
        const lockKey = fileWriteKey(abs);
        const prior = resolvedPaths.get(lockKey);
        if (prior !== undefined) {
          failures.push(`${f.path} 与 ${prior} 解析到同一真实文件（软链/大小写别名）：逐段写会静默丢掉前一段`);
          continue;
        }
        resolvedPaths.set(lockKey, f.path);
      } catch (e) {
        failures.push(e instanceof Error ? e.message : String(e));
        continue;
      }
      let raw: string | null = null;
      let baseline: FileWriteVersion | null;
      try {
        const { version, bytes: buf } = await readFileWriteBaseline(ctx, abs, "apply_patch", Infinity);
        baseline = version;
        // 非 UTF-8 / 二进制：按 utf8 解码会把非法字节变成 U+FFFD，整文件写回时未被 hunk
        // 触碰的行也一起被永久替换。这里 fail-visible 拒绝，不静默改坏文件。
        if (buf?.includes(0)) {
          failures.push(`${f.path} 是二进制文件（含 NUL 字节），内容补丁已拒绝`);
          continue;
        }
        const decoded = buf?.toString("utf8") ?? null;
        if (buf !== null && decoded !== null && !Buffer.from(decoded, "utf8").equals(buf)) {
          failures.push(`${f.path} 不是合法 UTF-8（按 utf8 改写会把非法字节替换成 U+FFFD）；请改用二进制安全的工具`);
          continue;
        }
        raw = decoded;
      } catch (error) {
        failures.push(`${f.path} 读取失败（不可读）：${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const existed = raw !== null;
      if (f.op === "update" && raw === null) {
        failures.push(`${f.path} 不存在或不可读，但补丁把它当已有文件改（新建的补丁该带「--- /dev/null」）`);
        continue;
      }
      if (f.op === "create" && existed) {
        failures.push(`${f.path} 已经存在，但补丁把它当新建（「--- /dev/null」）：要改已有内容请重新生成补丁`);
        continue;
      }
      const built = buildFile(f, raw === null ? "" : raw);
      if (Array.isArray(built)) {
        failures.push(...built);
        continue;
      }
      const requestedMode = f.newMode !== undefined ? Number.parseInt(f.newMode, 8) : undefined;
      prepared.push({
        file: f, rel: f.path, requested, abs, result: built, baseline, snap: null, original: raw,
        mode: requestedMode ?? (baseline === null ? undefined : baseline.mode & 0o777),
      });
    }

    if (failures.length > 0) {
      const head = failures.slice(0, LIST_CAP);
      const rest = failures.length - head.length;
      throw new ToolError(
        `apply_patch: ${String(failures.length)} 处不可应用，整笔未写盘（${String(files.length)} 段中 ${String(prepared.length)} 段本可落地）：\n` +
          head.map((s) => "  · " + s).join("\n") +
          (rest > 0 ? `\n  · …另有 ${String(rest)} 处未列` : ""),
      );
    }
    if (prepared.length === 0) {
      throw new ToolError(`apply_patch: 补丁里没有可应用的内容改动（${skipped.length > 0 ? skipped.join("；") : "全是空段"}）`);
    }

    const snapshotId = await writePreparedPatch(ctx, prepared);
    const totalAdd = prepared.reduce((count, file) => count + file.result.add, 0);
    const totalRem = prepared.reduce((count, file) => count + file.result.rem, 0);
    const notes = prepared.map((p) => {
      const offsetNote = p.result.offsets.filter((o) => o !== 0);
      return `  ${p.rel} +${String(p.result.add)} −${String(p.result.rem)}` +
        (offsetNote.length > 0 ? `（${String(offsetNote.length)} 处行号漂移，最大偏差 ${String(Math.max(...offsetNote.map(Math.abs)))} 行）` : "") +
        (p.snap !== null ? snapshotNote(p.snap) : "");
    });

    const summary =
      `已应用补丁（${String(prepared.length)} 文件 / ${String(prepared.reduce((n, p) => n + p.file.hunks.length, 0))} hunk，` +
      `+${String(totalAdd)} −${String(totalRem)} 行）\n` +
      notes.slice(0, LIST_CAP).join("\n") +
      (notes.length > LIST_CAP ? `\n  …另有 ${String(notes.length - LIST_CAP)} 个文件未列` : "") +
      (skipped.length > 0 ? `\n  跳过：${skipped.slice(0, LIST_CAP).join("；")}` : "");

    // 写后诊断与影响面：与 edit_file/write_file 同一套（每个落盘文件各问一次）。
    let output = summary;
    for (const p of prepared) {
      const diag = await collectDiagnostics(ctx.workspace, p.abs);
      if (diag !== "") output = await appendImpact(ctx, p.rel, output + diag);
    }
    return {
      ok: true,
      output,
      change: prepared.every((p) => p.baseline === null) ? "created" : "modified",
      changedPaths: prepared.map((p) => p.rel),
      ...(snapshotId !== undefined ? { snapshotId } : {}),
    };
  },
};
