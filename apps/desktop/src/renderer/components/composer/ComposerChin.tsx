import type { ReactNode } from "react";
import type { SessionSurfaceMode } from "../../../../../../src/surface-mode";

export interface ComposerChinProps {
  surfaceMode: SessionSurfaceMode;
  readOnlyNotice: string;
  add: ReactNode;
  environment: ReactNode;
  folder: ReactNode;
  worktree: ReactNode;
  model: ReactNode;
  permissions: ReactNode;
  usage: ReactNode;
  send: ReactNode;
}

type ComposerControl = readonly [name: string, node: ReactNode];

export function ComposerChin(props: ComposerChinProps): React.JSX.Element {
  const controls: readonly ComposerControl[] = props.surfaceMode === "code"
    ? [
        ["add", props.add],
        ["environment", props.environment],
        ["folder", props.folder],
        ["worktree", props.worktree],
        ["model", props.model],
        ["permissions", props.permissions],
        ["usage", props.usage],
        ["send", props.send],
      ]
    : [["add", props.add], ["model", props.model], ["usage", props.usage], ["send", props.send]];
  const isVisible = ([, node]: ComposerControl): boolean => node !== null && node !== undefined && node !== false;
  const leadingCount = props.surfaceMode === "code" ? 6 : 1;
  const leading = controls.slice(0, leadingCount).filter(isVisible);
  const trailing = controls.slice(leadingCount).filter(isVisible);
  const control = ([name, node]: ComposerControl): React.JSX.Element => (
    <span key={name} className="composer-control" data-composer-control={name}>{node}</span>
  );

  return (
    <div className="row3 composer-chin" data-cds="ChatComposerChin">
      {leading.map(control)}
      {props.surfaceMode === "claude" && (
        <span className="sub composer-readonly" data-surface-mode="claude" role="status">{props.readOnlyNotice}</span>
      )}
      <span key="composer-spacer" className="spacer" />
      {trailing.map(control)}
    </div>
  );
}
