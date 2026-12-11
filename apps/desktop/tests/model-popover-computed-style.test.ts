// 判卷改读计算样式来源文件（2026-12-06 验收小修 1）：不是断言「声明在不在」，
// 而是断言**最终生效的那条规则**。声明写错文件时这里必须能红——
// 上一轮 .mp-models .menu-item 写进 styles.css，被后载入的 model-menu.css
// 的 .mp-pop .menu-item（radius-sm）压住，截图仍是胶囊。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const modelCss = readFileSync(new URL("../src/renderer/components/model-menu.css", import.meta.url), "utf8");
const styles = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");

describe("模型项整行（生效规则在 model-menu.css）", () => {
  it("模型行无框、圆角归零（压过 .mp-pop .menu-item 的 radius-sm）", () => {
    expect(modelCss).toContain(".mp-pop .mp-models .menu-item { border: 0; border-radius: 0;");
    // styles.css 里不许再留一份假生效的同形覆盖（同特异性、后载入者胜，这里写了也会输）。
    expect(styles).not.toContain(".mp-models .menu-item { border: 0; border-radius: 0; background: transparent; justify-content: flex-start; }");
  });
  it("勾靠行右端（margin-left:auto 已在生效文件里）", () => {
    expect(modelCss).toContain(".mp-pop .mp-models .menu-item .check { margin-left: auto; }");
  });
  it("管理模型无胶囊（生效文件里钉死）", () => {
    expect(modelCss).toContain(".mp-pop .mp-manage-foot .menu-item { border: 0; border-radius: 0; background: transparent; }");
  });
});

describe("思考强度连通分段（styles.css 内自洽）", () => {
  it("中段圆角归零、仅首尾圆角", () => {
    expect(styles).toContain(".mp-effort-seg .mp-seg-btn:not(:first-child) { border-left-width: 0; border-radius: 0; }");
    expect(styles).toContain(".mp-effort-seg .mp-seg-btn:first-child { border-radius: var(--radius-sm) 0 0 var(--radius-sm); }");
    expect(styles).toContain(".mp-effort-seg .mp-seg-btn:last-child { border-radius: 0 var(--radius-sm) var(--radius-sm) 0; }");
  });
  it("分段不再有六个独立胶囊的 gap", () => {
    expect(styles).toContain(".mp-effort-seg {\n  display: flex; gap: 0;");
  });
});
