// 侧栏会话列（P1 主界面重做；ADR 0019 1:1 单栏化后本组件只承担「项目分组列表」一段）：
//   顶部行族（新任务/搜索/定时任务/技能/记忆/自定义）与底部账户入口都在列宿主
//     WorkbenchSidebar（components/AppRail.tsx + AccountMenu）——官方轮廓
//     「顶部行族 → 项目分组列表 → 底部账户」；本组件是中段。
//   会话筛选：自有能力的小工具行（side-list-tools），不入行族（行族构成判卷钉死）；
//   搜索输入行：按需展开（入口 = 行族「搜索」行，受控态归列宿主）；
//   项目区：按项目分组（显示名不是路径，完整路径只进 tooltip），可折叠，有任务在跑/等门显小圆点；
//   项目右键菜单（也可 hover ⋯ 打开）：Finder 显示 / 重命名显示名 / 项目设置 / 移除（不删文件，说明清楚）；
//   会话行：状态图标（运行中/等待/完成/失败——只取本进程可见态）+ 标题（省略号，hover 全称）+ 相对时间（常驻）；
//     双击标题重命名（开态全选 + 视口回串首）；hover ⋯ 五项菜单（置顶/重命名/分叉/归档/删除，对齐原型序）；
//   组内分段：置顶段恒前（不摆标签），其余按时间（今天/昨天/过去7天/更早）带桶标签；
//   底部「添加项目」四入口（打开文件夹…/新建项目…/从 Git 仓库克隆…/最近打开）；
//   2026-11-03：页脚用户菜单整体下架——账户入口钉在单栏底部（AccountMenu），侧栏只保留会话上下文。
// 文案一律走 STR（strings.ts——源文扫描判卷钉死）；图标 = lucide（ADR 0003）；会话行菜单 = Radix。
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as DropdownMenu from "./ui/dropdown-menu";
import { Archive, Check, ChevronRight, GitBranch, Loader2, MoreHorizontal, Pencil, Pin, Plus, Search, X } from "lucide-react";
import type { ProjectRecord } from "../../../../../src/main/ipc-protocol";
import type { EmptySessionCandidate } from "../../../../../src/main/empty-sessions";
import { relativeTime } from "../projections";
import { fillKeys, withKeys } from "../shortcuts";
import { countSessionsByFilter, filterSessions, groupByWorkspace, isPlaceholderSessionTitle, projectMenuItems, projectSections, sessionStatus, sessionTime, sessionTitleOf, splitArchived, workspaceLabel, OTHER_WORKSPACE, SESSION_FILTERS, type SessionFilterId, type SessionSection, type TimeBucket, type WorkspaceSession } from "../sessions-view";
import { draftKeyFor } from "../drafts";
import { runKey, sessionKeyOf } from "../state/session-identity";
import { parseSidebarDensity, SIDEBAR_DENSITY_KEY, type SidebarDensity } from "../state/sidebar-density";
import { usePinnedOrder } from "../state/use-pinned-order";
import type { PinnedDragProps, PinnedRowAttrs } from "../state/use-pinned-order";
import { useStrings } from "../state/locale";
import { isCompositionEnter } from "../ime";
import { useNow } from "../useNow";
import { ProjectContextMenu, ProjectSettingsDialog } from "./SidebarProjects";
export { ProjectSettingsDialog } from "./SidebarProjects";
const SessionFilterMenu = lazy(() => import("./SessionFilterMenu").then((m) => ({ default: m.SessionFilterMenu })));
const EmptyTasksDialog = lazy(() => import("./EmptyTasksDialog").then((m) => ({ default: m.EmptyTasksDialog })));
import { toast } from "../toast";
import "./sidebar-filter.css";

/** 会话筛选（2026-10-25）：词表/纯函数在 sessions-view.ts，侧栏此前硬编码 filter:"all"。
 *  选择持久化；筛选变化后展开全部项目组，避免命中项藏在旧折叠状态里（搜索用的是同一原则）。 */
const SESSION_FILTER_KEY = "cairn.sidebar.filter.v1";
const isSessionFilter = (value: string | null): value is SessionFilterId =>
  SESSION_FILTERS.some((f) => f.id === value);

/** 时间桶标签从活动文案目录取得，不能模块级冻结。 */

// 筛选纯函数与词表迁居 sessions-view.ts（判据一字未动）；re-export 保旧引用面（P3-3 收进 ⌘K）。
export { SESSION_FILTERS, SESSION_FILTER_NOTE, filterSessions, matchSession, type SessionFilterId } from "../sessions-view";

/** 每个分组默认只渲染最近的这么多条（2026-12-03 业主第 3 条）。
 *  一个展开的分组不该把侧栏变成长列表：超出部分藏在组末尾的「显示更多（N）」后面。
 *  搜索/筛选生效时**不截断** —— 理由写在 render 里的 capMode 处。 */
const GROUP_ROW_LIMIT = 10;
const ARCHIVED_GROUP_KEY = "\u0000archived";

/** 组内分段按预算切开后的样子：rows 是这次真的渲染的行，hidden 是本段被藏起的条数。 */
type CappedSection = { sec: SessionSection; rows: readonly WorkspaceSession[]; hidden: number };

/** 10 条上限落在**用户看得见的那一层分组头**上，分两种形态（2026-12-03）：
 *  · "group"：有工作区标题时（多工作区 / 目录失联），整个工作区分组共用一个预算，跨时间桶 ——
 *    组体末尾一行「显示更多（N）」把这组全放出来；
 *  · "bucket"：单工作区（没有工作区标题，见 showWorkspaceHeading）时，日期桶就是用户看见的那一层，
 *    每个桶各自一个预算。
 *  两层各截一次会让用户点两次才看到全部 —— 所以按当前实际可见的组头择一。 */
function capSections(
  sections: readonly SessionSection[],
  mode: "group" | "bucket",
  expanded: ReadonlySet<string>,
  keyOf: (sec: SessionSection) => string,
  groupKey: string,
): { sections: CappedSection[]; hidden: number } {
  if (mode === "group") {
    if (expanded.has(groupKey)) {
      return { sections: sections.map((sec) => ({ sec, rows: sec.sessions, hidden: 0 })), hidden: 0 };
    }
    const out: CappedSection[] = [];
    let budget = GROUP_ROW_LIMIT;
    let hidden = 0;
    for (const sec of sections) {
      const rows = budget > 0 ? sec.sessions.slice(0, budget) : [];
      budget -= rows.length;
      hidden += sec.sessions.length - rows.length;
      // 预算用完的桶整段不进渲染树：摆一个没有行的桶标题只会让人以为里面空了。
      if (rows.length > 0) out.push({ sec, rows, hidden: 0 });
    }
    return { sections: out, hidden };
  }
  return {
    sections: sections.map((sec) => {
      if (expanded.has(keyOf(sec))) return { sec, rows: sec.sessions, hidden: 0 };
      const rows = sec.sessions.slice(0, GROUP_ROW_LIMIT);
      return { sec, rows, hidden: sec.sessions.length - rows.length };
    }),
    hidden: 0,
  };
}

/** 状态图标（2026-12-03 任务 C 重订语义）：**每一枚标记都必须有 title 说明，且悬停就说人话**。
 *
 *  红点只给「需要你处理」——等待审批（`waiting`）是唯一需要用户动手的那一档，所以只剩它带点。
 *  此前 `failed` 也画一个红点：运行失败是**已经结束**的事，用户不需要做任何事，红点却像在喊
 *  「出事了你快看」——与「等你决定」完全两回事，却长得一样。业主原话：
 *  「红点只用于『需要你处理』」。所以失败改成中性的破折号（痕迹还在、不再报警）。
 *  运行中用转圈、完成用对勾，两者语义一目了然；none 不出标记。 */
function StatusIcon(props: { status: ReturnType<typeof sessionStatus>; title: string }) {
  const s = props.status;
  if (s === "none") return null;
  if (s === "running") return <span className="s-ico" title={props.title}><Loader2 size={12} className="s-spin" aria-hidden="true" /></span>;
  if (s === "waiting") return <span className="s-dot waiting" aria-hidden="true" title={props.title} />;
  if (s === "done") return <span className="s-ico" title={props.title}><Check size={12} className="s-check" aria-hidden="true" /></span>;
  // failed：中性破折号。不是「没事」——title 会把「上次没有跑完」说全，只是不再抢注意力。
  return <span className="s-ico s-failed-mark" title={props.title} aria-hidden="true">–</span>;
}

