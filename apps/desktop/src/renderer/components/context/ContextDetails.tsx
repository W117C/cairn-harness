import type { DetailSubTab } from "../../derived/context-pane";
import { useStrings } from "../../state/locale";

export interface ContextDetailsProps {
  subTab: DetailSubTab;
  onSubTabChange(sub: DetailSubTab): void;
}

const DETAIL_SUB_TABS: readonly DetailSubTab[] = ["timeline", "plan", "usage", "environment", "connectors"];

export function ContextDetails(props: ContextDetailsProps): React.JSX.Element {
  const strings = useStrings();
  return (
    <nav className="context-detail-subnav" aria-label={strings.contextPane.details} data-context-details>
      {DETAIL_SUB_TABS.map((sub) => (
        <button
          key={sub}
          type="button"
          className="context-detail-pill"
          data-detail-sub={sub}
          data-context-section={sub === "environment" || sub === "connectors" ? sub : undefined}
          data-context-tab={sub === "timeline" || sub === "plan" || sub === "usage" ? sub : undefined}
          aria-pressed={props.subTab === sub}
          onClick={() => { props.onSubTabChange(sub); }}
        >{strings.contextPane[sub]}</button>
      ))}
    </nav>
  );
}
