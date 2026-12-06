// 第 1312 页：底行工作树控件从 Composer 拆出（外点/Esc 与开合真相仍在 Composer）。
// 工作树动作交回 Composer 路由（破坏性动作先确认）。
//
// 2026-12-06：同文件里的 ComposerFolderControl 已删——它与「+」菜单里的「添加文件夹」
// 调的是同一个 addAttachment(kind:"directory")，一字不差。目录引用只留「+」菜单一个入口。
import { GitBranch } from "lucide-react";
import { useStrings } from "../../state/locale";

export function ComposerWorktreeControl(props: {
  wrapRef: React.Ref<HTMLDivElement>;
  /** 浮层开着（真相在 Composer 的浮层槽）。 */
  open: boolean;
  /** 本会话是否已隔离工作树（决定这一行是「开隔离」还是「合并/丢弃」）。 */
  isolated: boolean;
  /** 当前项目是不是 git 仓库（2026-12-06 验收小修 4a）：不是则置灰并说明，
   *  不让用户点了才吃 git fatal。已隔离时恒 true（树本身就在仓库里）。 */
  gitRepo?: boolean;
  disabled: boolean;
  /** 触发钮：切一次开合。 */
  onToggle: () => void;
  /** 菜单动作（合并/丢弃）选完即收浮层。 */
  onClose: () => void;
  onAction?: (action: "create" | "merge" | "discard") => void;
}): React.JSX.Element {
  const STR = useStrings();
  return (
    // 隔离态是**已选中**的状态（2026-12-02 业主第 8 条：要显示选中状态）。
    // aria-pressed 让读屏也知道它是「开着的选项」，不只是个普通按钮。
    <span data-composer-control="worktree">
      {props.isolated ? (
        <div style={{ position: "relative" }} ref={props.wrapRef}>
          <button
            className="attach-btn labeled"
            title={STR.composer.worktreeAria}
            aria-label={STR.composer.worktreeAria}
            aria-haspopup="menu"
            aria-expanded={props.open}
            aria-pressed={true}
            data-active="true"
            disabled={props.disabled}
            onClick={props.onToggle}
          ><GitBranch size={13} aria-hidden="true" /><span>{STR.composer.worktreeIsolated}</span></button>
          {props.open && (
            <div className="slash-menu pop show" role="menu" aria-label={STR.composer.worktreeAria}>
              <button type="button" role="menuitem" className="menu-item" onClick={() => { props.onAction?.("merge"); props.onClose(); }}>
                <span>{STR.composer.worktreeMerge}</span>
              </button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => { props.onAction?.("discard"); props.onClose(); }}>
                <span>{STR.composer.worktreeDiscard}</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <span className="wt-create-wrap">
          <button
            className="attach-btn labeled"
            title={props.gitRepo === false ? STR.composer.worktreeNotGit : STR.composer.worktreeCreate}
            aria-label={STR.composer.worktreeAria}
            aria-pressed={false}
            aria-disabled={props.gitRepo === false ? true : undefined}
            data-active="false"
            disabled={props.disabled || props.gitRepo === false}
            onClick={() => { props.onAction?.("create"); }}
          ><GitBranch size={13} aria-hidden="true" /><span>{STR.composer.worktree}</span></button>
          {props.gitRepo === false && <span className="wt-hint">{STR.composer.worktreeNotGitHint}</span>}
        </span>
      )}
    </span>
  );
}
