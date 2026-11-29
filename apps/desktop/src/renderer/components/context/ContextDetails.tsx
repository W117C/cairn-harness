import { useId } from "react";
import type { ContextTab } from "../../derived/context-pane";
import { tabNavigationTarget } from "../../radio-nav";
import { useStrings } from "../../state/locale";

export interface ContextDetailsProps {
  tab: ContextTab;
  onTabChange(tab: ContextTab): void;
  children?: React.ReactNode;
  panelId?: string;
  /** Shell 只取页签导航；section 内容由 children 常驻挂载，切分区不丢终端/浏览器状态。 */
  navigationOnly?: boolean;
}

const TABS: readonly ContextTab[] = ["changes", "files", "timeline", "plan", "usage", "terminal", "browser"];

export function ContextDetails(props: ContextDetailsProps): React.JSX.Element {
  const strings = useStrings();
  const generatedId = useId();
  const id = props.panelId ?? generatedId;
  return (
    <section className={"context-details" + (props.navigationOnly === true ? " context-details-nav-only" : "")} data-context-details>
      <div className="context-tabs" role="tablist" aria-label={strings.contextPane.context}>
        {TABS.map((tab, index) => (
          <button
            key={tab}
            type="button"
            role="tab"
            id={`${id}-context-tab-${tab}`}
            aria-controls={`${id}-context-panel`}
            aria-selected={props.tab === tab}
            tabIndex={props.tab === tab ? 0 : -1}
            data-context-tab={tab}
            onClick={() => { props.onTabChange(tab); }}
            onKeyDown={(event) => {
              const next = tabNavigationTarget(event.key, index, TABS.length);
              if (next === null) return;
              event.preventDefault();
              const target = TABS[next];
              if (target === undefined) return;
              props.onTabChange(target);
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[data-context-tab]")[next]?.focus();
            }}
          >{strings.contextPane[tab]}</button>
        ))}
      </div>
      {props.navigationOnly !== true && <div
        className="context-details-body"
        id={`${id}-context-panel`}
        role="tabpanel"
        aria-labelledby={`${id}-context-tab-${props.tab}`}
        tabIndex={0}
      >{props.children}</div>}
    </section>
  );
}
