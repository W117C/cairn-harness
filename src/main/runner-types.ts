// agent-runner 与各轻模块共用的运行期类型契约（拆分自 agent-runner.ts）。
import type { createActionFusion } from "../agent/action-fusion";
import type { LocalAgentRuntime } from "../agent/local-agent-runtime";
import type { LoopOptions } from "../agent/loop";
import type { MemoryAuthority, MemoryPrincipal } from "../agent/memory/principal";
import type { Orchestrator } from "../agent/orchestrator";
import type { SolpiFlags } from "../agent/solpi-runtime";
import type { SteeringChannel } from "../agent/steering-channel";
import type { AgentEvent, GoalTurnOrigin, TurnBoundaryEvent, VerifyDeclaration } from "../events";
import type { newAutonomySession, PermissionMode } from "../permissions";
import type { WebFetchDeps } from "../tools/web_fetch";
import type { AskGate } from "./ask-gate";
import type { AskOutcomePayload, AskPayload } from "./ipc-protocol";
import type { MainModelSelection } from "./provider-runtime";
import type { RoutingFlagOverrides } from "./routing-flags";
import type { ValidatedRunAttachment } from "./run-attachments";
import type { SandboxStatus } from "./sandbox";
import type { SessionRunLock } from "./session-lock";

export interface Session {
  mode: PermissionMode;
  askGate: AskGate | null;
  sandbox: SandboxStatus | null;
  /** 当前会话事件管线（落盘 + onEvent 推送）：plan 决议等系统事件经它与 loop 事件同路。 */
  emit: ((e: AgentEvent) => Promise<void>) | null;
  /** M1c 自治等级会话状态：规则库 / scope 记忆 / 断路器。 */
  autonomy: ReturnType<typeof newAutonomySession>;
  /** M1e：会话模式（sessionId 在场 = append 到既有会话，不 rm 日志）。 */
  sessionId?: string;
  /** 本场 run 的实际事件日志路径。 */
  logPath?: string;
  actionFusion?: ReturnType<typeof createActionFusion>;
}

/** run 级并发隔离作用域：通过 AsyncLocalStorage 沿异步链传播。 */
export interface RunScope {
  session: Session;
  unattended: boolean;
  orchestrator: Orchestrator | null;
  agentRuntime: LocalAgentRuntime | null;
  runId?: string;
}

export interface Hooks {
  onAppend?: (e: AgentEvent, logPath?: string) => void | (() => void);
  onAppendFailed?: (e: AgentEvent, logPath?: string) => void;
  onEvent?: (e: AgentEvent, logPath?: string) => void;
  onTurnBoundary?: (e: TurnBoundaryEvent, sessionId: string) => void;
  onAsk?: (p: AskPayload) => void;
  onAskOutcome?: (p: AskOutcomePayload) => void;
}

export interface ImpactOptions {
  impactAnalysis?: boolean;
}

export interface RunOptions extends SolpiFlags, ImpactOptions {
  runId?: string;
  autoVerify?: boolean;
  verifyDeclaration?: VerifyDeclaration;
  routing?: RoutingFlagOverrides;
  quality?: boolean;
  autoVerifyRepair?: boolean;
  deliveryRepair?: boolean;
  trustedRepo?: boolean;
  steering?: SteeringChannel;
  workspace: string;
  message: string;
  mode: PermissionMode;
  logPath: string;
  modelSelection?: MainModelSelection;
  attachments?: ValidatedRunAttachment[];
  memoryPrincipal?: MemoryPrincipal;
  memoryAuthority?: MemoryAuthority;
  webFetchDeps?: WebFetchDeps;
  sessionId?: string;
  onAppend?: (e: AgentEvent) => void | (() => void);
  onAppendFailed?: (e: AgentEvent) => void;
  onEvent?: (e: AgentEvent) => void;
  onTurnBoundary?: LoopOptions["onTurnBoundary"];
  askGate?: AskGate;
  sandbox?: SandboxStatus | null;
  unattended?: boolean;
  noAnswerer?: boolean;
  planRequired?: boolean;
  goalArmed?: boolean;
  goalTurn?: GoalTurnOrigin;
  signal?: AbortSignal;
  actionFusion?: boolean;
  automationTools?: boolean;
}

/** 仅允许宿主控制面传入的运行覆盖项；settings-only 字段刻意从此处 Omit。 */
export interface RunOverrides
  extends Omit<SolpiFlags, "requestMetering" | "observationPack" | "evidenceReceipts" | "economicCompaction">,
    Omit<ImpactOptions, "impactAnalysis"> {
  workspace?: string;
  logPath?: string;
  runId?: string;
  memoryPrincipal?: MemoryPrincipal;
  memoryAuthority?: MemoryAuthority;
  sessionId?: string;
  onAppend?: (e: AgentEvent) => void | (() => void);
  onAppendFailed?: (e: AgentEvent) => void;
  onEvent?: (e: AgentEvent) => void;
  trustedRepo?: boolean;
  unattended?: boolean;
  planRequired?: boolean;
  signal?: AbortSignal;
  actionFusion?: boolean;
  autoVerify?: boolean;
  quality?: boolean;
  verifyDeclaration?: VerifyDeclaration;
  steering?: SteeringChannel;
  deliveryRepair?: boolean;
  sessionLock?: SessionRunLock;
  routingBandit?: boolean;
  routingCascade?: boolean;
  goalArmed?: boolean;
  modelSelection?: MainModelSelection;
  automationTools?: boolean;
  noAnswerer?: boolean;
}
