import type { ReactNode } from "react";
import { FileDiff, FolderTree, Globe, List, TerminalSquare } from "lucide-react";
import type { RightPaneTab } from "../derived/context-pane";
import { useStrings } from "../state/locale";

export interface HeaderQuickActionsProps {
  hasSession: boolean;
  fileCount: number;
  diffStats?: { added: number; removed: number } | null;
  activeRightTab: RightPaneTab | null;
  inspectorOpen: boolean;
  terminalOpen: boolean;
  outlineTurnsCount: number;
  outlineOpen: boolean;
  onToggleOutline: () => void;
  onOpenRightTab: (tab: "changes" | "files" | "browser") => void;
  onToggleTerminal: () => void;
  moreMenu: ReactNode;
}

/** 顶栏右侧高频工作台直达开关（Codex 风格）：改动 / 终端 / 文件 / 浏览器 + 目录 + 更多菜单。 */
export function HeaderQuickActions(props: HeaderQuickActionsProps): React.JSX.Element {
  const STR = useStrings();
  const isRightActive = (tab: "changes" | "files" | "browser"): boolean =>
    props.inspectorOpen && props.activeRightTab === tab;
  const hasStats = props.diffStats !== undefined && props.diffStats !== null
    && (props.diffStats.added > 0 || props.diffStats.removed > 0);
  const changesLabel = STR.sessionHeader.changesMenu.replace("{count}", String(props.fileCount));

  return (
    <div className="sh-quick-group" role="toolbar" aria-label={STR.sessionHeader.workbenchTools}>
      {props.hasSession && (
      <button
        type="button"
        className="sh-quick-btn sh-quick-changes"
        data-header-quick="changes"
        data-workbench-changes="true"
        aria-label={changesLabel}
        title={changesLabel}
        aria-pressed={isRightActive("changes")}
        onClick={() => { props.onOpenRightTab("changes"); }}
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
          title={`${STR.contextPane.terminal} (⌃\`)`}
          aria-pressed={props.terminalOpen}
          onClick={props.onToggleTerminal}
        >
          <TerminalSquare size={14} aria-hidden="true" />
        </button>
      )}
      {props.hasSession && (
        <button
          type="button"
          className="sh-quick-btn"
          data-header-quick="files"
          aria-label={STR.sessionHeader.files}
          title={STR.sessionHeader.files}
          aria-pressed={isRightActive("files")}
          onClick={() => { props.onOpenRightTab("files"); }}
        >
          <FolderTree size={14} aria-hidden="true" />
        </button>
      )}
      {(props.hasSession || isRightActive("browser")) && (
        <button
          type="button"
          className="sh-quick-btn"
          data-header-quick="browser"
          aria-label={STR.contextPane.browser}
          title={STR.contextPane.browser}
          aria-pressed={isRightActive("browser")}
          onClick={() => { props.onOpenRightTab("browser"); }}
        >
          <Globe size={14} aria-hidden="true" />
        </button>
      )}
      {props.hasSession && props.outlineTurnsCount >= 2 && (
        <button
          type="button"
          className="sh-quick-btn"
          data-header-quick="outline"
          aria-label={STR.sessionHeader.outlineAria}
          aria-expanded={props.outlineOpen}
          aria-pressed={props.outlineOpen}
          title={STR.sessionHeader.outlineTitle}
          data-on={props.outlineOpen}
          onClick={props.onToggleOutline}
        >
          <List size={14} aria-hidden="true" />
        </button>
      )}
      {props.moreMenu}
    </div>
  );
}
