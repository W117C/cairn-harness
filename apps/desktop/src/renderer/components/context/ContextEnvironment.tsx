import { Monitor } from "lucide-react";
import { useStrings } from "../../state/locale";

export interface ContextEnvironmentProps {
  workspace: string | null;
  isolated: boolean;
  skillsUsed?: readonly string[];
  subagentCount?: number;
}

export function ContextEnvironment(props: ContextEnvironmentProps): React.JSX.Element {
  const strings = useStrings();
  return (
    <section className="context-environment" data-context-environment aria-label={strings.contextPane.environment}>
      <div className="context-row">
        <Monitor size={15} aria-hidden="true" />
        <span>{strings.contextPane.computer}</span>
      </div>
      <div className="context-row" data-context-folder>
        <span>{strings.contextPane.folder}</span>
        <span className="context-path" title={props.workspace ?? undefined}>{props.workspace ?? strings.contextPane.noWorkspace}</span>
      </div>
      <div className="context-row" data-context-worktree={props.isolated ? "isolated" : "main"}>
        <span>{strings.contextPane.worktree}</span>
        <span>{props.isolated ? strings.contextPane.worktreeIsolated : strings.contextPane.worktreeMain}</span>
      </div>
      {props.skillsUsed !== undefined && (
        <div className="context-row" data-context-skills>
          <span>{strings.contextPane.skillsUsed}</span>
          <span className="context-path" title={props.skillsUsed.length > 0 ? props.skillsUsed.join(", ") : undefined}>
            {props.skillsUsed.length > 0 ? props.skillsUsed.join(", ") : "0"}
          </span>
        </div>
      )}
      {props.subagentCount !== undefined && (
        <div className="context-row" data-context-subagents>
          <span>{strings.contextPane.subagents}</span>
          <span>{String(props.subagentCount)}</span>
        </div>
      )}
    </section>
  );
}
