// 权限芯片与模型/项目芯片同权重（2026-12-06 · 第二批验收小修 2）。
//
// 改前 .ctl 是 background:transparent 且无描边 ⇒ 三枚并排时权限芯片最轻，
// 而它恰恰是安全面。现在描边/底色/高度跟 .mp-trigger 同口径；
// 非默认档另加淡色底（自动=琥珀、完全允许=红），色源走档位令牌不另调色。
import { describe, expect, it } from "vitest";
import { readAppSurface, readRendererFile } from "./helpers/app-surface";

const css = readRendererFile("styles.css");
const ctlBlock = css.slice(css.indexOf("\n.ctl {"), css.indexOf("\n.ctl {") + 700);
const mpBlock = css.slice(css.indexOf("\n.mp-trigger {"), css.indexOf("\n.mp-trigger {") + 500);

describe("权限芯片胶囊化", () => {
  it("描边与底色跟模型芯片同口径，不再是透明无框", () => {
    expect(ctlBlock).toContain("border: 1px solid var(--hairline);");
    expect(mpBlock).toContain("border: 1px solid var(--hairline);");
    expect(ctlBlock).toContain("background: hsl(var(--bg-000));");
    expect(mpBlock).toContain("background: hsl(var(--bg-000));");
    // 高度与圆角本来就同源，钉住别退化。
    expect(ctlBlock).toContain("height: var(--h-control-lg);");
    expect(ctlBlock).toContain("border-radius: var(--radius-pill);");
  });

  it("非默认档淡色底：自动=琥珀、完全允许=红，色源走档位令牌", () => {
    expect(css).toContain('.ctl[data-mode="auto"]');
    expect(css).toContain('.ctl[data-mode="full"]');
    expect(css).toMatch(/\.ctl\[data-mode="auto"\] \{[^}]*--color-mode-auto/);
    expect(css).toMatch(/\.ctl\[data-mode="full"\] \{[^}]*--color-mode-full/);
  });

  it("只读/默认/引导不染色（常态染了会让风险色失去区分度）", () => {
    for (const m of ["readonly", "default", "guided"]) {
      // 读全应用面：这条禁令不限于 styles.css，别的样式文件里也偷加不得。
      expect(readAppSurface()).not.toContain(`.ctl[data-mode="${m}"]`);
    }
  });

  it("档位上 DOM 供取色；对话模式固定只读不参与风险染色", () => {
    const chip = readRendererFile("components/ComposerPermissionMenu.tsx");
    expect(chip).toContain('data-mode={chat ? "readonly" : props.mode}');
  });
});