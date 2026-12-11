// 权限弹层底部说明的排版（2026-12-06 · 1.5-2）。
//
// 事故形状：第一批加了 .perm-scope 结构却**没写任何 CSS** ⇒ 继承默认正文字号，
// 比同层 .perm-desc 大一号；「修改默认档…」是 inline button，紧贴说明文字没有间隔。
// 判据取「与同族同档」而不是写死一个 px：字号只有 tokens 一个真相。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("../src/renderer/styles.css", import.meta.url)), "utf8");
const block = (selector: string): string => {
  const at = css.indexOf(selector + " {");
  if (at < 0) return "";
  return css.slice(at, css.indexOf("}", at) + 1);
};

describe("底部作用域说明", () => {
  it("字号与色档跟 .perm-desc 同一族（不另立一套）", () => {
    const scope = block(".perm-scope");
    const desc = block(".perm-item .perm-desc");
    expect(scope).not.toBe("");
    expect(desc).not.toBe("");
    const fontOf = (s: string): string => /font-size:\s*([^;]+);/.exec(s)?.[1]?.trim() ?? "";
    const colorOf = (s: string): string => /color:\s*([^;]+);/.exec(s)?.[1]?.trim() ?? "";
    expect(fontOf(scope)).toBe(fontOf(desc));
    expect(fontOf(scope)).toBe("var(--fs-caption-xs)");
    expect(colorOf(scope)).toBe(colorOf(desc));
  });

  it("链接独立成行，与说明文字有明确间隔", () => {
    const scope = block(".perm-scope");
    expect(scope).toContain("flex-direction: column");
    expect(scope).toMatch(/gap:\s*6px/);
    // 与上方列表之间也有分隔，不是贴着最后一行
    expect(scope).toContain("border-top: 1px solid var(--hairline)");
  });

  it("链接读得出是链接（下划线 + 比说明更深的字色），且不自绘按钮外壳", () => {
    const link = block(".perm-scope-link");
    expect(link).toContain("text-decoration: underline");
    expect(link).toContain("color: hsl(var(--text-200))");
    expect(link).toContain("background: none");
    expect(link).toContain("border: 0");
  });

  it("零字面色值（颜色一律走 token）", () => {
    for (const sel of [".perm-scope", ".perm-scope-link", ".perm-scope-link:hover"]) {
      const b = block(sel);
      expect(b).not.toBe("");
      expect(b).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(b).not.toMatch(/rgba?\(/);
    }
  });
});