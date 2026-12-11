// runLoop 收尾与异常兜底辅助（拆分自 agent-runner.ts）：
// 包含会话结束自动沉淀调度、异常时孤儿编排器收队，以及交付断言补落。
import {
  DELIVERY_GUARD_CALL_ID,
  describePhantomDelivery,
  eventsForCurrentRun,
  findPhantomDelivery,
} from "../agent/delivery-guard";
import { runSessionEndDistill } from "../agent/memory/distill";
import type { MemoryAuthority, MemoryPrincipal } from "../agent/memory/principal";
import type { Orchestrator } from "../agent/orchestrator";
import type { PluginRuntime } from "../agent/plugins";
import { TOOL_DISCLOSURE_NOTE } from "../agent/session-provider";
import { createEventLog, replay, type AgentEvent, type EventLog } from "../events";
import type { PermissionMode } from "../permissions";
import { remember } from "../tools/remember";
import type { AskGate } from "./ask-gate";
import { createProvider } from "./provider-assembly";
import type { MainModelSelection } from "./provider-runtime";
import { bindTailAbort, registerSessionTailWork } from "./session-tail";
import { store } from "./settings-handlers";
import { sessionToolFace } from "./tool-gates";

/** 在后台尾工链上调度会话结束自动沉淀，并在结算时解除取消信号监听。 */
export async function scheduleSessionEndDistill(args: {
  logPath: string;
  workspace: string;
  mode: PermissionMode;
  unattended?: boolean;
  askGate?: AskGate;
  signal: AbortSignal;
  memoryPrincipal: MemoryPrincipal;
  memoryAuthority?: MemoryAuthority;
  promptText: string;
  sessionSystem: string;
  modelSelection: MainModelSelection;
  pipeline: (e: AgentEvent) => Promise<void>;
  promptCache: boolean | undefined;
  rt: PluginRuntime | null;
  faceArgs: Parameters<typeof sessionToolFace>[1];
  includeToolNote: boolean;
}): Promise<void> {
  try {
    const autoMemory = (await store().get()).autoMemory;
    const { tailAbort, detach } = bindTailAbort(args.signal);
    const task = (async (): Promise<void> => {
      try {
        const outcome = await runSessionEndDistill({
          enabled: autoMemory && args.mode !== "read-only" && args.unattended !== true,
          logPath: args.logPath,
          workspace: args.workspace,
          memoryPrincipal: args.memoryPrincipal,
          ...(args.memoryAuthority !== undefined ? { memoryAuthority: args.memoryAuthority } : {}),
          providerFor: (instruction) => createProvider(args.promptText, args.sessionSystem, args.modelSelection, {
            logPath: args.logPath,
            workspace: args.workspace,
            emit: args.pipeline,
            promptCache: args.promptCache,
            requestFace: () => sessionToolFace(args.rt, args.faceArgs),
            ...(args.includeToolNote ? { toolNote: TOOL_DISCLOSURE_NOTE } : {}),
            ephemeralUserTurn: instruction,
            memoryPrincipal: args.memoryPrincipal,
            ...(args.memoryAuthority !== undefined ? { memoryAuthority: args.memoryAuthority } : {}),
          }),
          provider: createProvider(args.promptText, args.sessionSystem, args.modelSelection, {
            logPath: args.logPath,
            workspace: args.workspace,
            emit: args.pipeline,
            promptCache: args.promptCache,
            requestFace: () => sessionToolFace(args.rt, args.faceArgs),
            ...(args.includeToolNote ? { toolNote: TOOL_DISCLOSURE_NOTE } : {}),
            memoryPrincipal: args.memoryPrincipal,
            ...(args.memoryAuthority !== undefined ? { memoryAuthority: args.memoryAuthority } : {}),
          }),
          signal: tailAbort.signal,
          rememberTool: remember,
          emit: args.pipeline,
          ...(args.askGate
            ? {
                mergedApproval: async () => {
                  if (args.mode === "full-access") return true;
                  const r = await args.askGate!.request(
                    "remember",
                    { trigger: "session_end_distill", scope: "global" },
                    { reason: "会话结束自动沉淀：全局记忆写入（跨项目回注；合并审批一次，拒绝=本轮全局写入全部不写）", risk: "low", signal: args.signal },
                  );
                  return r.outcome === "approved";
                },
              }
            : {}),
        });
        if (outcome.kind !== "disabled") console.log("[memory] 会话结束沉淀:", JSON.stringify(outcome));
      } catch (err) {
        console.warn("[memory] 沉淀轮失败:", err instanceof Error ? err.message : String(err));
      } finally {
        detach();
      }
    })();
    registerSessionTailWork(args.logPath, task, (reason?: unknown) => tailAbort.abort(reason));
  } catch (err) {
    console.warn("[memory] 沉淀轮失败:", err instanceof Error ? err.message : String(err));
  }
}

/** 主 loop 异常收场时取消并等待孤儿 worker 收束（失败仅记日志，不吞原异常）。 */
export async function cancelOrchestratorOnThrow(orchestrator: Orchestrator | null): Promise<void> {
  if (orchestrator === null) return;
  try {
    orchestrator.cancelAll();
    await orchestrator.waitAll(10_000);
  } catch (inner) {
    console.warn("[orchestrator] 异常收场收队失败（原异常照旧上抛）:",
      inner instanceof Error ? inner.message : String(inner));
  }
}

/** 在 finally 阶段兜底补落缺失交付护栏证据。 */
export async function emitPhantomDeliveryGuard(args: {
  logPath: string;
  workspace: string;
  eventQueue: Promise<void>;
  sessionEmit: ((e: AgentEvent) => Promise<void>) | null;
  log: EventLog | undefined;
}): Promise<void> {
  try {
    await args.eventQueue;
    const seen = eventsForCurrentRun(await replay(args.logPath));
    const already = seen.some((e) => e.type === "tool_result" && e.callId === DELIVERY_GUARD_CALL_ID);
    const phantom = already ? null : findPhantomDelivery(seen, args.workspace);
    if (phantom !== null) {
      const guardEvent: AgentEvent = {
        type: "tool_result",
        callId: DELIVERY_GUARD_CALL_ID,
        ok: false,
        output: describePhantomDelivery(phantom),
      };
      if (args.sessionEmit) {
        await args.sessionEmit(guardEvent);
      } else {
        const fallbackLog = args.log ?? createEventLog(args.logPath);
        await fallbackLog.append(guardEvent);
        if (!args.log) await fallbackLog.close?.();
      }
    }
  } catch (err) {
    console.warn("[delivery] 交付断言补落失败:", err instanceof Error ? err.message : String(err));
  }
}
