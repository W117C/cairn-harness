import type { Dispatch,MutableRefObject,SetStateAction } from 'react';
// useProjectActions: extracted without changing event or callback behavior.
import { useCallback } from "react";
import type { ProjectDiagnosis,ProjectRecord } from "../../../../../src/main/ipc-protocol";
import { STR } from "../strings";
import { toast } from "../toast";

interface ProjectActionsDeps {
  setProjects: Dispatch<SetStateAction<ProjectRecord[]>>;
  projectsRef: MutableRefObject<ProjectRecord[]>;
  setRegistryNotice: Dispatch<SetStateAction<string | null>>;
  setImportDiagnosis: (value: { path: string; name: string; diagnosis: ProjectDiagnosis } | null) => void;
  setLastError: (message: string, sessionId?: string | undefined) => void;
  refreshSessions: () => Promise<void>;
  setActiveWorkspace: Dispatch<SetStateAction<string | null>>;
  activeWorkspaceRef: MutableRefObject<string | null>;
  setProjectRemoveConfirm: Dispatch<SetStateAction<ProjectRecord | null>>;
  newSessionRef: MutableRefObject<(() => void) | null>;
}

/** 新建项目的两条通道：`blank` 只建目录+登记（createProject），其余走模板（projectCreateFromTemplate）。
 *  单源给渲染层与判卷看，别在两处各写一个 templateId === "blank"。 */
export function createProjectKind(templateId: string): "blank" | "template" {
  return templateId === "blank" ? "blank" : "template";
}