function SessionRow(props: {
  session: WorkspaceSession;
  activeId: string | null;
  status: ReturnType<typeof sessionStatus>;
  onOpen: (id: string, workspace?: string) => void;
  /** ⌘/Ctrl+点击：在右侧只读预览这个会话，不切走当前会话。 */
  onPreview?: (s: WorkspaceSession) => void;
  renaming: boolean;
  renameValue: string;
  onRenameValue: (v: string) => void;
  onRenameStart: () => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  /** 有未发送草稿（2026-10-18）：标题旁一支小铅笔；草稿在 localStorage，App 上报集合。 */
  hasDraft?: boolean;
  /** listbox 语义的位置读数（2026-10-18）：读屏据此报「第几项 / 共几项」。 */
  posInSet?: number;
  setSize?: number;
  /** 会话已归到的项目名（null = 未归属）。行上的标签据此画——**归属必须看得见**，
   *  看不见的归属等于没接：用户改完什么都不知道。 */
  projectName: string | null;
  /** 同名任务（2026-12-02 业主第 6 条）：标题在列表里重复时，标题旁补一个相对时间，
   *  否则两条同名行只剩右侧同一个时间轴可看。 */
  duplicateTitle?: boolean;
  /** 可归属的项目（子菜单用；空 = 没有可选项 ⇒ 子菜单不摆）。 */
  projectOptions: readonly { id: string; name: string }[];
  /** 由 Sidebar 单点订阅的活时钟；每行不再各开一个 useNow（第 1116 页）。 */
  now: number;
  /** 置顶段拖排（2026-10-31）：属性 + pointer 处理器 + Alt+↑/↓ 键盘排序。 */
  dragAttrs?: PinnedRowAttrs;
  dragProps?: PinnedDragProps;
  onReorder?: (delta: -1 | 1) => void;
  actions: {
    onPin: (pinned: boolean) => void;
    onFork: () => void;
    onArchive: (archived: boolean) => void;
    onDelete: () => void;
    /** 跨面接力（§3.9）：给出在 CLI 续跑的等价命令。 */
    onOpenInCli: () => void;
    /** 会话级 worktree 隔离（§3.7 · G4）：隔离 / 合并回主工作区 / 丢弃。 */
    onWorktree: (kind: "create" | "merge" | "discard") => void;
    /** 归到某个项目 / 取消归属（null = 取消）。主进程校验项目 id 存在。 */
    onAssignProject: (projectId: string | null) => void;
  } | null;
}): React.JSX.Element {
  const STR = useStrings();
  const s = props.session;
  // 占位名（`会话 2026-12-02 22:06:27 #1`）不给人看（2026-12-03 任务 B）：id 不动，显示换「新任务」。
  // hover 仍给全名——重命名/排查时用户需要看到它到底是哪一条。
  const placeholder = isPlaceholderSessionTitle(s.id, s.title);
  const title = sessionTitleOf(s, STR.sidebar.untitled);
  const t = sessionTime(s);
  const a = props.actions;
  const now = props.now;
  // 2026-10-18：行从 role=button 升为 role=option（父级 .sidenav 是 listbox）。
  // option 的激活键仍是 Enter/Space（WAI-ARIA listbox 模式），所以 activates() 的口径不变；
  // 变的是读屏语义：aria-selected 说「这是当前打开的那个」，aria-posinset/setsize 说「第几项/共几项」。
      // 右键也能开会话菜单（2026-10-18 补）：此前只有 hover 出的「…」一条路。macOS 上右键列表行
      // 是肌肉记忆——在会话行上右键什么也不发生，会被读成「这个应用坏了」。
      // 走 Radix 的受控 open（不另写一套自绘菜单）：菜单内容与「…」完全同一个，行为也不会分叉。
      const [ctxOpen, setCtxOpen] = useState(false);
  // 第 1104 页：菜单关闭时不再为每行预生成项目子菜单条目（400 行×项目表纯浪费）；
  // 打开才按需算（Radix 关闭时不挂 Content，条目此时无人消费）。
  const menuItems = ctxOpen ? projectMenuItems(s, props.projectOptions, STR) : [];
  // 键盘开菜单时，关闭后把焦点还给这一行（Radix 默认还给 ⋯ 触发器；从 ⋯ 按 ↑/↓ 不会进列表移动）。
  const rowRef = useRef<HTMLDivElement | null>(null);
  const ctxByKeyboard = useRef(false);
  // 「这一行现在怎么了」的那句话（悬停就读到）。none 时**不说**：旧实现在 else 分支里默认
  // 拿「失败」填充，结果一个完全正常的会话悬停也写着「失败：标题」——标记没有了，谎话还在。
  const statusTitle =
    props.status === "running" ? `${STR.sidebar.sessionRunning}：${title}`
    : props.status === "waiting" ? `${STR.sidebar.sessionWaiting}：${title}`
    : props.status === "done" ? `${STR.sidebar.sessionDone}：${title}`
    : props.status === "failed" ? `${STR.sidebar.sessionFailed}：${title}`
    : null;
  return (
    <div
      ref={rowRef}
      className={"session" + (s.id === props.activeId ? " active" : "")}
      data-active={s.id === props.activeId}
      data-session-id={s.id}
      {...props.dragAttrs}
      {...props.dragProps}
      onClick={props.renaming ? undefined : (e) => {
        if ((e.metaKey || e.ctrlKey) && props.onPreview !== undefined) {
          e.preventDefault();
          props.onPreview(s);
          return;
        }
        props.onOpen(s.id, s.workspace);
      }}
      title={props.onPreview !== undefined ? `${statusTitle ?? title}${STR.sidebar.previewHint}` : undefined}
      // 右键开会话菜单（2026-10-18 补）：只在有行操作可做时接管；没有 actions 时让默认右键菜单出来。
      // 不 stopPropagation 会让整行的 onClick 跟着触发（React 合成事件冒泡回本行）=> 先开菜单也换了会话。
      onContextMenu={(e) => {
        if (props.renaming || a === null) return;
        e.preventDefault();
        e.stopPropagation();
        ctxByKeyboard.current = false;
        setCtxOpen(true);
      }}
      role="option"
      aria-selected={s.id === props.activeId}
      aria-posinset={props.posInSet}
      aria-setsize={props.setSize}
      tabIndex={0}
      aria-current={s.id === props.activeId ? "true" : undefined}
      // 键盘：Enter / Space 都打开（原生 button 的两键语义）。仅在行自身聚焦时处理——
      // 行内「…」按钮的 Enter/Space 冒泡上来会顺带开会话（按钮自己开菜单，会话不该跟着切）。
      // ↑/↓ 在会话之间移动焦点（2026-10-18 补 roving focus）：此前每行可 Tab、可 Enter，
      // 却没有方向键 ⇒ 换会话得逐行 Tab（还要穿过行内「…」），二十个会话就是二十次 Tab。
      // 焦点移动不做选择——选中仍是 Enter/Space，与原生 listbox 语义一致。
      onKeyDown={(e) => {
        if (props.renaming || e.target !== e.currentTarget) return;
        if (s.pinned === true && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          e.preventDefault();
          props.onReorder?.(e.key === "ArrowUp" ? -1 : 1);
          return;
        }
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); props.onOpen(s.id, s.workspace); return; }
        // Shift+F10 / ContextMenu：键盘打开行菜单（右键的等价入口）。没有 actions 时让路。
        if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") {
          if (a !== null) { e.preventDefault(); ctxByKeyboard.current = true; setCtxOpen(true); }
          return;
        }
        // Home/End 跳列表首尾（listbox 的标准键盘语义；↑/↓ 已覆盖逐行）。
        if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          const rows = Array.from(
            e.currentTarget.closest(".sidenav")?.querySelectorAll<HTMLElement>(".session") ?? [],
          ).filter((el) => el.getClientRects().length > 0 && el.closest('.group[data-collapsed="true"]') === null);
          const target = e.key === "Home" ? rows[0] : rows[rows.length - 1];
          target?.focus();
          return;
        }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        // 只把「看得见」的行算进移动序列：折叠组的行仍在 DOM 里（高度过渡要它），
        // 但 visibility:hidden + 高度 0 ⇒ 键盘移过去会聚焦一个看不见的行。
        // getClientRects 不排除 visibility:hidden 的后代；同时排除已折叠组。
        const rows = Array.from(
          e.currentTarget.closest(".sidenav")?.querySelectorAll<HTMLElement>(".session") ?? [],
        ).filter((el) => el.getClientRects().length > 0 && el.closest('.group[data-collapsed="true"]') === null);
        const at = rows.indexOf(e.currentTarget);
        const next = rows[at + (e.key === "ArrowDown" ? 1 : -1)];
        next?.focus();
      }}
    >
      <span className="s-status">
        <StatusIcon status={props.status} title={statusTitle ?? title} />
      </span>
      {props.renaming ? (
        <input
          className="s-rename"
          autoFocus
          value={props.renameValue}
          aria-label={STR.sessionMenu.rename}
          onClick={(e) => { e.stopPropagation(); }}
          onFocus={(e) => {
            // 业主四图批：开态从串首读起——全选（键入即替换整名）并把视口回卷到串首
            // （长标题此前停在串尾，只露中段碎片，读不出原文）。rAF 让浏览器先完成首次滚动再回卷。
            const el = e.target;
            el.select();
            requestAnimationFrame(() => { el.scrollLeft = 0; });
          }}
          onChange={(e) => { props.onRenameValue(e.target.value); }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && !isCompositionEnter(e, null)) { e.preventDefault(); props.onRenameCommit(); }
            else if (e.key === "Escape") { e.preventDefault(); props.onRenameCancel(); }
          }}
          onBlur={props.onRenameCommit}
        />
      ) : (
        <>
          <div className="s-summary">
            <span className={`s-title${placeholder ? " is-untitled" : ""}`} title={s.title ?? s.id} onDoubleClick={() => { props.onRenameStart(); }}>
              {title}
              {props.duplicateTitle === true && <span className="s-dup-time" aria-hidden="true"> · {relativeTime(now, t, 7, STR)}</span>}
            </span>
            <div className="s-meta">
              {s.pinned === true && <Pin size={10} className="s-pin" aria-label={STR.sidebar.pinned} />}
              {Number.isFinite(t) && <span className="s-time">{relativeTime(now, t, 7, STR)}</span>}
              {props.hasDraft === true && (
                <span className="s-draft" aria-label={STR.sidebar.draftLabel} title={STR.sidebar.draftLabel}><Pencil size={9} /></span>
              )}
              {s.isolated === true && (
                <span className="s-draft" aria-label={STR.sidebar.isolatedLabel} title={STR.sidebar.isolatedLabel}><GitBranch size={9} /></span>
              )}
              {/* 归属项目的标签（会话已归到某个项目时才有）。归属若看不见就等于没接。 */}
              {props.projectName !== null && (
                <span className="s-project" aria-label={`${STR.sessionProject.tag}：${props.projectName}`} title={props.projectName}>{props.projectName}</span>
              )}
            </div>
          </div>
          {a !== null && (
            <DropdownMenu.Root open={ctxOpen} onOpenChange={setCtxOpen}>
              <DropdownMenu.Trigger asChild>
                <button
                  className="s-more"
                  aria-label={STR.sidebar.sessionMore}
                  title={STR.sidebar.sessionMoreTip.replace("{title}", title)}
                  onClick={(e) => { e.stopPropagation(); ctxByKeyboard.current = false; }}
                >
                  <MoreHorizontal size={13} />
                </button>
              </DropdownMenu.Trigger>
              {/* 行菜单点击不得冒泡到行的 onClick：Radix Content 走 Portal，但 React 合成事件沿
                  React 树冒泡回本行 ⇒ 点菜单项会被当成点行（换会话闪烁/误开会话）。键盘同理，一并按住。 */}
              <DropdownMenu.Content
                className="pop-rd"
                side="bottom"
                align="start"
                sideOffset={4}
                onCloseAutoFocus={(e) => {
                  if (!ctxByKeyboard.current) return;
                  ctxByKeyboard.current = false;
                  e.preventDefault();
                  rowRef.current?.focus();
                }}
                onClick={(e) => { e.stopPropagation(); }}
                onKeyDown={(e) => { e.stopPropagation(); }}
              >
                <DropdownMenu.Item className="menu-item" onSelect={() => {
                  a.onPin(s.pinned !== true);
                  // 置顶会重排列表；Radix 的 close auto-focus 在这里落空（实测 activeElement=null），
                  // 键盘开菜单的用户选完就掉出列表。下一帧把焦点还给同一行。
                  if (ctxByKeyboard.current) requestAnimationFrame(() => { rowRef.current?.focus(); });
                }}>
                  {s.pinned === true ? STR.sessionMenu.unpin : STR.sessionMenu.pin}
                </DropdownMenu.Item>
                <DropdownMenu.Item className="menu-item" onSelect={props.onRenameStart}>{STR.sessionMenu.rename}</DropdownMenu.Item>
                {/* 预览入口（2026-10-25）：⌘+点击是快捷径，但只靠隐藏手势等于没接线——
                    行菜单里给同一条动作，右键/⋯ 都能发现。当前会话不摆（预览自己没意义）。 */}
                {props.onPreview !== undefined && s.id !== props.activeId && (
                  <DropdownMenu.Item className="menu-item" onSelect={() => { props.onPreview?.(s); }}>
                    {STR.sessionMenu.preview}
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item className="menu-item" onSelect={() => { a.onFork(); }}>{STR.sessionMenu.fork}</DropdownMenu.Item>
                {s.isolated === true ? (
                  <>
                    <DropdownMenu.Item className="menu-item" onSelect={() => { a.onWorktree("merge"); }}>{STR.sessionMenu.wtMerge}</DropdownMenu.Item>
                    <DropdownMenu.Item className="menu-item danger-text" onSelect={() => { a.onWorktree("discard"); }}>{STR.sessionMenu.wtDiscard}</DropdownMenu.Item>
                  </>
                ) : (
                  <DropdownMenu.Item className="menu-item" onSelect={() => { a.onWorktree("create"); }}>{STR.sessionMenu.wtIsolate}</DropdownMenu.Item>
                )}
                {/* 归到项目：子菜单列可归属的项目 ＋ 「取消归属」（已归属时才有）。
                    归到一个**不存在的**项目 id 会被主进程拒（getActive），所以选项只从项目清单里取。 */}
                {menuItems.length > 0 && (
                  <DropdownMenu.Sub>
                    <DropdownMenu.SubTrigger className="menu-item">
                      <span>{STR.sessionProject.assign}</span>
                    </DropdownMenu.SubTrigger>
                    <DropdownMenu.SubContent className="pop-rd" sideOffset={2}>
                      {menuItems.map((m) => (
                        <DropdownMenu.Item
                          key={m.projectId ?? "unassign"}
                          className="menu-item"
                          onSelect={() => { a.onAssignProject(m.projectId); }}
                        >
                          <span>{m.label}</span>
                        </DropdownMenu.Item>
                      ))}
                    </DropdownMenu.SubContent>
                  </DropdownMenu.Sub>
                )}
                <DropdownMenu.Item className="menu-item" onSelect={() => { a.onArchive(s.archived !== true); }}>
                  {s.archived === true ? STR.sessionMenu.unarchive : STR.sessionMenu.archive}
                </DropdownMenu.Item>
                <DropdownMenu.Item className="menu-item" onSelect={() => { a.onOpenInCli(); }}>{STR.sessionMenu.openInCli}</DropdownMenu.Item>
                <DropdownMenu.Item className="menu-item danger-text" onSelect={() => { a.onDelete(); }}>{STR.sessionMenu.delete}</DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          )}
        </>
      )}
    </div>
  );
}

