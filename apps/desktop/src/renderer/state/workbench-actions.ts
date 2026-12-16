import { useCallback, useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { AgentEvent } from "../../../../../src/main/ipc-protocol";
import type { FindBarHandle } from "../app-controls";
import { formatRevertNotice } from "../projections";
import { findSessionByRef, type WorkspaceSession } from "../sessions-view";
import type { SurfaceError } from "../surface-error";
import { toast } from "../toast";
import { transcriptFileName, transcriptMarkdown } from "../transcript";
import type { RevertTurnTarget } from "./message-actions";

export interface WorkbenchActionsDeps {
  activeId: string | null;
  activeIdRef: MutableRefObject<string | null>;
  activeWorkspace: string | null;
  activeWorkspaceRef: MutableRefObject<string | null>;
  events: AgentEvent[];
  sessions: WorkspaceSession[];
  findOpen: boolean;
  cheatOpen: boolean;
  findRef: MutableRefObject<FindBarHandle | null>;
  setLastError: (message: string | SurfaceError, sessionId?: string) => void;
  setLastNotice: (message: string, sessionId?: string) => void;
  setFindOpen: Dispatch<SetStateAction<boolean>>;
  setCheatOpen: Dispatch<SetStateAction<boolean>>;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  setBarRenaming: Dispatch<SetStateAction<{ id: string; text: string } | null>>;
  handleAddProject: (path: string) => Promise<void>;
}

export function useWorkbenchActions(deps: WorkbenchActionsDeps) {
  const {
    activeId,
    activeIdRef,
    activeWorkspace,
    activeWorkspaceRef,
    events,
    sessions,
    findOpen,
    cheatOpen,
    findRef,
    setLastError,
    setLastNotice,
    setFindOpen,
    setCheatOpen,
    setPaletteOpen,
    setBarRenaming,
    handleAddProject,
  } = deps;

  const [revertConfirm, setRevertConfirm] = useState<RevertTurnTarget | null>(null);

  const doRevertTurn = useCallback(({ sessionId, workspace, round }: RevertTurnTarget) => {
    const isViewingTarget = () => activeIdRef.current === sessionId && activeWorkspaceRef.current === workspace;
    const showError = (message: string) => {
      if (isViewingTarget()) setLastError(message, sessionId);
      else toast.error(message);
    };
    void window.agent.revertTurn(sessionId, round, workspace ?? undefined).then((r) => {
      if (!r.ok) { showError(r.error ?? "回滚失败"); return; }
      const notice = formatRevertNotice(round, r);
      if (isViewingTarget()) setLastNotice(notice, sessionId);
      else toast(notice);
    }, (err: unknown) => {
      showError(`回滚失败：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [setLastError, setLastNotice]);

  const handleRevertTurn = useCallback((round: number) => {
    const sessionId = activeIdRef.current;
    if (sessionId !== null) setRevertConfirm({ sessionId, workspace: activeWorkspaceRef.current, round });
  }, []);

  const handleOpenPalette = useCallback((): void => {
    setPaletteOpen(true);
  }, []);

  const focusComposer = useCallback((): void => {
    requestAnimationFrame(() => {
      document.querySelector<HTMLTextAreaElement>(".composer-card textarea")?.focus();
    });
  }, []);

  const closeFind = useCallback((): void => {
    setFindOpen(false);
    focusComposer();
  }, [focusComposer]);

  const closeCheat = useCallback((): void => {
    setCheatOpen(false);
    focusComposer();
  }, [focusComposer]);

  const toggleCheat = useCallback((): void => {
    if (cheatOpen) closeCheat();
    else setCheatOpen(true);
  }, [cheatOpen, closeCheat]);

  const pickAndAddProject = useCallback(async (): Promise<void> => {
    try {
      const path = await window.agent.pickDirectory();
      if (path === null) return;
      await handleAddProject(path);
    } catch (err: unknown) {
      toast.error(`添加项目失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [handleAddProject]);

  const copyTranscript = useCallback((): void => {
    if (activeId === null) { toast.error("先打开一个会话再复制"); return; }
    const title = findSessionByRef(sessions, activeId, activeWorkspace ?? undefined)?.title ?? activeId;
    const text = transcriptMarkdown(events, title);
    void navigator.clipboard.writeText(text).then(
      () => { toast.success("已复制整段对话"); },
      (err: unknown) => { toast.error(`复制失败：${err instanceof Error ? err.message : String(err)}`); },
    );
  }, [activeId, activeWorkspace, events, sessions]);

  const exportTranscriptFile = useCallback((): void => {
    if (activeId === null) { toast.error("先打开一个会话再导出"); return; }
    const title = findSessionByRef(sessions, activeId, activeWorkspace ?? undefined)?.title ?? activeId;
    void window.agent.exportTranscript(transcriptMarkdown(events, title), transcriptFileName(title)).then((r) => {
      if (r.ok) { toast.success(`已导出：${r.path ?? ""}`); return; }
      if (r.canceled === true) { toast("已取消导出"); return; }
      toast.error(`导出失败：${r.error ?? "未知原因"}`);
    }).catch((err: unknown) => {
      toast.error(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [activeId, activeWorkspace, events, sessions]);

  const startBarRename = useCallback((): boolean => {
    const sid = activeIdRef.current;
    if (sid === null) return false;
    setBarRenaming({ id: sid, text: findSessionByRef(sessions, sid, activeWorkspaceRef.current ?? undefined)?.title ?? sid });
    return true;
  }, [sessions]);

  const findStep = useCallback((dir: 1 | -1): boolean => {
    if (findOpen) { findRef.current?.step(dir); return true; }
    if (activeIdRef.current === null) return false;
    setFindOpen(true);
    findRef.current?.focus();
    return true;
  }, [findOpen]);

  const openFindBar = useCallback((): void => {
    if (activeIdRef.current === null) { toast.error("先打开一个会话再查找"); return; }
    setFindOpen(true);
    findRef.current?.focus();
  }, []);

  return {
    revertConfirm,
    setRevertConfirm,
    doRevertTurn,
    handleRevertTurn,
    handleOpenPalette,
    focusComposer,
    closeFind,
    closeCheat,
    toggleCheat,
    pickAndAddProject,
    copyTranscript,
    exportTranscriptFile,
    startBarRename,
    findStep,
    openFindBar,
  };
}
