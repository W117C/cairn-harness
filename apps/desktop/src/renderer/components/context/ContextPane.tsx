import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import { RIGHT_FIXED_TABS, type RightTempTab } from "../../derived/skeleton";
import {
  rightTabForContextTab,
  type ContextSection,
  type ContextTab,
  type RightPaneTab,
} from "../../derived/context-pane";
import { tabNavigationTarget } from "../../radio-nav";
import { useStrings } from "../../state/locale";
import "./context.css";

/** 右栏的一条可关临时页（会话预览 / 团队 / 旁聊 / 插件）：出现即代表那个窗格开着。 */
export interface ContextTempTab {
  kind: RightTempTab;
  label: string;
  onClose(): void;
}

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
  /** 当前开着的临时页；缺省 = 只有固定三页。 */
  tempTabs?: readonly ContextTempTab[];
  /** 右侧附加动作（弹出当前页等）：与页签同一条行，不另起一条工具带。 */
  headerActions?: React.ReactNode;
  children?: React.ReactNode;
}

/** 右栏单层工作台面板（ADR 0021）：固定 改动/文件/浏览器 + 可关临时页，只有一个内容区。 */
export function ContextPane(props: ContextPaneProps): React.JSX.Element {
  const strings = useStrings();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const tablistRef = useRef<HTMLDivElement | null>(null);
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
  const tempTabs = props.tempTabs ?? [];
  const kinds: readonly RightPaneTab[] = [...RIGHT_FIXED_TABS, ...tempTabs.map((t) => t.kind)];

  const selectRightTab = (next: RightPaneTab): void => {
    if (props.onRightTabChange !== undefined) {
      props.onRightTabChange(next);
      return;
    }
    props.onSectionChange("context");
    if (next !== "changes") props.onTabChange(next as ContextTab);
  };

  const rightTabLabel = (tab: RightPaneTab): string => {
    switch (tab) {
      case "changes": return strings.contextPane.changes;
      case "files": return strings.contextPane.files;
      case "browser": return strings.contextPane.browser;
      default: return tempTabs.find((t) => t.kind === tab)?.label ?? tab;
    }
  };

  const rove = (event: React.KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const next = tabNavigationTarget(event.key, index, kinds.length);
    if (next === null) return;
    event.preventDefault();
    const target = kinds[next];
    if (target === undefined) return;
    selectRightTab(target);
    tablistRef.current?.querySelectorAll<HTMLButtonElement>("[data-right-tab]")[next]?.focus();
  };

  return (
    <div
      ref={rootRef}
      className="context-pane"
      id="context-right-pane"
      data-context-root
      data-open={props.open ? "true" : "false"}
      data-context-section-active={props.section}
      data-right-tab-active={activeRightTab}
      aria-hidden={props.open ? "false" : "true"}
      data-cds="Panel"
    >
      <header className="context-head context-head-single">
        <div className="context-title" id={`${panelId}-title`} hidden>{props.title}</div>
        <div className="context-tabs-single" ref={tablistRef} role="tablist" aria-label={strings.contextPane.title}>
          {RIGHT_FIXED_TABS.map((tab, index) => (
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
              onKeyDown={(event) => { rove(event, index); }}
            >{rightTabLabel(tab)}</button>
          ))}
          {tempTabs.map((temp, offset) => {
            const index = RIGHT_FIXED_TABS.length + offset;
            return (
              <span key={temp.kind} className="context-tab-temp">
                <button
                  type="button"
                  role="tab"
                  id={`${panelId}-right-tab-${temp.kind}`}
                  aria-controls={`${panelId}-right-panel`}
                  aria-selected={activeRightTab === temp.kind}
                  tabIndex={activeRightTab === temp.kind ? 0 : -1}
                  data-context-tab={temp.kind}
                  data-right-tab={temp.kind}
                  onClick={() => { selectRightTab(temp.kind); }}
                  onKeyDown={(event) => { rove(event, index); }}
                >{temp.label}</button>
                <button
                  type="button"
                  className="context-tab-close"
                  data-right-tab-close={temp.kind}
                  aria-label={strings.contextPane.closeTab.replace("{label}", temp.label)}
                  title={strings.contextPane.closeTab.replace("{label}", temp.label)}
                  onClick={(event) => {
                    const active = document.activeElement;
                    const wrap = event.currentTarget.parentElement;
                    const fromTab = active !== null && (active === event.currentTarget || (wrap !== null && typeof wrap.contains === "function" && wrap.contains(active)));
                    temp.onClose();
                    if (fromTab) {
                      window.requestAnimationFrame(() => {
                        const tabs = Array.from(tablistRef.current?.querySelectorAll<HTMLButtonElement>("[data-right-tab]") ?? []);
                        const nextTab = tabs.find((el) => el.getAttribute("aria-selected") === "true") ?? tabs[0];
                        nextTab?.focus();
                      });
                    }
                  }}
                ><X size={11} aria-hidden="true" /></button>
              </span>
            );
          })}
        </div>
        {props.headerActions !== undefined && props.headerActions !== null && (
          <div className="context-head-actions">{props.headerActions}</div>
        )}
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
