import { BookOpen, Brain, ChevronRight, GitBranch, Plus, Puzzle, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { keysOf, withKeys } from "../shortcuts";
import { useStrings } from "../state/locale";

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
  /** 打开「技能中心」（2026-12-01 规范 §6：技能中心不在设置页导航里，入口在主界面侧栏）。 */
  onOpenSkills?: () => void;
  /** 打开「工作树」（同上）。 */
  onOpenWorktrees?: () => void;
  /** 打开「插件」（2026-12-01：能力区下架后补回入口 —— 它是主界面目的地，不是设置分区）。 */
  onOpenPlugins?: () => void;
  /** 打开「记忆」（同上）。 */
  onOpenMemory?: () => void;
}

export function AppRail(props: AppRailProps): React.JSX.Element {
  const STR = useStrings();
  // 2026-12-02 业主第 2 条：技能 / 工作树 / 插件 / 记忆 收进「能力」分组，
  // 默认折叠（⇒ 顶部只有「新任务 / 搜索」两行），展开状态落盘记住。
  const [capabilitiesOpen, setCapabilitiesOpen] = useState(readCapabilitiesOpen);
  useEffect(() => { writeCapabilitiesOpen(capabilitiesOpen); }, [capabilitiesOpen]);

  const capabilityRows: readonly { row: string; label: string; icon: React.JSX.Element; onOpen: () => void }[] = [
    ...(props.onOpenSkills !== undefined ? [{ row: "skills", label: STR.sidebar.rowSkills, icon: <BookOpen size={17} aria-hidden="true" />, onOpen: props.onOpenSkills }] : []),
    ...(props.onOpenWorktrees !== undefined ? [{ row: "worktrees", label: STR.sidebar.rowWorktrees, icon: <GitBranch size={17} aria-hidden="true" />, onOpen: props.onOpenWorktrees }] : []),
    ...(props.onOpenPlugins !== undefined ? [{ row: "plugins", label: STR.sidebar.rowPlugins, icon: <Puzzle size={17} aria-hidden="true" />, onOpen: props.onOpenPlugins }] : []),
    ...(props.onOpenMemory !== undefined ? [{ row: "memory", label: STR.sidebar.rowMemory, icon: <Brain size={17} aria-hidden="true" />, onOpen: props.onOpenMemory }] : []),
  ];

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
      {capabilityRows.length > 0 && (
        <div className="rail-group" data-open={capabilitiesOpen} data-rail-group="capabilities">
          <button
            type="button"
            className="rail-group-label"
            aria-expanded={capabilitiesOpen}
            onClick={() => { setCapabilitiesOpen((v) => !v); }}
          >
            <span>{STR.sidebar.railGroupCapabilities}</span>
            <ChevronRight size={11} className="rail-group-chev" aria-hidden="true" />
          </button>
          {capabilitiesOpen && capabilityRows.map((r) => (
            <button
              key={r.row}
              type="button"
              className="app-rail-item"
              data-row={r.row}
              aria-label={r.label}
              title={r.label}
              onClick={r.onOpen}
            >
              {r.icon}
              <span className="app-rail-label">{r.label}</span>
            </button>
          ))}
        </div>
      )}
    </nav>
  );
}
