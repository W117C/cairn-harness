// 架构环对账的登记表（债）。单独一支是因为 CLI 本体有顶层 await——判卷直接 import 它会把整把尺跑一遍
// （`gates.ts` 那一格的老教训：判据与被判的东西不能同处一个可执行文件）。
//
// 登记纪律：每条都要写「为什么今天是债」＋页号出处；**只准调低**；登记了而盘上已经不是圈 ⇒
// `classifyCycles` 报 stale 红（登记表自己烂掉＝假存量）。还圈的顺序按 2026-10-03 技术审查 A6：
// 二选一断圈（`worker-shell-tools → session-provider → memory/inject → memory/lessons → write-face → 回起点`
// 里挑一条改成运行期惰性取用），断完之后**回来把这一条删掉**。
import type { CycleDebt } from "./arch-cycles.js";

/** 已登记的运行期 import 环（成员规范化为字典序）。2026-12-21：拆出 `src/agent/readonly-shell.ts` 叶子后已归零。 */
export const RUNTIME_CYCLE_DEBT: readonly CycleDebt[] = [];
