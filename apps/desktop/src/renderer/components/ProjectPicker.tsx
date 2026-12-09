// 项目选择器（2026-12-06 · 第二批第 1 项）。
//
// 为什么抽出来：这套「最近项目 / 本机 / 其余项目 / 全部项目…」原本是**内联在 Composer.tsx
// 里的 ~68 行 JSX**，而顶栏那枚项目芯片是个只读 `<span class="tb-workspace">`——
// 同一个「任务在哪个项目里跑」的事实，一处能选、一处只能看。
// 业主裁定：进入任务后项目芯片**只放顶栏**且必须能选；首页没有顶栏，保留在底栏。
// 两处共用本组件，菜单内容与选中判据只有一份。
//
// 开合状态仍归调用方（受控）：底栏走 Composer 的浮层互斥槽，顶栏自持。
import { FolderOpen } from "lucide-react";
import type { ReactNode, Ref } from "react";
import type { ProjectRecord } from "../../../../../src/main/ipc-protocol";
import { ChevronDown } from "lucide-react";
import { useStrings } from "../state/locale";

export interface ProjectPickerProps {
  /** 芯片上显示的名字（调用方用 environmentLabel 算，保持单一口径）。 */
  label: string;
  activePath?: string | null;
  recent?: readonly ProjectRecord[];
  projects?: readonly ProjectRecord[];
  onSelect: (project: ProjectRecord | null) => void;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  disabled?: boolean;
  /** 外点/Esc 由调用方的 usePopoverDismiss 持有，这里只接 ref。 */
  wrapRef?: Ref<HTMLDivElement>;
  triggerRef?: Ref<HTMLButtonElement>;
  browseAllRef?: Ref<HTMLButtonElement>;
  onOpenBrowser?: (anchor: HTMLButtonElement) => void;
  /** "chip" = 底栏胶囊；"header" = 顶栏小芯片（几何跟 .tb-workspace 一致）。 */
  variant?: "chip" | "header";
  /** 底栏用于浮层互斥对账的属性；顶栏不传。 */
  controlName?: string;
  /** 菜单尾部追加区（工作树动作）。 */
  footer?: ReactNode;
}

export function ProjectPicker(props: ProjectPickerProps): React.JSX.Element {
  const STR = useStrings();
  const recent = props.recent ?? [];
  const recentPaths = new Set(recent.map((p) => p.path));
  const others = (props.projects ?? []).filter((p) => !recentPaths.has(p.path));
  const nameOf = (p: ProjectRecord): string => p.name || p.path.slice(p.path.lastIndexOf("/") + 1);
  const header = props.variant === "header";
  const row = (project: ProjectRecord, key: string): React.JSX.Element => (
    <button
      key={key}
      type="button"
      role="menuitemradio"
      aria-checked={project.path === props.activePath}
      className={"menu-item pp-row" + (project.path === props.activePath ? " on" : "")}
      onClick={() => { props.onSelect(project); props.onClose(); }}
    ><span>{nameOf(project)}</span>{project.path === props.activePath && <span className="check" aria-hidden="true">✓</span>}</button>
  );
  return (
    <div
      style={{ position: "relative", display: header ? "inline-flex" : undefined }}
      ref={props.wrapRef}
      {...(props.controlName !== undefined ? { "data-composer-control": props.controlName } : {})}
      data-project-picker={props.variant ?? "chip"}
    >
      <button
        ref={props.triggerRef}
        className={header ? "tb-workspace tb-workspace-btn" : "attach-btn labeled"}
        title={props.label}
        aria-label={STR.composer.environmentAria}
        aria-haspopup="menu"
        aria-expanded={props.open}
        disabled={props.disabled === true}
        onClick={props.onToggle}
      >
        <FolderOpen size={header ? 12 : 13} aria-hidden="true" />
        {/* 2026-12-06（验收小修 1b）：不再用固定 18 字符中间截断。
            改前无论空间多宽都先砍成 18 字——宽屏下也看不到完整项目名。
            现在交给 CSS：名字占满可用宽，**放不下才截**（text-overflow）；
            底栏那份另有容器查询在 ≤430px 收成图标。完整名始终在 title 里。 */}
        <span className={header ? "tb-workspace-name" : "pp-name"}>{props.label}</span>
        {/* 2026-12-06（验收小修 1a）：下拉箭头——没它顶栏芯片看着仍像只读标签。 */}
        <span className="pp-caret" aria-hidden="true"><ChevronDown size={10} /></span>
      </button>
      {props.open && (
        <div className="slash-menu pop show" role="menu" aria-label={STR.composer.environmentAria}>
          {recent.length > 0 && (
            <>
              <div className="menu-group-label" role="presentation">{STR.composer.recentEnvironments}</div>
              {recent.map((p) => row(p, "recent-" + p.id))}
              <div className="menu-sep" role="presentation" />
            </>
          )}
          <button
            type="button"
            role="menuitemradio"
            aria-checked={props.activePath == null}
            className={"menu-item pp-row" + (props.activePath == null ? " on" : "")}
            onClick={() => { props.onSelect(null); props.onClose(); }}
          ><span>{STR.composer.thisComputer}</span>{props.activePath == null && <span className="check" aria-hidden="true">✓</span>}</button>
          {others.map((p) => row(p, p.id))}
          {props.onOpenBrowser !== undefined && (
            <>
              <div className="menu-sep" role="presentation" />
              <button
                type="button"
                role="menuitem"
                className="menu-item pp-row"
                ref={props.browseAllRef}
                onClick={(event) => { props.onClose(); props.onOpenBrowser?.(event.currentTarget); }}
              ><span>{STR.composer.browseAllProjects}</span></button>
            </>
          )}
          {props.footer}
        </div>
      )}
    </div>
  );
}