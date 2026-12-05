// 第 1121 页：MemoryPane 详情正文只 split 一次，空态判断与逐行渲染共用 selectedBody。
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const src = readAppSurface();

describe("MemoryPane 正文行", () => {
  it("selectedBody 一次计算，不再重复 bodyLines(selected.body)", () => {
    expect(src).toContain("const selectedBody = selected === null ? [] : bodyLines(selected.body);");
    expect(src).toContain("{selectedBody.length === 0 && <div className=\"ap-empty\">此主题暂无正文</div>}");
    // 2026-12-05（阶段 4-6）：按新契约更新锚——正文从「逐行 renderInline」改成 Markdown 组件
    // （代码围栅 ``` 原先以原文上屏）。渲染不再逐行，但「只 split 一次」这个不变量仍在：
    // 下面两条 not.toContain 原样保留，另补一条钉「selectedBody 不得再用于逐行渲染」。
    expect(src).toContain("<Markdown text={selected.body} />");
    expect(src).not.toContain("selectedBody.map");
    expect(src).not.toContain("bodyLines(selected.body).length");
    expect(src).not.toContain("bodyLines(selected.body).map");
    expect(src).toContain("useMemo(() => memoryRows(memory, query, filter, sortByName), [memory, query, filter, sortByName])");
    expect(src).toContain("useMemo(() => sorted.find((row) => row.layer === selLayer && row.topic.topic === selTopic)");
  });
});
