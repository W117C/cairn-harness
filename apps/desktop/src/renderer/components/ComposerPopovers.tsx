// Composer 弹层与附件落盘手柄（从 Composer.tsx 抽出：Composer 曾贴 1200 行帽，I4）。
// 零反向依赖 Composer.tsx；全部可见文案走 STR，零裸中文。
import type { DragEvent } from "react";
import { ChevronRight, FileText, Folder, Image as ImageIcon } from "lucide-react";
import type { RunAttachmentReference } from "../../../../../src/main/ipc-protocol";
import { toast } from "../toast";
import { classifyDrop } from "../sessions-view";
import { mentionBreadcrumb } from "../mention";
import { DRAFTS_KEY } from "../drafts";
import { STR } from "../strings";
import { Popover } from "./Popover";
import { baseNameOf, fileIconKind, filePathOf } from "./composer-helpers";

/** 渲染层附件条目：RunAttachmentReference + 展示字段（size 拿不到不显；outside = 项目外挂盾牌）。
 *  发送前经 stripRenderFields 剥回 RunAttachmentReference 形状——主进程协议面不动。 */
export interface AttachmentItem extends RunAttachmentReference {
  size?: number;
  outside?: boolean;
}

/** 发送前剥离渲染字段（判卷锚：onSend 仍收 RunAttachmentReference 形状）。 */
export function stripRenderFields(list: readonly AttachmentItem[]): RunAttachmentReference[] {
  return list.map((a) => ({ path: a.path, kind: a.kind, explicit: a.explicit }));
}

export interface MentionHit {
  path: string;
  kind: "file" | "directory";
}

export interface MentionState {
  start: number;
  query: string;
  hits: MentionHit[] | null;
  note?: string;
  truncated?: boolean;
  active: number;
}

// 草稿持久化（2026-10-18）：localStorage 在渲染层已有先例（侧栏宽度/浏览器白名单）。
// 只存文本草稿；附件不落盘（路径可能失效，不能让下次启动带着一堆已删除的文件）。
let storedDraftsCache: Map<string, string> | null = null;

export function storedDrafts(): Map<string, string> {
  if (storedDraftsCache !== null) return storedDraftsCache;
  storedDraftsCache = new Map();
  if (typeof window === "undefined") return storedDraftsCache;
  try {
    const raw = window.localStorage.getItem(DRAFTS_KEY);
    const obj: unknown = raw === null ? null : JSON.parse(raw);
    if (obj !== null && typeof obj === "object") {
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        if (typeof v === "string") storedDraftsCache.set(k, v);
      }
    }
  } catch { /* 坏数据当没有 */ }
  return storedDraftsCache;
}

/** ⌘V 粘贴素材（P2-3）：File 有 pathForFile（Finder 复制）→ 直落附件；否则（截图 blob）→ saveTempFile。
 *  失败 fail-visible（提示行）；文本粘贴不劫持（clipboardData.files 为空直接放行）。 */
export function attachFilesFromInput(
  files: readonly File[],
  deps: {
    inWorkspace: (p: string) => boolean;
    addAttachment: (item: AttachmentItem) => void;
    onError: (message: string) => void;
  },
): void {
  for (const f of files) {
    const p = filePathOf(f);
    if (p !== null) {
      deps.addAttachment({ path: p, kind: "file", explicit: true, outside: !deps.inWorkspace(p), ...(Number.isFinite(f.size) ? { size: f.size } : {}) });
      continue;
    }
    void f.arrayBuffer()
      .then((buf) => window.agent.saveTempFile({ name: f.name !== "" ? f.name : "paste.png", bytes: new Uint8Array(buf) }))
      .then((r) => {
        if (r.ok && r.path !== undefined) {
          deps.addAttachment({ path: r.path, kind: "file", explicit: true, outside: !deps.inWorkspace(r.path), ...(Number.isFinite(f.size) && f.size > 0 ? { size: f.size } : {}) });
        } else {
          deps.onError(STR.composer.pasteFail.replace("{reason}", r.error ?? STR.composer.pasteEmpty));
        }
      })
      .catch((err: unknown) => {
        deps.onError(STR.composer.pasteFail.replace("{reason}", err instanceof Error ? err.message : String(err)));
      });
  }
}

