// 浮层圆角判卷（2026-11-17 v4）：`panel-radius` 收敛到 .75rem（12px）。
// 菜单/浮层/设置卡/抽屉同一档；只有用户气泡与 composer 保留 14px。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (...parts: string[]): string => readFileSync(join(__dirname, "..", "src", "renderer", ...parts), "utf8");

describe("浮层圆角", () => {
  it("面板令牌是 12px 档", () => {
    expect(read("tokens.css")).toMatch(/--radius-pop-v3:\s*calc\(0\.75rem \* var\(--size-scale\)\)/);
  });

  it("三类菜单浮层与设置卡都消费同一档", () => {
    const css = read("styles.css");
    for (const sel of [".pop", ".path-menu", ".pop-rd"]) {
      const start = css.indexOf(sel + " {");
      expect(start, sel).toBeGreaterThanOrEqual(0);
      const block = css.slice(start, css.indexOf("}", start));
      expect(block, sel).toContain("border-radius: var(--radius-pop-v3);");
    }
    // 设置卡走 --radius-pop（v4 起同为 12）：浮层只留一档圆角。
    const card = css.slice(css.indexOf(".ss-card"), css.indexOf("}", css.indexOf(".ss-card")));
    expect(card).toContain("border-radius: var(--radius-pop);");
    expect(card).not.toContain("var(--radius-pop-v3)");
  });
});
