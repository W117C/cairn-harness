// 变更 diff 状态机（2026-10-18 重构）：Inspector 与变更窗格共用一份懒加载。
// 此前两份实现都没有请求序号守卫——快速点 A 再点 B，A 的迟到响应会覆盖 B 的展开区。
// 判据三层：纯函数（diffCount / 守卫谓词）、双面接线（都用同一 hook，不再各自调 changeDiff）、
// 失败/折叠作废在飞响应（源码锚，node 环境没有 DOM 可驱动）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { diffCount, isCurrentDiffRequest } from "../src/renderer/change-diff-state";
import { readWorkbenchStyles, readAppSurface } from "./helpers/app-surface";
import type { DiffHunkView, DiffLineView } from "../../../src/main/change-diff";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
// 2026-12-05：否定断言改读**整面**（AGENTS.md「Renderer layering」最后一条）。
// 原来 `expect(inspector).not.toContain(".changeDiff(")` 只证明「这串不在 Inspector.tsx 里」，
// 而 `.changeDiff(` 现读仍活在 change-diff-state.ts / use-change-stats.ts / Stream.tsx。
const surface = readAppSurface();
const state = read("../src/renderer/change-diff-state.ts");
const inspector = read("../src/renderer/components/Inspector.tsx");
// 2026-11-03：变更窗格本体已从 PaneDock 抽至 ChangesPane.tsx，判卷锚跟着走。
const changesPane = read("../src/renderer/components/ChangesPane.tsx");
const css = readWorkbenchStyles();

const line = (kind: DiffLineView["kind"]): DiffLineView => ({
  kind, text: "", oldNo: kind === "add" ? null : 1, newNo: kind === "del" ? null : 1,
});
const hunk = (lines: DiffLineView[]): DiffHunkView => ({ header: "@@ -1 +1 @@", lines });

describe("diffCount", () => {
  it("逐行数 add/del；context 不计；空 hunks = 0", () => {
    const hunks = [
      hunk([line("add"), line("add"), line("ctx")]),
      hunk([line("del"), line("add")]),
    ];
    expect(diffCount(hunks)).toEqual({ add: 3, del: 1 });
    expect(diffCount([])).toEqual({ add: 0, del: 0 });
  });
});

describe("请求守卫谓词", () => {
  it("只认发起时的序号；后来的请求让旧响应作废", () => {
    expect(isCurrentDiffRequest(1, 1)).toBe(true);
    expect(isCurrentDiffRequest(1, 2)).toBe(false);
    expect(isCurrentDiffRequest(2, 2)).toBe(true);
  });
});

describe("双面接线（唯一实现）", () => {
  it("Inspector 与变更窗格都走 useLazyChangeDiff；都不再自己调 changeDiff", () => {
    expect(state).toContain("export function useLazyChangeDiff");
    expect(inspector).toContain("useLazyChangeDiff()");
    expect(changesPane).toContain("useLazyChangeDiff()");
    // 否定那一半必须读面：代码一搬家，单文件版就静默空过（空过不是通过）。
    // 现读 `.changeDiff(` 仍活在 change-diff-state.ts / use-change-stats.ts / Stream.tsx，
    // 所以「应用里没有绕过 hook 直调」这件事只有读面能证。
    // 「直调」= 组件/窗格自己拨 IPC（`window.agent.changeDiff(`），不是 hook 内部的通道调用。
    // 读面之前这条断言写的是单文件 `not.toContain`，它证明的只是「Inspector.tsx 里没有这串」。
    // 现读面上有 **3 处**拨通道，逐个点名（谁、为什么在这儿）：
    //   ① change-diff-state.ts  — useLazyChangeDiff 的实现本体
    //   ② use-change-stats.ts   — 变更统计（聚合 +n −m，与单文件 diff 是两条取料）
    //   ③ components/Stream.tsx — 工具行的内联 diff 预览
    // ③ 是**已知不一致**：它没有走共享 hook，因此也没有请求序号守卫（快速切换工具行时
    // 迟到响应会覆盖新的）。这里把它钉成显式上限而不是假装不存在——上限只准调低。
    const directIpc = [...surface.matchAll(/window\.agent\s*\n?\s*\.changeDiff\(/g)].length;
    const viaHook = [...surface.matchAll(/useLazyChangeDiff\(/g)].length;
    expect(directIpc, "拨 changeDiff 通道的位点（只准调低；新增一处必须说明为什么不能走 useLazyChangeDiff）").toBe(3);
    expect(viaHook).toBeGreaterThanOrEqual(2);
    // 守卫只长在 hook 里（现读 change-diff-state.ts 两处），Stream 那处没有 —— 上面那条遗留的直接后果。
    const guarded = [...surface.matchAll(/isCurrentDiffRequest\(/g)].length;
    expect(guarded, "序号守卫只允许长在 useLazyChangeDiff 里；挪到别处说明有一条路径绕过了它").toBe(3);
  });

  it("序号守卫真的接在响应回写处；折叠/撤销会 ++ 作废在飞响应", () => {
    expect(state).toContain("isCurrentDiffRequest(seq, requestSeq.current)");
    expect(state).toContain("requestSeq.current += 1;");
    // 失败回执只有一处拼装（不再两处各写一遍）
    expect(state).toContain("通道无应答（主进程未返回差异数据）");
    expect(state.match(/通道无应答/g)?.length).toBe(1);
  });

  it("变更窗格的展开区也有 +n −m（与 Inspector 同一把尺），样式同源", () => {
    expect(changesPane).toContain('className="change-diff-stat num"');
    expect(css).toContain(".isp-diff-stat, .change-diff-stat {");
  });
});
