// 列表页壳（兼容层）：2026-12-02 起几何与层级全部交给 ui/PageShell（列表页 960）。
// 保留 PageFrame 这个名字因为十来个面板已经在用；它现在只做「搜索 / 筛选 / 刷新 → PageShell.tools」的映射，
// 不再自己声明 max-width 或标题字号。
import { RotateCw, Search } from "lucide-react";
import type { PageFilterItem } from "../navigation";
import { useStrings } from "../state/locale";
import { PageShell } from "./ui";

export interface PageFrameProps {
  title: string;
  /** 标题的暗色尾缀（2026-11-04 自动化页「自动化 工作流」双色调形制）；缺省不渲染。 */
  titleAccent?: string;
  /** 标题下的一句副标题（暗色说明行）；缺省不渲染。 */
  subtitle?: string;
  search?: {
    label: string;
    value: string;
    onChange: (value: string) => void;
  };
  onRefresh?: () => void;
  filters?: readonly PageFilterItem[];
  activeFilter?: string;
  onFilter?: (id: string) => void;
  inlineFilter?: boolean;
  actions?: React.ReactNode;
  children: React.ReactNode;
}

export function PageFrame(props: PageFrameProps): React.JSX.Element {
  const STR = useStrings();
  const filters = props.filters ?? [];
  const selectedFilter = props.activeFilter ?? filters[0]?.id ?? "";
  const hasTools = props.search !== undefined || props.actions !== undefined || (filters.length > 0 && props.onFilter !== undefined);
  return (
    <PageShell
      title={props.titleAccent === undefined ? props.title : <>{props.title}<span className="ui-page-title-accent"> {props.titleAccent}</span></>}
      {...(props.subtitle === undefined ? {} : { description: props.subtitle })}
      width="list"
      {...(props.onRefresh === undefined ? {} : {
        actions: (
          <button type="button" className="ui-btn" onClick={props.onRefresh} aria-label={STR.common.retry} title={STR.common.retry}>
            <RotateCw size={14} aria-hidden="true" />
          </button>
        ),
      })}
      {...(hasTools ? {
        tools: (
          <>
            {props.actions}
            {props.search !== undefined && (
              <label className="ui-search">
                <Search size={14} aria-hidden="true" />
                <input
                  value={props.search.value}
                  placeholder={props.search.label}
                  aria-label={props.search.label}
                  onChange={(event) => { props.search?.onChange(event.target.value); }}
                />
              </label>
            )}
            {filters.length > 0 && props.onFilter !== undefined && (
              <div className="ui-chips" role="group" aria-label={STR.navigation.filter}>
                {filters.map((filter) => (
                  <button
                    type="button"
                    key={filter.id}
                    className="ui-chip"
                    aria-pressed={selectedFilter === filter.id}
                    data-on={selectedFilter === filter.id ? "true" : undefined}
                    onClick={() => { props.onFilter?.(filter.id); }}
                  >
                    {filter.label}
                  </button>
                ))}
              </div>
            )}
          </>
        ),
      } : {})}
    >
      {props.children}
    </PageShell>
  );
}
