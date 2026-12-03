import type { AppDestination } from "../app-controls";
import { destinationLabel, pageFilterLabel, pageForDestination, type PageFilterItem } from "../navigation";
import { useStrings } from "../state/locale";

export interface PageContextSidebarProps {
  destination: AppDestination;
  items: readonly PageFilterItem[];
  activeFilter: string;
  onFilter: (id: string) => void;
}

export function PageContextSidebar(props: PageContextSidebarProps): React.JSX.Element {
  const STR = useStrings();
  const label = destinationLabel(props.destination, STR);
  const page = pageForDestination(props.destination);
  const empty: Record<AppDestination, string> = {
    chat: STR.navigation.emptyChat,
    plugins: STR.navigation.emptyPlugins,
    memory: STR.navigation.emptyMemory,
    automation: STR.navigation.emptyAutomation,
    skills: STR.navigation.emptyPage,
    worktrees: STR.navigation.emptyPage,
    evolve: STR.navigation.emptyPage,
    usage: STR.navigation.emptyPage,
  };

  return (
    <nav className="page-context-sidebar" aria-label={STR.navigation.contextAria.replace("{label}", label)}>
      {props.items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="page-context-item"
          aria-pressed={props.activeFilter === item.id}
          onClick={() => { props.onFilter(item.id); }}
        >
          {page === null ? item.label : pageFilterLabel(page, item.id, item.label, STR)}
        </button>
      ))}
      {props.items.length === 0 && (
        <p className="page-context-empty">{empty[props.destination]}</p>
      )}
    </nav>
  );
}
