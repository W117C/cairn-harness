import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import type { AgentEvent } from "../../../../../src/events";
import { sessionActivitySummary } from "../derived/context-data";
import type { DetailSubTab } from "../derived/context-pane";
import { useContextConnections } from "../state/context-pane";
import { useStrings } from "../state/locale";
import { useNativeViewOcclusion } from "../state/native-view-occlusion";
import { ContextConnectors } from "./context/ContextConnectors";
import { ContextDetails } from "./context/ContextDetails";
import { ContextEnvironment } from "./context/ContextEnvironment";
import { Inspector } from "./Inspector";
import { ModalSurface } from "./ModalSurface";
import type { PaneKind } from "./panes";
import { UsageMeter } from "./UsageMeter";
import "./session-details-dialog.css";

export interface SessionDetailsDialogProps {
  sessionKey: string;
  initialSubTab?: DetailSubTab;
  events: readonly AgentEvent[];
  usage: { inputTokens: number; outputTokens: number; usageCount: number; cacheReadTokens: number; lastInputTokens: number };
  steps: number;
  chosenCtx?: number;
  workspace: string | null;
  isolated: boolean;
  onJump: (eventId: number) => void;
  onOpenPane: (kind: PaneKind) => void;
  onRestore: (path: string, snapshotId: string) => void;
  onCompact: () => void;
  onClose: () => void;
}

export function SessionDetailsDialog(props: SessionDetailsDialogProps): React.JSX.Element {
  const strings = useStrings();
  const [subTab, setSubTab] = useState<DetailSubTab>(props.initialSubTab ?? "timeline");
  const connections = useContextConnections(props.workspace);
  const activity = useMemo(() => sessionActivitySummary(props.events), [props.events]);
  useNativeViewOcclusion(true);

  useEffect(() => {
    if (props.initialSubTab !== undefined) setSubTab(props.initialSubTab);
  }, [props.initialSubTab]);

  return (
    <div className="modal-backdrop" role="presentation" onClick={props.onClose}>
      <ModalSurface
        className="modal-card modal-wide session-details-modal"
        label={strings.sessionHeader.details}
        onClose={props.onClose}
        onClick={(e) => { e.stopPropagation(); }}
      >
        <div className="modal-head">
          <span>{strings.sessionHeader.details}</span>
          <button
            type="button"
            className="iconbtn sm"
            aria-label={strings.contextPane.close}
            title={strings.contextPane.close}
            onClick={props.onClose}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
        <ContextDetails subTab={subTab} onSubTabChange={setSubTab} />
        <div className="session-details-body">
          {(subTab === "timeline" || subTab === "plan") && (
            <Inspector
              key={props.sessionKey}
              events={props.events}
              onJump={(ev) => { props.onClose(); props.onJump(ev); }}
              onOpenPane={(kind) => { props.onClose(); props.onOpenPane(kind); }}
              onRestore={props.onRestore}
              onClose={props.onClose}
              embedded
              activeTab={subTab}
              onTabChange={(t) => { if (t === "timeline" || t === "plan") setSubTab(t); }}
            />
          )}
          {subTab === "usage" && (
            <UsageMeter
              usage={props.usage}
              steps={props.steps}
              {...(props.chosenCtx !== undefined ? { ctxWindow: props.chosenCtx } : {})}
              events={props.events}
              open
              onOpenChange={() => undefined}
              onCompact={props.onCompact}
            />
          )}
          {subTab === "environment" && (
            <ContextEnvironment
              workspace={props.workspace}
              isolated={props.isolated}
              skillsUsed={activity.skillsUsed}
              subagentCount={activity.subagentCount}
            />
          )}
          {subTab === "connectors" && (
            <ContextConnectors
              connections={connections.connections}
              loading={connections.loading}
              error={connections.error}
              onRetry={connections.retry}
            />
          )}
        </div>
      </ModalSurface>
    </div>
  );
}
