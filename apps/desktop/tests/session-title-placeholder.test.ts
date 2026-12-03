// 任务 B 判卷：占位名（`会话 <秒级戳> #N`）只在**显示层**换成「新任务」，id 一个字不动。
// 缺陷原句（业主 2026-12-03）：新任务叫「会话 2026-12-02 22:06:27 #1」，侧栏里被截成
// 「会话 2026-12-02 22:06…」；含旧术语「会话」、与下一行「刚刚」重复的时间戳、含义不明的「#1」。
import { describe, expect, it } from "vitest";
import { isPlaceholderSessionTitle, sessionTitleOf } from "../src/renderer/sessions-view";

const STAMP = "会话 2026-12-02 22:06:27 #1";

describe("占位名识别", () => {
  it("带秒级戳 + 序号的缺省名是占位名", () => {
    expect(isPlaceholderSessionTitle(STAMP, STAMP)).toBe(true);
    expect(isPlaceholderSessionTitle(STAMP, undefined)).toBe(true);
    expect(isPlaceholderSessionTitle("会话 2026-12-02 22:06:27 #7 (2)", "会话 2026-12-02 22:06:27 #7 (2)")).toBe(true);
  });

  it("旧格式（只有分钟）也算占位名——历史会话还在盘上", () => {
    expect(isPlaceholderSessionTitle("会话 2026-10-15 21:51", "会话 2026-10-15 21:51")).toBe(true);
  });

  it("用户起的名字不动（包括自己写的「会话」两个字）", () => {
    // 真名：id 是身份（时间戳 / 外部 id），title 才是人写的那句——两者不同才是「有名字」。
    expect(isPlaceholderSessionTitle(STAMP, "帮我看看这个 bug")).toBe(false);
    expect(isPlaceholderSessionTitle("外部 id", "对话 2026-12-02 22:06:27 #1")).toBe(false);
  });

  it("显示值：占位名 → 传进来的「新任务」，真名原样", () => {
    expect(sessionTitleOf({ id: STAMP }, "新任务")).toBe("新任务");
    expect(sessionTitleOf({ id: STAMP, title: STAMP }, "新任务")).toBe("新任务");
    expect(sessionTitleOf({ id: "x", title: "部署脚本换成滚动的" }, "新任务")).toBe("部署脚本换成滚动的");
  });
});
