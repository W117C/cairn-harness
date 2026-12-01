import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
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

  it("会话工具菜单包含改动、终端、文件和浏览器，内容包 Portal", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/renderer/components/WorkbenchTools.tsx", import.meta.url)), "utf8");
    expect(src).toContain("<DropdownMenu.Portal>");
    expect(src).toContain('onOpenPane("changes")');
    expect(src).toContain('const menuPanes = props.hasSession ? ["terminal", "file", "browser"] as const : [];');
    expect(src).toContain("menuPanes.map(kind =>");
    expect(src).toContain('STR.sessionHeader.changesMenu.replace("{count}", String(props.fileCount))');
    for (const gone of ["WORKBENCH_PANES", '"plan"', '"tasks"', '"sidechat"']) {
      expect(src, `工具菜单不该再有这一项：${gone}`).not.toContain(gone);
    }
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
