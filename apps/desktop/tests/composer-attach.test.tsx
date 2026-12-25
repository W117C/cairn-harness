// 附件菜单判卷（P2-2 重写：v8「为什么还要粘贴路径」→ P2 计划「＋菜单四入口 · 零路径手输」）。
// 判卷四格：① 菜单入口门槛形态（给了才在）；② 四入口文案与顺序；③ main 侧 wired 行是真 dialog
// 多选（不是空壳）；④ renderer 真接线（App 把 window.agent.pickFiles 传下去）。路径手输入口已清退，
// 其源文哨兵在 composer-rework.test.tsx。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer } from "../src/renderer/components/Composer";
import { STR } from "../src/renderer/strings";
import { readAppSurface } from "./helpers/app-surface";

const base = {
  mode: "default" as const,
  running: false,
  stopped: false,
  activeId: "s1",
  providerInfo: null,
  pickerValue: null,
  events: [] as never[],
  usage: { inputTokens: 0, outputTokens: 0, usageCount: 0, cacheReadTokens: 0, lastInputTokens: 0 },
  phaseLabel: "执行工具",
  phase: "tool" as const,
  steps: 0,
  onSend: () => undefined,
  onCancel: () => undefined,
  onModeChange: () => undefined,
  onModelChange: () => undefined,
  onCompact: () => undefined,
};

describe("＋菜单四入口（零路径手输 · 收编插件与权限模式）", () => {
  it("给了文件选择器 ⇒ 四入口齐、顺序= 添加文件或图片 → 斜杠命令 → 插件 → 权限模式", () => {
    const html = renderToStaticMarkup(
      <Composer {...base} onPickFiles={() => Promise.resolve(null)} onPickDirectory={() => Promise.resolve(null)} />,
    );
    expect(html).toContain(`>${STR.composer.attachFilesOrPhotos}<`);
    expect(html).toContain(`>${STR.composer.slashCommands}<`);
    expect(html).toContain(`>${STR.composer.plugins}<`);
    expect(html).toContain(`>${STR.composer.permissionMode}<`);
    const at = (s: string): number => html.indexOf(`>${s}<`);
    expect(at(STR.composer.attachFilesOrPhotos)).toBeLessThan(at(STR.composer.slashCommands));
    expect(at(STR.composer.slashCommands)).toBeLessThan(at(STR.composer.plugins));
    expect(at(STR.composer.plugins)).toBeLessThan(at(STR.composer.permissionMode));
  });

  it("不给文件选择器 ⇒ 文件入口隐藏；斜杠命令 / 插件 / 权限模式恒在", () => {
    const html = renderToStaticMarkup(<Composer {...base} />);
    expect(html).not.toContain(`>${STR.composer.attachFilesOrPhotos}<`);
    expect(html).toContain(`>${STR.composer.slashCommands}<`);
    expect(html).toContain(`>${STR.composer.plugins}<`);
    expect(html).toContain(`>${STR.composer.permissionMode}<`);
  });

  it("main 侧 wired 行是真 dialog 多选（openFile + multiSelections；空选 ⇒ null 不假报空数组）", () => {
    const indexTs = readFileSync(fileURLToPath(new URL("../src/main/index.ts", import.meta.url)), "utf8");
    expect(indexTs).toMatch(/pickFiles\s*:\s*async\s*\(\)\s*=>\s*\{/);
    expect(indexTs).toContain('properties: ["openFile", "multiSelections"]');
    expect(indexTs).toContain("picked.filePaths.length > 0 ? picked.filePaths : null");
  });

  it("renderer 真接线：App 把 window.agent.pickFiles 传给 Composer（摆入口没人给 = 点不开）", () => {
    const appTsx = readAppSurface();
    expect(appTsx).toContain("onPickFiles={() => window.agent.pickFiles()}");
  });
});
