// 顶栏权限偏离标识（2026-12-06 业主裁定）。
//
// 判据：**只在生效档 ≠ 默认档时渲染**。相等时不渲染——底栏芯片已经说过当前档，
// 顶栏再常驻一枚就是同一件事说两遍。偏离布尔由 workbench 用单一出口算好传入，
// 顶栏不自己再算一遍（否则「什么算偏离」会有两个真相）。
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { renderAppToolbar } from "../src/renderer/panes/AppToolbar";
import { readAppSurface } from "./helpers/app-surface";
import type { PermissionMode } from "../../../src/permissions/modes";

function toolbar(over: {
  effectiveMode?: PermissionMode;
  defaultMode?: PermissionMode;
  permissionDeviates?: boolean;
  onOpenPermissionMenu?: () => void;
}): string {
  const { toolbarCenter } = renderAppToolbar({
    settingsOpen: false,
    activeId: "s1",
    activeWorkspace: "/w",
    activeProjectLabel: "cairn",
    barRenaming: null,
    setBarRenaming: () => undefined,
    sessions: [],
    renameSessionById: async () => undefined,
    sessionTitle: "修复登录",
    goalTrace: null,
    dismissedGoals: new Map(),
    goalAct: () => undefined,
    activeIdRef: { current: "s1" },
    activeWorkspaceRef: { current: "/w" },
    setDismissedGoals: () => undefined,
    outlineTurns: [],
    outlineOpen: false,
    setOutlineOpen: () => undefined,
    paneTabs: [],
    onOpenPane: () => undefined,
    inspectorOpen: false,
    onToggleInspector: () => undefined,
    fileCount: 0,
    pluginSidebarOpen: false,
    togglePluginSidebar: () => undefined,
    focusMode: false,
    toggleFocusMode: () => undefined,
    ...over,
  });
  return renderToStaticMarkup(<>{toolbarCenter}</>);
}

describe("顶栏偏离标识", () => {
  it("不偏离时不渲染（底栏芯片已经说过当前档）", () => {
    const html = toolbar({ effectiveMode: "default", defaultMode: "default", permissionDeviates: false });
    expect(html).toContain("修复登录");
    expect(html).not.toContain("data-perm-flag");
  });

  it("偏离时渲染：色点 + 档名 + 说清默认是什么", () => {
    const html = toolbar({ effectiveMode: "auto", defaultMode: "default", permissionDeviates: true });
    expect(html).toContain('data-perm-flag="true"');
    expect(html).toContain("自动模式");
    expect(html).toContain("本任务权限：自动模式 · 默认：需要审批");
    expect(html).toContain('class="mode-dot"');
  });

  it("对话强制只读也算偏离（用户选的默认档这一轮没生效）", () => {
    const html = toolbar({ effectiveMode: "read-only", defaultMode: "auto", permissionDeviates: true });
    expect(html).toContain('data-perm-flag="true"');
    expect(html).toContain("本任务权限：只读 · 默认：自动模式");
  });

  it("接线：标识挂的是 openComposerMenu(\"perm\")，与 ⌘⇧M 同一个入口", () => {
    const onOpenPermissionMenu = vi.fn();
    const { toolbarCenter } = renderAppToolbar({
      settingsOpen: false, activeId: "s1", activeWorkspace: "/w", activeProjectLabel: "cairn",
      barRenaming: null, setBarRenaming: () => undefined, sessions: [], renameSessionById: async () => undefined,
      sessionTitle: "t", goalTrace: null, dismissedGoals: new Map(), goalAct: () => undefined,
      activeIdRef: { current: "s1" }, activeWorkspaceRef: { current: "/w" }, setDismissedGoals: () => undefined,
      outlineTurns: [], outlineOpen: false, setOutlineOpen: () => undefined, paneTabs: [],
      onOpenPane: () => undefined, inspectorOpen: false, onToggleInspector: () => undefined,
      fileCount: 0, pluginSidebarOpen: false, togglePluginSidebar: () => undefined,
      focusMode: false, toggleFocusMode: () => undefined,
      effectiveMode: "auto", defaultMode: "default", permissionDeviates: true, onOpenPermissionMenu,
    });
    const flag = (toolbarCenter as React.ReactElement).props.children as React.ReactNode[];
    expect(Array.isArray(flag)).toBe(true);
    // 接线面：WorkbenchView 把它接到 openComposerMenu("perm")。
    expect(readAppSurface()).toContain('onOpenPermissionMenu: () => { openComposerMenu("perm"); }');
  });

  it("偏离布尔来自单一出口，顶栏不自己算", () => {
    const surface = readAppSurface();
    expect(surface).toContain("permissionDeviatesFromDefault({ surface: activeSurfaceMode, override: activeOverride, defaultMode: mode })");
    expect(surface).toContain("permissionDeviates,");
  });
});