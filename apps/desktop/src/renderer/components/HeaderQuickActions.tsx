import type { ReactNode } from "react";
import { FileDiff, PanelRight, TerminalSquare } from "lucide-react";
import type { RightPaneTab } from "../derived/context-pane";
import { paneShortcutKeys } from "../pane-shortcuts";
import { useStrings } from "../state/locale";

export interface HeaderQuickActionsProps {
  hasSession: boolean;
  fileCount: number;
  diffStats?: { added: number; removed: number } | null;
  changesHighlight?: boolean;
  activeRightTab: RightPaneTab | null;
  inspectorOpen: boolean;
  terminalOpen: boolean;
  /** 本轮在跑：顶栏只留一枚小点（进度/目标/todo 全在输入区上方那条，ADR 0021）。 */
  running?: boolean;
  onOpenChanges: () => void;
  onToggleTerminal: () => void;
  onToggleInspector?: () => void;
  moreMenu: ReactNode;
}

/** 顶栏右侧固定 4 个控件（ADR 0021）：改动 / 终端 / 右栏开关 / ⋮。 */
export function HeaderQuickActions(props: HeaderQuickActionsProps): React.JSX.Element {
  const STR = useStrings();
  const isChangesActive = props.inspectorOpen && props.activeRightTab === "changes";
  const hasStats = props.diffStats !== undefined && props.diffStats !== null
    && (props.diffStats.added > 0 || props.diffStats.removed > 0);
  const changesLabel = STR.sessionHeader.changesMenu.replace("{count}", String(props.fileCount));
  const changesTitle = `${changesLabel} (${paneShortcutKeys("changes")})`;

  return (
    <div className="sh-quick-group" role="toolbar" aria-label={STR.sessionHeader.workbenchTools}>
      {/* 「在跑」从两条常驻胶囊收成一枚小点：运行读数、目标、todo 的主场是输入区上方那条。 */}
      {props.running === true && (
        <span className="sh-run-dot" data-header-running="true" title={STR.work.runningLabel} aria-hidden="true" />
      )}
      {props.hasSession && (
      <button
        type="button"
        className="sh-quick-btn sh-quick-changes"
        data-header-quick="changes"
        data-workbench-changes="true"
        aria-label={changesLabel}
        title={changesTitle}
        aria-pressed={isChangesActive}
        data-highlight={props.changesHighlight === true && !isChangesActive ? "true" : undefined}
        onClick={props.onOpenChanges}
      >
        <FileDiff size={14} aria-hidden="true" />
        {hasStats ? (
          <>
            <span className="sh-quick-label">{STR.contextPane.changes}</span>
            <span className="sh-quick-diff">
              {props.diffStats!.added > 0 && <span className="sh-diff-add">+{props.diffStats!.added}</span>}
              {props.diffStats!.removed > 0 && <span className="sh-diff-del">-{props.diffStats!.removed}</span>}
            </span>
          </>
        ) : props.fileCount > 0 ? (
          <>
            <span className="sh-quick-label">{STR.contextPane.changes}</span>
            <span className="sh-quick-badge">{props.fileCount}</span>
          </>
        ) : null}
      </button>
      )}
      {(props.hasSession || props.terminalOpen) && (
        <button
          type="button"
          className="sh-quick-btn"
          data-header-quick="terminal"
          aria-label={STR.contextPane.terminal}
          title={`${STR.contextPane.terminal} (${paneShortcutKeys("terminal")})`}
          aria-pressed={props.terminalOpen}
          onClick={props.onToggleTerminal}
        >
          <TerminalSquare size={14} aria-hidden="true" />
        </button>
      )}
      {props.hasSession && props.onToggleInspector !== undefined && (
        <button
          type="button"
          className="sh-quick-btn"
          data-header-quick="inspector"
          aria-label={props.inspectorOpen ? STR.sessionHeader.inspectorHide : STR.sessionHeader.inspectorShow}
          title={`${props.inspectorOpen ? STR.sessionHeader.inspectorHide : STR.sessionHeader.inspectorShow} (⌘⌥I)`}
          aria-pressed={props.inspectorOpen}
          data-on={props.inspectorOpen}
          onClick={props.onToggleInspector}
        >
          <PanelRight size={15} aria-hidden="true" />
        </button>
      )}
      {props.moreMenu}
    </div>
  );
}
