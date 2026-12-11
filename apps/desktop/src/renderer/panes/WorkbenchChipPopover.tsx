import { lazy, useEffect, useRef } from "react";
import { Check, Folder } from "lucide-react";
import type { ProjectRecord } from "../../../../../src/main/ipc-protocol";
import { Popover } from "../components/Popover";
import { fitAnchoredFixedPopover } from "../components/popover-bounds";
import { menuNavIndex } from "../components/popover-keys";
import { STR } from "../strings";
import type { WorkbenchShellDeps } from "./workbench-view-deps";

const AddProjectMenu = lazy(() => import("../components/AddProjectMenu").then((m) => ({ default: m.AddProjectMenu })));

export function useWorkbenchChipPopover(chipOpen: boolean, chipRef: WorkbenchShellDeps["chipRef"]) {
  // 项目弹层：以真实触发按钮为锚点做 fixed 定位，按上下余量翻向并限高。
  useEffect(() => {
    if (!chipOpen) return;
    const row = chipRef.current;
    if (row === null) return;
    const anchorEl = (): HTMLElement => (chipTriggerRef.current?.isConnected === true ? chipTriggerRef.current : null)
      ?? document.querySelector<HTMLElement>('[data-project-picker="header"] > button, [data-project-picker="chip"] > button') ?? row;
    const place = (): void => {
      const pop = row.querySelector<HTMLElement>(".chip-pop");
      if (pop === null) return;
      const box = fitAnchoredFixedPopover(anchorEl().getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
      pop.classList.toggle("down", box.down);
      Object.assign(pop.style, { position: "fixed", left: `${String(box.left)}px`, right: "auto", width: `${String(box.width)}px`, top: box.top === null ? "auto" : `${String(box.top)}px`, bottom: box.bottom === null ? "auto" : `${String(box.bottom)}px`, maxHeight: `${String(box.maxHeight)}px` });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(row);
    const a = anchorEl();
    if (a !== row) ro.observe(a);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); ro.disconnect(); };
  }, [chipOpen, chipRef]);
  const chipTriggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!chipOpen) return;
    const row = chipRef.current;
    row?.querySelector<HTMLInputElement>(".chip-search")?.focus();
    return () => {
      const active = document.activeElement;
      const lost = active === null || active === document.body || (row !== null && row.contains(active));
      if (lost && chipTriggerRef.current?.isConnected === false) chipTriggerRef.current = document.querySelector<HTMLButtonElement>('[data-project-picker="header"] > button, [data-project-picker="chip"] > button');
      if (lost) chipTriggerRef.current?.focus();
    };
  }, [chipOpen, chipRef]);
  return chipTriggerRef;
}

type WorkbenchChipPopoverProps = Pick<WorkbenchShellDeps,
  "chipRef" | "chipOpen" | "chipQuery" | "setChipQuery" | "chipRecent" | "chipList"
  | "projects" | "activeWorkspace" | "handleAddProject" | "handleCloneProject" | "closeChip" | "setNewProjectOpen"
> & { selectProject: (project: ProjectRecord) => void };

export function WorkbenchChipPopover({
  chipRef, chipOpen, chipQuery, setChipQuery, chipRecent, chipList, projects, activeWorkspace,
  selectProject, handleAddProject, handleCloneProject, closeChip, setNewProjectOpen,
}: WorkbenchChipPopoverProps) {
  /* 「全部项目」弹层（2026-12-01 规范）：环境下拉底部的二级入口。
     容器带 chipRef —— 弹层的定位（翻转/限高）与焦点归还都靠它。
     带搜索 + 添加项目（打开文件夹 / 新建项目 / 克隆 / 最近打开）。
     挂在页面级而非首页内 —— 会话页也要能选环境。
     向上开：选项目时仍能看到 composer。 */
  return (
    <div ref={chipRef} className="chip-pop-anchor">
      <Popover
        open={chipOpen}
        up
        className="chip-pop"
        id="project-picker"
        role="dialog"
        aria-label={STR.empty.projectsLabel}
        onKeyDown={(e) => {
          const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(".chip-list .menu-item:not(:disabled)"));
          if (items.length === 0) return;
          const current = items.indexOf(document.activeElement as HTMLButtonElement);
          if (current < 0 && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          const next = menuNavIndex(e.key, current, items.length);
          if (next === null) return;
          e.preventDefault();
          items[next]?.focus();
        }}
      >
        <input
          className="chip-search"
          aria-label={STR.empty.searchProjects}
          placeholder={STR.empty.searchProjects}
          value={chipQuery}
          onChange={(e) => { setChipQuery(e.target.value); }}
        />
        <div className="chip-list">
          {chipRecent === null && <div className="menu-note">{STR.common.loading}</div>}
          {chipRecent !== null && chipList.length === 0 && (
            <div className="menu-note">{projects.length === 0 ? STR.empty.pickProject : STR.empty.noProjectMatch}</div>
          )}
          {chipList.map((p) => {
            return (
              <button
                key={p.id}
                className={"menu-item" + (p.path === activeWorkspace ? " on" : "")}
                title={p.path}
                aria-current={p.path === activeWorkspace ? true : undefined}
                onClick={() => { selectProject(p); }}
              >
                <span className="mi-ico" aria-hidden="true"><Folder size={12} /></span>
                <span>{p.name || p.path.slice(p.path.lastIndexOf("/") + 1)}</span>
                <span className="sub">{p.path}</span>
                {p.path === activeWorkspace && <Check size={12} className="mi-check" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
        <div className="chip-foot">
          <AddProjectMenu
            onPickDirectory={() => window.agent.pickDirectory()}
            onAddProject={handleAddProject}
            onOpenNewProjectDialog={() => { closeChip(); setNewProjectOpen(true); }}
            onCloneProject={handleCloneProject}
            activePaths={projects.map((p) => p.path)}
          />
          <div className="menu-note">{STR.empty.dropHint}</div>
        </div>
      </Popover>
    </div>
  );
}