/** ＋菜单「粘贴截图（⌘V）」：读系统剪贴板图像 → 临时文件 → 附件。空/被拒 = 提示，不静默。 */
export function pasteImagesFromClipboard(deps: {
  inWorkspace: (p: string) => boolean;
  addAttachment: (item: AttachmentItem) => void;
}): void {
  const clip: Clipboard | undefined = navigator.clipboard;
  if (clip === undefined || typeof clip.read !== "function") {
    toast(STR.composer.pasteEmpty);
    return;
  }
  void clip.read().then(async (items) => {
    const blobs: Blob[] = [];
    for (const it of items) {
      const type = it.types.find((t) => t.startsWith("image/"));
      if (type === undefined) continue;
      blobs.push(await it.getType(type));
    }
    if (blobs.length === 0) { toast(STR.composer.pasteEmpty); return; }
    for (const blob of blobs) {
      const name = blob.type === "image/jpeg" ? "paste.jpg" : blob.type === "image/png" ? "paste.png" : "paste.bin";
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const r = await window.agent.saveTempFile({ name, bytes });
      if (r.ok && r.path !== undefined) {
        deps.addAttachment({ path: r.path, kind: "file", explicit: true, outside: !deps.inWorkspace(r.path), ...(blob.size > 0 ? { size: blob.size } : {}) });
      } else {
        toast.error(STR.composer.pasteFail.replace("{reason}", r.error ?? STR.composer.pasteEmpty));
      }
    }
  }).catch(() => { toast(STR.composer.pasteEmpty); }); // 无内容 / 拒授权同口径（fail-visible）
}

/** P2-4 拖拽分流（复用 classifyDrop）：文件按项目内外分桶；
 *  目录 = 项目内落目录附件、项目外只提示（不自动加为项目，避免误触——加项目走侧栏/窗口投放）。 */
export function attachFromDropEvent(
  e: DragEvent<HTMLDivElement>,
  deps: {
    wsPath: string | null;
    inWorkspace: (p: string) => boolean;
    addAttachment: (item: AttachmentItem) => void;
  },
): void {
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
  if (hinted) toast(STR.composer.dropDirHint);
}

/** @引用（P2-4）：扁平模糊搜索；相对路径带面包屑灰字；选中文件=落 chip，选中目录=定范围再搜 */
export function ComposerMentionMenu(props: {
  mention: MentionState;
  list: readonly MentionHit[];
  onChoose: (hit: MentionHit) => void;
  onHover: (index: number) => void;
}): React.JSX.Element {
  const { mention, list } = props;
  return (
    <div className="mention-menu pop show" role="listbox" aria-label={STR.composer.mentionAria}>
      {mention.hits === null && <div className="menu-note">{STR.common.loading}</div>}
      {mention.hits !== null && list.length === 0 && (
        <div className="menu-note">{mention.note ?? STR.composer.mentionEmpty}</div>
      )}
      {list.map((hit, i) => {
        const crumb = mentionBreadcrumb(hit.path);
        return (
          <button
            key={`${hit.kind}:${hit.path}`}
            className={"menu-item" + (i === mention.active ? " on" : "")}
            role="option"
            aria-selected={i === mention.active}
            onMouseDown={(e) => { e.preventDefault(); props.onChoose(hit); }}
            onMouseEnter={() => { props.onHover(i); }}
          >
            <span className="mi-ico" aria-hidden="true">{hit.kind === "directory" ? <Folder size={12} /> : <FileText size={12} />}</span>
            <span>{crumb.name}{hit.kind === "directory" ? "/" : ""}</span>
            <span className="sub">{crumb.dir}</span>
          </button>
        );
      })}
      {mention.hits !== null && list.length > 0 && mention.note !== undefined && (
        <div className="menu-note">{mention.note}</div>
      )}
      {/* 无结果时不摆「↑↓ 选择 · ⏎ 引用」——没有可选项的按键说明是误导。 */}
      {list.length > 0 && <div className="menu-note">{STR.composer.mentionNav}</div>}
    </div>
  );
}

