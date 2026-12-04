import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import type { ContextSection, ContextTab } from "../../derived/context-pane";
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
  children?: React.ReactNode;
}

const SECTIONS: readonly ContextSection[] = ["environment", "context", "connectors"];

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
  const sectionLabel = (section: ContextSection): string => strings.contextPane[section];
  return (
    <div
      ref={rootRef}
      className="context-pane"
      data-context-root
      data-open={props.open ? "true" : "false"}
      data-context-section-active={props.section}
      aria-hidden={props.open ? "false" : "true"}
      data-cds="Panel"
    >
      <header className="context-head">
        {/* 2026-12-04（阶段 3B-1）：不再画静态面板标题。
            它恒为「上下文」，而下面 section 导航里选中项也叫「上下文」——
            同一件事说两遍；选中「环境」时标题还写「上下文」，是错的。
            面板名由导航自身与 aria-label 承担（让布局说话）。 */}
        <div className="context-title" id={`${panelId}-title`} hidden>{props.title}</div>
        <button type="button" className="iconbtn sm" data-context-close aria-label={strings.contextPane.close} title={strings.contextPane.close} onClick={close}>
          <X size={14} />
        </button>
      </header>
      <nav className="context-sections" aria-label={strings.contextPane.title}>
        {SECTIONS.map((section) => (
          <button
            key={section}
            type="button"
            data-context-section={section}
            aria-current={props.section === section ? "page" : undefined}
            onClick={() => { props.onSectionChange(section); }}
          >{sectionLabel(section)}</button>
        ))}
      </nav>
      {props.error !== null && (
        <div className="context-banner" data-cds="Banner" role="alert">
          <span>{props.error}</span>
          {props.onRetry !== undefined && <button type="button" data-context-retry onClick={props.onRetry}>{strings.contextPane.retry}</button>}
        </div>
      )}
      {props.loading && <div className="context-loading" data-context-loading role="status">{strings.contextPane.loading}</div>}
      <div className="context-content" data-cds="Surface">
        {props.section === "context" && <ContextDetails tab={props.tab} onTabChange={props.onTabChange} panelId={panelId} navigationOnly />}
        <div
          className="context-section-body"
          {...(props.section === "context" ? { id: `${panelId}-context-panel`, role: "tabpanel", "aria-labelledby": `${panelId}-context-tab-${props.tab}`, tabIndex: 0 } : {})}
        >{props.children}</div>
      </div>
    </div>
  );
}
