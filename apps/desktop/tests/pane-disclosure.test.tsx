import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { PaneDock } from "../src/renderer/components/PaneDock";
import { AccountMenu } from "../src/renderer/components/AccountMenu";
import { SidebarRail } from "../src/renderer/components/SidebarRail";
const noop = () => undefined;
it("单窗格占满：两块常驻、只显示激活窗格，标签切换、＋开新窗格、关闭入口在标签对应的块头上", () => {
  const html = renderToStaticMarkup(<PaneDock tabs={["changes", "plan"]} events={[]} onClose={noop} onOpen={noop} />);
  expect(html).toContain('aria-label="面板导航"');
  // 两个标签都在导航条上；激活的是最新打开的 plan（新开即露出）
  expect(html).toContain('aria-label="切换到变更窗格"');
  expect(html).toContain('aria-label="切换到方案窗格"');
  expect(html).toContain('aria-label="面板导航"');
  expect((html.match(/aria-pressed="true"/g) ?? []).length).toBe(1);
  // 两块都挂载（切标签不卸载：终端/浏览器/文件树状态保留），只有 plan 是 active；
  // 堆叠网格与「恢复多面板布局」已整体撤下（2026-10-24 业主）。
  expect(html).toContain('data-pane="plan"');
  expect(html).toContain('data-pane="changes"');
  expect((html.match(/data-active="true"/g) ?? []).length).toBe(1);
  expect(html).toMatch(/data-pane="plan" data-active="true"/);
  expect(html).toContain('aria-label="关闭方案窗格"');
  expect(html).not.toContain('aria-label="关闭变更窗格"');
  expect(html).not.toContain("pane-grid");
  expect(html).not.toContain("恢复多面板布局");
  expect(html).toContain('aria-label="添加面板"');
});
it("折叠后只有标题栏提供展开和双模式切换，不再另占一列", () => {
  const html = renderToStaticMarkup(
    <SidebarRail collapsed toggle={noop} navigation={{mode:"code", switchMode:noop, back:noop, forward:undefined}} />
  );
  for (const label of ["展开侧栏", "后退", "前进", "Cairn", "Code"]) {
    expect(html).toContain(`aria-label="${label}"`);
  }
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html.match(/disabled=""/g)).toHaveLength(1);
  expect(html).not.toContain("sidebar-rail");
});

it("设置只从头像菜单打开，主题开关独立", () => {
  const html = renderToStaticMarkup(<AccountMenu onOpenSettings={noop} onThemeChange={noop} />);
  expect(html.match(/aria-label="设置、外观与用量"/g)).toHaveLength(1);
  expect(html.match(/aria-label="切换主题"/g)).toHaveLength(1);
  expect(html).not.toContain('aria-label="设置"');
});

it("关掉最后一个窗格：焦点回到工具栏入口，不掉到 document.body", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/renderer/components/PaneDock.tsx", import.meta.url)), "utf8");
  const close = src.slice(src.indexOf("const closePane = (kind: PaneKind)"), src.indexOf("useEffect(() => {", src.indexOf("const closePane")));
  expect(close).toContain("const last = props.tabs.length === 1;");
  expect(close).toContain('document.querySelector<HTMLElement>(\'[data-workbench-changes="true"]\')');
  expect(close).toContain('document.querySelector<HTMLElement>(\'[aria-label="工作台工具"]\')');
  expect(close).toContain("opener?.focus();");
  expect(close).toContain("if (last)");
});

it("退出语义（2026-11-03 业主）：为窗格借出的右栏，关掉最后一个窗格就整栏收回", () => {
  // 看完代码改动 → 点退出，右栏应当整个关上，而不是落回检查器内容。
  // 判据钉 chrome.ts 的三条关窗路径（closePane / closeLastPane / togglePane 关闭分支）
  // 都接同一个收回答器；「右栏本来开着」时关窗格仍回检查器（借没借，分开算）。
  const src = readFileSync(fileURLToPath(new URL("../src/renderer/state/chrome.ts", import.meta.url)), "utf8");
  expect(src).toContain("const inspectorRevealedForPanes = useRef(false);");
  expect(src).toContain("const collapseInspectorIfForPanes = useCallback");
  // 借出登记两条路都要记：togglePane 开启分支 + openPane（顶栏「改动」/交付卡跳转走的是它）
  expect((src.match(/inspectorRevealedForPanes\.current = \(inspectorRef\.current\?\.isCollapsed\(\) \?\? false\) \|\| inspectorRevealedForPanes\.current;/g) ?? []).length).toBe(2);
  expect((src.match(/collapseInspectorIfForPanes\(\)/g) ?? []).length, "三条关窗路径都要接").toBeGreaterThanOrEqual(3);
  // 收回 = collapse + 落开合记忆（与手动关检查器同一出口，不另造一条关闭路径）
  const helper = src.slice(src.indexOf("const collapseInspectorIfForPanes = useCallback"), src.indexOf("const notePaneOpened"));
  expect(helper).toContain("inspectorRef.current?.collapse()");
  expect(helper).toContain('window.localStorage.setItem("cairn.inspector.open.v1", "0")');
});
