import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readAppSurface } from "./helpers/app-surface";
import { WorkbenchTools, type WorkbenchToolsProps } from "../src/renderer/components/WorkbenchTools";
import { getStrings, setLocale } from "../src/renderer/state/locale";

const props: WorkbenchToolsProps = {
  hasSession: true, paneTabs: [], fileCount: 3, inspectorOpen: false,
  pluginSidebarOpen: false, focusMode: false,
  onOpenPane: () => undefined, onToggleInspector: () => undefined,
  onTogglePluginSidebar: () => undefined, onToggleFocusMode: () => undefined,
};

afterEach(() => setLocale("zh-CN"));

describe("工作台工具入口", () => {
  it("只保留一个工作台工具触发钮，Code 能力全部按需进入", () => {
    const html = renderToStaticMarkup(<WorkbenchTools {...props} />);
    expect(html).toContain('aria-label="工作台工具"');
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

  it("更多工具菜单已分组图标化，含会话操作、详情入口与三项视图开关且内容包 Portal", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/renderer/components/WorkbenchTools.tsx", import.meta.url)), "utf8");
    const surface = readAppSurface();
    expect(src).toContain("<DropdownMenu.Portal>");
    expect(src).toContain("MoreVertical");
    expect(src).toContain("wt-menu");
    expect(src).toContain("STR.sessionHeader.details");
    expect(src).toContain("STR.sessionMenu.rename");
    expect(src).toContain("STR.logViewer.open");
    expect(src).toContain("onOpenDetails");
    expect((src.match(/<DropdownMenu\.CheckboxItem/g) ?? []).length).toBe(3);
    expect((src.match(/<DropdownMenu\.Item/g) ?? []).length).toBe(7);
    expect((src.match(/DropdownMenu\.Separator/g) ?? []).length).toBe(3);
    expect(surface).not.toContain('onOpenPane("changes")');
    expect(surface).not.toContain("menuPanes");
  });

  it("英文运行时翻译工具触发钮与带计数的改动入口", () => {
    setLocale("en-US");
    const html = renderToStaticMarkup(<WorkbenchTools {...props} />);
    expect(html).toContain('aria-label="Workbench tools"');
    expect(html).toContain('title="Workbench tools"');
    expect(getStrings("en-US").sessionHeader.changesMenu.replace("{count}", "3")).toBe("View session changes (file count: 3)");
  });

  it("视图组三项照旧且文案走活动目录", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/renderer/components/WorkbenchTools.tsx", import.meta.url)), "utf8");
    const zh = getStrings("zh-CN").sessionHeader;
    expect(zh.inspectorShow).toBe("显示右侧面板");
    expect(zh.pluginsShow).toBe("已加载插件");
    expect(zh.focusEnter).toBe("进入专注模式");
    expect(src).toContain("STR.sessionHeader.inspectorShow");
    expect(src).toContain("STR.sessionHeader.pluginsShow");
    expect(src).toContain("STR.sessionHeader.focusEnter");
  });
});
