// 切权限提示短句（2026-12-07 试用反馈 6）：「已切换到X」约 2 秒消失，不带说明长句。
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";
import { NOTICE_TOAST_MS } from "../src/renderer/toast";

describe("权限切换提示", () => {
  it("时长是 2s 档（业主定档）", () => {
    // ADR 0021：回执从提示条改走 toast，时长仍是同一条事实（单源在 toast.ts）。
    expect(NOTICE_TOAST_MS).toBe(2000);
  });
  it("两条落盘路径都是短句「已切换到标签」，不带 desc 长句", () => {
    const src = readAppSurface();
    expect(src).toContain("已切换到${info.label}");
    expect(src).not.toContain("权限档已切到");
    expect(src).not.toContain("本任务权限已切到");
  });
  it("desc 文案里不再有「出卡」旧词（改成「高风险操作仍会先问你」）", () => {
    const src = readAppSurface();
    // strings.ts 的 desc 键只在词表里出现一次「高风险操作仍会先问你」
    expect(src).toContain("高风险操作仍会先问你");
    expect(src.match(/高风险再出卡/g) ?? []).toHaveLength(0);
  });
});