/** ＋附件菜单内容（四入口零路径手输——上传文件…/添加文件夹…/粘贴截图（⌘V）/引用最近文件）。 */
export function ComposerAttachMenu(props: {
  open: boolean;
  showSkillsEntry: boolean;
  recentRefs: readonly string[];
  recentOpen: boolean;
  onToggleRecent: () => void;
  onClose: () => void;
  onAddToken: (token: "/" | "@") => void;
  onPickFiles?: () => Promise<string[] | null>;
  onPickDirectory?: () => Promise<string | null>;
  onPasteClipboard: () => void;
  inWorkspace: (p: string) => boolean;
  addAttachment: (item: AttachmentItem) => void;
}): React.JSX.Element {
  return (
    <Popover open={props.open} up role="menu" style={{ minWidth: 270 }}>
      <div className="pop-label">{STR.composer.attachLabel}</div>
      {props.onPickFiles !== undefined && (
        <button
          className="menu-item"
          role="menuitem"
          onClick={() => {
            props.onClose();
            void props.onPickFiles?.().then((files) => {
              if (files === null || files.length === 0) return;
              for (const p of files) props.addAttachment({ path: p, kind: "file", explicit: true, outside: !props.inWorkspace(p) });
            }, () => undefined);
          }}
        >
          <span>{STR.composer.attachUpload}</span><span className="sub">{STR.composer.attachUploadSub}</span>
        </button>
      )}
      <button className="menu-item" role="menuitem" onClick={() => props.onAddToken("@")}>{STR.composer.reference}<span className="sub">@</span></button>
      {props.showSkillsEntry && <button className="menu-item" role="menuitem" onClick={() => props.onAddToken("/")}>{STR.composer.skills}<span className="sub">/</span></button>}
      {props.onPickDirectory !== undefined && (
        <button
          className="menu-item"
          role="menuitem"
          onClick={() => {
            props.onClose();
            void props.onPickDirectory?.().then((dir) => {
              if (dir !== null && dir !== "") {
                props.addAttachment({ path: dir, kind: "directory", explicit: true });
              }
            }, () => undefined);
          }}
        >
          <span>{STR.composer.attachFolder}</span><span className="sub">{STR.composer.attachFolderSub}</span>
        </button>
      )}
      <button
        className="menu-item"
        role="menuitem"
        onClick={() => { props.onClose(); props.onPasteClipboard(); }}
      >
        <span>{STR.composer.attachPaste}</span><span className="sub">{STR.composer.attachPasteSub}</span>
      </button>
      {/* 引用最近文件：本会话已引用历史（空 = disabled + tooltip 说明，不摆空壳）。 */}
      <button
        className="menu-item"
        role="menuitem"
        disabled={props.recentRefs.length === 0}
        title={props.recentRefs.length === 0 ? STR.composer.attachRecentEmpty : undefined}
        onClick={props.onToggleRecent}
      >
        <span>{STR.composer.attachRecent}</span>
        <span className="sub">{String(props.recentRefs.length)}</span>
        <span className="ac-chev" aria-hidden="true"><ChevronRight size={11} /></span>
      </button>
      {props.recentOpen && props.recentRefs.map((p) => (
        <button
          key={p}
          className="menu-item ac-recent"
          role="menuitem"
          title={p}
          onClick={() => { props.addAttachment({ path: p, kind: "file", explicit: true, outside: !props.inWorkspace(p) }); }}
        >
          <span className="mi-ico" aria-hidden="true">{fileIconKind(p) === "image" ? <ImageIcon size={12} /> : <FileText size={12} />}</span>
          <span>{baseNameOf(p)}</span>
        </button>
      ))}
    </Popover>
  );
}
