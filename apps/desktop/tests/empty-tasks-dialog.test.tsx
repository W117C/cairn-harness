import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EmptySessionCandidate } from "../../../src/main/empty-sessions";
import { EmptyTasksDialog } from "../src/renderer/components/EmptyTasksDialog";

/**
 * 整理空任务对话框（2026-12-03 业主批准）。
 *
 * 判卷重点不是「渲染出来了」，而是**默认勾选行为**：
 * A/B 档（没有用户内容）默认勾选，C 档（含用户亲手打的字）默认不勾 ——
 * 这条如果反了，用户一点「归档」就删掉了自己输入的东西。
 */

const cands: EmptySessionCandidate[] = [
  { id: "empty-a", tier: "A", lines: 0, why: "没有任何内容", preselect: true },
  { id: "fork-b", tier: "B", lines: 1, why: "只有分叉记录", preselect: true },
  { id: "only-user-c", tier: "C", lines: 2, why: "只有你发的话，没有回复", preselect: false },
];

const noop = (): Promise<void> => Promise.resolve();

const html = (over: Partial<Parameters<typeof EmptyTasksDialog>[0]> = {}): string =>
  renderToStaticMarkup(
    <EmptyTasksDialog
      candidates={cands}
      onCancel={() => undefined}
      onConfirm={noop}
      onUndo={noop}
      {...over}
    />,
  );

describe("整理空任务对话框", () => {
  it("标题写实际数量，不写「确定」这类空话", () => {
    expect(html()).toContain("整理 3 个空任务");
  });

  it("每一项都给出**行数**和**为什么算空**（用户能自己复核判定）", () => {
    const h = html();
    expect(h).toContain("没有任何内容");
    expect(h).toContain("只有分叉记录");
    expect(h).toContain("只有你发的话，没有回复");
    expect(h).toContain("0 行");
    expect(h).toContain("1 行");
    expect(h).toContain("2 行");
  });

  it("A/B 档默认勾选，C 档默认不勾（含用户输入，必须由用户自己决定）", () => {
    const h = html();
    // SSR 里勾选态就是 checked 属性；按出现顺序切三段各自判断
    const rows = h.split("<li").slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("checked");
    expect(rows[1]).toContain("checked");
    expect(rows[2]).not.toContain("checked");
  });

  it("主按钮写实际勾选数量（默认 = A+B = 2 个）", () => {
    expect(html()).toContain("归档这 2 个");
  });

  it("说明里写清「归档不会删文件」——这是可恢复承诺，不能省", () => {
    expect(html()).toContain("归档不会删文件");
  });

  it("列出排除项，不让用户猜为什么某个任务没出现", () => {
    expect(html()).toContain("已置顶、定时任务、已绑定项目的任务不会出现在这里");
  });

  it("没有任何候选时不渲染列表项（入口本身在 N=0 时就不显示）", () => {
    const h = html({ candidates: [] });
    expect(h).not.toContain("<li");
    expect(h).toContain("归档这 0 个");
  });

  it("全是 C 档 ⇒ 默认一个都不勾，主按钮禁用", () => {
    const h = html({ candidates: [cands[2]!] });
    expect(h).toContain("归档这 0 个");
    expect(h).toContain("disabled");
  });
});
