import { appendImpact, resolveFileWritePath, type Tool, type ToolResult } from "./base.js";
import { snapshotNote } from "./snapshot.js";
import { collectDiagnostics } from "./lsp.js";
import { contentLines, isNearCopyRewrite, lineDelta } from "./line-delta.js";
import { readFileWriteBaseline, writeFileWithBaseline } from "./file-write-version.js";

/** 按扩展名给产物分类（用户面据此选入口：图片直接看、HTML/SVG 可预览、其余当源码）。
 *  判据只用后缀名，与 `render_image.isRenderable` / `read_image` 同一条纪律——不看内容。 */
export function artifactKindOf(rel: string): "image" | "html" | "svg" | "text" {
  const dot = rel.lastIndexOf(".");
  const ext = dot > 0 ? rel.slice(dot).toLowerCase() : "";
  if (ext === ".html" || ext === ".htm") return "html";
  if (ext === ".svg") return "svg";
  if (ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".gif" || ext === ".webp") return "image";
  return "text";
}

/** 一次成功写盘的产物引用（写工具共用这一个构造口，不在三处各拼一份）。 */
export function artifactFor(rel: string): { kind: "image" | "html" | "svg" | "text"; path: string } {
  return { kind: artifactKindOf(rel), path: rel };
}

// 与 read 对称的 50KB 上限：超出直接拒绝写入——截断写入会静默损坏数据，拒绝才是正确语义。
const WRITE_LIMIT_BYTES = 50 * 1024;
/** 旧内容只为统计行增减；被覆盖的既有文件超过这个尺寸就跳过统计（不值一次大文件读）。 */
const DELTA_READ_LIMIT_BYTES = 256 * 1024;

export const write_file: Tool = {
  name: "write_file",
  async run(args, ctx): Promise<ToolResult> {
    const rel = typeof args.path === "string" ? args.path : "";
    const content = args.content;
    if (typeof content !== "string") {
      throw new Error("write_file: content 参数必须是字符串");
    }
    const { requested, target: targetAbs } = await resolveFileWritePath(ctx.workspace, rel, "write_file");
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > WRITE_LIMIT_BYTES) {
      throw new Error(`write_file: 内容 ${bytes} 字节，超过 50KB 上限，已拒绝写入: ${rel}`);
    }
    // Large originals are hashed in chunks. Only small ones are retained for the line delta.
    const { version: baseline, bytes: oldBytes } = await readFileWriteBaseline(ctx, targetAbs, "write_file", DELTA_READ_LIMIT_BYTES);
    const existed = baseline !== null;
    const oldText = existed ? oldBytes?.toString("utf8") ?? null : "";
    const snapshotId = await writeFileWithBaseline(ctx, { requested, target: targetAbs, rel }, content, baseline, "write_file");
    let summary = `已写入 ${rel}（${bytes} 字节）`;
    if (oldText !== null) {
      const d = lineDelta(oldText, content);
      const oldCount = contentLines(oldText).length;
      summary = oldCount === 0
        ? `已写入 ${rel}（${bytes} 字节，新建 +${d.added} 行）`
        : `已写入 ${rel}（${bytes} 字节，+${d.added} −${d.removed} 行）` +
          (isNearCopyRewrite(oldCount, d.added + d.removed)
            ? `｜提示：这是对已有 ${oldCount} 行文件的整份重写，实际只动 ${d.added + d.removed} 行——同类改动用 edit_file 更省 output，也不会漏抄未改的行。`
            : "");
    }
    if (snapshotId !== null) summary += snapshotNote(snapshotId);
    // M2a 诊断回流：成功写盘后等诊断（LSP 未配置 = 空串，输出不变）
    const diag = await collectDiagnostics(ctx.workspace, targetAbs);
    // M7 影响面：写盘成功后回注跨文件波及（best-effort，见 appendImpact）。
    const output = await appendImpact(ctx, rel, summary + diag);
    return {
      ok: true,
      output,
      // 产物引用：**落盘的那一份**才是权威版本。前端据此给「打开预览/下载/看源码」入口，
      // 用户看到的与盘上逐字节一致——而不是模型在最终回复里重新抄一遍的那份
      // （实测：两次输出的腿部动画数据不同，聊天里看到的与文件里跑的不是同一个动画）。
      artifact: artifactFor(rel),
      change: existed ? "modified" : "created",
      ...(snapshotId !== null ? { snapshotId } : {}),
    };
  },
};
