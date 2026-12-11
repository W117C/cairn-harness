// 项目清单簇（2026-12-06 最后一轮收尾：从 workbench.ts 纯搬移）。
//
// 为什么搬：workbench.ts 1210 行、超过渲染层 1200 行帽（renderer-layer-check I4）。
// 这簇（三份清单 + 两个拉取器 + 两个开合口）自成一体、与其它状态无交叉，
// 搬出去是**纯搬移**：逻辑一字不改、截图零差异。
//
// 搬的是什么（逐项，别当成新功能）：
//  · touchWorkspace：最近打开上报（归属已注册项目才上报，纯副作用、失败只 warn）
//  · refreshChipRecent：空屏项目 chip 的「最近打开」清单（含已移除项，失败=空表）
//  · recentEnvironmentProjects：composer 项目下拉顶部的「最近项目」组（只留仍登记的）
//  · openChipPopover / closeChip / chipOpen / chipQuery / chipRecent / chipRef
//
// 判卷读的是「面」（readAppSurface），搬家不影响锚点；位置敏感的判卷只更新取料路径。
import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import type { ProjectListEntry, ProjectRecord } from "../../../../../src/main/ipc-protocol";
import { usePopoverDismiss } from "../usePopoverDismiss";

export interface ProjectLists {
  /** 全部已登记项目（顶层 workbench 自己持有，这里只读镜像）。 */
  projects: readonly ProjectListEntry[];
  /** 空屏项目 chip 弹层：开合 + 查询 + 最近清单。 */
  chipOpen: boolean;
  chipQuery: string;
  setChipQuery: React.Dispatch<React.SetStateAction<string>>;
  chipRecent: ProjectRecord[] | null;
  chipRef: React.RefObject<HTMLDivElement | null>;
  closeChip: () => void;
  openChipPopover: () => void;
  /** composer 项目下拉顶部的「最近项目」组。 */
  recentEnvironmentProjects: readonly ProjectRecord[];
  /** 最近打开上报（纯副作用）。 */
  touchWorkspace: (path: string | null) => void;
}

export function useProjectLists(deps: {
  projects: readonly ProjectListEntry[];
  projectsRef: React.RefObject<ProjectRecord[]>;
  showEmpty: boolean;
  activeWorkspace: string | null;
}): ProjectLists {
  const { projects, projectsRef, showEmpty, activeWorkspace } = deps;

  // 空屏（对话未开：无会话且零事件）——项目选择弹层与居中枢位布局都以此为准。
  const [chipOpen, setChipOpen] = useState(false);
  const [chipQuery, setChipQuery] = useState("");
  const [chipRecent, setChipRecent] = useState<ProjectRecord[] | null>(null);
  const chipRef = useRef<HTMLDivElement | null>(null);
  const closeChip = useCallback(() => { setChipOpen(false); }, []);
  usePopoverDismiss(chipOpen, closeChip, chipRef);

  /** 「最近打开」（P1-4）：归属为已注册项目才上报；纯副作用，失败吞掉只留 console.warn，
   *  绝不因它挡住打开/新建的主路径。 */
  const touchWorkspace = useCallback((path: string | null): void => {
    if (path === null) return;
    const project = projectsRef.current?.find((p) => p.path === path);
    if (project === undefined) return;
    void window.agent.touchProject(project.id).catch((err: unknown) => {
      console.warn("最近打开上报失败（不影响主路径）", err);
    });
  }, [projectsRef]);

  // P2-1 空屏项目 chip：开弹层时拉「最近打开」清单（含已移除）；失败 = 空表不摆假数据。
  const chipRecentSeq = useRef(0);
  const refreshChipRecent = useCallback((): void => {
    setChipRecent(null);
    const seq = ++chipRecentSeq.current;
    void window.agent.listProjects({ includeRemoved: true, recentFirst: true }).then(
      (all) => { if (seq === chipRecentSeq.current) setChipRecent(all.slice(0, 8)); },
      () => { if (seq === chipRecentSeq.current) setChipRecent([]); },
    );
  }, []);
  useEffect(() => { if (showEmpty) refreshChipRecent(); }, [showEmpty, activeWorkspace, projects, refreshChipRecent]);

  // 「最近项目」清单（2026-12-01 规范：项目下拉最上面一组；2026-12-06 改称「最近项目」）。
  // 与 chipRecent 分开：chipRecent 是**首页弹层**用的（只在 showEmpty 时拉，带已移除项）；
  // 这一份给 composer 的项目下拉用 —— 会话页也要能选项目，不能只在首页有「最近」。
  // 只留**仍已登记**的项目（已移除的不给选），上限 8。
  const [recentEnvironmentProjects, setRecentEnvironmentProjects] = useState<readonly ProjectRecord[]>([]);
  const recentEnvSeq = useRef(0);
  const refreshRecentEnvironments = useCallback((): void => {
    const seq = ++recentEnvSeq.current;
    void window.agent.listProjects({ recentFirst: true }).then(
      (all) => {
        if (seq !== recentEnvSeq.current) return;
        const known = new Set(projects.map((project) => project.path));
        setRecentEnvironmentProjects(all.filter((project) => known.has(project.path)).slice(0, 8));
      },
      () => { if (seq === recentEnvSeq.current) setRecentEnvironmentProjects([]); },
    );
  }, [projects]);
  useEffect(() => { refreshRecentEnvironments(); }, [refreshRecentEnvironments]);

  const openChipPopover = useCallback((): void => {
    if (chipOpen) { setChipOpen(false); return; }
    setChipOpen(true);
    setChipQuery("");
    setChipRecent(null);
    refreshChipRecent();
  }, [chipOpen, refreshChipRecent]);

  return {
    projects,
    chipOpen,
    chipQuery,
    setChipQuery,
    chipRecent,
    chipRef,
    closeChip,
    openChipPopover,
    recentEnvironmentProjects,
    touchWorkspace,
  };
}
