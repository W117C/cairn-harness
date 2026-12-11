import { BarChart3, BookOpen, Brain, CalendarClock, GitBranch, MoreHorizontal, Plus, Puzzle, Search, Sparkles } from "lucide-react";
import * as DropdownMenu from "./ui/dropdown-menu";
import { keysOf, withKeys } from "../shortcuts";
import { useStrings } from "../state/locale";
import type { AppDestination } from "../app-controls";

export interface AppRailProps {
  onNewTask: () => void;
  searchOpen?: boolean;
  onToggleSearch?: () => void;
  /** 打开主窗口目的地（记忆 / 技能 / 自动化 / 插件 / 工作树 / 进化 / 用量）。 */
  onOpenDestination?: (destination: AppDestination) => void;
  activeDestination?: AppDestination;
}

/** 2026-12-08 业主裁定：突出 Cairn 核心特色（记忆 / 技能 / 自动化）直接在侧栏展示；
 *  其余（插件 / 工作树 / 进化 / 用量）收进「…」更多浮层，保持侧栏如大厂 Agent 般干净克制。 */
const CORE_PAGES = ["memory", "skills", "automation"] as const satisfies readonly AppDestination[];
const SECONDARY_PAGES = ["plugins", "worktrees", "evolve", "usage"] as const satisfies readonly AppDestination[];

export function AppRail(props: AppRailProps): React.JSX.Element {
  const STR = useStrings();

  type RailPage = (typeof CORE_PAGES)[number] | (typeof SECONDARY_PAGES)[number];
  const activeSecondary = SECONDARY_PAGES.find((d) => d === props.activeDestination) ?? null;

  const icon = (destination: RailPage): React.JSX.Element => {
    switch (destination) {
      case "automation": return <CalendarClock size={15} aria-hidden="true" />;
      case "plugins": return <Puzzle size={15} aria-hidden="true" />;
      case "skills": return <BookOpen size={15} aria-hidden="true" />;
      case "worktrees": return <GitBranch size={15} aria-hidden="true" />;
      case "memory": return <Brain size={15} aria-hidden="true" />;
      case "evolve": return <Sparkles size={15} aria-hidden="true" />;
      case "usage": return <BarChart3 size={15} aria-hidden="true" />;
    }
  };
  const label = (destination: RailPage): string => {
    switch (destination) {
      case "automation": return STR.navigation.sectionLabels.automation;
      case "plugins": return STR.sidebar.rowPlugins;
      case "skills": return STR.sidebar.rowSkills;
      case "worktrees": return STR.sidebar.rowWorktrees;
      case "memory": return STR.sidebar.rowMemory;
      case "evolve": return STR.sidebar.rowEvolve;
      case "usage": return STR.sidebar.rowUsage;
    }
  };

  return (
    <nav className="app-rail" aria-label={STR.navigation.railAria}>
      <button
        type="button"
        className="app-rail-item"
        data-row="new"
        title={withKeys(STR.sidebar.newTaskTip, "new-session")}
        onClick={props.onNewTask}
      >
        <Plus size={17} aria-hidden="true" />
        <span className="app-rail-label">{STR.sidebar.newTask}</span>
        {keysOf("new-session") !== null && <kbd className="app-rail-keys">{keysOf("new-session")}</kbd>}
      </button>
      <button
        type="button"
        className="app-rail-item"
        data-row="search"
        data-sidebar-search-toggle="true"
        aria-label={STR.sidebar.search}
        title={STR.sidebar.searchTip}
        aria-expanded={props.searchOpen === true}
        aria-controls="sidebar-session-search"
        onClick={props.onToggleSearch}
      >
        <Search size={17} aria-hidden="true" />
        <span className="app-rail-label">{STR.sidebar.rowSearch}</span>
      </button>
      {props.onOpenDestination !== undefined && (
        <>
          {CORE_PAGES.map((destination) => (
            <button
              key={destination}
              type="button"
              className="app-rail-item"
              data-row={destination}
              data-selected={props.activeDestination === destination ? "true" : undefined}
              aria-current={props.activeDestination === destination ? "page" : undefined}
              aria-label={label(destination)}
              title={label(destination)}
              onClick={() => { props.onOpenDestination?.(destination); }}
            >
              {icon(destination)}
              <span className="app-rail-label">{label(destination)}</span>
            </button>
          ))}
          {activeSecondary !== null && (
            <button
              key={activeSecondary}
              type="button"
              className="app-rail-item"
              data-row={activeSecondary}
              data-selected="true"
              aria-current="page"
              aria-label={label(activeSecondary)}
              title={label(activeSecondary)}
              onClick={() => { props.onOpenDestination?.(activeSecondary); }}
            >
              {icon(activeSecondary)}
              <span className="app-rail-label">{label(activeSecondary)}</span>
            </button>
          )}
          <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className="app-rail-item rail-more-btn"
                data-rail-group="capabilities"
                aria-label={STR.sidebar.railGroupCapabilities}
                title={STR.sidebar.railGroupCapabilities}
              >
                <MoreHorizontal size={15} aria-hidden="true" />
                <span className="app-rail-label">{STR.sidebar.railGroupCapabilities}</span>
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="pop-rd" side="right" align="start" sideOffset={6}>
                {SECONDARY_PAGES.map((destination) => (
                  <DropdownMenu.Item
                    key={destination}
                    className="menu-item"
                    onSelect={() => { props.onOpenDestination?.(destination); }}
                  >
                    {icon(destination)}
                    <span>{label(destination)}</span>
                    {props.activeDestination === destination && <span className="check" aria-hidden="true">✓</span>}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </>
      )}
    </nav>
  );
}
