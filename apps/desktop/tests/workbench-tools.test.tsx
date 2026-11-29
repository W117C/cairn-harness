import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkbenchTools, type WorkbenchToolsProps } from "../src/renderer/components/WorkbenchTools";
import { getStrings, setLocale } from "../src/renderer/state/locale";

const props: WorkbenchToolsProps = {
  hasSession: true, showCodeTools: false, paneTabs: [], fileCount: 3, inspectorOpen: false,
  pluginSidebarOpen: false, focusMode: false,
  onOpenPane: () => undefined, onToggleInspector: () => undefined,
  onTogglePluginSidebar: () => undefined, onToggleFocusMode: () => undefined,
};

afterEach(() => setLocale("zh-CN"));

describe("工作台工具入口", () => {
  it("Claude 模式保留窗口级工具入口，不展示 Code 改动入口", () => {
    const html = renderToStaticMarkup(<WorkbenchTools {...props} />);
    expect(html).toContain('aria-label="工作台工具"');
    expect(html).not.toContain("查看本会话改动");
    expect(html).not.toContain(">改动<");
    expect(html).not.toContain('data-code-tool="terminal"');
    expect(html).not.toContain('data-code-tool="file"');
    expect(html).not.toContain("tb-action-count");
  });

  it("首页只保留窗口级工具入口", () => {
    const html = renderToStaticMarkup(<WorkbenchTools {...props} hasSession={false} />);
    expect(html).toContain('aria-label="工作台工具"');
    expect(html).not.toContain("查看本会话改动");
    expect(html).not.toContain("tb-action-count");
  });

  it("Code 模式终端/文件是主图标，Changes 与布局操作只进溢出", () => {
    const code = renderToStaticMarkup(<WorkbenchTools {...props} showCodeTools />);
    expect(code).toContain('aria-label="打开终端"');
    expect(code).toContain('aria-label="打开文件"');
    expect(code).toContain('data-code-tool="terminal"');
    expect(code).toContain('data-code-tool="file"');
    expect(code).not.toContain('data-workbench-changes="true"');
    expect(code).not.toContain(">改动<");
    const zero = renderToStaticMarkup(<WorkbenchTools {...props} showCodeTools fileCount={0} />);
    expect(zero).not.toContain("tb-action-count");
    const src = readFileSync(fileURLToPath(new URL("../src/renderer/components/WorkbenchTools.tsx", import.meta.url)), "utf8");
    expect(src).toMatch(/props\.showCodeTools\s*&&\s*props\.hasSession[\s\S]{0,500}?onOpenPane\("terminal"\)/);
    expect(src).toMatch(/props\.showCodeTools\s*&&\s*props\.hasSession[\s\S]{0,500}?onOpenPane\("file"\)/);
    expect(src).toMatch(/props\.hasSession\s*&&\s*props\.showCodeTools[\s\S]{0,600}?STR\.sessionHeader\.changesMenu/);
    expect(src).toContain('const menuPanes = props.showCodeTools && props.hasSession ? ["browser"] as const : [];');
    expect(src).toContain("menuPanes.map(kind =>");
  });

  it("英文运行时翻译工具触发钮与带计数的改动入口", () => {
    setLocale("en-US");
    const html = renderToStaticMarkup(<WorkbenchTools {...props} showCodeTools />);
    expect(html).toContain('aria-label="Workbench tools"');
    expect(html).toContain('title="Workbench tools"');
    const changes = readFileSync(fileURLToPath(new URL("../src/renderer/components/WorkbenchTools.tsx", import.meta.url)), "utf8");
    expect(changes).toContain('STR.sessionHeader.changesMenu.replace("{count}", String(props.fileCount))');
    expect(getStrings("en-US").sessionHeader.changesAria.replace("{count}", "3")).toBe("View session changes (file count: 3)");
    expect(getStrings("en-US").sessionHeader.changesMenu.replace("{count}", "3")).toBe("View session changes (file count: 3)");
    expect(getStrings("en-US").sessionHeader.changesTitle.replace("{key}", "⌘⇧D")).toBe("View session changes (⌘⇧D)");
  });

  it("菜单精简为两段六项（2026-11-04 业主「容纳的东西太多了」），内容包 Portal", () => {
    // SSR 渲染不出关闭态的 Radix 菜单体 ⇒ 内容面走源码锚（与 ⑤b 同款）。
    const src = readFileSync(fileURLToPath(new URL("../src/renderer/components/WorkbenchTools.tsx", import.meta.url)), "utf8");
    // 显示缺陷修法：内容必须 Portal（工具栏 overflow:hidden 会把内联弹层裁成一条灰边）
    expect(src).toContain("<DropdownMenu.Portal>");
    // Claude 不展示 Code 窗格；Code 只把浏览器留在溢出，文件/终端是主图标。
    for (const gone of ["WORKBENCH_PANES", '"plan"', '"tasks"', '"sidechat"']) {
      expect(src, `工具菜单不该再有这一项：${gone}`).not.toContain(gone);
    }
    // 视图组三项照旧（右侧面板/插件/专注）；中文值不变，消费点改走活动目录。
    const zh = getStrings("zh-CN").sessionHeader;
    expect(zh.inspectorShow).toBe("显示右侧面板");
    expect(zh.pluginsShow).toBe("已加载插件");
    expect(zh.focusEnter).toBe("进入专注模式");
    expect(src).toContain("STR.sessionHeader.inspectorShow");
    expect(src).toContain("STR.sessionHeader.pluginsShow");
    expect(src).toContain("STR.sessionHeader.focusEnter");
  });
});
