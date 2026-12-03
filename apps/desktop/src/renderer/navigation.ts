import type { AppDestination, AppPageDestination, PageId, SectionId } from "./app-controls";
import type { StringCatalog } from "./strings";

export interface PageFilterItem {
  id: string;
  label: string;
}

/** 主窗口的目的地顺序（左栏「能力」分组的渲染顺序也取这份）。 */
export const APP_DESTINATIONS: readonly AppDestination[] = [
  "chat",
  "plugins",
  "skills",
  "worktrees",
  "memory",
  "automation",
  "evolve",
  "usage",
];

export const APP_DESTINATION_LABEL: Record<AppDestination, string> = {
  chat: "对话",
  plugins: "插件",
  skills: "技能",
  worktrees: "工作树",
  memory: "记忆",
  automation: "自动化",
  evolve: "进化",
  usage: "用量",
};

type NavigationLabelKey = {
  [K in keyof StringCatalog["navigation"]]: StringCatalog["navigation"][K] extends string ? K : never;
}[keyof StringCatalog["navigation"]];

const DESTINATION_LABEL_KEYS = {
  chat: "chat",
  plugins: "plugins",
  memory: "memory",
  automation: "automation",
  skills: "skills",
  worktrees: "worktrees",
  evolve: "evolve",
  usage: "usage",
} as const satisfies Record<AppDestination, NavigationLabelKey>;

const PAGE_FILTER_LABEL_KEYS: Record<PageId, Readonly<Record<string, NavigationLabelKey>>> = {
  plugins: {
    all: "filterAllCapabilities", favorites: "filterFavorites", skills: "filterSkills",
    commands: "filterCommands", agents: "filterAgents", hooks: "filterHooks", mcp: "filterMcp", lsp: "filterLsp",
  },
  automation: { all: "filterAll", on: "filterEnabled", off: "filterPaused" },
  skills: {},
  memory: { all: "filterAll", project: "filterProject", global: "filterGlobal" },
  worktrees: {},
  evolve: {},
  usage: {},
};

export function destinationLabel(destination: AppDestination, strings: StringCatalog): string {
  return strings.navigation[DESTINATION_LABEL_KEYS[destination]];
}

export function pageFilterLabel(page: PageId, id: string, fallback: string, strings: StringCatalog): string {
  const key = PAGE_FILTER_LABEL_KEYS[page][id];
  return key === undefined ? fallback : strings.navigation[key];
}

export function localizedPageItems(page: PageId, items: readonly PageFilterItem[], strings: StringCatalog): PageFilterItem[] {
  return items.map((item) => ({ id: item.id, label: pageFilterLabel(page, item.id, item.label, strings) }));
}

export const PAGE_CONTEXT_ITEMS = {
  plugins: [
    // 2026-11-02：这一栏此前把「视图」（发现/已安装/可更新）与「分类」（技能/命令…）
    // 混成十条一串，而那三个视图在页内标签条里已经有了 ⇒ 同一件事两处入口。
    // 现在这一栏只做**分类筛选**：视图归页内标签条，两个语义各一处。
    { id: "all", label: "全部能力" },
    { id: "favorites", label: "精选" },
    { id: "skills", label: "技能" },
    { id: "commands", label: "命令" },
    { id: "agents", label: "子 Agent" },
    { id: "hooks", label: "Hooks" },
    { id: "mcp", label: "MCP" },
    { id: "lsp", label: "LSP" },
  ],
  automation: [
    { id: "all", label: "全部" },
    { id: "on", label: "已启用" },
    { id: "off", label: "已暂停" },
  ],
  skills: [],
  memory: [
    { id: "all", label: "全部" },
    { id: "project", label: "项目层" },
    { id: "global", label: "全局层" },
  ],
  worktrees: [],
  evolve: [],
  usage: [],
} as const satisfies Record<PageId, readonly PageFilterItem[]>;

export function pageForDestination(destination: AppDestination): PageId | null {
  return destination === "chat" ? null : destination;
}

/** 设置分区 → 主窗口目的地。技能 / 工作树 / 进化 / 用量不在设置页里，入口一律在主窗口。 */
export function destinationForSection(section: SectionId): AppDestination | null {
  return section === "plugins" || section === "memory" || section === "automation"
    || section === "skills" || section === "worktrees" || section === "evolve" || section === "usage"
    ? section
    : null;
}

export function defaultPageFilter(page: PageId): string {
  return PAGE_CONTEXT_ITEMS[page][0]?.id ?? "";
}

export function isAppPageDestination(page: PageId): page is AppPageDestination {
  return page === "plugins" || page === "memory" || page === "automation";
}
