import { useCallback, useRef, useState, type ReactNode } from "react";
import { Wrench } from "lucide-react";
import { Popover, usePopoverDismiss } from "../Popover";
import { useStrings } from "../../state/locale";
import { ComposerDeveloperTools } from "./ComposerDeveloperTools";

export interface ComposerDeveloperToolsMenuProps {
  /** 2026-12-06：任务模式分段与权限芯片已并入权限弹层；文件夹引用只留「+」菜单。
   *  这里只剩工作树，扳手本体第二批处理。 */
  worktree: ReactNode;
  onOpen?: () => void;
}

export function ComposerDeveloperToolsMenu(props: ComposerDeveloperToolsMenuProps): React.JSX.Element {
  const STR = useStrings();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  usePopoverDismiss(open, close, wrapRef, triggerRef);
  return (
    <div className="composer-tools-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="attach-btn"
        title={STR.composer.developerToolsAria}
        aria-label={STR.composer.developerToolsAria}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) props.onOpen?.();
        }}
      >
        <Wrench size={13} aria-hidden="true" />
      </button>
      <Popover open={open} up className="composer-tools-pop">
        <ComposerDeveloperTools worktree={props.worktree} />
      </Popover>
    </div>
  );
}