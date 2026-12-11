// 原「普通提示条停留即走」判卷。ADR 0021 把回执从提示条改成 toast：
// 一条提示条会在指挥台再占一层，而它只是「看过就够」的回执。
// 本文件改写为**同一条事实的现主场**，逐条对应：
//   · 到点走且只走一次 → 回执走 toast 的 notice 档，时长仍是 2s 短档
//   · 换消息重新计时   → 一条提示只弹一次：弹完立刻清空状态（同一条不会重复弹）
//   · 悬停/聚焦暂停    → 交给 toast 宿主（sonner），本仓不再自绘计时器
//   · 关闭钮           → toast 自带关闭手势，不再有第二个 ×
//   · 接线哨兵         → WorkbenchView 不再渲染提示条；编辑分支的常驻模式指示不动
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";
import { AUTO_DISMISS_MS } from "../src/renderer/components/ErrorStrip";
import { NOTICE_TOAST_MS, toast } from "../src/renderer/toast";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("回执走 toast（ADR 0021）", () => {
  it("时长刻度：2s 短档（业主 2026-12-07 定档），不与错误条 6.5s 混用", () => {
    expect(NOTICE_TOAST_MS).toBe(2000);
    expect(AUTO_DISMISS_MS).toBe(6500);
    expect(NOTICE_TOAST_MS).toBeLessThan(AUTO_DISMISS_MS);
  });

  it("toast 的 notice 档存在，且与默认/成功/失败同属一个入口", () => {
    expect(typeof toast).toBe("function");
    expect(typeof toast.notice).toBe("function");
    expect(typeof toast.success).toBe("function");
    expect(typeof toast.error).toBe("function");
  });

  it("notice 档把时长传给宿主，不是走宿主默认", () => {
    const src = read("../src/renderer/toast.ts");
    expect(src).toContain("show(\"default\", message, NOTICE_TOAST_MS)");
    expect(src).toContain("else mod.toast(message, { duration });");
    expect(src).toContain("NOTICE_TOAST_MS = 2000");
  });
});

describe("接线哨兵", () => {
  it("WorkbenchView 用一条 effect 弹回执并立刻清空", () => {
    const src = read("../src/renderer/panes/WorkbenchView.tsx");
    expect(src).toContain("toast.notice(lastNotice);");
    expect(src).toContain("clearLastNotice();");
    // 弹一次就要把状态清掉，否则重渲染会把同一条再弹一遍。
    expect((src.match(/toast\.notice\(lastNotice\)/g) ?? []).length).toBe(1);
    // 读面：提示条模块整个下架，不该在任何渲染层文件里再出现。
    expect(readAppSurface()).not.toContain("NoticeStrip");
  });

  it("提示条模块已下架：不留空壳，也不再有第二套自动消失计时器", () => {
    expect(existsSync(fileURLToPath(new URL("../src/renderer/components/NoticeStrip.tsx", import.meta.url)))).toBe(false);
    const view = read("../src/renderer/panes/WorkbenchView.tsx");
    expect(view).not.toContain("useAutoDismiss(");
  });

  it("编辑分支的常驻说明条不许被改成自动消失", () => {
    const src = read("../src/renderer/panes/WorkbenchView.tsx");
    // 全文件只剩编辑分支那一条 .notice-strip（它是模式指示，不是回执）。
    expect((src.match(/className="notice-strip"/g) ?? []).length).toBe(1);
    expect(src).toContain("正在新分支里编辑第 {editCtx.round} 轮消息");
  });
});
