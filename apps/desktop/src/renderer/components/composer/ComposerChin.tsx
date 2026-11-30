import type { ReactNode } from "react";
import type { SessionSurfaceMode } from "../../../../../../src/surface-mode";
import { useStrings } from "../../state/locale";
import { ComposerDeveloperToolsMenu } from "./ComposerDeveloperToolsMenu";

export interface ComposerChinProps {
  surfaceMode: SessionSurfaceMode;
  onSurfaceModeChange: (mode: SessionSurfaceMode) => void;
  add: ReactNode;
  environment: ReactNode;
  folder: ReactNode;
  worktree: ReactNode;
  model: ReactNode;
  permissions: ReactNode;
  usage: ReactNode;
  send: ReactNode;
  onDeveloperToolsOpen?: () => void;
}

type ComposerControl = readonly [name: string, node: ReactNode];

export function ComposerChin(props: ComposerChinProps): React.JSX.Element {
  const STR = useStrings();
  const controls: readonly ComposerControl[] = [
    ["add", props.add],
    ["tools", (
      <ComposerDeveloperToolsMenu
        mode={props.surfaceMode}
        onModeChange={props.onSurfaceModeChange}
        environment={props.environment}
        folder={props.folder}
        worktree={props.worktree}
        permissions={props.permissions}
        {...(props.onDeveloperToolsOpen !== undefined ? { onOpen: props.onDeveloperToolsOpen } : {})}
      />
    )],
    ["model", props.model],
    ["usage", props.usage],
    ["send", props.send],
  ];
  const isVisible = ([, node]: ComposerControl): boolean => node !== null && node !== undefined && node !== false;
  const control = ([name, node]: ComposerControl): React.JSX.Element => (
    <span key={name} className="composer-control" data-composer-control={name}>{node}</span>
  );
  const leading = controls.slice(0, 3).filter(isVisible);
  const trailing = controls.slice(3).filter(isVisible);

  return (
    <div
      className="row3 composer-chin"
      data-cds="ChatComposerChin"
      role="toolbar"
      aria-label={STR.composer.toolbarAria}
      {...({ focusgroup: "toolbar wrap" } as Record<string, string>)}
    >
      {leading.map(control)}
      <span key="composer-spacer" className="spacer" />
      {trailing.map(control)}
    </div>
  );
}
