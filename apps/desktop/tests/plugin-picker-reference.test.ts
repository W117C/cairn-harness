import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { groupSkillsByPlugin } from "../src/renderer/components/ComposerPopovers";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("插件选择器两栏参考设计", () => {
  it("插件技能按 /plugin:skill 前缀归组；散装技能不混进插件预览", () => {
    const skills = [
      { invoke: "/claude-security:claude-security", description: "扫描", trust: "trusted" },
      { invoke: "/claude-security:ci-review", description: "CI 扫描", trust: "trusted" },
      { invoke: "/code-review", description: "评审", trust: "trusted" },
    ];
    const groups = groupSkillsByPlugin(skills);
    expect([...groups.keys()]).toEqual(["claude-security"]);
    expect(groups.get("claude-security")?.map((s) => s.invoke)).toEqual([
      "/claude-security:claude-security",
      "/claude-security:ci-review",
    ]);
    expect(groups.has("code-review")).toBe(false);
  });

  it("插件行显示技能数并打开左侧详情面板，点击技能可插入", () => {
    const src = read("../src/renderer/components/ComposerPopovers.tsx");
    expect(src).toContain("groupSkillsByPlugin");
    expect(src).toContain("STR.composer.pluginSkillsCount");
    expect(src).toContain("plus-plugin-preview");
    expect(src).toContain('aria-haspopup={skills.length > 0 ? "menu" : undefined}');
    expect(src).toContain("onPointerEnter={() => { if (skills.length > 0) setPreviewKey(key); }}");
  });

  it("详情面板位于列表左侧且长描述可换行滚动", () => {
    const css = read("../src/renderer/styles.css");
    expect(css).toMatch(/\.plus-plugin-preview\s*\{[^}]*right:\s*calc\(100%\s*\+\s*8px\)/s);
    expect(css).toMatch(/\.plus-plugins-pop:has\(\.plus-plugin-preview\)::after\s*\{[^}]*right:\s*-9px/s);
    expect(css).toMatch(/\.plus-plugin-preview\s*\{[^}]*overflow-y:\s*auto/s);
    expect(css).toMatch(/\.plus-plugin-preview-desc\s*\{[^}]*white-space:\s*pre-wrap/s);
    expect(css).toMatch(/\.pop\.plus-menu \.plus-plugin-row\.on\s*\{/);
  });
});
