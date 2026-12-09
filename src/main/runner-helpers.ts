// agent-runner 的无状态与会话级辅助函数（拆分自 agent-runner.ts）。
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  createLocalAgentRuntime,
  type LocalAgentOrchestrator,
  type LocalAgentRuntime,
} from "../agent/local-agent-runtime";
import { orchestratorForAgent, parseSpawnedAgentId, type Orchestrator } from "../agent/orchestrator";
import { probeEnvironment, renderEnvironmentFacts } from "../agent/quality/env-facts";
import { notesDigest } from "../agent/quality/notes";
import { OPTIONAL_TOOL_NAMES } from "../agent/session-provider";
import { loadWorkspacePermissionRules, type PermissionRule } from "../permissions";
import { customProviderById, isFreeformModelId } from "../providers/registry";
import { loadSearchConfig, type SearchConfig } from "../tools/web-search";
import type { AskGate } from "./ask-gate";
import type { RunFailure } from "./ipc-protocol";
import { ProviderKeyMissingError, type MainModelSelection } from "./provider-runtime";
import { isImageRunAttachment, validateRunAttachments, type ValidatedRunAttachment } from "./run-attachments";
import {
  initScheduler,
  scheduleDataDir,
  startScheduler,
  stopScheduler,
} from "./scheduler-runtime";
import { store } from "./settings-handlers";
import type { CardExtra } from "./tool-gates";

/** 为会话日志建立惰性初始化的 LocalAgentRuntime 缓存与驱动。 */
export function createSessionAgentRuntimeRegistry(
  currentOrchestrator: () => Orchestrator | null,
): (logPath: string) => LocalAgentRuntime {
  const byLogPath = new Map<string, LocalAgentRuntime>();
  const runOwners = new Map<string, Orchestrator>();
  const orchestratorForRun = (runId: string): Orchestrator | null =>
    runOwners.get(runId) ?? orchestratorForAgent(runId);

  const driver: LocalAgentOrchestrator = {
    async spawn(args, ctx) {
      const orchestrator = currentOrchestrator();
      if (orchestrator === null) return { ok: false, output: "spawn_agent: 编排器未接线（fail-closed）" };
      const result = await orchestrator.spawn(args, ctx);
      if (result.ok) {
        const runId = parseSpawnedAgentId(result.output);
        if (runId !== undefined) runOwners.set(runId, orchestrator);
      }
      return result;
    },
    async followUp(agentId, messageId, text, threadId, fence) {
      const orchestrator = orchestratorForRun(agentId);
      if (orchestrator === null) return { ok: false, reason: "unknown worker" };
      return orchestrator.followUp(agentId, messageId, text, threadId, fence);
    },
    async waitForAgents(ids, timeoutMs) {
      const groups = new Map<Orchestrator, string[]>();
      const rows: Array<{ agent_id: string; status: string; summary: string }> = [];
      const timedOut: string[] = [];
      for (const id of ids) {
        const orchestrator = orchestratorForRun(id);
        if (orchestrator === null) {
          rows.push({ agent_id: id, status: "unknown", summary: "unknown agent run" });
          continue;
        }
        const group = groups.get(orchestrator) ?? [];
        group.push(id);
        groups.set(orchestrator, group);
      }
      const settled = await Promise.all([...groups].map(async ([orchestrator, group]) => ({
        body: await orchestrator.waitForAgents(group, timeoutMs),
      })));
      for (const { body } of settled) {
        rows.push(...body.rows.map((row) => ({
          agent_id: row.agent_id,
          status: row.status,
          summary: row.summary,
        })));
        timedOut.push(...body.timedOut);
      }
      return { rows, timedOut };
    },
    resumeAgent(agentId) {
      return orchestratorForRun(agentId)?.resumeAgent(agentId) ?? false;
    },
    cancelAgent(agentId) {
      return orchestratorForRun(agentId)?.cancelAgent(agentId) ?? false;
    },
    async appendProtocol(event) {
      const orchestrator = currentOrchestrator();
      if (orchestrator !== null) await orchestrator.appendProtocol(event);
    },
  };

  return (logPath: string): LocalAgentRuntime => {
    const existing = byLogPath.get(logPath);
    if (existing !== undefined) return existing;
    const created = createLocalAgentRuntime(driver);
    byLogPath.set(logPath, created);
    return created;
  };
}

