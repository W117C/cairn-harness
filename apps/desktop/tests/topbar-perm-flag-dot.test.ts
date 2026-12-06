// 顶栏偏离徽标的色点（2026-12-06 验收小修 3）。
//
// 缺陷：ModeDot 的尺寸只在 .ctl / .perm-item 作用域里声明，顶栏 flag 不在那两个
// 作用域 ⇒ 色点是 0 宽空 span，徽标左侧只剩空位。颜色本身走 MODE_DOT 的 --mode-*
// 令牌（与底栏芯片同一支）。判卷钉生效文件里的尺寸声明，删掉即红。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/renderer/components/session-header.css", import.meta.url), "utf8");

describe("顶栏偏离徽标色点", () => {
  it("在生效文件里给 flag 内色点尺寸（7px 圆点，与底栏芯片同几何）", () => {
    expect(css).toContain(".tb-perm-flag .mode-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; display: inline-block; }");
  });
  it("ModeDot 本体不带尺寸（尺寸归作用域），颜色仍走 --mode-* 令牌", () => {
    const menu = readFileSync(new URL("../src/renderer/components/PermissionMenu.tsx", import.meta.url), "utf8");
    expect(menu).toContain('background: MODE_DOT[props.mode]');
    expect(menu).toContain('auto: "var(--mode-auto)"');
  });
});
