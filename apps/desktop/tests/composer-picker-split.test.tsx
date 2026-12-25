// 插件列表显示插件、斜杠命令显示命令（2026-12-22）：两类不再混列。
// 斜杠菜单只收 prompt 命令（/compact、/goal、插件 commands）；技能只从「插件 ›」的技能预览里进。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ComposerAttachMenu } from "../src/renderer/components/ComposerPopovers";
import { STR } from "../src/renderer/strings";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const popovers = read("../src/renderer/components/ComposerPopovers.tsx");
const composer = read("../src/renderer/components/Composer.tsx");

const base = {
  open: true,
  mode: "default" as const,
  onModeChange: () => undefined,
  skills: [
    { invoke: "/loose-skill", description: "散装技能", trust: "trusted" },
    { invoke: "/demo-plugin:review", description: "插件技能", trust: "trusted" },
  ],
  commands: [{ invoke: "/demo-plugin:test", description: "跑测试", trust: "trusted" }],
  onClose: () => undefined,
  onAddToken: () => undefined,
  inWorkspace: () => true,
  addAttachment: () => undefined,
};

describe("插件列表显示插件，斜杠命令显示命令", () => {
  it("斜杠命令子菜单只列命令：插件命令在场，技能（含散装）不混进来", () => {
    const html = renderToStaticMarkup(<ComposerAttachMenu {...base} initialSub="commands" />);
    expect(html).toContain(STR.composer.searchCommands);
    expect(html).toContain("/demo-plugin:test");
    expect(html).not.toContain("/loose-skill");
    expect(html).not.toContain("/demo-plugin:review");
  });

  it("插件子菜单不再把散装技能当插件行列出", () => {
    expect(popovers).not.toContain("looseSkills");
    const html = renderToStaticMarkup(<ComposerAttachMenu {...base} initialSub="plugins" />);
    expect(html).toContain(STR.composer.searchPlugins);
    expect(html).not.toContain("/loose-skill");
  });

  it("Composer 的 `/` 菜单吃 commands 而不是 skills", () => {
    expect(composer).toContain("], props.commands ?? []);");
    expect(composer).not.toContain("], props.skills ?? []);");
  });
});
