import { relative, resolve, sep } from "node:path";
import { resolveInWorkspace, resolveWorkspaceReadPath, type Tool, type ToolResult } from "./base.js";
import { isSensitivePath } from "../sensitive-paths";
import { countCapNotice } from "./cap-notice.js";
import { RG_OUTPUT_CAP_BYTES, RG_TIMEOUT_MS as GLOB_RG_TIMEOUT_MS, rgNegativeNote, runRgText } from "./ripgrep.js";

const MAX_FILES = 100;
const NOISE_DIRS = [".git", "node_modules", "dist"];

export const glob: Tool = {
  name: "glob",
  async run(args, ctx): Promise<ToolResult> {
    const pattern = typeof args.pattern === "string" && args.pattern.trim() ? args.pattern : "**/*";
    const rel = typeof args.path === "string" && args.path.trim() ? args.path : ".";
    const { workspace, abs } = rel === "."
      ? { workspace: ctx.workspace, abs: ctx.workspace }
      : await resolveWorkspaceReadPath(ctx.workspace, resolveInWorkspace(ctx.workspace, rel, "glob"), "glob", true);
    // rg --files 天然尊重 .gitignore；噪音目录显式排除。注意 rg 多个 --glob 按「后写优先」裁决，
    // 排除规则必须排在用户 pattern 之后，否则会被 pattern 覆盖（实测坑）。
    // 但 --glob 的排除**不像 .gitignore 那样让位于显式路径**（实测：`--files node_modules`
    // 在同一份命令形状下返回空、退出码 0）⇒ 模型点名要进某个噪声目录时必须撤掉那一条，
    // 否则阴性说明里那句「把 path 显式指到那个目录」对这三类目录是一条走不通的路。
    const root = resolve(workspace);
    const pointed = relative(root, abs).split(sep).join("/");
    const includeSensitive = isSensitivePath(pointed, true);
    const noise = NOISE_DIRS.filter((d) => pointed !== d && !pointed.startsWith(d + "/"));
    const rgArgs = ["--files", "--null", "--hidden", "--glob", pattern, ...noise.flatMap((d) => ["--glob", "!**/" + d + "/**"]), abs];
    const stdout = await runRgText(workspace, rgArgs, {
      tool: "glob",
      signal: ctx.signal,
      timeoutMessage: `glob: rg 超时（${String(GLOB_RG_TIMEOUT_MS / 1000)}s，已终止——查询面过大）`,
      outputLimitMessage: `glob: rg 输出超过 ${String(RG_OUTPUT_CAP_BYTES / 1024 / 1024)}MB 上限，已终止（请收窄 path/pattern）`,
    });
    const files = stdout.split("\0").filter(Boolean)
      .map((path) => relative(root, resolve(root, path)).split(sep).join("/"))
      .filter((path) => includeSensitive || !isSensitivePath(path, true))
      .sort();
    // 同上：glob 带 --hidden 但仍尊重 .gitignore，且显式排掉了这三类目录——阴性结果要说清扫描面。
    if (files.length === 0) {
      return { ok: true, output: "无匹配文件\n" + rgNegativeNote("跳过了 .gitignore 里的条目与 .git/node_modules/dist") };
    }
    const limited = files.length > MAX_FILES;
    const shown = limited ? files.slice(0, MAX_FILES) : files;
    // A JSON list preserves path boundaries when a filename contains a line break.
    let out = shown.some((path) => /[\r\n]/.test(path)) ? JSON.stringify(shown) : shown.join("\n");
    if (limited) out += `\n${countCapNotice("个文件", MAX_FILES, files.length - MAX_FILES)}`;
    return { ok: true, output: out };
  },
};
