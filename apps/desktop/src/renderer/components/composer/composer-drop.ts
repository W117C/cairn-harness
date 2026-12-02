// 第 1312 页：输入卡的拖放手势从 Composer 拆出（高亮态、附件桶、提示行仍归 Composer）。
// 本模块只产手势：拿到 DataTransfer 后按既有口径分流，再把结果交回注入的 addAttachment。
// 分流口径（复用 classifyDrop）：项目内文件/目录=附件（无盾牌）、项目外文件=附件+盾牌、
// 项目外目录=提示（不自动加为项目，避免误触——加项目走侧栏/窗口投放）。
import type { DragEvent } from "react";
import { classifyDrop } from "../../sessions-view";
import { filePathOf } from "../composer-helpers";
import type { AttachmentItem } from "../ComposerAttachments";

export interface ComposerDropDeps {
  /** 当前高亮态（Composer 持有）：已经在高亮就不再重复置位。 */
  dragging: boolean;
  setDragging: (dragging: boolean) => void;
  /** 当前工作区绝对路径（判定项目内外；未选项目 = null）。 */
  wsPath: string | null;
  /** 与历史附件芯片同一口径（macOS /tmp 与 /private/tmp 是同一处）。 */
  inWorkspace: (path: string) => boolean;
  addAttachment: (item: AttachmentItem) => void;
  /** 项目外目录：只提示，不自动加为项目。 */
  onDirectoryOutside: () => void;
}

export interface ComposerDropHandlers {
  onDragOver: (e: DragEvent<HTMLDivElement>) => void;
  onDragLeave: (e: DragEvent<HTMLDivElement>) => void;
  onDrop: (e: DragEvent<HTMLDivElement>) => void;
}

/** 输入卡的三个拖放处理器（拖入高亮 / 离开清高亮 / 放下分流）。 */
export function composerDropHandlers(deps: ComposerDropDeps): ComposerDropHandlers {
  return {
    onDragOver: (e) => {
      if (Array.from(e.dataTransfer.types).includes("Files")) {
        e.preventDefault();
        if (!deps.dragging) deps.setDragging(true);
      }
    },
    onDragLeave: (e) => {
      // 只有真正离开卡片才清高亮（在子元素之间移动会反复触发 leave）
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) deps.setDragging(false);
    },
    onDrop: (e) => {
      e.preventDefault();
      deps.setDragging(false);
      // P2-4 分流（复用 classifyDrop）：文件按项目内外分桶；
      // 目录 = 项目内落目录附件、项目外只提示（不自动加为项目，避免误触——加项目走侧栏/窗口投放）。
      const dtItems = Array.from(e.dataTransfer.items ?? []);
      const entries: { path: string; isDirectory: boolean; size: number }[] = [];
      const files = Array.from(e.dataTransfer.files);
      for (let i = 0; i < files.length; i++) {
        const f = files[i]!;
        const p = filePathOf(f);
        if (p === null) continue;
        const entry = dtItems[i]?.webkitGetAsEntry?.() ?? null;
        entries.push({ path: p, isDirectory: entry?.isDirectory === true, size: f.size });
      }
      if (entries.length === 0) return;
      const fileEntries = entries.filter((en) => !en.isDirectory);
      const { outside } = classifyDrop(
        fileEntries.map((en) => ({ path: en.path, isDirectory: false })),
        deps.wsPath !== null ? [deps.wsPath] : [],
      );
      // 无项目（范围空）时 classifyDrop 全落 outside——但"项目外"无从谈起，不挂盾牌。
      const outsideSet = new Set(deps.wsPath === null ? [] : outside);
      let hinted = false;
      for (const en of entries) {
        if (en.isDirectory && !deps.inWorkspace(en.path)) { hinted = true; continue; }
        deps.addAttachment({
          path: en.path,
          kind: en.isDirectory ? "directory" : "file",
          explicit: true,
          ...(!en.isDirectory ? { outside: outsideSet.has(en.path) } : {}),
          ...(Number.isFinite(en.size) && en.size > 0 && !en.isDirectory ? { size: en.size } : {}),
        });
      }
      if (hinted) deps.onDirectoryOutside();
    },
  };
}
