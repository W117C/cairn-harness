import type { ReactNode } from "react";
import { useStrings } from "../../state/locale";

export interface ComposerDeveloperToolsProps {
  /** 2026-12-06 业主裁定后这里只剩工作树：
   *  · 任务模式分段与权限芯片并进了权限弹层（同一个问题的两半）；
   *  · 文件夹引用只留在「+」菜单（两处调的是同一个 addAttachment，一字不差）。
   *  扳手本体第二批处理。 */
  worktree: ReactNode;
}

export function ComposerDeveloperTools(props: ComposerDeveloperToolsProps): React.JSX.Element {
  const STR = useStrings();
  return (
    <div className="composer-developer-tools" data-composer-developer-tools="true" role="dialog" tabIndex={-1} aria-label={STR.composer.developerToolsAria}>
      <div className="composer-developer-controls">
        {props.worktree}
      </div>
    </div>
  );
}