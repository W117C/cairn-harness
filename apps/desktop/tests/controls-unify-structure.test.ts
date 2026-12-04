// 批次 B（2026-12-04）：plugins / skills / worktrees / hooks / mcp 五页的行、卡、空态、
// 按钮必须落在 components/ui 的公共控件上；按文件留哨兵，避免以后又长回各页自写行壳。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (path: string): string => readFileSync(new URL(`../src/renderer/components/${path}`, import.meta.url), "utf8");

const pluginsPane = read("PluginsPane.tsx");
const skillsPane = read("SkillsPane.tsx");
const worktreesPane = read("WorktreesPane.tsx");
const hooks = read("settings/HooksSection.tsx");
const mcp = read("settings/McpSection.tsx");
const mcpRow = read("McpServerRow.tsx");
const pluginInstalled = read("plugins/PluginInstalled.tsx");
const pluginDiscover = read("plugins/PluginDiscover.tsx");
const pluginUpdates = read("plugins/PluginUpdates.tsx");
const pluginDetail = read("plugins/PluginDetail.tsx");

function expectPublic(path: string, src: string, names: readonly string[]): void {
  const importLine = src.match(/import \{[^}]*\} from "(?:\.\/|\.\.\/)+ui";/)?.[0] ?? "";
  for (const name of names) expect(importLine, `${path} 缺少 ui/${name}`).toContain(name);
}

describe("批次 B：五页公共控件哨兵", () => {
  it("plugins：卡片/抽屉小节改走 ui Card、Section、ListRow", () => {
    expectPublic("PluginsPane.tsx", pluginsPane, ["Button", "EmptyState", "InputRow", "ListRow", "Row", "Section"]);
    expect(pluginsPane).toContain('<Section title="组成">');
    expect(pluginsPane).toContain('<Section title={`技能（');
    expect(pluginsPane).not.toContain('className="ap-li"');
    expect(pluginsPane).not.toContain('className="ap-sec"');
    expect(pluginInstalled).toContain('<Card');
    expect(pluginInstalled).toContain('className="plugin-store-card"');
    expect(pluginDiscover).toContain('<Card as="article"');
    expect(pluginUpdates).toContain('<ListRow');
    expect(pluginUpdates).toContain('className="ui-list-card"');
    expect(pluginDetail).toContain("<IconButton");
  });

  it("skills：卡片 + 抽屉小节 + 空态全走 ui", () => {
    expectPublic("SkillsPane.tsx", skillsPane, ["Button", "EmptyState", "Row", "Section"]);
    expect(skillsPane).toContain('<Section title="来源">');
    expect(skillsPane).toContain('<Section title="指令正文">');
    expect(skillsPane).not.toContain('className="ap-sec"');
    expect(skillsPane).not.toContain('className="mini-btn"');
  });

  it("worktrees：列表卡 + ListRow + 空态", () => {
    expectPublic("WorktreesPane.tsx", worktreesPane, ["Button", "Card", "EmptyState", "ListRow"]);
    expect(worktreesPane).toContain('<Card className="ui-list-card"');
    expect(worktreesPane).toContain("<ListRow");
    expect(worktreesPane).not.toContain('className="ap-li"');
  });

  it("hooks / mcp：共用 IntegrationList（Card + ListRow），按钮不再 mini-btn", () => {
    for (const [path, src] of [["settings/HooksSection.tsx", hooks], ["settings/McpSection.tsx", mcp]] as const) {
      expect(src, path).toContain("<IntegrationList ariaLabel={STR.");
      expectPublic(path, src, ["Button"]);
      expect(src).not.toContain("mini-btn");
    }
    expect(mcpRow).toContain("<ListRow");
    expect(mcpRow).not.toContain('className="ap-li"');
  });

  it("旧按钮外壳没有回潮", () => {
    for (const [path, src] of [
      ["plugins/PluginDetail.tsx", pluginDetail],
      ["plugins/PluginInstalled.tsx", pluginInstalled],
      ["plugins/PluginDiscover.tsx", pluginDiscover],
      ["plugins/PluginUpdates.tsx", pluginUpdates],
    ] as const) {
      expect(src, path).not.toContain("plugin-icon-btn");
      expect(src, path).not.toContain("plugin-primary");
      expect(src, path).not.toContain("plugin-secondary");
      expect(src, path).not.toContain("plugin-pill-btn");
    }
  });
});
