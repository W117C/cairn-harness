// 输入卡与用户气泡有各自的圆角。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (...parts: string[]): string => readFileSync(join(__dirname, "..", "src", "renderer", ...parts), "utf8");

describe("Composer 圆角", () => {
  it("会话 15px，首页 18px", () => {
    expect(read("dsh-claude-style.css")).toContain("--radius-composer-card: calc(18px * var(--size-scale))");
    expect(read("tokens.css")).toMatch(/--radius-composer-card:\s*calc\(15px \* var\(--size-scale\)\)/);
  });

  it("composer-card 消费新令牌；用户气泡基础档保留 14px 回退，CDS 层覆盖为官方 12px", () => {
    const css = read("styles.css");
    expect(css).toMatch(/\.composer-card\s*\{[^}]*border-radius:\s*var\(--radius-composer-card\)/s);
    expect(css).toMatch(/\.row\.user \.t\s*\{[^}]*border-radius:\s*var\(--radius-composer\)/s);
    const layer = read("cds-components.css");
    expect(layer).toMatch(/\.row\.user\[data-cds="UserMessage"\] \.t\s*\{[^}]*border-radius:\s*var\(--cds-message-bubble-radius\)/s);
  });

  it("vendored 皮肤的 18px 被覆盖层压回令牌", () => {
    const skin = read("dsh-claude-style.css");
    expect(skin).toContain("body[data-dsh-claude-style] [data-composer-card]::after");
    expect(skin).toMatch(/border-radius:\s*var\(--radius-composer-card\)/);
  });
});
