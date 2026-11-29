import { ArrowUpRight, Files, Globe2, Terminal } from "lucide-react";
import type { PaneKind } from "../pane-registry";
import { useStrings } from "../state/locale";
import "./browser-home.css";

export function BrowserHome(props: {
  onFocusAddress: () => void;
  onOpenPane?: (kind: PaneKind) => void;
}): React.JSX.Element {
  const strings = useStrings();
  return (
    <div className="browser-home">
      <Globe2 size={28} strokeWidth={1.5} aria-hidden="true" />
      <h2>{strings.browserHome.title}</h2>
      <button className="mini-btn" onClick={props.onFocusAddress}>{strings.browserHome.enterUrl}</button>
      {props.onOpenPane !== undefined && (
        <div className="browser-home-tools" role="group" aria-label={strings.browserHome.projectTools}>
          <button onClick={() => props.onOpenPane?.("file")}>
            <Files size={16} aria-hidden="true" /><span>{strings.browserHome.files}</span><ArrowUpRight size={12} aria-hidden="true" />
          </button>
          <button onClick={() => props.onOpenPane?.("terminal")}>
            <Terminal size={16} aria-hidden="true" /><span>{strings.browserHome.terminal}</span><ArrowUpRight size={12} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
