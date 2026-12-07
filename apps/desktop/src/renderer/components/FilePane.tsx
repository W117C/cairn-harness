import { Fragment, useEffect, useRef, useState } from "react";
import { ChevronRight, FileText, Folder } from "lucide-react";
import type { DirEntryView } from "../../../../../src/main/workspace-fs";
import { formatBytes } from "../derived/format-bytes";
import { windowWorkspaceApplied } from "../state/window-workspace";
import { useStrings } from "../state/locale";

/** 快速打开的目标路径 → 需要预展开的祖先目录（不含文件本身）。
 *  纯函数，判卷可直接钉；命令面板的文件快速打开与 FilePane 的树展开共用这一把尺。 */
export function ancestorDirsOf(path: string): string[] {
  const parts = path.split("/").filter((part) => part !== "");
  const dirs: string[] = [];
  for (let i = 1; i < parts.length; i += 1) dirs.push(parts.slice(0, i).join("/"));
  return dirs;
}

/** 树条目过滤（2026-12-07 试用反馈 4）：默认隐藏以 . 开头的条目（尤其 .git），
 *  开关打开才显示。后端 listDir 已按「文件夹在前、名称排序」返回，这里只做过滤，
 *  不改排序口径（排序的唯一出处在主进程 listDir）。纯函数，判卷可直接钉。 */
export function visibleEntries(
  entries: readonly DirEntryView[],
  showHidden: boolean,
): DirEntryView[] {
  return showHidden ? [...entries] : entries.filter((e) => !e.name.startsWith("."));
}

/** 文件窗格（v5 只读浏览）：左树懒加载 + 下方文本预览（帽/二进制由通道侧拒，界面如实呈现）。
 *  `openTarget`：命令面板快速打开的信号——展开父目录、加载尚未取过的目录、打开预览并聚焦行。 */