export function useProjectActions(deps: ProjectActionsDeps) {
  const { setProjects, projectsRef, setRegistryNotice, setImportDiagnosis, setLastError, refreshSessions, setActiveWorkspace, activeWorkspaceRef, setProjectRemoveConfirm, newSessionRef } = deps;
  const refreshProjects = useCallback(async (): Promise<void> => {
    const registered = await window.agent.listProjects();
    // 同一拍的新会话要能区分刚登记的项目和自动分配的临时目录。
    projectsRef.current = registered;
    setProjects(registered);
    setRegistryNotice(null);
  }, [projectsRef, setProjects, setRegistryNotice]);

  /** v12 导入诊断：只读判定，失败如实报错（诊断是提示面，取不到就说取不到，不摆假绿）。 */
  const diagnoseImported = useCallback(async (name: string, path: string): Promise<void> => {
    try {
      const diagnosis = await window.agent.projectDiagnose(path);
      if (activeWorkspaceRef.current === path) setImportDiagnosis({ path, name, diagnosis });
    } catch (err) {
      if (activeWorkspaceRef.current !== path) return;
      setLastError(STR.errors.diagnoseFailed.replace("{message}", err instanceof Error ? err.message : String(err)));
    }
  }, [setLastError, setImportDiagnosis, activeWorkspaceRef]);

  /** 打开、拖入、最近打开和克隆共用同一套工作区切换。 */
  const openProject = useCallback(async (path: string, message: string): Promise<void> => {
    const record = await window.agent.addProject({ path });
    await refreshProjects();
    refreshSessions();
    const switching = activeWorkspaceRef.current !== record.path;
    // 新对话会触碰最近使用记录。先指向新目录，再解绑旧会话；同目录保留对话。
    setActiveWorkspace(record.path);
    activeWorkspaceRef.current = record.path;
    if (switching) newSessionRef.current?.();
    toast.success(message.replace("{name}", record.name));
    void diagnoseImported(record.name, record.path);
  }, [refreshProjects, refreshSessions, diagnoseImported, setActiveWorkspace, activeWorkspaceRef, newSessionRef]);

  const handleAddProject = useCallback((path: string) => openProject(path, STR.toast.projectAdded), [openProject]);

  /** 克隆：先克隆后登记；成功切过去 + Toast；失败 throw（表单内 fail-visible 显示 git 原话）。 */
  const handleCloneProject = useCallback(async (url: string, parentDir: string): Promise<void> => {
    const cloned = await window.agent.gitClone({ url, parentDir });
    if (!cloned.ok) throw new Error(cloned.error);
    await openProject(cloned.path, STR.toast.projectCloned);
  }, [openProject]);

  /** 显示名 / 默认运行位置：同路径 upsert（addProject 既有语义，零新通道）。 */
  const handleUpdateProject = useCallback(async (p: ProjectRecord, patch: { name?: string; defaultLocation?: string }): Promise<void> => {
    // 由调用入口呈现错误：设置弹窗收到拒绝后必须保留草稿，不能被当成保存成功。
    await window.agent.addProject({
      path: p.path,
      name: patch.name ?? p.name,
      defaultLocation: patch.defaultLocation ?? p.defaultLocation,
    });
    await refreshProjects();
    refreshSessions();
  }, [refreshProjects, refreshSessions]);

  /** 移除项目（必问闸 + 明说不删文件；确认文案走 STR——「不删除文件」四个字必须在）。
   *  2026-10-17：确认由原生 window.confirm 换成产品自绘卡；真正执行拆到 doRemoveProject。 */
  const doRemoveProject = useCallback(async (p: ProjectRecord): Promise<void> => {
    await window.agent.removeProject(p.id);
    await refreshProjects();
    refreshSessions();
  }, [refreshProjects, refreshSessions]);
  const handleRemoveProject = useCallback(async (p: ProjectRecord): Promise<void> => {
    setProjectRemoveConfirm(p);
  }, []);

  /** v36：目录被移动/改名后重新定位。成功后刷新项目与会话；若正停在这个项目，工作区跟着换到新路径。 */
  const handleRelocateProject = useCallback(async (p: ProjectRecord, nextPath: string): Promise<void> => {
    try {
      const updated = await window.agent.relocateProject(p.id, nextPath);
      await refreshProjects();
      if (activeWorkspaceRef.current === p.path) {
        setActiveWorkspace(updated.path);
        activeWorkspaceRef.current = updated.path;
      }
      refreshSessions();
      toast.success(STR.toast.projectRelocated.replace("{name}", updated.name));
    } catch (err) {
      toast.error(`项目重新定位失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [refreshProjects, refreshSessions, setActiveWorkspace, activeWorkspaceRef]);

  const handleRevealProject = useCallback((p: Pick<ProjectRecord, "path">): void => {
    void window.agent.revealInFinder(p.path).then((r) => {
      if (!r.ok) toast.error(r.error ?? "无法在 Finder 中显示");
    }, (err: unknown) => { toast.error(err instanceof Error ? err.message : String(err)); });
  }, []);

  /** 新建项目 Dialog 提交：建项 → 刷新 → 切过去 → Toast → 聚焦输入框（brief 第四节）。 */
  const handleCreateFromDialog = useCallback(async (input: { name: string; templateId: string; parentDir?: string }): Promise<void> => {
    // 「空白项目」走 createProject（只建目录 + 登记，不套模板）；其余仍走模板建项。
    // 这条通道此前在渲染层零调用点（第 642 页审计的 P1），空白项目卡是它的可见入口。
    const r = createProjectKind(input.templateId) === "blank"
      ? await window.agent.createProject({ name: input.name, ...(input.parentDir !== undefined ? { parentDir: input.parentDir } : {}) })
      : await window.agent.projectCreateFromTemplate(input);
    if (!r.ok) throw new Error(r.message);
    await refreshProjects();
    refreshSessions();
    setActiveWorkspace(r.path);
    activeWorkspaceRef.current = r.path;
    toast.success(STR.toast.projectCreated.replace("{name}", r.name));
    // 聚焦输入框（brief 第四节）：回新会话空态 + 焦点落回任务输入。
    newSessionRef.current?.();
    requestAnimationFrame(() => {
      document.querySelector<HTMLTextAreaElement>('textarea[aria-label="任务输入"]')?.focus();
    });
  }, [refreshProjects, refreshSessions]);


  return { handleAddProject, handleCloneProject, handleUpdateProject, doRemoveProject, handleRemoveProject, handleRevealProject, handleRelocateProject, handleCreateFromDialog };
}
