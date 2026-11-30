import { Plus, Search } from "lucide-react";
import { keysOf, withKeys } from "../shortcuts";
import { useStrings } from "../state/locale";

export interface AppRailProps {
  onNewTask: () => void;
  searchOpen?: boolean;
  onToggleSearch?: () => void;
}

export function AppRail(props: AppRailProps): React.JSX.Element {
  const STR = useStrings();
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
    </nav>
  );
}
