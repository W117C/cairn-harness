// 用户消息乐观回显（v4.2）：主进程要先把工具面/沙箱/记忆装配跑完才在 runLoop 开头落
// user_message；这段空窗里输入框已清空、转录还没出用户行，读起来像「卡住」。
// 这里只做**展示层**的先行回显：真实事件一到就原位替换，run 被拒就撤回。
// 纪律：不写日志、不冒充已送达；只活在当前进程与当前渲染树里。
import type { AgentEvent } from "../../../../../src/main/ipc-protocol";
import type { RunAttachmentReference } from "../../../../../src/main/ipc-protocol";

export interface PendingEcho {
  sessionId: string;
  workspace: string | null;
  text: string;
  attachments: RunAttachmentReference[];
  ts: number;
}

/** 会话与工作区都匹配的回显才上屏（同名 id 的另一棵根不许串台）。 */
export function visibleEchoes(
  echoes: readonly PendingEcho[],
  sessionId: string | null,
  workspace: string | null,
): PendingEcho[] {
  if (sessionId === null) return [];
  return echoes.filter((e) => e.sessionId === sessionId && (e.workspace === null || workspace === null || e.workspace === workspace));
}

/** 把回显折成与真实事件同形的 user_message（渲染层标记 local_echo 只用于识别，不进落盘）。 */
export function echoAsEvent(echo: PendingEcho): AgentEvent {
  return {
    type: "user_message",
    content: echo.text,
    ts: echo.ts,
    session_id: echo.sessionId,
    ...(echo.workspace !== null ? { workspace: echo.workspace } : {}),
    ...(echo.attachments.length > 0 ? { attachments: echo.attachments } : {}),
    local_echo: true,
  } as unknown as AgentEvent;
}

/** 真实 user_message 到达：吃掉这条会话最早的一枚回显（FIFO；插话不吃）。 */
export function settlePendingEcho(
  echoes: readonly PendingEcho[],
  sessionId: string,
  originKind?: string,
): PendingEcho[] {
  if (originKind === "steering") return [...echoes];
  const index = echoes.findIndex((e) => e.sessionId === sessionId);
  if (index < 0) return [...echoes];
  return [...echoes.slice(0, index), ...echoes.slice(index + 1)];
}

/** 发送失败：只撤回这一条（同会话的其它回显仍可能有真实事件在途）。 */
export function clearPendingEcho(
  echoes: readonly PendingEcho[],
  sessionId: string,
  text: string,
): PendingEcho[] {
  const index = echoes.findIndex((e) => e.sessionId === sessionId && e.text === text);
  if (index < 0) return [...echoes];
  return [...echoes.slice(0, index), ...echoes.slice(index + 1)];
}
