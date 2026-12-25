// 右栏窗格启动器（2026-12-22 参考版式）：居中一列大字行，一行一个窗格。
//
// 键帽只摆**真绑得上**的键（pane-shortcuts 是单一事实源）；「后台任务」没有绑定键，
// 所以那一行右侧留空——按了没反应的装饰键不摆。
import { ChevronLeft, Diff, Folder, Globe, Layers, MessagesSquare, Terminal, type LucideIcon } from "lucide-react";
import { useMemo, useState } from "react";
import type { AgentEvent } from "../../../../../src/events";
import { PANE_META, type PaneKind } from "../pane-registry";
import { paneShortcutKeys } from "../pane-shortcuts";
import { BackgroundCommands } from "./BackgroundCommands";
import { ChangeTotals, sessionChangeFiles } from "./DiffFileChip";
import { STR } from "../strings";
import "./pane-launcher.css";

const ROWS: readonly { kind: PaneKind; icon: LucideIcon }[] = [
  { kind: "changes", icon: Diff },
  { kind: "browser", icon: Globe },
  { kind: "file", icon: Folder },
  { kind: "terminal", icon: Terminal },
  { kind: "sidechat", icon: MessagesSquare },
];

export function PaneLauncher(props: {
  events: readonly AgentEvent[];
  activeId: string | null;
  workspace: string | null;
  onOpenPane: (kind: PaneKind) => void;
}): React.JSX.Element {
  const [mode, setMode] = useState<"menu" | "background">("menu");
  const files = useMemo(() => sessionChangeFiles(props.events), [props.events]);
  if (mode === "background") {
    return (
      <div className="launcher launcher-bg" role="region" aria-label={STR.launcher.regionAria}>
        <button type="button" className="launcher-back" onClick={() => { setMode("menu"); }}>
          <ChevronLeft size={15} aria-hidden="true" />
          <span>{STR.launcher.backLabel}</span>
        </button>
        <BackgroundCommands
          sessionId={props.activeId ?? ""}
          workspace={props.workspace ?? undefined}
          showEmpty
          emptyNote={STR.launcher.backgroundEmpty}
          emptyHint={STR.launcher.backgroundHint}
        />
      </div>
    );
  }
  return (
    <div className="launcher" role="region" aria-label={STR.launcher.regionAria}>
      <ul className="launcher-list">
        {ROWS.map(({ kind, icon: Icon }) => (
          <li key={kind}>
            <button type="button" className="launcher-row" onClick={() => { props.onOpenPane(kind); }}>
              <Icon size={20} aria-hidden="true" />
              <span className="launcher-label">{PANE_META[kind].label}</span>
              {kind === "changes" && <ChangeTotals files={files} />}
              <span className="launcher-keys">{paneShortcutKeys(kind)}</span>
            </button>
          </li>
        ))}
        <li>
          <button type="button" className="launcher-row" onClick={() => { setMode("background"); }}>
            <Layers size={20} aria-hidden="true" />
            <span className="launcher-label">{STR.launcher.backgroundLabel}</span>
          </button>
        </li>
      </ul>
    </div>
  );
}
