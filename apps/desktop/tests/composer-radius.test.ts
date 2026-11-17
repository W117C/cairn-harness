// Composer 圆角判卷（2026-10-21，2026-10-28 第 734 页修订）：
// 2026-11-17 v5 / ZCode：composer 外框 16px（rounded-2xl）；用户气泡基础档用 --radius-lg 12。
// CDS 组件层的有效圆角仍是官方 12（--cds-message-bubble-radius），由组件层那一条消费。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (...parts: string[]): string => readFileSync(join(__dirname, "..", "src", "renderer", ...parts), "utf8");

describe("Composer 圆角", () => {
  it("独立令牌是 16px 档（ZCode rounded-2xl）", () => {
    expect(read("tokens.css")).toMatch(/--radius-composer-card:\s*calc\(16px \* var\(--size-scale\)\)/);
  });

  it("composer-card 消费新令牌；用户气泡基础档保留 14px 回退，CDS 层覆盖为官方 12px", () => {
    const css = read("styles.css");
    expect(css).toMatch(/\.composer-card\s*\{[^}]*border-radius:\s*var\(--radius-composer-card\)/s);
    expect(css).toMatch(/\.row\.user \.t\s*\{[^}]*border-radius:\s*var\(--radius-lg\)/s);
    const layer = read("cds-components.css");
    expect(layer).toMatch(/\.row\.user\[data-cds="UserMessage"\] \.t\s*\{[^}]*border-radius:\s*var\(--cds-message-bubble-radius\)/s);
  });

  it("vendored 皮肤的 18px 被覆盖层压回令牌", () => {
    const skin = read("dsh-claude-style.css");
    expect(skin).toContain("body[data-dsh-claude-style] [data-composer-card]::after");
    expect(skin).toMatch(/border-radius:\s*var\(--radius-composer-card\)/);
  });
});
