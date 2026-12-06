import type { ReactNode } from "react";
import { useStrings } from "../../state/locale";
import { ComposerDeveloperToolsMenu } from "./ComposerDeveloperToolsMenu";

export interface ComposerChinProps {
  add: ReactNode;
  environment: ReactNode;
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
        worktree={props.worktree}
        {...(props.onDeveloperToolsOpen !== undefined ? { onOpen: props.onDeveloperToolsOpen } : {})}
      />
    )],
    ["model", props.model],
    // 2026-12-01 规范：「选择环境」从开发工具弹层提到主行，**放在模型选择旁边**。
    // 理由：环境是常用选择（与模型同级），藏进「工具」弹层等于把它降级成高级功能。
    ["environment", props.environment],
    // 权限芯片常驻底栏（2026-12-06）：安全事实不该藏在扳手弹层里，对话模式也不再整个消失。
    ["permissions", props.permissions],
    ["usage", props.usage],
    ["send", props.send],
  ];
  const isVisible = ([, node]: ComposerControl): boolean => node !== null && node !== undefined && node !== false;
  const control = ([name, node]: ComposerControl): React.JSX.Element => (
    <span key={name} className="composer-control" data-composer-control={name}>{node}</span>
  );
  // 切分点（2026-12-06 业主裁定）：
  //   左 = add / tools / model / environment / permissions（「+」、工作树、模型、项目、权限）
  //   右 = usage / send（用量环、发送）
  // 「开启自动模式」已删：它就是权限档的 auto 档，芯片常驻且运行中可用后它没有存在理由。
  const leading = controls.slice(0, 5).filter(isVisible);
  const trailing = controls.slice(5).filter(isVisible);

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
