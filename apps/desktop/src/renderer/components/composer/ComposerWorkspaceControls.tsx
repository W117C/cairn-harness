// 第 1312 页：底行「文件夹 / 工作树」两个控件从 Composer 拆出（外点/Esc 与开合真相仍在 Composer）。
// 只摆展示：选中的目录交回 Composer 落附件 chip；工作树动作交回 Composer 路由（破坏性动作先确认）。
import { FolderPlus, GitBranch } from "lucide-react";
import { useStrings } from "../../state/locale";

export function ComposerFolderControl(props: {
  disabled: boolean;
  onPickDirectory?: () => Promise<string | null>;
  onAddDirectory: (path: string) => void;
  /** 目录选择失败：交给 Composer 上提示行（fail-visible，不静默）。 */
  onPickFail: (message: string) => void;
}): React.JSX.Element {
  const STR = useStrings();
  return (
    <span data-composer-control="folder">
      <button
        className="attach-btn labeled"
        title={STR.composer.folderAria}
        aria-label={STR.composer.folderAria}
        disabled={props.disabled || props.onPickDirectory === undefined}
        onClick={() => {
          void props.onPickDirectory?.().then((picked: string | null) => {
            if (picked !== null) props.onAddDirectory(picked);
          }, (err: unknown) => {
            props.onPickFail(STR.composer.folderPickFail.replace("{reason}", err instanceof Error ? err.message : String(err)));
          });
        }}
      ><FolderPlus size={13} aria-hidden="true" /><span>{STR.composer.folder}</span></button>
    </span>
  );
}

export function ComposerWorktreeControl(props: {
  wrapRef: React.Ref<HTMLDivElement>;
  /** 浮层开着（真相在 Composer 的浮层槽）。 */
  open: boolean;
  /** 本会话是否已隔离工作树（决定这一行是「开隔离」还是「合并/丢弃」）。 */
  isolated: boolean;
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
        <button
          className="attach-btn labeled"
          title={STR.composer.worktreeCreate}
          aria-label={STR.composer.worktreeAria}
          aria-pressed={false}
          data-active="false"
          disabled={props.disabled}
          onClick={() => { props.onAction?.("create"); }}
        ><GitBranch size={13} aria-hidden="true" /><span>{STR.composer.worktree}</span></button>
      )}
    </span>
  );
}
