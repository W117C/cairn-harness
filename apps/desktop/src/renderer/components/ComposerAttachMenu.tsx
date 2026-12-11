// 第 1109 页：Composer 的＋附件菜单从 1130 行主体拆出（触发器/外点/键盘仍由 Composer 持有）。
// 菜单只负责四入口与最近文件子列表；选择器回调、添加动作由 Composer 注入。
import { ChevronRight, FileText, Image as ImageIcon } from "lucide-react";
import { Popover } from "./Popover";
import { useStrings } from "../state/locale";
import { baseNameOf, fileIconKind } from "./composer-helpers";

export function ComposerAttachMenu(props: {
  open: boolean;
  onClose: () => void;
  onPickFiles?: () => Promise<string[] | null>;
  onPickDirectory?: () => Promise<string | null>;
  onPaste: () => void;
  recentRefs: readonly string[];
  recentOpen: boolean;
  onToggleRecent: () => void;
  onAddFile: (path: string) => void;
  onAddDirectory: (path: string) => void;
}): React.JSX.Element {
  const strings = useStrings();
  return (
    <Popover open={props.open} up role="menu" style={{ minWidth: 270 }}>
      {props.onPickFiles !== undefined && (
        <button
          className="menu-item"
          role="menuitem"
          onClick={() => {
            props.onClose();
            void props.onPickFiles?.().then((files) => {
              if (files === null || files.length === 0) return;
              for (const p of files) props.onAddFile(p);
            }, () => undefined);
          }}
        >
          <span>{strings.composer.attachUpload}</span>
        </button>
      )}
      {props.onPickDirectory !== undefined && (
        <button
          className="menu-item"
          role="menuitem"
          onClick={() => {
            props.onClose();
            void props.onPickDirectory?.().then((dir) => {
              if (dir !== null && dir !== "") props.onAddDirectory(dir);
            }, () => undefined);
          }}
        >
          <span>{strings.composer.attachFolder}</span><span className="sub">{strings.composer.attachFolderSub}</span>
        </button>
      )}
      {/* 2026-12-06（第二批第 2 项）：「粘贴截图」菜单项已删——⌘V 仍可用，
          它是同一通道的手动入口，摆在这里只是把菜单撑长；说明改放「+」的悬停提示。
          「引用最近文件」为 0 时**整条隐藏**，不再摆一条点不动的禁用项。 */}
      {props.recentRefs.length > 0 && (
        <button
          className="menu-item"
          role="menuitem"
          onClick={props.onToggleRecent}
        >
          <span>{strings.composer.attachRecent}</span>
          <span className="sub">{String(props.recentRefs.length)}</span>
          <span className="ac-chev" aria-hidden="true"><ChevronRight size={11} /></span>
        </button>
      )}
      {props.recentOpen && props.recentRefs.map((p) => (
        <button
          key={p}
          className="menu-item ac-recent"
          role="menuitem"
          title={p}
          onClick={() => props.onAddFile(p)}
        >
          <span className="mi-ico" aria-hidden="true">{fileIconKind(p) === "image" ? <ImageIcon size={12} /> : <FileText size={12} />}</span>
          <span>{baseNameOf(p)}</span>
        </button>
      ))}
    </Popover>
  );
}
