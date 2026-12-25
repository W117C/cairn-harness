// Composer 弹层与附件落盘手柄（从 Composer.tsx 抽出：Composer 曾贴 1200 行帽，I4）。
// 零反向依赖 Composer.tsx；全部可见文案走 STR，零裸中文。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from "react";
import { ArrowUpRight, ChevronRight, FileText, Folder, Image as ImageIcon, Paperclip, Plug, Shield, SquareTerminal } from "lucide-react";
import type { InstalledPluginRecord, PermissionMode, RunAttachmentReference } from "../../../../../src/main/ipc-protocol";
import { toast } from "../toast";
import { classifyDrop } from "../sessions-view";
import { mentionBreadcrumb } from "../mention";
import { DRAFTS_KEY } from "../drafts";
import { STR } from "../strings";
import type { SlashSkill } from "../slash";
import { MODE_LABEL, PermissionMenu } from "./PermissionMenu";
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

/** `/plugin:skill` → 插件名分组；散装技能（无命名空间）不进来。 */
export function groupSkillsByPlugin(skills: readonly SlashSkill[]): Map<string, SlashSkill[]> {
  const byPlugin = new Map<string, SlashSkill[]>();
  for (const s of skills) {
    const raw = s.invoke.trim().replace(/^\/+/, "");
    const colon = raw.indexOf(":");
    if (colon <= 0) continue;
    const prefix = raw.slice(0, colon);
    const list = byPlugin.get(prefix);
    if (list === undefined) byPlugin.set(prefix, [s]);
    else list.push(s);
  }
  return byPlugin;
}

function pluginRowKey(p: InstalledPluginRecord): string {
  return `plugin:${p.scope}:${p.workspace ?? ""}:${p.entryId}`;
}

