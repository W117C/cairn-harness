// `pnpm gates` 的参数解析：只做解析，不跑门（gates.ts 顶层有 main()，import 不了）。
//
// 为什么要抽出来：`--help` 曾不被识别 ⇒ 走成「没给参数 = 全跑」，一条查用法的命令
// 会把 42 道门（含 18–25 分钟的 mutate-verify）全跑上。参数面是唯一入口，判卷只吃这一份。
export interface GateArgs {
  /** `--only=a,b` 解析出的集合；缺省 null = 全跑。 */
  only: Set<string> | null;
  /** 原始 --only 文本（报错里点名用）。 */
  onlyRaw: string | null;
  noScan: boolean;
  /** H-2：未证项直接判红（CI / 有凭据环境用）。 */
  strictUnverified: boolean;
  /** 直跑模式：绕开 pnpm 的 deps 检查（隔离 worktree）。 */
  direct: boolean;
  /** `--help` / `-h`：只打印用法，零副作用。 */
  help: boolean;
}

export function parseGateArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): GateArgs {
  const onlyRaw = argv.find((a) => a.startsWith("--only=")) ?? null;
  return {
    only: onlyRaw === null ? null : new Set(onlyRaw.slice("--only=".length).split(",").map((s) => s.trim())),
    onlyRaw,
    noScan: argv.includes("--no-scan"),
    strictUnverified: argv.includes("--strict-unverified") || env.DSH_STRICT_UNVERIFIED === "1",
    direct: argv.includes("--direct") || env.DSH_GATE_DIRECT === "1",
    help: argv.includes("--help") || argv.includes("-h"),
  };
}