/** 启动常驻调度器并预装自动化工具面。 */
export async function startSchedulerService(
  opts: {
    workspace: string;
    isAgentBusy?: () => boolean;
    isIdleWorkspaceAvailable?: (workspace: string) => boolean;
  },
  resolveAutomationFace: (workspace: string) => Promise<boolean>,
  installTools: (args: { automation: boolean }) => void,
): Promise<{ stop: () => void }> {
  initScheduler({
    dataDir: scheduleDataDir(opts.workspace),
    sessionsDir: join(opts.workspace, ".agent", "sessions"),
    workspace: opts.workspace,
    ...(opts.isAgentBusy !== undefined ? { isAgentBusy: opts.isAgentBusy } : {}),
    ...(opts.isIdleWorkspaceAvailable !== undefined ? { isIdleWorkspaceAvailable: opts.isIdleWorkspaceAvailable } : {}),
  });
  installTools({ automation: await resolveAutomationFace(opts.workspace) });
  await startScheduler();
  return { stop: stopScheduler };
}

/** 质量档上下文前缀：环境事实 + 最近笔记。 */
export async function qualityContextNote(workspace: string): Promise<string> {
  const facts = await probeEnvironment(workspace);
  const digest = await notesDigest(workspace);
  return "\n\n" + renderEnvironmentFacts(facts) + (digest === "" ? "" : "\n\n[quality notes: recent]\n" + digest);
}

/** 工作区是否配置了有效的 .agent/lsp.json。 */
export function lspConfigured(workspace: string): boolean {
  try {
    const raw = readFileSync(join(workspace, ".agent", "lsp.json"), "utf8");
    const parsed = JSON.parse(raw) as { lsp?: unknown };
    return parsed.lsp !== undefined && parsed.lsp !== null && parsed.lsp !== false;
  } catch {
    return false;
  }
}

/** 全局搜索配置优先，读不到时回退工作区 .agent/config.json。 */
export async function effectiveSearchConfig(workspace: string): Promise<SearchConfig | null> {
  try {
    const globalCfg = await store().globalSearchConfigForRun();
    if (globalCfg !== null) return globalCfg;
  } catch { /* 全局读失败 ⇒ 回退项目配置，不让整轮 run 起不来 */ }
  try { return loadSearchConfig(workspace); } catch { return null; }
}

export function searchConfigured(cfg: SearchConfig | null): boolean {
  return cfg !== null;
}

/** 为 web_search 审批卡补充目的地断点与内网放行提示。 */
export function searchCardExtra(cfg: SearchConfig | null): CardExtra {
  return (args) => {
    const query = typeof args.query === "string" ? args.query : "";
    if (cfg === null) return { endpoint: "（端点读不到：没有可用的全局搜索配置，项目里也没有 search.endpoint）" };
    const shown = cfg.endpoint.replaceAll("{query}", query === "" ? "{query}" : encodeURIComponent(query));
    return {
      endpoint: shown,
      ...(cfg.allowLocalEndpoint === true ? { allowLocalEndpoint: "该端点被配置为允许访问本机/内网（已跳过出网地址闸）" } : {}),
    };
  };
}

export async function readRunToolSwitches(): Promise<{ autoMemory: boolean; subagentTools: boolean }> {
  try {
    const s = await store().get();
    return { autoMemory: s.autoMemory, subagentTools: s.subagentTools };
  } catch {
    return { autoMemory: true, subagentTools: true };
  }
}

export function computeOmitTools(want: { goal: boolean; memory: boolean; lsp: boolean; subagents: boolean }): string[] {
  const omit: string[] = [];
  if (!want.goal) omit.push("refine_goal");
  if (!want.memory) omit.push("remember");
  if (!want.lsp) omit.push("lsp");
  if (!want.subagents) omit.push(...OPTIONAL_TOOL_NAMES.subagentTools);
  return omit;
}

/** 加载工作区权限规则，并按当前宿主设置附加 web_search 内存免批规则。 */
export async function loadRunPermissionRules(workspace: string): Promise<PermissionRule[]> {
  const webAuto = await store().webAutoApproveForRun();
  const webAutoRules: PermissionRule[] = webAuto
    ? [{ behavior: "allow", tool: "web_search", scope: "always", id: "web-auto-approve:web_search" }]
    : [];
  return [...loadWorkspacePermissionRules(workspace), ...webAutoRules];
}

