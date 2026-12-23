import { describe, expect, it } from "vitest";
import { finishedPreviewDecision, noVisualSummary } from "../src/renderer/derived/finished-preview";

describe("finishedPreviewDecision", () => {
  it("只有诊断为可预览时才自动打开成品", () => {
    expect(finishedPreviewDecision({ verdict: "supported" })).toBe("preview");
    expect(finishedPreviewDecision({ verdict: "needs-info" })).toBe("skip");
    expect(finishedPreviewDecision({ verdict: "unsupported" })).toBe("skip");
    expect(finishedPreviewDecision(null)).toBe("skip");
  });
});

describe("noVisualSummary", () => {
  it("优先用助手正文，否则说明改了几个文件", () => {
    expect(noVisualSummary(0, "已经整理好纪要。")).toBe("已经整理好纪要。");
    expect(noVisualSummary(2, "")).toContain("2 个文件");
    expect(noVisualSummary(0, "")).toContain("没有做出可预览的页面");
  });
});