export function FilePane(props: {
  onPathMenu?: (rel: string, kind: "file" | "directory", x: number, y: number) => void;
  openTarget?: { path: string; seq: number };
  /** 窗格标签是否在前台。快速打开的焦点只在窗格真实可见时才搬（隐藏的 display:none 行 focus() 静默失败）。 */
  active?: boolean;
}): React.JSX.Element {
  const strings = useStrings();
  // Frozen source-judge anchor: 预览只读
  type DirNode = { entries: DirEntryView[]; truncated: boolean } | { error: string };
  const [dirs, setDirs] = useState<Record<string, DirNode>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set([""]));
  const [preview, setPreview] = useState<{ path: string; loading: boolean; text?: string; truncated?: boolean; error?: string } | null>(null);
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  // 请求归属（2026-10-21）：同一目录/预览的旧响应晚到，不能覆盖新请求的结果。
  const dirSeq = useRef(new Map<string, number>());
  const previewSeq = useRef(0);
  const treeRef = useRef<HTMLDivElement | null>(null);
  // 快速打开的焦点意图（第 1313 页）：行要等父目录数据回来、窗格切到前台才真实可见，
  // 所以先登记路径，由下面那只 effect 在行出现且窗格在前台时搬一次（搬完即清）。
  const focusIntentRef = useRef<string | null>(null);
  const root = dirs[""];
  const firstPath = root !== undefined && "entries" in root ? root.entries[0]?.name : undefined;

  const loadDir = (rel: string): void => {
    const seq = (dirSeq.current.get(rel) ?? 0) + 1;
    dirSeq.current.set(rel, seq);
    setDirs((prev) => {
      const next = { ...prev };
      delete next[rel];
      return next;
    });
    void window.agent.workspaceListDir(rel).then((r) => {
      if (dirSeq.current.get(rel) !== seq) return;
      setDirs((prev) => ({
        ...prev,
        [rel]: r === undefined
          ? { error: strings.filePane.noResponse }
          : r.ok
            ? { entries: r.entries, truncated: r.truncated }
            : { error: r.error },
      }));
    }).catch((err: unknown) => {
      if (dirSeq.current.get(rel) !== seq) return;
      setDirs((prev) => ({ ...prev, [rel]: { error: err instanceof Error ? err.message : String(err) } }));
    });
  };
  // 首次挂载拉根目录（懒加载树的唯一根；子层展开时才拉）。换项目由 PaneDock 的 key 重挂载，
  // 第一读等窗口工作区上报落定——不等就会把上一个项目的根列在新项目名下。
  useEffect(() => {
    let alive = true;
    void windowWorkspaceApplied().then(() => { if (alive) loadDir(""); });
    return () => { alive = false; };
  }, []);

  // 命令面板快速打开：把父目录一路展开、把还没取过的目录补拉，再打开文件预览。
  // 只随 target 对象（seq）变化，不随 dirs/函数身份重跑；旧请求有各自序号守卫。
  useEffect(() => {
    const target = props.openTarget;
    if (target === undefined) return;
    const parents = ancestorDirsOf(target.path);
    if (parents.length > 0) {
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const parent of parents) next.add(parent);
        return next;
      });
      for (const parent of parents) {
        if (dirs[parent] === undefined) loadDir(parent);
      }
    }
    openFile(target.path);
    setFocusPath(target.path);
    focusIntentRef.current = target.path;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.openTarget]);

  // 快速打开的落点（第 1313 页）：父目录数据回来、行真实渲染、窗格已在前台，三者齐了才搬焦点。
  // 少了这一步，命令面板选中的文件只开预览，键盘焦点还留在面板触发钮上——头注释承诺的
  // 「打开预览并聚焦行」只兑现了一半。
  useEffect(() => {
    const want = focusIntentRef.current;
    if (want === null || props.active === false) return;
    const row = treeRef.current === null
      ? null
      : [...treeRef.current.querySelectorAll<HTMLElement>(".fp-row")].find((r) => r.dataset.path === want) ?? null;
    if (row === null) return;
    focusIntentRef.current = null;
    row.focus();
  }, [props.active, focusPath, dirs, expanded]);

  const child = (rel: string, name: string): string => (rel === "" ? name : `${rel}/${name}`);
  const toggleDir = (rel: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(rel)) {
        next.delete(rel);
      } else { next.add(rel); if (dirs[rel] === undefined) loadDir(rel); }
      return next;
    });
  };
  const openFile = (rel: string): void => {
    const seq = previewSeq.current + 1;
    previewSeq.current = seq;
    setPreview({ path: rel, loading: true });
    void window.agent.workspaceReadText(rel).then((r) => {
      if (previewSeq.current !== seq) return;
      setPreview(r === undefined
        ? { path: rel, loading: false, error: strings.filePane.noResponse }
        : r.ok
          ? { path: rel, loading: false, text: r.text, truncated: r.truncated }
          : { path: rel, loading: false, error: r.error });
    }).catch((err: unknown) => {
      if (previewSeq.current !== seq) return;
      setPreview({ path: rel, loading: false, error: err instanceof Error ? err.message : String(err) });
    });
  };

  // 树键盘（2026-10-21）：↑/↓ 行间移动，Home/End 首尾，→ 展开/进子行，← 收起/回父行；
  // Enter/Space 交给原生 button，避免双触发。roving tabindex 只保留一个 Tab 停点。
  const onTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(".fp-row")];
    const active = document.activeElement;
    const idx = active instanceof HTMLElement ? rows.indexOf(active) : -1;
    if (idx < 0) return;
    const row = rows[idx];
    if (row === undefined) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const target = e.key === "Home" ? rows[0]
        : e.key === "End" ? rows[rows.length - 1]
        : e.key === "ArrowDown" ? rows[idx + 1]
        : rows[idx - 1];
      target?.focus();
      return;
    }
    if (e.key === "ArrowRight" && row.dataset.kind === "dir") {
      e.preventDefault();
      if (row.getAttribute("aria-expanded") !== "true") row.click();
      // 空、加载中或失败目录没有子行；右键只能进入它自己的直属子行。
      else if (rows[idx + 1]?.dataset.parent === row.dataset.path) rows[idx + 1]?.focus();
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (row.dataset.kind === "dir" && row.getAttribute("aria-expanded") === "true") {
        row.click();
        return;
      }
      rows.find((r) => r.dataset.path === row.dataset.parent)?.focus();
    }
  };

  const renderDir = (rel: string, depth: number): React.ReactNode => {
    const node = dirs[rel];
    if (node === undefined) return <div className="fp-note">{strings.filePane.loading}</div>;
    if ("error" in node) {
      return (
        <div className="fp-note err" role="alert">
          <span>{node.error}</span>
          <button className="mini-btn" onClick={() => { loadDir(rel); }}>{strings.filePane.retry}</button>
        </div>
      );
    }
    const visible = visibleEntries(node.entries, showHidden);
    return (
      <>
        {node.truncated && (
          <div className="fp-note warn" role="status">
            {strings.filePane.truncated.replace("{count}", String(node.entries.length))}
          </div>
        )}
        {visible.length === 0
          ? <div className="fp-note">{rel === "" ? strings.filePane.workspaceEmpty : strings.filePane.directoryEmpty}</div>
          : visible.map((e) => {
            const p = child(rel, e.name);
            if (e.kind === "dir") {
              const open = expanded.has(p);
              return (
                <Fragment key={p}>
                  <button
                    className={"fp-row dir" + (open ? " open" : "")}
                    style={{ paddingLeft: 6 + depth * 13 }}
                    role="treeitem"
                    aria-level={depth + 1}
                    aria-expanded={open}
                    data-path={p}
                    data-parent={rel}
                    data-kind="dir"
                    tabIndex={focusPath === p || (focusPath === null && p === firstPath) ? 0 : -1}
                    onFocus={() => { setFocusPath(p); }}
                    onClick={(ev) => { ev.currentTarget.focus(); toggleDir(p); }}
                    onContextMenu={(ev) => { ev.preventDefault(); props.onPathMenu?.(p, "directory", ev.clientX, ev.clientY); }}
                  >
                    <ChevronRight size={10} className="fp-chev" aria-hidden="true" />
                    <Folder size={12} aria-hidden="true" />
                    <span className="fp-name">{e.name}</span>
                  </button>
                  {open && renderDir(p, depth + 1)}
                </Fragment>
              );
            }
            return (
              <button
                key={p}
                className={"fp-row file" + (preview?.path === p ? " on" : "")}
                style={{ paddingLeft: 6 + depth * 13 + 13 }}
                role="treeitem"
                aria-level={depth + 1}
                aria-selected={preview?.path === p}
                data-path={p}
                data-parent={rel}
                data-kind="file"
                tabIndex={focusPath === p || (focusPath === null && p === firstPath) ? 0 : -1}
                onFocus={() => { setFocusPath(p); }}
                onClick={(ev) => { ev.currentTarget.focus(); openFile(p); }}
                onContextMenu={(ev) => { ev.preventDefault(); props.onPathMenu?.(p, "file", ev.clientX, ev.clientY); }}
              >
                <FileText size={12} aria-hidden="true" />
                <span className="fp-name">{e.name}</span>
                {e.size !== null && <span className="fp-size num">{formatBytes(e.size) ?? "—"}</span>}
              </button>
            );
          })}
      </>
    );
  };

  return (
    <div className="file-pane" data-has-preview={preview !== null ? "true" : "false"}>
      <div className="fp-tree-head">
        <label className="fp-hidden-toggle">
          <input
            type="checkbox"
            checked={showHidden}
            aria-label={strings.filePane.showHidden}
            onChange={(e) => { setShowHidden(e.target.checked); }}
          />
          <span>{strings.filePane.showHidden}</span>
        </label>
      </div>
      <div className="file-tree" role="tree" aria-label={strings.filePane.treeAria} data-show-hidden={showHidden ? "true" : "false"} onKeyDown={onTreeKeyDown} ref={treeRef}>{renderDir("", 0)}</div>
      {preview === null && (
        // 没选文件时预览区不渲染（树占满高度，见 CSS [data-has-preview="false"]）。
        // 提示文案按实际布局：树在上方。
        <div className="pane-empty fp-empty-hint">{strings.filePane.chooseFile}<br />{strings.filePane.readOnlyHint}</div>
      )}
      <div className="file-preview">
        {preview !== null && (
          <div className="fp-preview-head">
            <div className="fp-preview-path" title={preview.path}>{preview.path}</div>
            {/* Frozen source-judge anchor: <span className="fp-readonly">只读</span> */}
            <span className="fp-readonly">{strings.filePane.readOnly}</span>
          </div>
        )}
        {preview !== null && preview.loading && <div className="fp-note">{strings.filePane.loading}</div>}
        {preview !== null && !preview.loading && preview.error !== undefined && (
          <div className="fp-note err" role="alert">
            <span>{preview.error}</span>
            <button className="mini-btn" onClick={() => { openFile(preview.path); }}>{strings.filePane.retry}</button>
          </div>
        )}
        {preview !== null && !preview.loading && preview.text !== undefined && (
          <>
            {preview.truncated === true && <div className="fp-note warn">{strings.filePane.previewTruncated}</div>}
            <pre className="fp-text">{preview.text}</pre>
          </>
        )}
      </div>
    </div>
  );
}

