import { join } from "node:path";
import {
  handleSidechatAsk, handleSidechatCancel, handleSidechatCreate, handleSidechatPromote, handleSidechatState,
} from "../../../../../src/main/agent-runner";
import {
  handleFeedbackList, handleFeedbackSubmit, handleSessionDelete, handleSessionFork, handleSessionRename,
  handleSessionRevert, handleSnapshotRestore, requireSessionMetadata, requireSessionsDir, resolveSessionRoot,
} from "../../../../../src/main/session-handlers";
import { workspaceOfSessionsRoot } from "../../../../../src/main/sessions";
import { getSettings } from "../../../../../src/main/settings-handlers";
import { collectEmptySessionCandidates } from "../empty-session-collect";
import type { KernelHost } from "../kernel-host";
import { resolveProvidedWorkspace } from "../project-path-gate";
import { openSegmentForSession } from "../session-segments";

interface SessionIpcDeps {
  host: Pick<KernelHost, "forgetSession" | "sessionSearch">;
  knownProjectRoots: (requireRegistry?: boolean) => Promise<string[]>;
  explicitSessionsRoot: (workspace: unknown) => Promise<string | undefined>;
  resolveWorkspace: () => string;
  workspaceContext: () => string | null;
}

export function createSessionIpcHandlers({
  host, knownProjectRoots, explicitSessionsRoot, resolveWorkspace, workspaceContext,
}: SessionIpcDeps) {
  async function mutateSession<T>(
    id: string, workspace: unknown, mutate: (root: string) => Promise<T>, renamedTo?: (result: T) => string,
  ): Promise<T> {
    const root = await explicitSessionsRoot(workspace) ?? await resolveSessionRoot(id);
    if (root === null) throw new Error(`会话不存在: ${id}`);
    const result = await mutate(root);
    host.forgetSession(id, workspaceOfSessionsRoot(root) ?? undefined, renamedTo?.(result));
    return result;
  }

  return {
    // v60 段的写入点：给会话开新段（追加一条 session_meta_update，序数由日志算）。
    sessionSegmentOpen: async (sessionId: unknown, workspace: unknown) => {
      const root = await explicitSessionsRoot(typeof workspace === "string" ? workspace : undefined);
      if (root === undefined) return { ok: false, error: "没有可用的会话根" };
      const s = await getSettings();
      const id = typeof sessionId === "string" && sessionId !== "" ? sessionId : s.currentSession;
      if (id === null || id === "") return { ok: false, error: "没有当前会话" };
      return await openSegmentForSession(root, id, "user");
    },
    renameSession: (oldId: unknown, newName: unknown, workspace: unknown) => mutateSession(oldId as string, workspace,
      (root) => handleSessionRename(oldId as string, newName as string, root), (result) => result.id),
    deleteSession: (id: unknown, workspace: unknown) => mutateSession(id as string, workspace, async (root) => {
      const roots = (await knownProjectRoots(true)).map((project) => join(project, ".agent", "sessions"));
      return handleSessionDelete(id as string, root, roots);
    }),
    // M8 分叉（v2.15）：保留前 N 轮 → 新会话 `<id>-f<N>`；与 CLI --fork/--from 同口径（fork-cli 单源）。
    forkSession: async (id: unknown, round: unknown, unique: unknown, workspace: unknown) => handleSessionFork(id as string, round as number, unique === true, await explicitSessionsRoot(workspace)),
    revertTurn: async (id: unknown, round: unknown, workspace: unknown) =>
      handleSessionRevert(id as string, round as number, null, await explicitSessionsRoot(workspace)),
    // v2.16 用户反馈沉淀（赞/踩）：sidecar feedback.jsonl，append-only、不进事件流。
    submitFeedback: async (req: unknown) => handleFeedbackSubmit(req as never, await explicitSessionsRoot((req as { workspace?: unknown } | null)?.workspace)),
    listFeedback: async (sessionId: unknown, workspace: unknown) => handleFeedbackList(sessionId as string, await explicitSessionsRoot(workspace)),
    // 2026-12-03 业主批准：空任务候选（**只读**，不改任何文件）。
    // 清理动作仍走 setSessionArchived —— 归档=可恢复，不删盘。
    emptySessionCandidates: async (workspace: unknown) => {
      // 显式根优先（已过登记闸）；没有显式根时回落当前窗口的会话根 ——
      // 与 handleSessionList 同一个「当前工作区」语义，否则侧栏有任务、清理列表却是空的。
      const root = (await explicitSessionsRoot(workspace)) ?? requireSessionsDir();
      // 元数据表必须一起传：归档位/置顶/项目归属都在 sidecar 里，不传就等于看不见刚归档的。
      const records = await requireSessionMetadata().list();
      return await collectEmptySessionCandidates(root, Date.now(), new Map(records.map((r) => [r.id, r])));
    },
    // 旁路档案跟父会话的工作区走（与 run/compact/setGoal 同一条消歧）：单例根是启动工作区，
    // 缺了这一步，在其他项目新建/提问/提升会读写默认工作区里的另一份旁路。
    sidechatCreate: async (parentSessionId: unknown, name: unknown, workspace: unknown) =>
      handleSidechatCreate(parentSessionId as string, name as string | undefined, await explicitSessionsRoot(workspace)),
    sidechatAsk: async (sidechatId: unknown, message: unknown, parentSessionId: unknown, workspace: unknown) => {
      const root = await explicitSessionsRoot(workspace);
      return handleSidechatAsk(sidechatId as string, message as string, {
        parentSessionId: parentSessionId as string | undefined,
        ...(root !== undefined ? { sessionsRoot: root } : {}),
      });
    },
    sidechatCancel: async (sidechatId: unknown, parentSessionId: unknown, workspace: unknown) => {
      const root = await explicitSessionsRoot(workspace);
      return handleSidechatCancel(sidechatId as string, {
        parentSessionId: parentSessionId as string | undefined,
        ...(root !== undefined ? { sessionsRoot: root } : {}),
      });
    },
    sidechatPromote: async (req: unknown) => {
      const { workspace, ...rest } = (req ?? {}) as { workspace?: string; [key: string]: unknown };
      const root = await explicitSessionsRoot(workspace);
      return handleSidechatPromote({ ...rest, ...(root !== undefined ? { sessionsRoot: root } : {}) } as never);
    },
    sidechatState: async (parentSessionId: unknown, workspace: unknown) =>
      handleSidechatState(parentSessionId as string | undefined, await explicitSessionsRoot(workspace)),
    // v18：会话正文全文检索（只读）。**主进程扫会话 JSONL，渲染层不碰盘**——
    // 检索是 IO 密集面，放在渲染进程会卡 UI 也会把会话目录摸进前端。
    // 工作区归属先过已登记根闸（同 workspaceSearch：渲染层给的目录必须 ∈ 已登记工作区）。
    // 结果三态由 core 给（ok / partial / unavailable），这里**原样传回**——
    // 「没量到」不许在主进程被折成空数组。
    sessionSearch: async (ws: unknown, query: unknown, options: unknown) => {
      const gate = resolveProvidedWorkspace(ws, await knownProjectRoots(), workspaceContext());
      if (!gate.ok) throw new Error(gate.error);
      if (gate.workspace === null) throw new Error("工作区未知——先打开一个项目");
      const o = options as { budgetBytes?: unknown; maxSessions?: unknown } | undefined;
      return await host.sessionSearch(gate.workspace, String(query), {
        ...(typeof o?.budgetBytes === "number" ? { budgetBytes: o.budgetBytes } : {}),
        ...(typeof o?.maxSessions === "number" ? { maxSessions: o.maxSessions } : {}),
      });
    },
    snapshotRestore: async (req: unknown) => {
      const request = req as Parameters<typeof handleSnapshotRestore>[0] & { workspace?: string };
      try {
        const root = await explicitSessionsRoot(request.workspace) ??
          (request.sessionId ? await resolveSessionRoot(request.sessionId) : undefined);
        if (root === null) return { ok: false, error: `会话不存在：${request.sessionId}` };
        return await handleSnapshotRestore(request, root === undefined ? resolveWorkspace() : null, root);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}
