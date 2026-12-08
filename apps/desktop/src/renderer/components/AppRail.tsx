import { BarChart3, BookOpen, Brain, CalendarClock, ChevronRight, GitBranch, Layers, Plus, Puzzle, Search, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { keysOf, withKeys } from "../shortcuts";
import { useStrings } from "../state/locale";
import type { AppDestination } from "../app-controls";

/** 侧栏折叠集合的 localStorage 键（与 Sidebar 的组/桶折叠共用一张表，见 Sidebar.tsx）。
 *  用一个不可见前缀避免与工作区路径 / 时间桶 id 撞名。 */
const SIDEBAR_GROUPS_KEY = "cairn.sidebar.groups.v1";
const CAPABILITIES_KEY = "\u0000capabilities:open";

/** 默认折叠（业主第 2 条）：只有**明确记过展开**才展开。
 *  用正向标记而不是「在 collapsed 集合里」—— 后者会让首次运行（localStorage 空）读成展开。 */
function readCapabilitiesOpen(): boolean {
  try {
    if (typeof window === "undefined") return false;
    const saved: unknown = JSON.parse(window.localStorage.getItem(SIDEBAR_GROUPS_KEY) ?? "null");
    const keys = Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : [];
    return keys.includes(CAPABILITIES_KEY);
  } catch { return false; }
}

function writeCapabilitiesOpen(open: boolean): void {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(SIDEBAR_GROUPS_KEY) ?? "null");
    const keys = new Set(Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : []);
    if (open) keys.add(CAPABILITIES_KEY); else keys.delete(CAPABILITIES_KEY);
    window.localStorage.setItem(SIDEBAR_GROUPS_KEY, JSON.stringify([...keys]));
  } catch { /* 本窗口仍然生效 */ }
}

export interface AppRailProps {
  onNewTask: () => void;
  searchOpen?: boolean;
  onToggleSearch?: () => void;
  /** 打开主窗口目的地（插件 / 技能 / 工作树 / 记忆 / 进化 / 用量）。 */
  onOpenDestination?: (destination: AppDestination) => void;
  /** 当前目的地：正在看的能力页自动展开分组，避免「我在这页，但侧栏没有它」。 */
  activeDestination?: AppDestination;
}

/** 「能力」分组：与插件 / 记忆同级（2026-12-02 业主第 2 条）。
 *  顺序即显示顺序；label 走 strings 单源，不在这里另抄一份。 */
const CAPABILITY_PAGES = ["skills", "plugins", "memory", "worktrees"] as const satisfies readonly AppDestination[];
/** 看板（2026-12-03 业主第 4 条）：进化和用量不是「能力」，是**读数**。
 *  它们排在能力组下面，用一条分隔线隔开——顺序与分组本身就是那句话，不再加小标题。 */
const BOARD_PAGES = ["automation", "evolve", "usage"] as const satisfies readonly AppDestination[];

export function AppRail(props: AppRailProps): React.JSX.Element {
  const STR = useStrings();
  const [storedOpen, setStoredOpen] = useState(readCapabilitiesOpen);
  useEffect(() => { writeCapabilitiesOpen(storedOpen); }, [storedOpen]);
  const ALL_RAIL_PAGES = [...CAPABILITY_PAGES, ...BOARD_PAGES] as readonly AppDestination[];
  const onCapabilityPage = props.activeDestination !== undefined
    && ALL_RAIL_PAGES.includes(props.activeDestination);
  const capabilitiesOpen = storedOpen || onCapabilityPage;

  type RailPage = (typeof CAPABILITY_PAGES)[number] | (typeof BOARD_PAGES)[number];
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
        <div className="rail-group" data-open={capabilitiesOpen} data-rail-group="capabilities">
          <button
            type="button"
            className="rail-group-label"
            aria-expanded={capabilitiesOpen}
            onClick={() => { setStoredOpen((v) => !v); }}
          >
            <Layers size={15} className="rail-group-ico" aria-hidden="true" />
            <span>{STR.sidebar.railGroupCapabilities}</span>
            <ChevronRight size={11} className="rail-group-chev" aria-hidden="true" />
          </button>
          {capabilitiesOpen && CAPABILITY_PAGES.map((destination) => (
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
          {capabilitiesOpen && BOARD_PAGES.map((destination) => (
            <button
              key={destination}
              type="button"
              className="app-rail-item app-rail-board"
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
        </div>
      )}
    </nav>
  );
}
