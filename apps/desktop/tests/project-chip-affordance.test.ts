// 项目芯片的可点性与截断口径（2026-12-06 · 第二批验收小修 1）。
//
// (a) 没有下拉箭头时，顶栏那枚看着仍像只读标签 —— 它刚从只读 span 升级成下拉。
// (b) 改前用固定 18 字符中间截断：宽屏下也看不到完整项目名。
//     现在名字占满可用宽，放不下才由 CSS 截；底栏那份 ≤430px 收成图标。
import { describe, expect, it } from "vitest";
import { readAppSurface, readRendererFile } from "./helpers/app-surface";

const picker = readRendererFile("components/ProjectPicker.tsx");
const headerCss = readRendererFile("components/session-header.css");

describe("项目芯片可点性", () => {
  it("两个变体都带下拉箭头", () => {
    expect(picker).toContain('className="pp-caret"');
    expect(picker).toContain("<ChevronDown");
    // 箭头在触发钮里，不是在菜单里（菜单里放箭头没有可点提示的作用）。
    const triggerAt = picker.indexOf("aria-haspopup=\"menu\"");
    const caretAt = picker.indexOf('className="pp-caret"');
    expect(triggerAt).toBeGreaterThan(-1);
    expect(caretAt).toBeGreaterThan(triggerAt);
    expect(headerCss).toContain(".pp-caret");
  });
});

describe("截断由容器宽度触发，不是固定字符数", () => {
  it("ProjectPicker 不再调用固定 18 字符的 middleEllipsis", () => {
    // 读全应用面：固定截断不得从别的组件偿回来。
    expect(readAppSurface()).not.toContain("middleEllipsis(props.label)");
    expect(readAppSurface()).not.toContain("const mid = middleEllipsis(props.label)");
  });

  it("名字用 CSS 省略号，且允许收缩（min-width:0 是 ellipsis 生效的前提）", () => {
    expect(headerCss).toContain(".pp-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }");
    expect(headerCss).toContain(".tb-workspace-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }");
    // 顶栏芯片占剩余宽度而不是写死字符数。
    expect(headerCss).toContain(".tb-workspace-btn .tb-workspace-name { flex: 0 1 auto; }");
  });

  it("完整名始终在 title 里（截断后仍可悬停看全）", () => {
    expect(picker).toContain("title={props.label}");
  });
});