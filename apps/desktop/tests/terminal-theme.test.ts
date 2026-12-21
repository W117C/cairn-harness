import { describe, expect, it } from "vitest";
import { terminalThemeFromColor } from "../src/renderer/terminal-theme";
import { readAppSurface } from "./helpers/app-surface";

describe("终端配色跟随桌面主题令牌", () => {
  it("背景/前景/选区与 ANSI 色都从 tokens 读取，不写死终端默认黑", () => {
    const seen: string[] = [];
    const theme = terminalThemeFromColor((css) => {
      seen.push(css);
      return `rgb(${String(seen.length)}, 0, 0)`;
    });
    expect(theme.background).toBe("rgb(1, 0, 0)");
    expect(seen[0]).toBe("hsl(var(--bg-100))");
    expect(seen).toContain("hsl(var(--text-000))");
    expect(seen).toContain("var(--hairline-strong)");
    for (const value of Object.values(theme)) expect(String(value)).toMatch(/^rgb\(\d+, 0, 0\)$/);
  });

  it("PaneDock 构造 xterm 时注入主题，并在 data-theme/data-mode 切换时重算", () => {
    const src = readAppSurface();
    expect(src).toContain("theme: terminalThemeFromDocument()");
    expect(src).toContain("t.options.theme = terminalThemeFromDocument()");
    expect(src).toContain('attributeFilter: ["data-theme", "data-mode"]');
  });
});
