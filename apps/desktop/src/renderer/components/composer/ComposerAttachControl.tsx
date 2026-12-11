// 第 1312 页：＋菜单（「添加引用」）的触发器从 Composer 拆出（开合真相、外点/Esc、键盘导航仍在 Composer）。
// ref 透传到外层 div：usePopoverDismiss / useMenuKeyboard 拿的仍是这一枚包裹节点。
import { forwardRef } from "react";
import type { KeyboardEventHandler } from "react";
import { Plus } from "lucide-react";
import { ComposerAttachMenu } from "../ComposerAttachMenu";
import { useStrings } from "../../state/locale";

export interface ComposerAttachControlProps {
  /** 菜单开着（真相在 Composer 的浮层槽）。 */
  open: boolean;
  disabled: boolean;
  /** 触发钮：切一次开合。 */
  onToggle: () => void;
  /** 菜单收口（选完一项 / Esc / 外点）。 */
  onClose: () => void;
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
  onPaste: () => void;
  recentRefs: readonly string[];
  recentOpen: boolean;
  onToggleRecent: () => void;
  onAddFile: (path: string) => void;
  onAddDirectory: (path: string) => void;
  onPickFiles?: () => Promise<string[] | null>;
  onPickDirectory?: () => Promise<string | null>;
}

export const ComposerAttachControl = forwardRef<HTMLDivElement, ComposerAttachControlProps>(function ComposerAttachControl(
  { open, disabled, onToggle, onClose, onKeyDown, onPaste, recentRefs, recentOpen, onToggleRecent, onAddFile, onAddDirectory, onPickFiles, onPickDirectory },
  ref,
): React.JSX.Element {
  const STR = useStrings();
  return (
    <div style={{ position: "relative" }} ref={ref} onKeyDown={onKeyDown}>
      <button
        className="attach-btn"
        title={STR.composer.attachTitle}
        aria-label={STR.composer.attachTitle}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={onToggle}
      ><Plus size={13} /></button>
      <ComposerAttachMenu
        open={open}
        onClose={onClose}
        {...(onPickFiles !== undefined ? { onPickFiles } : {})}
        {...(onPickDirectory !== undefined ? { onPickDirectory } : {})}
        onPaste={onPaste}
        recentRefs={recentRefs}
        recentOpen={recentOpen}
        onToggleRecent={onToggleRecent}
        onAddFile={onAddFile}
        onAddDirectory={onAddDirectory}
      />
    </div>
  );
});
