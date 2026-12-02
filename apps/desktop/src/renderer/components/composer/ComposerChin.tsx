import type { ReactNode } from "react";
import type { SessionSurfaceMode } from "../../../../../../src/surface-mode";
import { useStrings } from "../../state/locale";
import { ComposerDeveloperToolsMenu } from "./ComposerDeveloperToolsMenu";

export interface ComposerChinProps {
  surfaceMode: SessionSurfaceMode;
  onSurfaceModeChange: (mode: SessionSurfaceMode) => void;
  /** 「开启自动模式」（2026-12-01 业主：放进输入框内部底部那一行，不再单独占一行）。 */
  auto: ReactNode;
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
        folder={props.folder}
        worktree={props.worktree}
        permissions={props.permissions}
        {...(props.onDeveloperToolsOpen !== undefined ? { onOpen: props.onDeveloperToolsOpen } : {})}
      />
    )],
    ["model", props.model],
    // 2026-12-01 规范：「选择环境」从开发工具弹层提到主行，**放在模型选择旁边**。
    // 理由：环境是常用选择（与模型同级），藏进「工具」弹层等于把它降级成高级功能。
    ["environment", props.environment],
    // 2026-12-02 业主口径：底行右侧 = 自动模式（胶囊边框）、上下文用量环、发送。
    ["auto", props.auto],
    ["usage", props.usage],
    ["send", props.send],
  ];
  const isVisible = ([, node]: ComposerControl): boolean => node !== null && node !== undefined && node !== false;
  const control = ([name, node]: ComposerControl): React.JSX.Element => (
    <span key={name} className="composer-control" data-composer-control={name}>{node}</span>
  );
  // 切分点（2026-12-02 业主口径）：
  //   左 = add / tools / model / environment（「+」、工具、模型、环境）
  //   右 = auto / usage / send（自动模式、用量环、发送）
  const leading = controls.slice(0, 4).filter(isVisible);
  const trailing = controls.slice(4).filter(isVisible);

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
