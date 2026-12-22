// 侧栏会话筛选菜单（2026-11-01：从 Sidebar 抽出，Sidebar 触到 1200 行帽）。
//
// 为什么不用 Radix DropdownMenu：本仓装的 2.2 版 popper 在侧栏里退成 position:static，
// 菜单会落到 x=87 的左缘并盖住项目名（真机截图）。这里用仓库自己的 Popover 基座：
// 浮层锚在触发器外层 `.side-filter-wrap`（position:relative），右下贴按钮；
// 外点/Esc 关闭仍走 usePopoverDismiss，键盘与读屏语义用 menuitemradio/checkbox。
//
// 2026-12-22 版式对齐参考：分组项 = 标签 + 当前值 + 右箭头，点开向右飞出子菜单
// （排序 / 筛选各一支）；底部「恢复默认」在三个偏好都已是默认值时置灰。
import { useRef, useState } from "react";
import { Check, ChevronRight, ArrowDownWideNarrow } from "lucide-react";
import { STR } from "../strings";
import { SESSION_FILTERS, SESSION_FILTER_NOTE, type SessionFilterId } from "../sessions-view";
import { Popover, useMenuKeyboard, usePopoverDismiss } from "./Popover";
import "./sidebar-filter.css";

type SortId = "recent" | "title" | "date";

const SORT_CHOICES: readonly { value: SortId; label: string }[] = [
  { value: "recent", label: STR.filter.sortRecent },
  { value: "title", label: STR.filter.sortTitle },
  { value: "date", label: STR.filter.sortDate },
];

export function SessionFilterMenu(props: {
  sort: SortId;
  onSort: (next: SortId) => void;
  filter: SessionFilterId;
  filterCounts: readonly { id: SessionFilterId; label: string; count: number }[];
  density: "comfortable" | "compact";
  onChangeFilter: (next: SessionFilterId) => void;
  onChangeDensity: (next: "comfortable" | "compact") => void;
}): React.JSX.Element {
  const info = SESSION_FILTERS.find((f) => f.id === props.filter) ?? SESSION_FILTERS[0];
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<"sort" | "filter" | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const close = (): void => { setOpen(false); setSub(null); };
  usePopoverDismiss(open, close, boxRef, buttonRef);
  // 2026-11-02 审查补漏：换成自绘菜单后丢掉了方向键导航（Radix 原本提供）。
  // role=menu + menuitemradio 的键盘契约必须自己补上，否则键盘用户进得去、选不了。
  const onMenuKeys = useMenuKeyboard(open, setOpen, boxRef);
  const sortLabel = SORT_CHOICES.find((c) => c.value === props.sort)?.label ?? "";
  const isDefault = props.sort === "recent" && props.filter === "all" && props.density === "comfortable";
  // 分组行（标签 + 当前值 + ›）：指针悬停即展开，点按切换；键盘用 Enter/Space（原生 button）。
  // 子菜单与自己的行同包一层（position:relative），飞出的位置永远贴着这一行。
  const groupRow = (id: "sort" | "filter", label: string, value: string, menu: React.ReactNode): React.JSX.Element => (
    <div className="side-filter-item">
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={sub === id}
        title={label}
        className={"menu-item side-filter-row" + (sub === id ? " active" : "")}
        onPointerEnter={() => { setSub(id); }}
        onClick={() => { setSub((cur) => (cur === id ? null : id)); }}
        onKeyDown={onMenuKeys}
      >
        <span className="side-filter-label">{label}</span>
        <span className="sub">{value}</span>
        <span className="ac-chev" aria-hidden="true"><ChevronRight size={13} /></span>
      </button>
      {sub === id && (
        <div className="side-filter-sub" role="menu" aria-label={label}>{menu}</div>
      )}
    </div>
  );
  return (
    <div className="side-filter-wrap" ref={boxRef}>
      <button
        ref={buttonRef}
        type="button"
        className="iconbtn side-filter-btn"
        data-active={props.filter !== "all"}
        aria-label={`${STR.filter.title}：${info.label}`}
        title={`排序与${STR.filter.title}：${info.label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onKeyDown={onMenuKeys}
        onClick={() => { setOpen((value) => !value); }}
      >
        <ArrowDownWideNarrow size={16} />
      </button>
      <Popover
        open={open}
        className="side-filter-menu"
        role="menu"
        aria-label={STR.filter.title}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            if (sub !== null) { setSub(null); return; }
            close();
            buttonRef.current?.focus();
            return;
          }
          if (event.key === "ArrowLeft" && sub !== null) { event.preventDefault(); setSub(null); return; }
          onMenuKeys(event);
        }}
      >
        <div className="side-filter-group">
          {groupRow("sort", STR.filter.sortBy, sortLabel, SORT_CHOICES.map((c) => (
            <button key={c.value} aria-label={c.label} data-sort-choice={c.value} className="menu-item" role="menuitemradio" aria-checked={props.sort === c.value}
              onClick={() => { props.onSort(c.value); close(); }}>
              <span className="side-filter-label">{c.label}</span>
              <span className="side-filter-check" aria-hidden="true">{props.sort === c.value ? <Check size={13} /> : null}</span>
            </button>
          )))}
          {groupRow("filter", STR.filter.title, info.label, props.filterCounts.map((f) => (
            <button
              key={f.id}
              type="button"
              role="menuitemradio"
              aria-checked={props.filter === f.id}
              aria-label={`${f.label}（${String(f.count)}）`}
              data-filter={f.id}
              className="menu-item"
              title={f.id === "running" ? SESSION_FILTER_NOTE : undefined}
              onClick={() => { props.onChangeFilter(f.id); close(); }}
            >
              <span className="side-filter-label">{f.label}</span>
              <span className="sub num">{f.count}</span>
              <span className="side-filter-check" aria-hidden="true">{props.filter === f.id ? <Check size={13} /> : null}</span>
            </button>
          )))}
        </div>
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={props.density === "compact"}
          aria-label={STR.filter.compact}
          className="menu-item"
          onKeyDown={onMenuKeys}
          onClick={() => {
            props.onChangeDensity(props.density === "compact" ? "comfortable" : "compact");
            close();
          }}
        >
          <span className="side-filter-label">{STR.filter.compact}</span>
          <span className="side-filter-check" aria-hidden="true">{props.density === "compact" ? <Check size={13} /> : null}</span>
        </button>
        <div className="menu-sep" role="separator" />
        {/* 参考里置灰的「恢复默认」：没有可恢复的东西就置灰（而不是点了没反应）。 */}
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          disabled={isDefault}
          aria-label={STR.filter.reset}
          onClick={() => {
            props.onSort("recent");
            props.onChangeFilter("all");
            props.onChangeDensity("comfortable");
            close();
          }}
        >
          <span className="side-filter-label">{STR.filter.reset}</span>
        </button>
      </Popover>
    </div>
  );
}
