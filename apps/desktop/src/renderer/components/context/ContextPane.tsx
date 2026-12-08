import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import {
  detailSubTabFor,
  rightTabForContextTab,
  type ContextSection,
  type ContextTab,
  type DetailSubTab,
  type RightPaneTab,
} from "../../derived/context-pane";
import { tabNavigationTarget } from "../../radio-nav";
import { useStrings } from "../../state/locale";
import { ContextDetails } from "./ContextDetails";
import "./context.css";

export interface ContextPaneProps {
  open: boolean;
  title: string;
  loading: boolean;
  error: string | null;
  onRetry?(): void;
  onClose(): void;
  section: ContextSection;
  tab: ContextTab;
  onSectionChange(section: ContextSection): void;
  onTabChange(tab: ContextTab): void;
  rightTab?: RightPaneTab;
  onRightTabChange?(tab: RightPaneTab): void;
  detailSubTab?: DetailSubTab;
  onDetailSubTabChange?(sub: DetailSubTab): void;
  children?: React.ReactNode;
}

const RIGHT_TABS: readonly RightPaneTab[] = ["changes", "files", "browser", "details"];

/** 右侧单层工作台面板：改动 / 文件 / 浏览器 / 详情（含时间线、计划、用量、环境、连接器）。 */
export function ContextPane(props: ContextPaneProps): React.JSX.Element {
  const strings = useStrings();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const panelId = useId();
  useEffect(() => {
    if (props.open && openerRef.current === null && document.activeElement instanceof HTMLElement) {
      openerRef.current = document.activeElement;
    }
  }, [props.open]);
  useEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    if (props.open) root.removeAttribute("inert");
    else root.setAttribute("inert", "");
  }, [props.open]);
  const close = (): void => {
    props.onClose();
    const opener = openerRef.current;
    if (opener?.isConnected === true) opener.focus();
    else rootRef.current?.querySelector<HTMLElement>("[data-context-close]")?.blur();
  };

  const activeRightTab = props.rightTab ?? rightTabForContextTab(props.section, props.tab);
  const activeDetailSub = props.detailSubTab ?? detailSubTabFor(props.section, props.tab);

  const selectRightTab = (next: RightPaneTab): void => {
    if (props.onRightTabChange !== undefined) {
      props.onRightTabChange(next);
      return;
    }
    if (next === "changes" || next === "files" || next === "browser") {
      props.onSectionChange("context");
      props.onTabChange(next);
    } else {
      props.onSectionChange("context");
      props.onTabChange("timeline");
    }
  };

  const selectDetailSub = (sub: DetailSubTab): void => {
    if (props.onDetailSubTabChange !== undefined) {
      props.onDetailSubTabChange(sub);
      return;
    }
    if (sub === "environment" || sub === "connectors") {
      props.onSectionChange(sub);
    } else {
      props.onSectionChange("context");
      props.onTabChange(sub);
    }
  };

  const rightTabLabel = (tab: RightPaneTab): string => {
    switch (tab) {
      case "changes": return strings.contextPane.changes;
      case "files": return strings.contextPane.files;
      case "browser": return strings.contextPane.browser;
      case "details": return strings.contextPane.details;
    }
  };

  return (
    <div
      ref={rootRef}
      className="context-pane"
      data-context-root
      data-open={props.open ? "true" : "false"}
      data-context-section-active={props.section}
      data-right-tab-active={activeRightTab}
      aria-hidden={props.open ? "false" : "true"}
      data-cds="Panel"
    >
      <header className="context-head context-head-single">
        <div className="context-title" id={`${panelId}-title`} hidden>{props.title}</div>
        <div className="context-tabs-single" role="tablist" aria-label={strings.contextPane.title}>
          {RIGHT_TABS.map((tab, index) => (
            <button
              key={tab}
              type="button"
              role="tab"
              id={`${panelId}-right-tab-${tab}`}
              aria-controls={`${panelId}-right-panel`}
              aria-selected={activeRightTab === tab}
              tabIndex={activeRightTab === tab ? 0 : -1}
              data-context-tab={tab}
              data-right-tab={tab}
              onClick={() => { selectRightTab(tab); }}
              onKeyDown={(event) => {
                const next = tabNavigationTarget(event.key, index, RIGHT_TABS.length);
                if (next === null) return;
                event.preventDefault();
                const target = RIGHT_TABS[next];
                if (target === undefined) return;
                selectRightTab(target);
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[data-right-tab]")[next]?.focus();
              }}
            >{rightTabLabel(tab)}</button>
          ))}
        </div>
        <button
          type="button"
          className="iconbtn sm"
          data-context-close
          aria-label={strings.contextPane.close}
          title={strings.contextPane.close}
          onClick={close}
        >
          <X size={14} />
        </button>
      </header>
      {props.error !== null && (
        <div className="context-banner" data-cds="Banner" role="alert">
          <span>{props.error}</span>
          {props.onRetry !== undefined && <button type="button" data-context-retry onClick={props.onRetry}>{strings.contextPane.retry}</button>}
        </div>
      )}
      {props.loading && <div className="context-loading" data-context-loading role="status">{strings.contextPane.loading}</div>}
      <div className="context-content" data-cds="Surface">
        {activeRightTab === "details" && (
          <ContextDetails subTab={activeDetailSub} onSubTabChange={selectDetailSub} />
        )}
        <div
          className="context-section-body"
          id={`${panelId}-right-panel`}
          role="tabpanel"
          aria-labelledby={`${panelId}-right-tab-${activeRightTab}`}
          tabIndex={0}
        >{props.children}</div>
      </div>
    </div>
  );
}