/** ＋菜单（四行主菜单：添加文件或图片 / 斜杠命令 › / 插件 › / 权限模式 ›）。 */
export function ComposerAttachMenu(props: {
  open: boolean;
  mode: PermissionMode;
  onModeChange: (mode: PermissionMode) => void;
  skills: readonly SlashSkill[];
  commands: readonly SlashSkill[];
  initialSub?: "commands" | "plugins" | "perm" | null;
  onOpenPlugins?: () => void;
  onInsertSkill?: (name: string) => void;
  onClose: () => void;
  onAddToken: (token: "/" | "@") => void;
  onPickFiles?: () => Promise<string[] | null>;
  inWorkspace: (p: string) => boolean;
  addAttachment: (item: AttachmentItem) => void;
  anchorRef?: React.RefObject<HTMLDivElement | null>;
}): React.JSX.Element {
  const [sub, setSub] = useState<"commands" | "plugins" | "perm" | null>(props.initialSub ?? null);
  const [subQuery, setSubQuery] = useState("");
  const [installed, setInstalled] = useState<InstalledPluginRecord[] | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [openDown, setOpenDown] = useState(false);
  const [popStyle, setPopStyle] = useState<CSSProperties>({ minWidth: 224, left: 0, top: "auto", bottom: "calc(100% + 6px)" });
  const [subStyle, setSubStyle] = useState<CSSProperties>({ top: 0, bottom: "auto" });
  const searchRef = useRef<HTMLInputElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!props.open) {
      setSub(null);
      setSubQuery("");
      setPreviewKey(null);
      return;
    }
    if (props.initialSub !== undefined) setSub(props.initialSub);
  }, [props.open, props.initialSub]);

  useEffect(() => {
    // 命令与插件两个子菜单共用一份搜索词：换面就清空，别把插件过滤词带进命令列表。
    setPreviewKey(null);
    setSubQuery("");
  }, [sub]);

  useLayoutEffect(() => {
    if (!props.open || typeof window === "undefined") return;
    const anchor = props.anchorRef?.current;
    if (anchor === null || anchor === undefined) return;
    const slotRect = anchor.getBoundingClientRect();
    const cardEl = anchor.closest<HTMLElement>("[data-composer-card]");
    const below = Math.max(0, Math.floor(window.innerHeight - slotRect.bottom - 8));
    const above = Math.max(0, Math.floor(slotRect.top - 44));
    const isHero = cardEl?.dataset.phase === "hero";
    const down = isHero ? below >= 190 || below >= above : below > above;
    setOpenDown(down);
    setPopStyle(down
      ? { minWidth: 224, left: 0, top: "calc(100% + 10px)", bottom: "auto" }
      : { minWidth: 224, left: 0, top: "auto", bottom: "calc(100% + 10px)" });
  }, [props.open, props.anchorRef]);

  useLayoutEffect(() => {
    if (!props.open || sub === null || typeof window === "undefined") return;
    const menuEl = popRef.current;
    if (menuEl === null) return;
    const r = menuEl.getBoundingClientRect();
    const belowFromTop = Math.max(0, Math.floor(window.innerHeight - r.top - 12));
    const aboveFromBottom = Math.max(0, Math.floor(r.bottom - 44));
    const desired = sub === "plugins" ? 440 : sub === "commands" ? 320 : 176;
    if (belowFromTop >= desired) {
      setSubStyle({ top: 0, bottom: "auto", maxHeight: Math.min(desired, belowFromTop) });
    } else if (aboveFromBottom >= belowFromTop) {
      setSubStyle({ top: "auto", bottom: 0, maxHeight: Math.min(desired, aboveFromBottom) });
    } else {
      // 上下都不够 desired 时把子菜单上移到窗口内留 12px 边距，列表内部滚动。
      const maxH = Math.max(160, Math.min(desired, window.innerHeight - 56));
      const shiftUp = Math.min(Math.max(0, r.top - 44), Math.max(0, r.top + maxH - (window.innerHeight - 12)));
      setSubStyle({ top: -Math.round(shiftUp), bottom: "auto", maxHeight: maxH });
    }
  }, [props.open, sub, openDown]);

  useEffect(() => {
    if (!props.open || sub !== "plugins") return;
    const frame = requestAnimationFrame(() => { searchRef.current?.focus({ preventScroll: true }); });
    if (installed !== null) return () => cancelAnimationFrame(frame);
    if (typeof window === "undefined" || typeof window.agent?.pluginsInstalled !== "function") {
      setInstalled([]);
      return () => cancelAnimationFrame(frame);
    }
    let alive = true;
    void window.agent.pluginsInstalled().then(
      (list) => { if (alive) setInstalled(list); },
      () => { if (alive) setInstalled([]); },
    );
    return () => { alive = false; cancelAnimationFrame(frame); };
  }, [props.open, sub, installed]);

  const q = subQuery.trim().toLowerCase();
  const byPlugin = useMemo(() => groupSkillsByPlugin(props.skills), [props.skills]);
  const matchedPlugins = useMemo(
    () => (installed ?? []).filter((p) => {
      if (q === "") return true;
      if (p.manifestName.toLowerCase().includes(q) || p.entryId.toLowerCase().includes(q)) return true;
      const skills = byPlugin.get(p.manifestName) ?? byPlugin.get(p.entryId) ?? [];
      return skills.some((s) => s.invoke.toLowerCase().includes(q) || s.description.toLowerCase().includes(q));
    }),
    [installed, q, byPlugin],
  );
  const pluginRows = useMemo(
    () => matchedPlugins.map((plugin) => ({
      plugin,
      skills: byPlugin.get(plugin.manifestName) ?? byPlugin.get(plugin.entryId) ?? [],
    })),
    [matchedPlugins, byPlugin],
  );
  const commandRows = useMemo(
    () => props.commands.filter((c) => q === "" || c.invoke.toLowerCase().includes(q) || c.description.toLowerCase().includes(q)),
    [props.commands, q],
  );
  const activePreview = useMemo(() => {
    if (previewKey === null) return null;
    for (const row of pluginRows) {
      if (pluginRowKey(row.plugin) === previewKey && row.skills.length > 0) {
        return { kind: "plugin" as const, plugin: row.plugin, skills: row.skills };
      }
    }
    return null;
  }, [previewKey, pluginRows]);
  const pickSkill = (skill: SlashSkill, name: string): void => {
    if (props.onInsertSkill !== undefined) props.onInsertSkill(name);
    else props.onAddToken("/");
    props.onClose();
  };

  return (
    <Popover open={props.open} up={!openDown} role="menu" className="plus-menu" style={popStyle}>
      <div className="plus-menu-inner" ref={popRef}>
      {props.onPickFiles !== undefined && (
        <button
          type="button"
          className="menu-item plus-item"
          role="menuitem"
          onPointerEnter={() => setSub(null)}
          onClick={() => {
            props.onClose();
            void props.onPickFiles?.().then((files) => {
              if (files === null || files.length === 0) return;
              for (const p of files) props.addAttachment({ path: p, kind: "file", explicit: true, outside: !props.inWorkspace(p) });
            }, () => undefined);
          }}
        >
          <span className="mi-ico" aria-hidden="true"><Paperclip size={15} /></span>
          <span className="plus-label">{STR.composer.attachFilesOrPhotos}</span>
        </button>
      )}
      <button
        type="button"
        className={"menu-item plus-item" + (sub === "commands" ? " active" : "")}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={sub === "commands"}
        onPointerEnter={() => setSub("commands")}
        onClick={() => setSub((cur) => (cur === "commands" ? null : "commands"))}
      >
        <span className="mi-ico" aria-hidden="true"><SquareTerminal size={15} /></span>
        <span className="plus-label">{STR.composer.slashCommands}</span>
        <span className="ac-chev" aria-hidden="true"><ChevronRight size={13} /></span>
      </button>
      <button
        type="button"
        className={"menu-item plus-item" + (sub === "plugins" ? " active" : "")}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={sub === "plugins"}
        onPointerEnter={() => setSub("plugins")}
        onClick={() => setSub((cur) => (cur === "plugins" ? null : "plugins"))}
      >
        <span className="mi-ico" aria-hidden="true"><Plug size={15} /></span>
        <span className="plus-label">{STR.composer.plugins}</span>
        <span className="ac-chev" aria-hidden="true"><ChevronRight size={13} /></span>
      </button>
      <button
        type="button"
        className={"menu-item plus-item" + (sub === "perm" ? " active" : "")}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={sub === "perm"}
        onPointerEnter={() => setSub("perm")}
        onClick={() => setSub((cur) => (cur === "perm" ? null : "perm"))}
      >
        <span className="mi-ico" aria-hidden="true"><Shield size={15} /></span>
        <span className="plus-label">{STR.composer.permissionMode}</span>
        <span className="sub">{MODE_LABEL[props.mode].label}</span>
        <span className="ac-chev" aria-hidden="true"><ChevronRight size={13} /></span>
      </button>

      {props.open && sub === "plugins" && (
        <div className="plus-sub plus-plugins-pop" role="menu" aria-label={STR.composer.plugins} style={subStyle} onPointerLeave={() => setPreviewKey(null)}>
          <input
            ref={searchRef}
            className="plus-sub-search"
            aria-label={STR.composer.searchPlugins}
            placeholder={STR.composer.searchPlugins}
            value={subQuery}
            onChange={(e) => setSubQuery(e.target.value)}
          />
          <div className="plus-plugin-list">
            {pluginRows.map(({ plugin: p, skills }) => {
              const metaParts = [
                p.scope === "project" ? STR.composer.pluginScopeWorkspace : STR.composer.pluginScopeUser,
                p.version,
                !p.enabled ? STR.composer.pluginDisabled : null,
              ].filter((x): x is string => x !== null && x !== "");
              const key = pluginRowKey(p);
              const subtitle = skills.length > 0
                ? STR.composer.pluginSkillsCount.replace("{n}", String(skills.length))
                : metaParts.join(" · ");
              return (
                <button
                  key={key}
                  type="button"
                  className={"menu-item plus-plugin-row" + (subtitle !== "" ? " has-desc" : "") + (!p.enabled ? " dim" : "") + (previewKey === key ? " on" : "")}
                  role="menuitem"
                  aria-haspopup={skills.length > 0 ? "menu" : undefined}
                  aria-expanded={skills.length > 0 ? previewKey === key : undefined}
                  onPointerEnter={() => { if (skills.length > 0) setPreviewKey(key); }}
                  onFocus={() => { if (skills.length > 0) setPreviewKey(key); }}
                  onClick={() => {
                    if (skills.length > 0) setPreviewKey(key);
                    else { props.onOpenPlugins?.(); props.onClose(); }
                  }}
                >
                  <span className="mi-ico" aria-hidden="true"><Plug size={15} /></span>
                  <span className="plus-plugin-text">
                    <span className="plus-plugin-name">{p.manifestName}</span>
                    {subtitle !== "" && <span className="plus-plugin-desc">{subtitle}</span>}
                  </span>
                  {skills.length > 0 && <span className="ac-chev" aria-hidden="true"><ChevronRight size={13} /></span>}
                </button>
              );
            })}
            {installed === null && (
              <div className="menu-note">{STR.common.loading}</div>
            )}
            {installed !== null && pluginRows.length === 0 && (
              <div className="menu-note">{STR.composer.noPluginsFound}</div>
            )}
          </div>
          {activePreview !== null && (
            <div className="plus-plugin-preview" role="group" aria-label={activePreview.plugin.manifestName}>
              {activePreview.skills.map((s) => {
                const skillName = s.invoke.trim().replace(/^\/+/, "");
                if (skillName === "") return null;
                return (
                  <button
                    key={skillName}
                    type="button"
                    className="plus-plugin-preview-item"
                    role="menuitem"
                    onClick={() => pickSkill(s, skillName)}
                  >
                    <span className="plus-plugin-preview-name">{skillName}</span>
                    {s.description.trim() !== "" && <span className="plus-plugin-preview-desc">{s.description}</span>}
                  </button>
                );
              })}
            </div>
          )}
          {props.onOpenPlugins !== undefined && (
            <>
              <div className="menu-sep" role="separator" />
              <button
                type="button"
                className="menu-item plus-item"
                role="menuitem"
                onClick={() => { props.onOpenPlugins?.(); props.onClose(); }}
              >
                <span className="mi-ico" aria-hidden="true"><Plug size={15} /></span>
                <span className="plus-label">{STR.composer.managePlugins}</span>
                <span className="ac-chev" aria-hidden="true"><ArrowUpRight size={13} /></span>
              </button>
            </>
          )}
        </div>
      )}

      {props.open && sub === "commands" && (
        <div className="plus-sub plus-commands-pop" role="menu" aria-label={STR.composer.slashCommands} style={subStyle}>
          <input
            className="plus-sub-search"
            aria-label={STR.composer.searchCommands}
            placeholder={STR.composer.searchCommands}
            value={subQuery}
            onChange={(e) => setSubQuery(e.target.value)}
          />
          <div className="plus-plugin-list">
            {commandRows.map((c) => (
              <button
                key={c.invoke}
                type="button"
                className="menu-item plus-plugin-row"
                role="menuitem"
                onClick={() => pickSkill(c, c.invoke.trim().replace(/^\/+/, ""))}
              >
                <span className="mi-ico" aria-hidden="true"><SquareTerminal size={15} /></span>
                <span className="plus-plugin-text">
                  <span className="plus-plugin-name">{c.invoke}</span>
                  {c.description !== "" && <span className="plus-plugin-desc">{c.description}</span>}
                </span>
              </button>
            ))}
            {commandRows.length === 0 && <div className="menu-note">{STR.composer.noCommandsFound}</div>}
          </div>
        </div>
      )}

      {props.open && sub === "perm" && (
        <div className="plus-sub plus-perm-pop" role="menu" aria-label={STR.composer.permissionMode} style={subStyle}>
          <PermissionMenu mode={props.mode} onModeChange={props.onModeChange} onClose={props.onClose} />
        </div>
      )}
      </div>
    </Popover>
  );
}