export interface SidebarProps {
  /** listProjects 的派生行：missing = 盘点时目录不在场（不写回 registry）。 */
  projects: (ProjectRecord & { missing?: boolean })[];
  sessions: WorkspaceSession[];
  activeId: string | null;
  /** 当前新任务归属工作区（项目路径）；null＝host 缺省。 */
  activeWorkspace: string | null;
  running: ReadonlySet<string>;
  /** 等门会话（ask 的 sessionId 映射；App 维护——只含本进程可见态）。 */
  waitingIds: ReadonlySet<string>;
  /** 有未发送草稿的会话（2026-10-18）；缺省 = 不画标记。
   *  集合里是草稿桶键（工作区引用键）；裸会话 id 只可能是升级前的旧桶，故留一条兜底匹配。 */
  draftIds?: ReadonlySet<string>;
  /** 本进程观察到的轮末结果（agent_status 终态记账）；重启归零是诚实行为。 */
  outcomes: ReadonlyMap<string, "ok" | "failed">;
  notice?: string | null;
  /** notice 的就地重试（项目注册表读失败时）；缺省不摆按钮。 */
  onRetryNotice?: () => void;
  /** 首屏会话清单仍在读（2026-10-18）：此前这段时间直接摆「还没有任务」——
   *  一句话同时在说「你什么都没有」和「我还没看完」，读起来像丢数据。 */
  loading?: boolean;
  /** 后台更新保留已有列表；忙碌期间禁用重试。 */
  refreshing?: boolean;
  /** 会话清单读取失败（2026-10-18）：与「空」分开，给重试入口，不把失败读成没有会话。 */
  loadError?: boolean;
  /** 失败原句（含损坏文件的路径与出路）：有就上屏，重试解决不了时用户才知道要修什么。 */
  loadErrorDetail?: string | null;
  onRetryLoad?: () => void;
  onOpen: (id: string, workspace?: string) => void;
  /** ⌘/Ctrl+点击会话行：右侧只读预览（不切主体会话）。 */
  onPreviewSession?: (s: WorkspaceSession) => void;
  onNewTask: () => void;
  onOpenPalette: () => void;
  onSwitchWorkspace: (path: string) => void;
  onAddProject: (path: string) => Promise<void>;
  onCloneProject: (url: string, parentDir: string) => Promise<void>;
  onOpenNewProjectDialog: () => void;
  /** 改名 / 改默认位置合并走一次 upsert（App 侧 addProject 同路径更新语义）。 */
  onUpdateProject: (p: ProjectRecord, patch: { name?: string; defaultLocation?: string }) => Promise<void>;
  /** v36：目录移动/改名后按同一条记录重新定位（保住 id 与会话归属）。 */
  onRelocateProject: (p: ProjectRecord, nextPath: string) => Promise<void>;
  onRemoveProject: (p: ProjectRecord) => Promise<void>;
  onRevealProject: (p: ProjectRecord) => void;
  onRenameSession?: (id: string, name: string, workspace?: string) => Promise<void>;
  onPinSession?: (id: string, pinned: boolean, workspace?: string) => Promise<void>;
  onArchiveSession?: (s: WorkspaceSession, archived: boolean) => void;
  onOpenInCliSession?: (s: WorkspaceSession) => void;
  /** 把会话归到某个项目 / 取消归属（null = 取消）。归属要**看得见**（行上的标签），
   *  否则用户改完什么都不知道——那是「算出来不接」那一族。workspace 跟着行走：同 id 跨工作区
   *  时主进程按显式根做存在性检查，不让归属歧义把动作整条拒掉。 */
  onAssignSessionProject?: (sessionId: string, projectId: string | null, workspace?: string) => void;
  /** §3.7 · G4：丢弃由 App 侧先弹确认卡（未提交改动会消失）。 */
  onSessionWorktree?: (kind: "create" | "merge" | "discard", s: WorkspaceSession) => void;
  onDeleteSession?: (s: WorkspaceSession) => void;
  onForkSession?: (s: WorkspaceSession) => void;
  /** 系统目录选择（「打开文件夹…」「选择克隆位置」「项目设置·更改」共用）。 */
  onPickDirectory: () => Promise<string | null>;
  /** 侧栏会话搜索的受控态（ADR 0019 1:1 单栏化：展开开关移到全局行族的「搜索」行，
   *  状态归单栏宿主 WorkbenchSidebar；输入行仍在本组件内）。缺省 = 组件自持状态
   *  （直接渲染本组件的判卷/旧调用面不必构造整条链）。 */
  searchExpanded?: boolean;
  onSearchExpandedChange?: (next: boolean) => void;
  searchQuery?: string;
  onSearchQueryChange?: (value: string) => void;
}

