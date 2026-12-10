import { useCallback, type MutableRefObject } from "react";
import type { AgentEvent } from "../../../../../src/main/ipc-protocol";
import type { FindBarHandle } from "../app-controls";
import { findSessionByRef, type WorkspaceSession } from "../sessions-view";
import { toast } from "../toast";
import { transcriptFileName, transcriptMarkdown } from "../transcript";

interface WorkbenchUtilityActionsDeps {
  activeId: string | null;
  activeIdRef: MutableRefObject<string | null>;
  activeWorkspace: string | null;
  events: AgentEvent[];
  sessions: WorkspaceSession[];
  handleAddProject: (path: string) => Promise<void>;
  cheatOpen: boolean;
  findOpen: boolean;
  findRef: MutableRefObject<FindBarHandle | null>;
  setPaletteOpen: (open: boolean) => void;
  setCheatOpen: (open: boolean) => void;
  setFindOpen: (open: boolean) => void;
}

export function useWorkbenchUtilityActions({
  activeId, activeIdRef, activeWorkspace, events, sessions, handleAddProject,
  cheatOpen, findOpen, findRef, setPaletteOpen, setCheatOpen, setFindOpen,
}: WorkbenchUtilityActionsDeps) {
  /** ⌘K 命令面板（P3-3）：真开（旧位只给 comingSoon 提示——面板已落地，替换掉）。 */
  const handleOpenPalette = useCallback((): void => {
    setPaletteOpen(true);
  }, []);

  /** 键盘浮层关闭后把光标交回输入框（2026-10-20 真机实测）：⌘K / ⌘F 打开再 Esc，焦点落到 BODY，
   *  用户要继续打字得先点一下输入框。浮层关闭的语义是「回到刚才的写作」，不是「离开输入」。
   *  rAF 等浮层卸载完再 focus：卸载中的焦点陷阱会把同一帧里的 focus 抢走。 */
  const focusComposer = useCallback((): void => {
    requestAnimationFrame(() => {
      document.querySelector<HTMLTextAreaElement>(".composer-card textarea")?.focus();
    });
  }, []);

  /** 关闭查找条（Esc / 面板 × / 菜单）统一出口：关掉并把焦点交回输入框。 */
  const closeFind = useCallback((): void => {
    setFindOpen(false);
    focusComposer();
  }, [focusComposer]);

  /** 关闭速查表统一出口（同 closeFind：键盘浮层关闭不丢焦点）。 */
  const closeCheat = useCallback((): void => {
    setCheatOpen(false);
    focusComposer();
  }, [focusComposer]);

  /** ⌘/ 开合速查表：关闭那一支回焦输入框。 */
  const toggleCheat = useCallback((): void => {
    if (cheatOpen) closeCheat();
    else setCheatOpen(true);
  }, [cheatOpen, closeCheat]);

  /** 「打开文件夹」（P3-3 ⌘O / 命令面板）：系统选择器 → 登记（与拖放同一个 handleAddProject）。 */
  const pickAndAddProject = useCallback(async (): Promise<void> => {
    try {
      const path = await window.agent.pickDirectory();
      if (path === null) return;
      await handleAddProject(path);
    } catch (err: unknown) {
      toast.error(`添加项目失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [handleAddProject]);

  /** 复制整段对话（2026-10-18，命令面板）：用户/助手正文成 Markdown 进剪贴板，toast 回执。
   *  标题不从 sessionTitle 取（它在本回调之后才声明，TDZ）——直接由 sessions + activeId 派生。 */
  const copyTranscript = useCallback((): void => {
    if (activeId === null) { toast.error("先打开一个任务再复制"); return; }
    const title = findSessionByRef(sessions, activeId, activeWorkspace ?? undefined)?.title ?? activeId;
    const text = transcriptMarkdown(events, title);
    void navigator.clipboard.writeText(text).then(
      () => { toast.success("已复制整段对话"); },
      (err: unknown) => { toast.error(`复制失败：${err instanceof Error ? err.message : String(err)}`); },
    );
  }, [activeId, activeWorkspace, events, sessions]);

  /** 导出整段对话为 .md（2026-10-18）：原生保存面板在 main；取消 = 合法结果，不报错误。 */
  const exportTranscriptFile = useCallback((): void => {
    if (activeId === null) { toast.error("先打开一个任务再导出"); return; }
    const title = findSessionByRef(sessions, activeId, activeWorkspace ?? undefined)?.title ?? activeId;
    void window.agent.exportTranscript(transcriptMarkdown(events, title), transcriptFileName(title)).then((r) => {
      if (r.ok) { toast.success(`已导出：${r.path ?? ""}`); return; }
      if (r.canceled === true) { toast("已取消导出"); return; }
      toast.error(`导出失败：${r.error ?? "未知原因"}`);
    }).catch((err: unknown) => {
      toast.error(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [activeId, activeWorkspace, events, sessions]);

  /** 查找下一个/上一个（⌘G / ⇧⌘G / 菜单「查找下一个」）：查找条没开时先开（与 ⌘F 同一落点——
   *  原生查找的肌肉记忆是先按下一个，旧实现此时静默无响应，会被读成键坏了）。
   *  返回是否接管了这次按键（没接管就不 preventDefault）。 */
  const findStep = useCallback((dir: 1 | -1): boolean => {
    if (findOpen) { findRef.current?.step(dir); return true; }
    // 2026-10-20 独立评审追出（LOW-MEDIUM）：旧形状对 `dir === -1` 直接 return false ⇒
    // 「查找上一个」（⌘⇧G / 菜单「查找上一个」）在查找条**没开**时**静默无响应**
    // ——与这条函数自己的理由（「旧实现此时静默无响应，会被读成键坏了」）自相矛盾。
    // 改法：两个方向都先**开条**（从关着状态没有"上一个"可跳，开条即回执）。
    if (activeIdRef.current === null) return false;
    setFindOpen(true);
    findRef.current?.focus();
    return true;
  }, [findOpen]);
  /** ⌘F / 菜单「查找…」：没开会话时给回执，不静默。 */
  const openFindBar = useCallback((): void => {
    if (activeIdRef.current === null) { toast.error("先打开一个任务再查找"); return; }
    setFindOpen(true);
    findRef.current?.focus();
  }, []);

  return {
    handleOpenPalette, focusComposer, closeFind, closeCheat, toggleCheat,
    pickAndAddProject, copyTranscript, exportTranscriptFile, findStep, openFindBar,
  };
}
