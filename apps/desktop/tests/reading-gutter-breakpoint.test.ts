// 窄窗气沟断点必须与基准同层（2026-12-06 · 第二批第 6 项）。
//
// 根因：main.tsx 里 cairn-theme.css 比 styles.css **后载入**（行 34 vs 8）。
// 两处都写 `.main { --reading-pad-x: … }`，同特异性 ⇒ 后来者胜 ⇒
// styles.css 的 @media(max-width:920px){ …16px } 被 cairn-theme 的 24px 恒压过，
// 窄窗气沟断点从来没生效。实测修前 880 窗气沟 24px，修后 16px。
import { describe, expect, it } from "vitest";
import { readWorkbenchStyles, readRendererFile } from "./helpers/app-surface";

const theme = readRendererFile("cairn-theme.css");
const base = readWorkbenchStyles();
const entry = readRendererFile("main.tsx");

describe("窄窗气沟断点", () => {
  it("载入顺序确实是 cairn-theme 在后（这是根因的前提，变了要重判）", () => {
    expect(entry.indexOf('import "./styles.css"')).toBeLessThan(entry.indexOf('import "./cairn-theme.css"'));
  });

  it("920 断点写在 cairn-theme 层，与基准同保持 32px 安全气沟（防悬挂 .spark 左裁切）", () => {
    const at = theme.indexOf("@media (max-width: 920px)");
    expect(at).toBeGreaterThan(-1);
    expect(theme.slice(at, at + 120)).toContain("--reading-pad-x: 32px");
    // 基准也在同一文件里。
    expect(theme).toContain("--reading-pad-x: 32px");
  });

  it("styles.css 不再留同名的 920 断点声明（否则又是两处真相）", () => {
    const decl = /\.main\s*\{\s*--reading-pad-x:\s*16px;\s*\}/;
    expect(base).not.toMatch(decl);
  });
});