export function Sidebar(props: SidebarProps): React.JSX.Element {
  const STR = useStrings();
  const BUCKET_LABEL: Record<TimeBucket, string> = {
    today: STR.sidebar.bucketToday,
    yesterday: STR.sidebar.bucketYesterday,
    past7: STR.sidebar.bucketPast7,
    earlier: STR.sidebar.bucketEarlier,
  };
  // 置顶段拖排（2026-10-31）：顺序是视图偏好，落 localStorage，不改会话 metadata。
  const pinnedOrder = usePinnedOrder();
  // 第 1116 页：400 行共用一个活时钟，不再每行各订阅一次 useNow。
  const nowMs = useNow();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => {
    try {
      if (typeof window === "undefined") return new Set();
      const saved: unknown = JSON.parse(window.localStorage.getItem("cairn.sidebar.groups.v1") ?? "null");
      return new Set(Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : []);
    } catch { return new Set(); }
  });
  useEffect(() => {
    try { window.localStorage.setItem("cairn.sidebar.groups.v1", JSON.stringify([...collapsed])); } catch { /* 本窗口仍然生效 */ }
  }, [collapsed]);
  // 「显示更多」的展开态（2026-12-03 业主第 3 条）：**不落盘**。它是「这一眼想多看几条」的
  // 临时动作，不是视图偏好；下次打开应用回到每个分组 10 条，与业主的诉状同口径。
  const [showAllRows, setShowAllRows] = useState<ReadonlySet<string>>(() => new Set());
  const toggleShowAllRows = (key: string): void => {
    setShowAllRows((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };
  const [density, setDensity] = useState<SidebarDensity>(() => {
    if (typeof window === "undefined") return "comfortable";
    try { return parseSidebarDensity(window.localStorage.getItem(SIDEBAR_DENSITY_KEY)); } catch { return "comfortable"; }
  });
  const changeDensity = (next: SidebarDensity): void => {
    setDensity(next);
    try { window.localStorage.setItem(SIDEBAR_DENSITY_KEY, next); } catch { /* 本窗口仍生效 */ }
  };
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [renamingProject, setRenamingProject] = useState<{ id: string; value: string } | null>(null);
  const renameProject = (project: ProjectRecord, name: string): void => {
    void props.onUpdateProject(project, { name }).catch((err: unknown) => {
      toast.error(STR.projectRename.failed.replace("{reason}", err instanceof Error ? err.message : String(err)));
    });
  };
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; project: ProjectRecord } | null>(null);
  const [settingsFor, setSettingsFor] = useState<ProjectRecord | null>(null);
  // 侧栏会话搜索（2026-10-18 接通）：筛选纯函数与词表（filterSessions / SESSION_FILTERS）
  // 从 P3-3 起就在 sessions-view.ts 里、也有判卷，但一直没有调用方——侧栏顶的放大镜实际打开
  // 的是 ⌘K 命令面板（整屏模态），用户点「搜索」想收窄列表，得到的却是盖住整个应用的弹窗。
  // 现在：搜索行控制一行按需展开的输入框，命中走 filterSessions，
  // 空结果给一句明确的「没有匹配的会话」而不是闪回空列表。
  // ⌘K 仍是全局入口（搜命令/项目/设置），两者分工不冲突。
  // ADR 0019 1:1 单栏化（官方首屏真机对照 2026-11-19）：展开开关移到顶部行族的「搜索」行，
  // 受控态归单栏宿主（WorkbenchSidebar）；缺省回退组件自持（直接渲染面的判卷不受牵连）。
  const [queryFallback, setQueryFallback] = useState("");
  const [expandedFallback, setExpandedFallback] = useState(false);
  const sessionQuery = props.searchQuery !== undefined ? props.searchQuery : queryFallback;
  const setSessionQuery = props.onSearchQueryChange ?? setQueryFallback;
  const searchExpanded = props.searchExpanded !== undefined ? props.searchExpanded : expandedFallback;
  const setSearchExpanded = props.onSearchExpandedChange ?? setExpandedFallback;
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchOpen = sessionQuery.trim() !== "";
  const showSearch = searchExpanded || searchOpen;
  useEffect(() => {
    if (!searchExpanded) return;
    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
    return () => { window.cancelAnimationFrame(frame); };
  }, [searchExpanded]);
  const [filter, setFilter] = useState<SessionFilterId>(() => {
    try {
      if (typeof window === "undefined") return "all";
      const saved = window.localStorage.getItem(SESSION_FILTER_KEY);
      return isSessionFilter(saved) ? saved : "all";
    } catch { return "all"; }
  });
  const filterInfo = { ...SESSION_FILTERS.find((item) => item.id === filter)!, label: STR.filter[filter] };
  // 第 1147 页：筛选计数原先每次渲染都做 4 遍 filterSessions；会话/运行集不变时复用。
  const runningKey = [...props.running].sort().join("\u0000");
  const filterCounts = useMemo(() => {
    // 一次遍历算五个筛选计数；纯函数见 sessions-view.countSessionsByFilter。
    const counts = countSessionsByFilter(props.sessions, props.running);
    return SESSION_FILTERS.map((f) => ({ ...f, label: STR.filter[f.id], count: counts[f.id] }));
  }, [props.sessions, runningKey, STR.filter]);
  const changeFilter = (next: SessionFilterId): void => {
    setFilter(next);
    // 筛选下组一律先展开：命中项藏在折叠组里等于没筛。搜索路径同一原则。
    if (next !== "all") setCollapsed(new Set());
    try { window.localStorage.setItem(SESSION_FILTER_KEY, next); } catch { /* 存不下本窗口仍生效 */ }
  };

  const toggleGroup = (key: string): void => {
    if (searchOpen) setSessionQuery("");
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key) && !searchOpen) next.delete(key); else next.add(key);
      return next;
    });
  };

  const statusOf = (id: string, workspace?: string): ReturnType<typeof sessionStatus> => {
    const key = sessionKeyOf(workspace, id) ?? id;
    return sessionStatus({
      running: props.running.has(key),
      waiting: props.waitingIds.has(key),
      lastOutcome: props.outcomes.get(key),
    });
  };

  // 归档会话单列（2026-10-17）：常规项目组只吃 active；已归档进底部「已归档」分组找回。
  // 第 1128 页：会话清单/搜索/筛选/运行集不变时，不重跑 split/filter/group（侧栏随每次流式事件父渲染）。
  const { active: activeSessions, archived: archivedSessions } = useMemo(() => splitArchived(props.sessions), [props.sessions]);
  // 搜索/筛选收窄（2026-10-18 / 2026-10-25）：先过 filterSessions 再分组。空查询 + all 时
  // filterSessions 原样返回（判卷钉过），所以常态零成本、无行为变化。
  // 搜索/筛选时归档分组也参与——已归档的旧会话也要能被搜到/筛到。
  const searchTerm = sessionQuery.trim();
  // running 是可变 Set：内容签名已在顶部算好，集合变了才重算过滤（Set 引用本身不变）。
  const visibleActive = useMemo(() => filterSessions(activeSessions, { search: searchTerm, filter, running: props.running }), [activeSessions, searchTerm, filter, runningKey]);
  const visibleArchived = useMemo(() => filterSessions(archivedSessions, { search: searchTerm, filter, running: props.running }), [archivedSessions, searchTerm, filter, runningKey]);
  // 空态判「有没有会话」，不是判「有没有项目组」：groupByWorkspace 会为已登记项目保留空组，
  // 只看 groups.length 会把「筛掉/搜掉全部会话」错读成「列表有内容」（2026-10-25 真机冒烟抓到的）。
  const visibleCount = visibleActive.length + visibleArchived.length;
  // 收窄态（搜索/筛选）没有 active 命中时，不再摆空项目组：空态文案与空组头会互相打架。
  const groups = useMemo(() => (searchOpen || filter !== "all") && visibleActive.length === 0
    ? []
    : groupByWorkspace(visibleActive, props.projects.map((p) => p.path)), [searchOpen, filter, visibleActive, props.projects]);
  // 2026-12-02 业主第 3 条：只有一个工作区时不显示工作区标题 —— 那时标题不区分任何东西，
  // 只是把「今天 / 昨天」整体压低一层。判定放在 groups 之后（要看实际分组数）。
  // 例外：项目目录失联（missing）时标题仍要出现 —— 那不是「区分两个工作区」的冗余标题，
  // 是「这个工作区的目录不在了」这条事实的唯一落点。藏掉它等于把异常静音。
  const anyProjectMissing = props.projects.some((p) => p.missing === true);
  const showWorkspaceHeading = groups.length > 1 || anyProjectMissing;
  const byPath = useMemo(() => new Map(props.projects.map((p) => [p.path, p])), [props.projects]);
  const now = nowMs;
  const sectionsFor = (list: readonly WorkspaceSession[]): ReturnType<typeof projectSections> => projectSections(pinnedOrder.ordered(list), now);
  // ── 整理空任务（2026-12-03 业主批准）─────────────────────────────────
  // 候选由**只读 IPC** 返回（不写盘）；清理复用已有的归档通道（归档=可恢复，不删盘）。
  const [emptyCands, setEmptyCands] = useState<readonly EmptySessionCandidate[] | null>(null);
  const [tidyOpen, setTidyOpen] = useState(false);
  // 打开对话框时**冻结**候选快照：归档成功后父级会把候选刷成空，
  // 若直接把活列表传进去，对话框会在 setDone 生效前被重渲染成「0 个」（实测）。
  const [tidySnapshot, setTidySnapshot] = useState<readonly EmptySessionCandidate[]>([]);
  const refreshEmptyCandidates = useCallback((): void => {
    const api = (window as unknown as { agent?: { emptySessionCandidates?: () => Promise<EmptySessionCandidate[]> } }).agent;
    if (api?.emptySessionCandidates === undefined) return;
    void api.emptySessionCandidates()
      .then((list) => { setEmptyCands(list); })
      .catch((err: unknown) => {
        // 读不到清单要说出来，不能静默当「没有空任务」——那会让用户以为判定没找到东西。
        setEmptyCands([]);
        toast.error(STR.emptyTasks.loadFailed.replace("{reason}", err instanceof Error ? err.message : String(err)));
      });
  }, []);
  // 任务集变化（新建/归档/删除）时重算：候选数要跟着侧栏实际内容走。
  useEffect(() => { refreshEmptyCandidates(); }, [refreshEmptyCandidates, props.sessions]);
  // 直接走 IPC，不依赖 props.onArchiveSession —— 实测 WorkbenchView 从没把它传下来，
  // 走 props 会静默什么都不做（点击成功、候选数不变）。归档 = 可恢复，不删盘。
  const setArchived = async (ids: readonly string[], archived: boolean): Promise<void> => {
    const api = (window as unknown as { agent?: { setSessionArchived?: (id: string, v: boolean) => Promise<unknown> } }).agent;
    if (api?.setSessionArchived === undefined) return;
    for (const id of ids) {
      try { await api.setSessionArchived(id, archived); } catch { /* 单条失败不阻塞其余 */ }
    }
    refreshEmptyCandidates();
  };
  const tidyConfirm = async (ids: readonly string[]): Promise<void> => {
    await setArchived(ids, true);
    setEmptyCands(null);
  };
  const tidyUndo = async (ids: readonly string[]): Promise<void> => {
    await setArchived(ids, false);
  };
  const hasRowActions =
    props.onRenameSession !== undefined || props.onPinSession !== undefined ||
    props.onArchiveSession !== undefined || props.onDeleteSession !== undefined ||
    props.onOpenInCliSession !== undefined || props.onSessionWorktree !== undefined ||
    props.onAssignSessionProject !== undefined;
  // 归属项目的两条数据面：可选项（子菜单用） ＋ 行上标签（把 projectId 翻成项目名）。
  // 项目被移除而归属还在时，标签退回**原始 id**（如实地显示它还指着什么），不编一个名字。
  // 第 1103 页：项目名原先每行线性扫项目表；
  // options 与 name Map 都只在 props.projects 变化时重建，行渲染 O(1) 查表。
  const projectOptions = useMemo(() => props.projects.map((p) => ({ id: p.id, name: p.name })), [props.projects]);
  const projectNameById = useMemo(() => new Map(projectOptions.map((p) => [p.id, p.name] as const)), [projectOptions]);
  const projectNameOf = (s: WorkspaceSession): string | null => {
    const id = s.projectId;
    if (id === undefined || id === "") return null;
    return projectNameById.get(id) ?? id;
  };
  // 扁平可见序（2026-10-18）：给 role=option 的 aria-posinset/setsize 用，也是 ↑↓ 键的依据。
  // 与渲染顺序同源：常规组（按项目 → 组内置顶/时间桶）在前，「已归档」组在末尾。
  // 注意这是**渲染序**，不是「打开顺序」——被折叠的组其行仍在 DOM 里（高度过渡），
  // 键盘移动靠 `.session:not([inert])` 或可见性另行过滤（见 SessionRow 的 ↑↓ 处理）。
  // 第 1131 页：每组 section 只算一次，位置表与渲染树共用（此前 flatOrder 和行渲染各算一遍）。
  const sectionsByGroup = useMemo(() => new Map(groups.map((g) => [g.workspace, sectionsFor(g.sessions)])), [groups, now, pinnedOrder.order]);
  // 同名任务：标题去掉首尾空白后比较；只有真的重复才补时间，不重复的行保持干净。
  const duplicateTitles = useMemo(() => {
    const seen = new Map<string, number>();
    for (const session of props.sessions) {
      const key = (session.title ?? session.id).trim();
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    return new Set([...seen].filter(([, count]) => count > 1).map(([key]) => key));
  }, [props.sessions]);
  // 第 1153 页：flatOrder 与位置表同一次遍历建好；不再先 flatMap 两份数组、再 map 一遍。
  const { flatOrder, positionOf } = useMemo(() => {
    const flatOrder: WorkspaceSession[] = [];
    const positionOf = new Map<WorkspaceSession, number>();
    for (const g of groups) {
      for (const sec of sectionsByGroup.get(g.workspace) ?? []) {
        for (const s of sec.sessions) {
          flatOrder.push(s);
          positionOf.set(s, flatOrder.length);
        }
      }
    }
    for (const s of visibleArchived) {
      flatOrder.push(s);
      positionOf.set(s, flatOrder.length);
    }
    return { flatOrder, positionOf };
  }, [groups, sectionsByGroup, visibleArchived]);
  /** 会话行（常规组与「已归档」分组共用同一渲染面：状态图标/标题/相对时间/五种行操作）。 */
  const rowFor = (s: WorkspaceSession): React.JSX.Element => (
                    <SessionRow
                      key={s.id}
                      session={s}
                      now={nowMs}
                      activeId={s.workspace === props.activeWorkspace ? props.activeId : null}
                      status={statusOf(s.id, s.workspace)}
                      onOpen={props.onOpen}
                      {...(props.onPreviewSession !== undefined ? { onPreview: props.onPreviewSession } : {})}
                      posInSet={positionOf.get(s) ?? 1}
                      setSize={flatOrder.length}
                      renaming={renaming !== null && renaming.id === s.id}
                      renameValue={renaming !== null && renaming.id === s.id ? renaming.value : (s.title ?? s.id)}
                      hasDraft={props.draftIds?.has(draftKeyFor(s.workspace, s.id)) === true || props.draftIds?.has(s.id) === true}
                      projectName={projectNameOf(s)}
                      duplicateTitle={duplicateTitles.has((s.title ?? s.id).trim())}
                      dragAttrs={!searchOpen && filter === "all" ? pinnedOrder.rowAttrs(s) : {}}
                      dragProps={!searchOpen && filter === "all" ? pinnedOrder.dragProps(s) : undefined}
                      onReorder={!searchOpen && filter === "all" ? (delta) => { pinnedOrder.moveByKeyboard(s, delta); } : undefined}
                      projectOptions={projectOptions}
                      onRenameValue={(v) => { setRenaming((cur) => (cur !== null && cur.id === s.id ? { id: cur.id, value: v } : cur)); }}
                      onRenameStart={() => { setRenaming({ id: s.id, value: s.title ?? s.id }); }}
                      onRenameCommit={() => {
                        setRenaming((cur) => {
                          if (cur === null || cur.id !== s.id) return cur;
                          const next = cur.value.trim();
                          if (next !== "" && next !== (s.title ?? s.id)) void props.onRenameSession?.(s.id, next, s.workspace);
                          return null;
                        });
                      }}
                      onRenameCancel={() => { setRenaming(null); }}
                      actions={hasRowActions ? {
                        onPin: (pinned) => { void props.onPinSession?.(s.id, pinned, s.workspace); },
                        onFork: () => { props.onForkSession?.(s); },
                        onArchive: (archived) => { props.onArchiveSession?.(s, archived); },
                        onDelete: () => { props.onDeleteSession?.(s); },
                        onOpenInCli: () => { props.onOpenInCliSession?.(s); },
                        onWorktree: (kind) => { props.onSessionWorktree?.(kind, s); },
                        onAssignProject: (projectId) => { props.onAssignSessionProject?.(s.id, projectId, s.workspace); },
                      } : null}
                    />
  );
  /** 组末尾那一行：「显示更多（N）」/「收起」（2026-12-03 业主第 3 条）。
   *  它是被截断的行**唯一**的出口 —— 没有它，第 11 条以后就真的不存在了。 */
  const moreRowsFor = (capKey: string, hidden: number): React.JSX.Element => (
    <button
      type="button"
      className="s-more-row"
      aria-expanded={showAllRows.has(capKey)}
      onClick={() => { toggleShowAllRows(capKey); }}
    >
      {showAllRows.has(capKey)
        ? STR.sidebar.showFewer
        : STR.sidebar.showMore.replace("{n}", String(hidden))}
    </button>
  );
  // 截断开关：搜索/筛选生效时**不截断** —— 命中项被藏到「显示更多」后面，就是搜索在说谎
  // （用户看到「没有匹配」或只看到 10 条，就以为没有别的了）。这也是折叠态在搜索时恒展开的同一条理由。
  const capMode: "group" | "bucket" | null = searchOpen || filter !== "all"
    ? null
    : (showWorkspaceHeading ? "group" : "bucket");
  // 「已归档」分组也是一层分组头：同样吃 10 条预算。
  const archivedCapped = capMode !== null && !showAllRows.has(ARCHIVED_GROUP_KEY) && visibleArchived.length > GROUP_ROW_LIMIT;
  const archivedRows = archivedCapped ? visibleArchived.slice(0, GROUP_ROW_LIMIT) : visibleArchived;
  const archivedHidden = visibleArchived.length - archivedRows.length;
  return (
    <aside className="side" data-density={density} aria-label={STR.app.brand}>
      {/* ADR 0019 1:1 单栏化（官方首屏真机对照 2026-11-19）：头部行整体下架——品牌标归标题栏
          （工作区无会话时中栏补印，同屏唯一），新任务/搜索两动作升为顶部行族（AppRail），
          会话筛选是自有能力，按自有小工具行安置在列表上方（不入行族：官方 4 行 vs 我们 6 行
          的多出行是技能/记忆，判卷钉死行族构成）。 */}
      {/* 2026-12-01 业主：筛选图标不单独占一行 —— 它与会话搜索同住一条工具带，
          靠右端。搜索展开时输入框吃余量、筛选贴右边；收起时筛选也还在原位。 */}
      <div className="side-toolbar">
      {/* 侧栏会话搜索（2026-10-27 收口）：入口在顶部行族的「搜索」行，点击展开；有内容才显示清空钮。
          Esc 两级语义：有字先清空，空着再收起并把焦点还给入口（行族里的搜索行，按 data 属性找回）。
          ⏎ 直接打开第一个命中（搜索的终点就是打开它）。 */}
      {showSearch && (
        <div className="side-search" id="sidebar-session-search">
          <Search size={12} aria-hidden="true" />
          <input
            ref={searchInputRef}
            className="side-search-input"
            type="text"
            value={sessionQuery}
            placeholder={STR.sidebar.searchPlaceholder}
            aria-label={STR.sidebar.search}
            onChange={(e) => { setSessionQuery(e.target.value); }}
            onBlur={(e) => {
              if (sessionQuery !== "") return;
              if (e.currentTarget.parentElement?.contains(e.relatedTarget as Node | null) === true) return;
              setSearchExpanded(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (sessionQuery !== "") { setSessionQuery(""); return; }
                setSearchExpanded(false);
                // 焦点还给入口：开关在本组件之外（顶部行族的「搜索」行），按 data 属性找回。
                window.requestAnimationFrame(() => {
                  document.querySelector<HTMLElement>('[data-sidebar-search-toggle="true"]')?.focus();
                });
                return;
              }
              if (e.key === "Enter" && !isCompositionEnter(e, null)) {
                const first = visibleActive[0] ?? visibleArchived[0];
                if (first !== undefined) { e.preventDefault(); props.onOpen(first.id, first.workspace); }
              }
            }}
          />
          {searchOpen && (
            <button className="side-search-x" aria-label={STR.sidebar.searchClear} title={STR.sidebar.searchClear} onClick={() => { setSessionQuery(""); searchInputRef.current?.focus(); }}>
              <X size={11} />
            </button>
          )}
        </div>
      )}
      </div>

      {props.notice !== null && props.notice !== undefined && props.notice !== "" && (
        <div className="side-notice" role="status">
          <span className="side-notice-text">{props.notice}</span>
          {props.onRetryNotice !== undefined && (
            <button type="button" className="mini-btn" onClick={props.onRetryNotice}>{STR.common.retry}</button>
          )}
        </div>
      )}

      {/* 会话列表的 ARIA 结构（2026-10-18 补）：此前每行是裸 role=button，读屏念不出
          「第几项 / 共几项」，方向键也无从判断边界。listbox + option 是「一组可选项、一次选一个」
          的正解；行内「…」按钮是 option 的子控件（listbox 允许 option 内含可聚焦后代）。
          分组标题用 role=group 包住各自的 option，读屏能报出「哪个项目里第几项」。 */}
      {/* data-single-workspace（2026-12-02 业主第 2 条）：只有一个工作区时，日期标题
          与「任务」小标题左对齐（不再缩进）—— 缩进是为了表达「日期在工作区里面」，
          工作区标题不出现时那层关系不存在，缩进就成了没有来源的空白。 */}
      <nav
        className="sidenav"
        role="listbox"
        aria-label={STR.sidebar.listAria}
        aria-busy={props.loading === true || props.refreshing === true}
        data-single-workspace={showWorkspaceHeading ? undefined : "true"}
      >
        {/* 「任务」小标题（2026-12-02 业主第 3 条）：筛选图标钉在它的右端，
            不再挂到工作区标题行上 —— 筛选是对整个列表的，不是对某个工作区的。
            标题本身不可聚焦、不参与 listbox 语义（role=presentation）。 */}
        <div className="sidenav-head" role="presentation">
          <span className="sidenav-title">{STR.sidebar.tasksHeading}</span>
          <span className="side-filter-slot">
            <Suspense fallback={null}>
              <SessionFilterMenu
                filter={filter}
                filterCounts={filterCounts}
                density={density}
                onChangeFilter={changeFilter}
                onChangeDensity={changeDensity}
                emptyCount={emptyCands?.length ?? 0}
                onTidyEmpty={() => { setTidySnapshot(emptyCands ?? []); setTidyOpen(true); refreshEmptyCandidates(); }}
              />
            </Suspense>
          </span>
        </div>
        {/* 首屏读取中（2026-10-18）：三条骨架只占位，不摆「还没有任务」——
            用户没有『空』这个事实，只有『还没读完』这个事实。 */}
        {props.loading === true && (
          <div className="side-skeleton" role="presentation" aria-hidden="true" data-cds="SkeletonGroup" data-motion="wave">
            {[0, 1, 2].map((i) => <div className="side-skeleton-row" data-cds="Skeleton" key={i} />)}
          </div>
        )}
        {/* 读取失败（2026-10-18）：失败与空分开，并给重试入口；否则一次 IPC 抖动会被读成
            「所有会话都没了」，且永远停在空屏（sessionsLoaded 此前只会在成功时落真）。 */}
        {props.loadError === true && props.loading !== true && (
          <div className="side-empty side-load-error">
            <div className="side-load-heading">
              <span role="status">{props.sessions.length > 0 ? STR.sidebar.refreshFailed : STR.sidebar.loadFailed}</span>
              {props.onRetryLoad !== undefined && (
                <button type="button" className="btn-ghost side-retry" disabled={props.refreshing === true} onClick={props.onRetryLoad}>
                  {props.refreshing === true ? STR.common.loading : STR.sidebar.retry}
                </button>
              )}
            </div>
            {props.loadErrorDetail !== null && props.loadErrorDetail !== undefined && props.loadErrorDetail !== "" && (
              <details className="side-load-reason">
                <summary>{STR.sidebar.errorDetails}</summary>
                <span className="side-load-detail" title={props.loadErrorDetail}>{props.loadErrorDetail}</span>
              </details>
            )}
          </div>
        )}
        {props.loading !== true && props.loadError !== true && visibleCount === 0 && !searchOpen && filter === "all" && (
          <div className="side-empty">{fillKeys(STR.sidebar.emptyList, "new-session")}</div>
        )}
        {/* 筛选无命中：不能说「还没有任务」——列表里可能有任务，只是不在这个筛选下。 */}
        {props.loading !== true && props.loadError !== true && visibleCount === 0 && !searchOpen && filter !== "all" && (
          <div className="side-empty side-filter-empty">
            <span>{STR.filter.empty.replace("{label}", filterInfo.label)}</span>
            <button className="btn-ghost side-retry" onClick={() => { changeFilter("all"); }}>{STR.filter.clear}</button>
          </div>
        )}
        {/* 搜索无命中：说清「没有匹配的会话 + 当前搜索词」，不能闪回空列表——
            那会被读成「你什么都没有」，与事实不符（只是没匹配上）。 */}
        {props.loading !== true && props.loadError !== true && searchOpen && visibleCount === 0 && (
          <div className="side-empty">{STR.sidebar.noMatch.replace("{q}", sessionQuery.trim())}</div>
        )}
        {groups.map((g) => {
          // 「临时对话」组（防吞数据的哨兵）：无项目归属的会话；项目菜单/＋对它关闭。
          const key = g.workspace === OTHER_WORKSPACE ? "\u0000temp" : g.workspace;
          const project = byPath.get(g.workspace) ?? null;
          const isTemp = project === null;
          const isCollapsed = !searchOpen && collapsed.has(key);
          const activeGroup = !isTemp && g.workspace === props.activeWorkspace;
          const busyDot = g.sessions.some((s) => {
            const key = runKey(s.workspace ?? g.workspace, s.id);
            return props.running.has(key) || props.waitingIds.has(key);
          });
          const sections = sectionsByGroup.get(g.workspace) ?? [];
          // 2026-12-03 业主第 3 条：这一组默认只渲染最近 10 条（capMode 的两种形态见 capSections）；
          // 组内分段的折叠键 / 截断键同源（组键 + 桶 id / pinned）。
          const sectionKeyOf = (sec: SessionSection): string => (sec.kind === "time" ? `${key}#${sec.bucket}` : `${key}#pinned`);
          const capped = capMode === null
            ? { sections: sections.map((sec) => ({ sec, rows: sec.sessions, hidden: 0 })), hidden: 0 }
            : capSections(sections, capMode, showAllRows, sectionKeyOf, key);
          // 组级「显示更多」只在 group 形态摆（bucket 形态每个桶各有一行）；总行数够不够 10 决定要不要摆。
          const groupRowCount = sections.reduce((n, sec) => n + sec.sessions.length, 0);
          const groupMore = capMode === "group" && (capped.hidden > 0 || (showAllRows.has(key) && groupRowCount > GROUP_ROW_LIMIT));
          const isRenaming = renamingProject !== null && project !== null && renamingProject.id === project.id;
          return (
            <div key={key} className="group" data-active={activeGroup} data-collapsed={isCollapsed} data-sentinel={isTemp}>
              {showWorkspaceHeading && <div
                className="group-head"
                title={isTemp ? undefined : g.workspace}
                onContextMenu={project === null ? undefined : (e) => {
                  e.preventDefault();
                  setCtxMenu({ x: e.clientX, y: e.clientY, project });
                }}
              >
                <button
                  className="group-toggle"
                  aria-expanded={!isCollapsed}
                  title={STR.sidebar.collapseTip}
                  onClick={() => toggleGroup(key)}
                >
                  {/* 2026-12-02 业主第 3 条：工作区标题不带文件夹图标（标题本身就是身份，
                      图标只是噪声）。 */}
                  {isRenaming && project !== null ? (
                    <input
                      className="s-rename"
                      autoFocus
                      value={renamingProject.value}
                      aria-label={STR.projectRename.label}
                      onClick={(e) => { e.stopPropagation(); }}
                      onChange={(e) => { setRenamingProject({ id: project.id, value: e.target.value }); }}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter" && !isCompositionEnter(e, null)) {
                          e.preventDefault();
                          const v = renamingProject.value.trim();
                          if (v !== "" && v !== project.name) renameProject(project, v);
                          setRenamingProject(null);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setRenamingProject(null);
                        }
                      }}
                      onBlur={() => {
                        const v = renamingProject.value.trim();
                        if (v !== "" && project !== null && v !== project.name) renameProject(project, v);
                        setRenamingProject(null);
                      }}
                    />
                  ) : (
                    <span className="g-name">{isTemp ? STR.sidebar.tempChats : (project?.name ?? workspaceLabel(g.workspace))}</span>
                  )}
                  {project?.missing === true && (
                    <span className="g-missing" title={STR.sidebar.missingBadgeTip}>
                      {STR.sidebar.missingBadge}
                    </span>
                  )}
                  {busyDot && <span className="g-dot" aria-hidden="true" title={STR.sidebar.projectDotTip} />}
                </button>
                {/* 2026-12-02：筛选已搬到「任务」小标题右端（它作用于整个列表）。
                    这里只剩展开箭头 —— 仍是移出按钮、排在 head 末尾，与「今天」行同一列。 */}
                <span className="g-chev" aria-hidden="true">
                  <ChevronRight size={11} />
                </span>
                {project !== null && (
                  <button
                    className="g-more"
                    aria-label={STR.sidebar.projectMoreTip}
                    title={STR.sidebar.projectMoreTip}
                    onClick={(e) => { e.stopPropagation(); setCtxMenu({ x: e.clientX, y: e.clientY + 8, project }); }}
                  >
                    <MoreHorizontal size={13} />
                  </button>
                )}
                {project !== null && (
                  <button
                    className="g-new"
                    title={withKeys(STR.sidebar.newTaskTip, "new-session")}
                    aria-label={STR.sidebar.newTask}
                    onClick={() => {
                      props.onSwitchWorkspace(project.path);
                      props.onNewTask();
                    }}
                  >
                    <Plus size={12} />
                  </button>
                )}
              </div>}
              <div className="group-body">
                {/* 收/开做高度过渡（2026-10-18）：此前 display:none 瞬切。包一层 inner 是
                    grid-template-rows 0fr→1fr 动画的前提（直接多行子项不会整体收）。 */}
                <div className="group-body-inner">
                  {capped.sections.map(({ sec, rows, hidden }) => {
                    // 时间桶可折叠（2026-10-24 业主：一个项目对话太多，别的项目不好找）。
                    // 折叠键复用同一张持久化集合（组键 + 桶 id）；搜索时恒展开（与项目组同口径）。
                    const bucketKey = sec.kind === "time" ? `${key}#${sec.bucket}` : null;
                    const bucketCollapsed = bucketKey !== null && !searchOpen && collapsed.has(bucketKey);
                    const sectionKey = sectionKeyOf(sec);
                    // 桶级「显示更多」只在 bucket 形态摆（单工作区：桶就是那一层分组头）。
                    const sectionMore = capMode === "bucket"
                      && (hidden > 0 || (showAllRows.has(sectionKey) && sec.sessions.length > GROUP_ROW_LIMIT));
                    return (
                      <div key={sec.kind === "pinned" ? "pinned" : sec.bucket} className="sess-section">
                        {/* 置顶段不摆标签（钉形图标已自证）；时间桶标签 = 折叠开关（朝向；枚数只在收起时出现——展开时行本身就是枚数） */}
                        {sec.kind === "time" && (
                          <button
                            className="s-bucket"
                            aria-expanded={!bucketCollapsed}
                            title={STR.sidebar.collapseTip}
                            onClick={() => { if (bucketKey !== null) toggleGroup(bucketKey); }}
                          >
                            <span>{BUCKET_LABEL[sec.bucket]}</span>
                            {/* 收起的枚数说全数（不是被截断的那 10 条）——收起时用户要知道里面到底有多少。 */}
                            {bucketCollapsed && <span className="s-bucket-count">{sec.sessions.length}</span>}
                            <ChevronRight size={10} className="s-bucket-chev" aria-hidden="true" />
                          </button>
                        )}
                        {!bucketCollapsed && rows.map((s) => rowFor(s))}
                        {!bucketCollapsed && sectionMore && moreRowsFor(sectionKey, hidden)}
                      </div>
                    );
                  })}
                  {/* 分组体的尾巴：整组共用预算时，剩下的行全在这一行后面。 */}
                  {groupMore && moreRowsFor(key, capped.hidden)}
                </div>
              </div>
            </div>
          );
        })}
        {visibleArchived.length > 0 && (
          <div className="group" data-archived="true" data-collapsed={!searchOpen && collapsed.has("\u0000archived")}>
            <div className="group-head" title={STR.sidebar.archivedTip}>
              <button
                className="group-toggle"
                aria-expanded={searchOpen || !collapsed.has("\u0000archived")}
                title={STR.sidebar.collapseTip}
                onClick={() => toggleGroup("\u0000archived")}
              >
                <span className="g-folder" aria-hidden="true"><Archive size={13} /></span>
                <span className="g-name">{STR.sidebar.archivedGroup} · {visibleArchived.length}</span>
                <span className="g-chev" aria-hidden="true"><ChevronRight size={11} /></span>
              </button>
            </div>
            {/* 与项目组同一套收/开过渡（2026-10-18）：常驻 + inner 包一层，grid 0fr/1fr 才收得动。 */}
            <div className="group-body">
              <div className="group-body-inner">
                {archivedRows.map((s) => rowFor(s))}
                {/* 「已归档」也是一层分组头：同样默认 10 条，剩下在行尾那个钮后面（搜索/筛选时不截）。 */}
                {(archivedHidden > 0 || (showAllRows.has(ARCHIVED_GROUP_KEY) && visibleArchived.length > GROUP_ROW_LIMIT))
                  && moreRowsFor(ARCHIVED_GROUP_KEY, archivedHidden)}
              </div>
            </div>
          </div>
        )}
      </nav>

      {ctxMenu !== null && (
        <ProjectContextMenu
          at={{ x: ctxMenu.x, y: ctxMenu.y }}
          onClose={() => { setCtxMenu(null); }}
          onReveal={() => { props.onRevealProject(ctxMenu.project); }}
          onRename={() => { setRenamingProject({ id: ctxMenu.project.id, value: ctxMenu.project.name }); }}
          onSettings={() => { setSettingsFor(ctxMenu.project); }}
          onRelocate={() => {
            const project = ctxMenu.project;
            void props.onPickDirectory().then((picked) => {
              if (picked !== null) return props.onRelocateProject(project, picked);
              return undefined;
            }).catch((err: unknown) => {
              toast.error(STR.projectMenu.relocateFailed.replace("{reason}", err instanceof Error ? err.message : String(err)));
            });
          }}
          onRemove={() => { void props.onRemoveProject(ctxMenu.project); }}
        />
      )}

      {settingsFor !== null && (
        <ProjectSettingsDialog
          project={settingsFor}
          onClose={() => { setSettingsFor(null); }}
          onSave={(patch) => props.onUpdateProject(settingsFor, patch)}
          onPickDirectory={props.onPickDirectory}
        />
      )}

      {/* 注意：这里**不能**用 `emptyCands.length > 0` 当条件 —— 归档成功后候选变空，
          对话框会被立刻卸载，用户就看不到「已归档 N 个 / 撤销」那一屏了（实测）。
          入口在 N=0 时本来就不显示，所以「打开着」是唯一需要的条件。 */}
      {tidyOpen && tidySnapshot.length > 0 && (
        <Suspense fallback={null}>
          <EmptyTasksDialog
            candidates={tidySnapshot}
            onCancel={() => { setTidyOpen(false); }}
            onConfirm={tidyConfirm}
            onUndo={tidyUndo}
          />
        </Suspense>
      )}
    </aside>
  );
}
