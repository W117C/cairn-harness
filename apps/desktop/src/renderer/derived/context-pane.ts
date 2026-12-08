// Context 的纯投影与连接状态映射；这里没有 IO，也不把配置当作运行状态。
import type { AgentEvent, ImConnectionViewPayload, InstalledPluginRecord } from "../../../../../src/main/ipc-protocol";
import type { PluginPanelSnapshot } from "../../../../../src/agent/plugins";
import type { PaneKind } from "../pane-registry";
import { RIGHT_DEFAULT_TAB, RIGHT_TEMP_TABS, type RightFixedTab, type RightTempTab } from "./skeleton";
import { changedFilesOf, projectPlans } from "./context-data";
import { timelineItems } from "./timeline";

export type ContextSection = "environment" | "context" | "connectors";
export type ContextTab = "changes" | "files" | "timeline" | "plan" | "usage" | "terminal" | "browser";
/** 右栏页签 = 固定三页 + 可关临时页（ADR 0021）。没有「概览」：概览页已下架，
 *  它的四类事实分别归 改动页 / 进度条 / 详情弹窗。 */
export type RightPaneTab = RightFixedTab | RightTempTab;
export type DetailSubTab = "timeline" | "plan" | "usage" | "environment" | "connectors";

const EMBEDDED_PANE_TABS = ["file", "browser"] as const;
type EmbeddedPaneKind = typeof EMBEDDED_PANE_TABS[number];

function isEmbeddedPane(kind: PaneKind | ContextTab): kind is EmbeddedPaneKind {
  return EMBEDDED_PANE_TABS.includes(kind as EmbeddedPaneKind);
}

export function rightTabForContextTab(section: ContextSection, tab: ContextTab): RightPaneTab {
  if (section === "context" && (tab === "changes" || tab === "files" || tab === "browser")) return tab;
  return RIGHT_DEFAULT_TAB;
}

/** 右栏页签 → 旧的 ContextTab 轴（只有固定三页有对应；临时页没有）。 */
export function contextTabForRightTab(tab: RightPaneTab): ContextTab | null {
  return tab === "changes" || tab === "files" || tab === "browser" ? tab : null;
}

export function detailSubTabFor(section: ContextSection, tab: ContextTab): DetailSubTab {
  if (section === "environment" || section === "connectors") return section;
  if (tab === "timeline" || tab === "plan" || tab === "usage") return tab;
  return "timeline";
}

export function rightTabForPane(kind: PaneKind): RightPaneTab | null {
  if (kind === "changes") return "changes";
  if (kind === "file") return "files";
  if (kind === "browser") return "browser";
  /* 临时页：开着的窗格就是右栏的一条可关页签（ADR 0021）。*/
  if (RIGHT_TEMP_TABS.includes(kind as RightTempTab)) return kind as RightTempTab;
  return null;
}

export function contextTabForPane(kind: PaneKind): ContextTab | null {
  if (kind === "changes" || kind === "plan") return kind;
  if (kind === "file") return "files";
  if (kind === "browser") return kind;
  return null;
}

export function paneKindForContextTab(tab: ContextTab): PaneKind | null {
  if (tab === "files") return "file";
  if (tab === "browser") return tab;
  return null;
}

/** 右栏页签 → 它渲染的窗格（改动页自己渲染，不给窗格）。 */
export function paneKindForRightTab(tab: RightPaneTab): PaneKind | null {
  if (tab === "changes") return null;
  return tab === "files" ? "file" : tab;
}

export function contextTabAfterPaneRemoval(
  previous: readonly PaneKind[],
  next: readonly PaneKind[],
  activeTab: ContextTab,
): ContextTab {
  if (previous.every((kind) => next.includes(kind))) return activeTab;
  const activePane = activeTab === "files" ? "file" : activeTab;
  if (!isEmbeddedPane(activePane) || next.includes(activePane)) return activeTab;
  const fallback = EMBEDDED_PANE_TABS.filter((kind) => next.includes(kind)).at(-1);
  return fallback === undefined ? "changes" : contextTabForPane(fallback) ?? "changes";
}

export type ConnectionState = {
  id: string;
  kind: "mcp" | "channel" | "plugin";
  name: string;
  status: "connected" | "disconnected" | "error";
  detail?: string;
};

export interface ContextProjection {
  environment: { computer: true; workspace: string | null; worktree: string | null };
  details: {
    changes: ReturnType<typeof changedFilesOf>;
    plans: ReturnType<typeof projectPlans>;
    timeline: ReturnType<typeof timelineItems>;
  };
  connectors: readonly ConnectionState[];
}

export function projectContextPane(
  events: readonly AgentEvent[],
  workspace: string | null,
  worktree: string | null,
  connections: readonly ConnectionState[],
): ContextProjection {
  return {
    environment: { computer: true, workspace, worktree },
    details: { changes: changedFilesOf(events), plans: projectPlans(events), timeline: timelineItems(events) },
    connectors: connections,
  };
}

/** 只映射主进程真实运行读数；启用插件不代表网络连接，因此永不标 connected。 */
export function projectContextConnections(
  runtime: PluginPanelSnapshot | undefined,
  installed: readonly InstalledPluginRecord[],
  channels: readonly ImConnectionViewPayload[],
  workspace: string | null,
): ConnectionState[] {
  const out: ConnectionState[] = [];
  for (const server of runtime?.mcpServers ?? []) {
    const state = server.state;
    out.push({
      id: `mcp:${server.plugin}/${server.server}`,
      kind: "mcp",
      name: server.server,
      status: state === "connected" ? "connected" : state === "failed" ? "error" : "disconnected",
      ...(state === "connected" ? {} : { detail: server.error ?? state }),
    });
  }
  for (const connection of channels) {
    if ((connection.workspace ?? null) !== workspace) continue;
    const state = connection.status.state;
    out.push({
      id: `channel:${connection.id}`,
      kind: "channel",
      name: connection.account?.name ?? connection.platform,
      status: state === "ready" ? "connected" : state === "error" ? "error" : "disconnected",
      ...(state === "ready" ? {} : { detail: connection.status.error ?? state }),
    });
  }
  const errors = new Map<string, string[]>();
  for (const error of runtime?.errors ?? []) {
    errors.set(error.plugin, [...(errors.get(error.plugin) ?? []), error.message]);
  }
  const seen = new Set<string>();
  for (const plugin of installed) {
    if (plugin.scope === "project" && plugin.workspace !== workspace) continue;
    seen.add(plugin.manifestName);
    const detail = errors.get(plugin.manifestName)?.join("; ");
    out.push({
      id: `plugin:${plugin.entryId}`,
      kind: "plugin",
      name: plugin.manifestName,
      status: detail !== undefined ? "error" : "disconnected",
      detail: detail ?? (plugin.enabled ? "enabled" : "disabled"),
    });
  }
  for (const plugin of runtime?.plugins ?? []) {
    if (seen.has(plugin.name)) continue;
    seen.add(plugin.name);
    const error = errors.get(plugin.name)?.join("; ");
    out.push({ id: `plugin:${plugin.name}`, kind: "plugin", name: plugin.name, status: error === undefined ? "disconnected" : "error", detail: error ?? "runtime" });
  }
  for (const [name, messages] of errors) {
    if (seen.has(name)) continue;
    out.push({ id: `plugin:${name}`, kind: "plugin", name, status: "error", detail: messages.join("; ") });
  }
  return out;
}
