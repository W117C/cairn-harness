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
import { getStrings, setLocale } from "../src/renderer/state/locale";
import { readAppSurface } from "./helpers/app-surface";

const base = {
  mode: "default" as const,
  surfaceMode: "code" as const,
  onSurfaceModeChange: () => undefined,
  running: false,
  stopped: false,
  activeId: "s1",
  providerInfo: null,
  pickerValue: null,
  events: [] as never[],
  usage: { inputTokens: 0, outputTokens: 0, usageCount: 0, cacheReadTokens: 0, lastInputTokens: 0 },
  phaseLabel: "执行工具",
  phase: "tool" as const,
  elapsedSec: 0,
  steps: 0,
  onSend: () => undefined,
  onCancel: () => undefined,
  onModeChange: () => undefined,
  onModelChange: () => undefined,
  onCompact: () => undefined,
};

describe("＋附件菜单四入口（P2-2：零路径手输）", () => {
  it("两枚选择器都给了 ⇒ 三入口齐、顺序= 上传文件… → 添加文件夹… → 引用最近文件（粘贴截图项已删）", () => {
    const html = renderToStaticMarkup(
      <Composer {...base} onPickFiles={() => Promise.resolve(null)} onPickDirectory={() => Promise.resolve(null)} />,
    );
    expect(html).toContain(`>${STR.composer.attachUpload}<`);
    expect(html).toContain(`>${STR.composer.attachFolder}<`);
    // 2026-12-06（第二批第 2 项）：粘贴截图菜单项已删（⌘V 仍可用，说明在「+」悬停提示里）。
    expect(html).not.toContain(`>${STR.composer.attachPaste}<`);
    expect(html).toContain(STR.composer.attachTitle);
    // 引用最近文件为 0 时整条隐藏 ⇒ 本例 base 无最近引用，断言它不在；有引用时的形态见下一条。
    expect(html).not.toContain(`>${STR.composer.attachRecent}<`);
    // 第 1094 页：菜单标题不再复述触发钮的 tooltip/aria「添加引用」——标题行只留动作项。
    expect(html).not.toContain('class="pop-label"');
    expect((html.match(new RegExp(STR.composer.attachTitle, "g")) ?? []).length).toBe(2);
    // 第 1095 页：两条复述型副标题（系统选择器可多选 / 从剪贴板取图）不再上屏；目录语义保留。
    expect(html).not.toContain("系统选择器 · 可多选");
    expect(html).not.toContain("从系统剪贴板取图片");
    expect(html).toContain(STR.composer.attachFolderSub);
    const at = (s: string): number => html.indexOf(`>${s}<`);
    expect(at(STR.composer.attachUpload)).toBeLessThan(at(STR.composer.attachFolder));
    // 有最近引用时：文件夹排在最近文件之前。
    const withRecent = renderToStaticMarkup(<Composer {...base} recentRefs={["/w/a.ts"]} onPickFiles={() => Promise.resolve(null)} onPickDirectory={() => Promise.resolve(null)} />);
    expect(withRecent.indexOf(`>${STR.composer.attachFolder}<`)).toBeLessThan(withRecent.indexOf(`>${STR.composer.attachRecent}<`));
  });

  it("英文 runtime 切换后附件菜单随 locale 更新", () => {
    const english = getStrings("en-US");
    setLocale("en-US");
    try {
      const html = renderToStaticMarkup(
        <Composer {...base} onPickFiles={() => Promise.resolve(null)} onPickDirectory={() => Promise.resolve(null)} />,
      );
      expect(html).toContain(`>${english.composer.attachUpload}<`);
      expect(html).toContain(`>${english.composer.attachFolder}<`);
      expect(html).not.toContain(`>${english.composer.attachPaste}<`);
      // 无最近引用 ⇒ 整条隐藏（2026-12-06）；英文文案本身随 locale 更新由上传/文件夹两条钉住。
      expect(html).not.toContain(`>${english.composer.attachRecent}<`);
      expect(html).toContain(english.modelPicker.triggerAria);
      expect(html).toContain(english.permissionModes.default);
    } finally {
      setLocale("zh-CN");
    }
  });

  it("不给选择器 ⇒ 两枚选择器入口不在；粘贴截图与引用最近文件恒在（不依赖系统选择器）", () => {
    const html = renderToStaticMarkup(<Composer {...base} />);
    expect(html).not.toContain(`>${STR.composer.attachUpload}<`);
    expect(html).not.toContain(`>${STR.composer.attachFolder}<`);
    expect(html).not.toContain(`>${STR.composer.attachPaste}<`);
    expect(html).not.toContain(`>${STR.composer.attachRecent}<`);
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
