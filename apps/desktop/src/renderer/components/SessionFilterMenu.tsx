// 侧栏会话筛选菜单（2026-11-01：从 Sidebar 抽出，Sidebar 触到 1200 行帽）。
//
// 为什么不用 Radix DropdownMenu：本仓装的 2.2 版 popper 在侧栏里退成 position:static，
// 菜单会落到 x=87 的左缘并盖住项目名（真机截图）。这里用仓库自己的 Popover 基座：
// 浮层锚在触发器外层 `.side-filter-wrap`（position:relative），右下贴按钮；
// 外点/Esc 关闭仍走 usePopoverDismiss，键盘与读屏语义用 menuitemradio/checkbox。
import { useRef, useState } from "react";
import { Check, Filter } from "lucide-react";
import { useStrings } from "../state/locale";
import type { SessionFilterId } from "../sessions-view";
import { Popover, useMenuKeyboard, usePopoverDismiss } from "./Popover";
import "./sidebar-filter.css";

export function SessionFilterMenu(props: {
  filter: SessionFilterId;
  filterCounts: readonly { id: SessionFilterId; label: string; count: number }[];
  density: "comfortable" | "compact";
  onChangeFilter: (next: SessionFilterId) => void;
  onChangeDensity: (next: "comfortable" | "compact") => void;
  /** 可清理的空任务数；0 时不渲染入口（业主：N 为 0 时不显示）。 */
  emptyCount: number;
  onTidyEmpty: () => void;
}): React.JSX.Element {
  const STR = useStrings();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  /** 菜单开着时把下方的空态整块收掉（2026-12-03 业主截图第 5/6 张）。
   *  菜单向下开、压在空态上时，空态文案会被**切成两半**——左边露出两个残字
   *  （业主截图里就是「「」和「清」挂在菜单左边）。
   *  浮层盖住东西是正常的，切出残字不是。
   *  而空态的内容与菜单重复（都在说「这个筛选下没有任务」），收起不丢信息。
   *  为什么不改菜单方向：向上开会被 .sidenav 的 overflow:auto 裁掉，菜单内容直接消失；
   *  而向下开才是常规下拉菜单的方向（贴着触发器）。 */
  const close = (): void => { setOpen(false); };
  usePopoverDismiss(open, close, boxRef, buttonRef);
  // 2026-11-02 审查补漏：换成自绘菜单后丢掉了方向键导航（Radix 原本提供）。
  // role=menu + menuitemradio 的键盘契约必须自己补上，否则键盘用户进得去、选不了。
  const onMenuKeys = useMenuKeyboard(open, setOpen, boxRef);
  return (
    <div className="side-filter-wrap" ref={boxRef}>
      <button
        ref={buttonRef}
        type="button"
        className="iconbtn side-filter-btn"
        data-active={props.filter !== "all"}
        aria-label={STR.sessionFilter.filterAria.replace("{title}", STR.filter.title).replace("{label}", STR.filter[props.filter])}
        title={STR.sessionFilter.filterAria.replace("{title}", STR.filter.title).replace("{label}", STR.filter[props.filter])}
        aria-haspopup="menu"
        aria-expanded={open}
        onKeyDown={onMenuKeys}
        onClick={() => { setOpen((value) => !value); }}
      >
        <Filter size={14} />
      </button>
      <Popover
        open={open}
        className="side-filter-menu"
        role="menu"
        aria-label={STR.filter.title}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            close();
            buttonRef.current?.focus();
            return;
          }
          onMenuKeys(event);
        }}
      >
        {props.filterCounts.map((f) => (
          <button
            key={f.id}
            type="button"
            role="menuitemradio"
            aria-checked={props.filter === f.id}
            aria-label={STR.sessionFilter.filterCountAria.replace("{label}", STR.filter[f.id]).replace("{count}", String(f.count))}
            data-filter={f.id}
            className="menu-item"
            title={f.id === "running" ? STR.filter.note : undefined}
            onClick={() => { props.onChangeFilter(f.id); close(); }}
          >
            <span className="side-filter-label">{STR.filter[f.id]}</span>
            <span className="sub num">{f.count}</span>
            <span className="side-filter-check" aria-hidden="true">{props.filter === f.id ? <Check size={13} /> : null}</span>
          </button>
        ))}
        <div className="menu-sep" role="separator" />
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={props.density === "compact"}
          aria-label={STR.filter.compact}
          className="menu-item"
          onClick={() => {
            props.onChangeDensity(props.density === "compact" ? "comfortable" : "compact");
            close();
          }}
        >
          <span className="side-filter-label">{STR.filter.compact}</span>
          <span className="side-filter-check" aria-hidden="true">{props.density === "compact" ? <Check size={13} /> : null}</span>
        </button>
        {/* 2026-12-03 业主：入口在侧栏筛选菜单，N 为 0 时不显示。 */}
        {props.emptyCount > 0 && (
          <>
            <div className="menu-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              data-tidy-empty="true"
              aria-label={STR.filter.tidyEmpty.replace("{n}", String(props.emptyCount))}
              onClick={() => { close(); props.onTidyEmpty(); }}
            >
              <span className="side-filter-label">{STR.filter.tidyEmpty.replace("{n}", String(props.emptyCount))}</span>
            </button>
          </>
        )}
      </Popover>
    </div>
  );
}