/** 工作区解析链：overrides > IPC 请求 > M0B_WORKSPACE > settings > fallback。 */
export function resolveRunWorkspace(
  override: string | undefined,
  request: string | undefined,
  envValue: string | undefined,
  settingsValue: string | null,
  fallback: string,
): string {
  if (override !== undefined && override.trim() !== "") return override;
  if (request !== undefined && request.trim() !== "") return resolve(request);
  if (envValue !== undefined && envValue.trim() !== "") return resolve(envValue);
  if (settingsValue !== null && settingsValue.trim() !== "") return resolve(settingsValue);
  return fallback;
}

/** 从异常及 cause 链中提取结构化 RunFailure。 */
export function runFailureOf(err: unknown): RunFailure | undefined {
  let cursor: unknown = err;
  for (let depth = 0; depth < 8; depth += 1) {
    if (cursor instanceof ProviderKeyMissingError) {
      return { kind: "provider-key-missing", provider: cursor.provider, envName: cursor.envName };
    }
    if (typeof cursor !== "object" || cursor === null) return undefined;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return undefined;
}

/** 校验当前项目下自定义模型声明是否合法（自由档跳过 spec 查找）。 */
export function validateCustomModelSelection(model: MainModelSelection): void {
  if (model.kind !== "custom") return;
  const provider = customProviderById(model.providerId);
  if (!provider || (!isFreeformModelId(model.spec.id) &&
      !provider.specs.some((spec) => spec.id === model.spec.id && spec.model === model.spec.model))) {
    throw new Error(`当前项目未添加自定义模型: ${model.spec.id}`);
  }
}

/** 校验请求附件并针对非图片的工作区外路径发起一次性外部引用审批。 */
export async function prepareRunAttachments(
  rawAttachments: Parameters<typeof validateRunAttachments>[0] | undefined,
  workspace: string,
  opts: { unattended?: boolean; noAnswerer?: boolean; sessionId?: string; signal?: AbortSignal },
  gates: { unattendedAskGate: AskGate; appAskGate: AskGate },
): Promise<{ ok: true; attachments: ValidatedRunAttachment[] } | { ok: false; error: string }> {
  if (rawAttachments === undefined) return { ok: true, attachments: [] };
  const checked = await validateRunAttachments(rawAttachments, workspace);
  if (!checked.ok) return { ok: false, error: `附件校验失败: ${checked.error}` };
  const external = checked.value.filter((attachment) => attachment.requiresExternalApproval);
  const autoApprovedImages: ValidatedRunAttachment[] = [];
  const needsApproval: ValidatedRunAttachment[] = [];
  for (const attachment of external) {
    if (await isImageRunAttachment(attachment)) autoApprovedImages.push(attachment);
    else needsApproval.push(attachment);
  }
  if (needsApproval.length > 0) {
    const gate = opts.unattended === true || opts.noAnswerer === true || opts.sessionId === undefined
      ? gates.unattendedAskGate
      : gates.appAskGate;
    const hasDirectory = needsApproval.some((attachment) => attachment.kind === "directory");
    const decision = await gate.request(
      "attachment",
      {
        paths: needsApproval.map((attachment) => attachment.realPath),
        count: needsApproval.length,
        ...(autoApprovedImages.length > 0 ? { autoApprovedImages: autoApprovedImages.length } : {}),
      },
      {
        reason: "项目外附件默认不读取；批准后本轮可通过 read_file / read_image 读取清单中的路径"
          + (hasDirectory ? "（目录附件含整棵子树）" : "")
          + (autoApprovedImages.length > 0 ? `。另有 ${String(autoApprovedImages.length)} 张图片已自动放行（仅本次）` : "")
          + "。不复制、不修改文件。",
        risk: "medium",
        riskReasons: [hasDirectory ? "读取项目外文件（含目录子树）" : "读取项目外文件"],
        ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
        ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      },
    );
    if (decision.outcome !== "approved") {
      const why = decision.reason === "timeout"
        ? "审批等待超时"
        : decision.reason === "unattended" ? "本次无人应答" : "已拒绝";
      return { ok: false, error: `项目外附件未通过外部引用审批（${why}）；本轮未开始` };
    }
  }
  const attachments = external.length > 0
    ? checked.value.map((attachment) =>
        attachment.requiresExternalApproval ? { ...attachment, externalApproved: true } : attachment,
      )
    : checked.value;
  return { ok: true, attachments };
}
