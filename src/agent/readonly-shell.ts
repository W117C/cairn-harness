// 只读 bash 静态过滤（纯函数、零外部依赖）：从 `worker-shell-tools.ts` 拆出为叶子模块，
// 以切断 `write-face → worker-shell-tools → session-provider → memory/inject → memory/lessons → write-face`
// 运行期 import 环（`RUNTIME_CYCLE_DEBT` 归零，消除 ESM TDZ 风险）。
//
// `worker-shell-tools.ts` 仍原样 re-export 本模块的全部公开导出，外部消费方无需改动。

/** 纯读命令集（首词精确匹配）。 */
export const READONLY_SHELL_COMMANDS: readonly string[] = [
  "ls", "cat", "head", "tail", "wc", "pwd", "echo", "grep", "rg", "file", "stat", "which",
];
/** git 只读子命令（第二词精确匹配）。 */
export const READONLY_GIT_SUBCOMMANDS: readonly string[] = [
  "status", "log", "diff", "show", "branch", "rev-parse", "ls-files", "blame", "describe", "shortlog",
];
/** 结构性拒绝：重定向 / 命令替换 / heredoc / 进程替换（写面与逃逸面，一票否决）。 */
const SHELL_WRITE_META = /[<>`]|\$\(|\$\{|\+\+|<<<|\(\(/;

// P0-6（审查根因 9）：只读白名单必须校验参数面——「命令名只读」不等于「命令只读」。
// rg --pre=<脚本> = 任意命令执行；git log --output=<路径> = 任意文件写（含工作区外）；
// --ext-diff = 外部 diff 驱动执行面。一律拒绝长 flag 赋值形式（--xxx=yyy）+ 危险 flag 黑名单。
// 治本方向（原生只读工具 / Seatbelt 只读沙箱）留位：白名单字符串过滤的每次失败都靠本层收口。
const GIT_DANGEROUS_FLAGS: ReadonlySet<string> = new Set(["--output", "--ext-diff", "--exec-path"]);
const RG_DANGEROUS_FLAGS: ReadonlySet<string> = new Set(["--pre", "--pre-glob", "--hostname-bin"]);
const DANGEROUS_FLAGS_BY_HEAD: Readonly<Record<string, ReadonlySet<string>>> = { git: GIT_DANGEROUS_FLAGS, rg: RG_DANGEROUS_FLAGS };

function flagViolation(head: string, words: string[]): string | null {
  const rest = head === "git" ? words.slice(2) : words.slice(1);
  const deny = DANGEROUS_FLAGS_BY_HEAD[head];
  // 审查 S3 / 4.11：git 配置注入面必须显式拒绝，且不能只扫 rest——rest 从 words[2] 起，
  // 把紧跟 git 的第一个 token 当子命令跳过了：`git -ccore.fsmonitor=/tmp/x log`（合并写法、
  // 无空格）整串落在 words[1] 上，正好从缝里漏过去。core.fsmonitor / askPass / pager /
  // sequence.editor 全是「配置指向可执行文件」= 任意执行面，结论钉在代码里，不赌 git 语义。
  // 代价：`git log -c`（combined diff，只读）一并拒绝——只读白名单不需要它。
  const gitCfg = head === "git" ? words.slice(1).find((w) => w === "-c" || w.startsWith("-c") || w.startsWith("--config")) : undefined;
  if (gitCfg !== undefined) {
    return "git 配置面 flag（" + gitCfg + "）一律拒绝（core.fsmonitor/askPass/pager 皆为执行面，P0-6）";
  }
  for (const w of rest) {
    if (w.startsWith("-") && w.includes("=")) {
      return `长 flag 赋值形式（${w}）一律拒绝（只读面不需要，P0-6）`;
    }
    if (deny?.has(w)) {
      return `危险 flag ${w} 被拒绝（只读白名单不允许：执行面/写面参数）`;
    }
  }
  return null;
}

function checkShellSegment(segment: string): string | null {
  const words = segment.trim().split(/\s+/).filter((w) => w !== "");
  if (words.length === 0) return "空命令段";
  const head = words[0]!;
  if (head === "git") {
    const sub = words[1] ?? "";
    if (!READONLY_GIT_SUBCOMMANDS.includes(sub)) {
      return `git ${sub} 不在只读白名单（允许：${READONLY_GIT_SUBCOMMANDS.join(" ")}）`;
    }
    return flagViolation(head, words);
  }
  if (!READONLY_SHELL_COMMANDS.includes(head)) {
    return `${head} 不在只读白名单（允许：${READONLY_SHELL_COMMANDS.join(" ")} 与 git 只读子命令）`;
  }
  return flagViolation(head, words);
}

/** 只读 bash 静态过滤（纯函数）：白名单命令集 + 链段全查 + 写面元字符一票否决；其余拒绝。
 *  P0-1（审查根因 1）：换行与单与号也是 bash 命令分隔符——先归一化再切段，
 *  否则 `cat x\ngit push` / `cat x & git push` 整段首词是 cat 而放行第二条命令。 */
export function isReadOnlyShellCommand(command: string): { ok: boolean; why?: string } {
  if (typeof command !== "string" || command.trim() === "") return { ok: false, why: "空命令" };
  if (SHELL_WRITE_META.test(command)) {
    return { ok: false, why: "含重定向/命令替换/heredoc 等写面元字符（只读 bash 一票否决）" };
  }
  // 链段切分：; && || | & 换行 —— 每段都必须落在白名单内（cat x | wc -l 允许；cat x | tee out 拒绝）
  const segments = command.replace(/\r\n?|\n/g, ";").split(/&&|\|\||;|\||&/);
  for (const seg of segments) {
    const why = checkShellSegment(seg);
    if (why) return { ok: false, why };
  }
  return { ok: true };
}
