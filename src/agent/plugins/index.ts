// M2e：插件运行时组合根。发现（三级作用域）→ 信任过滤（未信任只列出）→ 激活面：
// hook 引擎 / MCP 连接 / skill 注册表。skill 激活不设私有状态——从事件流投影
// （tool_call(name=skill) → 同 callId 的 tool_result 事件 id），与「上下文是投影」同构。
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { PermissionMode } from "../../permissions/modes";
import {
  discoverPlugins, activeHooks,
} from "./discover";
import { defaultForeignSources, type ForeignSource } from "./foreign";
import { TrustStore, pluginFingerprintEx } from "./trust";
import { HookEngine, type HookModelCallFn } from "./hooks";
import {
  McpManager, capMcpDescription, mcpServerKey, scopedToolName,
  MCP_ACTIVE_SERVER_LIMIT, MCP_ACTIVE_TOOL_LIMIT, MCP_CATALOG_DESC_CHAR_LIMIT,
  type McpToolInfo, type McpServerSummary, type McpToolSummary,
} from "./mcp";
import {
  buildSkillRoutingList, skillInvokeName, commandInvokeName, resolveSkillName, skillRemount, modelInvocable,
  clampSkillBodyWithResources, skillRecallSuffix, skillResourceSuffix, substituteVars, declaredArgumentNames, expandConfigVars, expandUserConfig, referencedUserConfigKeys,
  skillToolPolicy, capRoutingText,
  SKILL_REMOUNT_TOKENS_PER_SKILL,
  type ActivatedSkill, type RoutingListResult, type RemountResult, type SubstitutionContext, type SkillToolPolicy,
} from "./skills";
import {
  readPluginUserConfig, pluginUserConfigDir, writePluginUserConfig, type PluginUserConfigRead,
} from "./secrets";
import { loadUserAgentRoles, userAgentInvoke, type UserAgentRole } from "../roles/user-agents";
import {
  registerPluginLspServers, unregisterPluginLspServers, closePluginLspClients, type LspServerConfig as LspRuntimeConfig,
} from "../../tools/lsp";
import { isNumericCompaction, type AgentEvent, type ToolCallEvent, type ToolResultEvent, type UserMessageEvent } from "../../events";
import {
  PLUGIN_TRUST_FILE_NAME,
  PLUGIN_DATA_DIR_NAME,
  trustFilePathOf,
  defaultPluginDataRoot,
  pluginDataRootOf,
} from "./paths";
export {
  PLUGIN_TRUST_FILE_NAME,
  PLUGIN_DATA_DIR_NAME,
  trustFilePathOf,
  defaultPluginDataRoot,
  pluginDataRootOf,
};
import { userConfigValuesErrors } from "./manifest";
import type {
  DiscoveredPlugin, LoadedHookDef, LooseSkill, PluginsManifest, SkillEntry, McpServerStatus,
} from "./types";

export * from "./types";
export { defaultForeignSources, FOREIGN_LAYOUTS } from "./foreign";
export {
  parseUserConfigFields,
  sensitiveUserConfigKeys,
  userConfigValueError,
  userConfigValuesErrors,
  type UserConfigField,
} from "./manifest";
export {
  installLocalFilePluginSecretBackend,
  installSafeStorageBackend,
  setPluginSecretBackend,
  pluginSecretBackend,
  putPluginSecret,
  getPluginSecret,
  secretKey,
  writePluginUserConfig,
  readPluginUserConfig,
  pluginUserConfigFile,
  pluginUserConfigDir,
  SECRET_PLACEHOLDER,
  NO_BACKEND_ERROR,
  type PluginSecretBackend,
  type SafeStorageIo,
  type UserConfigWriteResult,
  type PluginUserConfigRead,
} from "./secrets";
export { parseFrontmatter, fmString } from "./frontmatter";
export { builtinPluginsRoot } from "./builtin";
export { discoverPlugins, activeHooks, pendingPlugins } from "./discover";
export { TrustStore, pluginFingerprint } from "./trust";
export { HookEngine, hookEnv, pluginOptionEnv, parseHookDecision, mergeDecision, parseHookIf, hookIfMatches,
  hookStdinJson, hookPayloadJson, hookShapeRejection, hookUrlAllowed, expandHookTemplate, dedupKey,
  HOOK_OUTPUT_CAP, HOOK_CONTEXT_TOTAL_CHAR_LIMIT, HOOK_REASON_CHAR_LIMIT, HOOK_TIMEOUT_MAX,
  HOOK_TIMEOUT_DEFAULT, HOOK_TIMEOUT_USER_PROMPT, HOOK_TIMEOUT_SESSION_END,
  type HookEngineOptions, type HookFetchFn, type HookFetchResult, type HookMcpCallFn,
  type HookModelCallFn, type HookModelResult,
  type HookExecFn, type HookExecOutcome, type HookPayload, type HookRunResult,
} from "./hooks";
export {
  McpManager, expandMcpConfig, scopedToolName, parseScopedToolName, mcpServerKey,
  MCP_ACTIVE_SERVER_LIMIT, MCP_ACTIVE_TOOL_LIMIT, MCP_CATALOG_DESC_CHAR_LIMIT,
  type McpToolInfo, type McpConnectResult, type McpServerSummary, type McpToolSummary,
} from "./mcp";
export {
  buildSkillRoutingList, skillInvokeName, resolveSkillName, skillRoutingLine, substituteVars, declaredArgumentNames,
  expandConfigVars, expandUserConfig, referencedUserConfigKeys,
  renderPromptCommand, commandInvokeName, expandPromptCommand, expandSkillInvocation, skillRemount, clampSkillBody, clampSkillBodyWithResources, estimateTokens, skillRecallSuffix,
  skillResourceSuffix, SKILL_RESOURCE_LIST_MAX, SKILL_RESOURCE_LIST_CHAR_LIMIT,
  skillToolPolicy, modelInvocable, type SkillToolPolicy,
  type CommandExpansion, type SkillUserExpansion, type SubstitutionContext,
  SKILL_ROUTING_CHAR_LIMIT, SKILL_ROUTING_DESC_CHAR_LIMIT, capRoutingText,
  SKILL_REMOUNT_TOKENS_PER_SKILL, SKILL_REMOUNT_TOKENS_TOTAL,
  type ActivatedSkill, type RoutingListResult, type RemountResult,
} from "./skills";

export interface McpConfiguredServer {
  key: string;
  plugin: string;
  server: string;
}

export interface PluginRuntimeOptions {
  builtinPluginsDir?: string;
  userPluginsDir?: string;
  projectPluginsDir?: string;
  /** 项目级 skill 根（缺省 = `<workspace>/.agent/skills`，见 `projectSkillsRootOf`）。
   *  显式给空串＝关掉这一顶根（判卷与「只想看别的根」的脚本用）。 */
  projectSkillsDir?: string;
  looseRoots?: string[];
  /** 外部声明式来源（opencode / pi / codex / qoder / claude）。缺省 =
   *  `defaultForeignSources(workspace, home)`：项目级五顶根，带 home 时再加用户级。 */
  foreignSources?: ForeignSource[];
  workspace: string;
  /** 插件数据根（PLUGIN_DATA / 超限落盘）。 */
  pluginDataRoot: string;
  /** 信任决议存储路径（项目级插件；缺省不持久 = 全部 pending）。 */
  trustFile?: string;
  /** 用户级 MCP 配置路径（<appData>/mcp.json；ZCode 独立管理对应面）。给了就读取并合成虚拟插件
   *  user-mcp（user 作用域恒 trusted）；缺省 = 不读。 */
  userMcpConfigPath?: string;
  /** 用户级 hooks 配置路径（<appData>/hooks.json）。给了就读取并合成虚拟插件 user-hooks；缺省 = 不读。 */
  userHooksConfigPath?: string;
  /** hook 权限档（类型取自 `permissions/modes`，不再自己抄一份 union）。 */
  mode?: PermissionMode;
  /** 会话标识：透传给 hook 引擎进 stdin JSON（§9.5）。缺省 = 该字段不进 JSON，不伪造。 */
  sessionId?: string;
  /** 用户级自定义角色（`~/.dsh/agents`、`~/.claude/agents`）的 home；缺省 = `homedir()`。
   *  可注入是为了判卷——不能读真 home 的测试环境里，这条路径也要被验到。 */
  home?: string;
  /** 已启用毕业技能的加载器（由 src/main 装配面注入，避免 agent → main 反向依赖）。
   *  只返回 enabled 且 activeVersion 非空的活动版本；返回 warning 会进 manifest 警告面。 */
  loadGraduatedSkills?: () => Promise<{ skills: readonly LooseSkill[]; warnings?: readonly string[] }>;
}

/** F2 余项（2026-11-12 评审「显式配置的信任文件可落项目控制目录内」；方向 2026-11-13 业主批修）：
 *  显式 trustFile 解析后落在 workspace 里 ⇒ fail loud 拒载。缺省路径在 app data（主机控制）无此面；
 *  项目可改写自己的信任表 = 项目给自己签发信任（钩子/MCP/verify 三门共用这一份表）。
 *  为什么不做静默回退：静默忽略配置正是本仓「视图说成功、事实没发生」那一族病灶。 */
export function assertTrustFileOutsideWorkspace(opts: { workspace: string; trustFile?: string }): void {
  if (!opts.trustFile) return;
  const tf = resolve(opts.trustFile);
  const ws = resolve(opts.workspace);
  const rel = relative(ws, tf);
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)) {
    throw new Error(
      "信任表文件不能位于项目控制目录内（fail loud 拒载）：" + tf
      + " —— 项目可改写它就等于项目给自己签发信任；把 M2E_TRUST_FILE 移出工作区或改回缺省路径",
    );
  }
}

/** 用户级安装目录与信任/配置数据同顶，但只扫描 `plugins/`；disabled/staging 永远在它之外。 */
export function defaultUserPluginsDir(home: string): string {
  return userPluginsDirOf(defaultPluginDataRoot(home));
}

/** 已解析数据根对应的用户级插件扫描目录。 */
export function userPluginsDirOf(pluginDataRoot: string): string {
  return join(pluginDataRoot, "plugins");
}

/** 项目级 skill 根的唯一算法（第 438 页）。从前本仓只扫 `<ws>/.agent/plugins`，
 *  于是摆在 `.agent/skills` 的 skill **既列不出也批不了**（「装了但看不见」）：
 *  想让某个项目 skill 生效只剩一条路＝把它塞进 `M2E_LOOSE_SKILLS`，而那一顶是恒 trusted 的
 *  ——等于为了可用性绕开信任门。路径住这里（装配面与 `--plugins` 共用），不在调用方各拼一遍。 */
export const PROJECT_SKILLS_DIR_SEGMENTS = [".agent", "skills"] as const;
export function projectSkillsRootOf(workspace: string): string {
  return join(workspace, ...PROJECT_SKILLS_DIR_SEGMENTS);
}

/** skill 激活投影：tool_call(name="skill") → 同 callId 的 tool_result 事件 id（1-based 行号）；
 *  以及**用户侧触发**（§9.3）：带 `skill` 字段的 user_message 本身就是一次激活，
 *  它的行号就是被压缩时该重挂的那条。两条 face 都必须进这里，否则用户点出来的 skill
 *  在压缩后静默消失（模型点的那条却会重挂）——那是最难查的那种不一致。 */
export function activationsFromEvents(
  events: AgentEvent[],
  /** 第二参 = 那次 tool_call 实下的 `args`（§9.3 的参数替换要在重挂时重放；无参数 = 空串）。 */
  resolve: (invokeName: string, argsString: string) => { body: string; suffix?: string } | null,
): ActivatedSkill[] {
  const out: ActivatedSkill[] = [];
  const pending = new Map<string, { invoke: string; args: string; index: number }>();
  events.forEach((e, index) => {
    if (e.type === "user_message" && (e as UserMessageEvent).skill) {
      const m = (e as UserMessageEvent).skill!;
      const resolved = resolve(m.invoke, m.args);
      out.push({
        invoke: m.invoke,
        body: resolved?.body ?? "",
        ...(resolved?.suffix !== undefined ? { suffix: resolved.suffix } : {}),
        triggerEventId: index + 1,
        seq: out.length,
      });
    } else if (e.type === "tool_call" && (e as ToolCallEvent).name === "skill") {
      const raw = (e as ToolCallEvent).args?.name;
      if (typeof raw === "string") {
        const callArgs = (e as ToolCallEvent).args?.args;
        const resolved = resolve(raw, typeof callArgs === "string" ? callArgs : "");
        if (resolved) pending.set((e as ToolCallEvent).id, { invoke: raw, args: typeof callArgs === "string" ? callArgs : "", index });
      }
    } else if (e.type === "tool_result") {
      const r = e as ToolResultEvent;
      const p = pending.get(r.callId);
      if (p && r.ok) {
        const resolved = resolve(p.invoke, p.args);
        out.push({
          invoke: p.invoke,
          body: resolved?.body ?? "",
          ...(resolved?.suffix !== undefined ? { suffix: resolved.suffix } : {}),
          triggerEventId: index + 1,
          seq: out.length,
        });
        pending.delete(r.callId);
      }
    }
  });
  return out;
}

/** 面板快照（加载清单 + 错误 + 警告 + MCP 状态；无隐藏状态，全部可重放推导）。 */
export interface PluginPanelSnapshot {
  plugins: {
    name: string;
    scope: string;
    trust: string;
    root: string;
    counts: { skills: number; commands: number; agents: number; hooks: number; mcp: number; lsp: number; lspActive: number };
    /** 2026-10-18：面板不再只报数目——列出可调用的技能与命令（invoke 名与描述）。
     *  信任是插件级的（未信任不激活），条目本身不另带 trust 字段。 */
    skills: { name: string; invoke: string; description: string }[];
    commands: { name: string; invoke: string; description: string }[];
    /** userConfig 可编辑面的**元数据**（值绝不发给渲染层；敏感字段只报 hasValue）。 */
    userConfig: {
      key: string;
      type: string;
      title?: string;
      description?: string;
      required: boolean;
      sensitive: boolean;
      hasValue: boolean;
      missing: boolean;
    }[];
    errors: string[];
    warnings: string[];
  }[];
  /** 审查 S2-12（任务 4.6）：loose 样本同样要能被面板列出并被决议 => 带 name/trust。 */
  looseSkills: { name: string; invoke: string; description: string; trust: string }[];
  mcpServers: McpServerStatus[];
  /** 本 run 整台激活的 MCP server key（`plugin/server`）；空 = 没有整台装载的 server。
   *  旧快照/手写夹具可缺省：渲染层按空表处理，不把「没记录」读成「没有激活」。 */
  activeMcpServers?: string[];
  /** 本 run 按工具激活的 scoped 名（大 server 的子集模式）。 */
  activeMcpTools?: string[];
  /** MCP 激活态的单一读取面（server / tools / none + activeToolCount）；面板直接用这张表。 */
  mcpServerSummaries?: McpServerSummary[];
  /** §9.3 权限联动的本 turn 账：哪些 skill/command 被激活过、各自申报了什么工具面改动。
   *  面板与判据读同一份（审计与可解释：申报了 allowed-tools 却仍需确认时，这里看得见是谁）。 */
  toolScopes: { invoke: string; allow: string[]; deny: string[] }[];
  errors: { plugin: string; message: string }[];
  warnings: { plugin: string; message: string }[];
}

export class PluginRuntime {
  manifest: PluginsManifest;
  hooks: HookEngine;
  mcp: McpManager;
  trust: TrustStore;
  private opts: PluginRuntimeOptions;
  /** 本轮已注册的 MCP 工具（scoped 名 → 定义；统一注册表的插件侧贡献）。
   *  连接期仍会列全部工具（目录需要），但**只有整台 active 的 server 或 activeMcpTools 里的 scoped 名**
   *  才进模型面/执行表。 */
  mcpTools: Map<string, McpToolInfo & { plugin: string; server: string }> = new Map();
  /** 整台激活的 server key 集：一次 run 的生命周期（同 skillScopes）。 */
  private activeMcpServers = new Set<string>();
  /** 按工具激活的 scoped 名集（大 server 的逃生口）。整台激活的 server 不重复记在这里。 */
  private activeMcpTools = new Set<string>();
  /** 已完成连接（并写入 mcpTools 目录）的 server key，供连接期懒加载判重。 */
  private mcpConnectedKeys = new Set<string>();
  /** 正在连接中的 server promise（按 key 去重，并发触发只连一次）。 */
  private mcpConnectInflight = new Map<string, Promise<void>>();
  /** 崩溃前这个 server 哪些工具在激活集里：自动重连成功后按原样放回去。
   *  不记这份，重连回来只是一堆"未激活"的工具——连接绿了，模型那边还是少工具。 */
  private mcpActiveBeforeDown = new Map<string, string[]>();
  /** 本轮已注册进 LSP 运行时的插件服务器 id（带插件前缀）；shutdown 按这张表摘干净。 */
  private lspServerIds: string[] = [];
  /** prompt 档钩子的模型面（晚绑定，见 `bindModelCall`）。`reload` 会换掉引擎实例，
   *  所以这份要记在运行时上、换完再贴回去——绑过一次就永久生效这件事不该依赖实例身份。 */
  private hookModelCall: HookModelCallFn | null = null;
  /** §9.5 userConfig 的读侧（一个受信插件一份）。三条激活面（hook / MCP / LSP）都从这里取值。 */
  private userConfigs: Map<string, PluginUserConfigRead> = new Map();
  /** §9.3 权限联动的持有面：本 run 内被激活过的 skill/command 申报的工具改动。
   *  键 = 调用名（同名重复激活不叠加）。生命周期 = 一个 PluginRuntime 实例 = 一次 run
   *  （一条用户消息），下条消息新建实例 ⇒ 「本 turn 放行、下条用户消息清除」不需要清理代码。 */
  private skillScopes: Map<string, SkillToolPolicy> = new Map();
  /** 用户级自定义角色（`~/.dsh/agents`、`~/.claude/agents`）。装载期读一次；
   *  与插件角色共用查找口与路由清单，于是消费端只有一路（两处口径必漂的老毛病从这里挡掉）。 */
  private userAgents: UserAgentRole[] = [];

  private constructor(manifest: PluginsManifest, opts: PluginRuntimeOptions) {
    this.opts = opts;
    this.manifest = manifest;
    assertTrustFileOutsideWorkspace(opts);
    this.trust = new TrustStore(trustFilePathOf(opts));
    this.hooks = new HookEngine({
      hooks: activeHooks(manifest),
      workspace: opts.workspace,
      pluginDataRoot: opts.pluginDataRoot,
      ...(opts.mode ? { mode: opts.mode } : {}),
      ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
      // mcp_tool 档的钩子走这一个口子：与模型可见的工具调用共享连接态、include/exclude 裁剪、
      // 超时与取消纪律。钩子不另开一条 MCP 通道（两条通道必漂，且第二条没有闸）。
      mcpCall: (plugin, server, tool, args) => this.mcp.callTool(plugin, server, tool, args),
      mcpToolGrade: (plugin, server, tool) =>
        this.mcpTools.get(scopedToolName(plugin, server, tool))?.grade,
      // §9.5 userConfig 的取值面：exec form 的 ${user_config.*} 展开与 PLUGIN_OPTION_* 共用这一份解析结果。
      userConfigValues: (plugin) => this.userConfigs.get(plugin)?.values ?? {},
      userConfigSensitive: (plugin) => this.userConfigs.get(plugin)?.sensitive ?? [],
    });
    this.mcp = new McpManager();
    // server 崩溃 ⇒ 立即摘掉它的工具（旧实现只标 failed，模型仍看到一组永远「未连接」的工具）。
    this.mcp.onServerDown = (plugin, server) => {
      const key = mcpServerKey(plugin, server);
      const wasActive = [...this.activeMcpTools].filter((scoped) => {
        const info = this.mcpTools.get(scoped);
        return info !== undefined && info.plugin === plugin && info.server === server;
      });
      if (wasActive.length > 0) this.mcpActiveBeforeDown.set(key, wasActive);
      this.clearActiveForServer(plugin, server);
      for (const [name, info] of this.mcpTools) {
        if (info.plugin === plugin && info.server === server) this.mcpTools.delete(name);
      }
    };
    // 第 999 页：manager 自己重连成功后，工具必须回到模型看得见的那张表上。
    this.mcp.onServerUp = (plugin, server, tools) => {
      const key = mcpServerKey(plugin, server);
      for (const t of tools) this.mcpTools.set(t.scopedName, { ...t, plugin, server });
      const wasActive = this.mcpActiveBeforeDown.get(key) ?? [];
      this.mcpActiveBeforeDown.delete(key);
      if (wasActive.length === 0) return;
      // 走正常激活入口（帽、校验都在里面）：超限就退回"连接已恢复但工具未激活"，
      // 不偷偷绕过帽——那等于把重连变成一条走后门的扩容路。
      const res = this.activateMcpTools(key, wasActive);
      if (!res.ok) {
        try { console.error("[mcp] " + key + " 重连后恢复激活集失败：" + (res.error ?? "")); } catch { /* 无 stderr */ }
      }
    };
  }

  /** 静态扫描 + 信任过滤（不连 MCP 不跑 hook——纯装载）。 */
  static async load(opts: PluginRuntimeOptions): Promise<PluginRuntime> {
    assertTrustFileOutsideWorkspace(opts);
    const trust = new TrustStore(trustFilePathOf(opts));
    await trust.warm();
    const manifest = await discoverPlugins({
      ...(opts.builtinPluginsDir ? { builtinPluginsDir: opts.builtinPluginsDir } : {}),
      ...(opts.userPluginsDir ? { userPluginsDir: opts.userPluginsDir } : {}),
      ...(opts.projectPluginsDir ? { projectPluginsDir: opts.projectPluginsDir } : {}),
      // 缺省取装配面那个唯一算法（不在调用方拼路径）；显式空串＝关掉这一顶（`??` 不把 "" 当没给）。
      projectSkillsDir: opts.projectSkillsDir ?? projectSkillsRootOf(opts.workspace),
      ...(opts.looseRoots ? { looseRoots: opts.looseRoots } : {}),
      foreignSources: opts.foreignSources ?? defaultForeignSources(opts.workspace, opts.home),
      ...(opts.userMcpConfigPath ? { userMcpConfigPath: opts.userMcpConfigPath } : {}),
      ...(opts.userHooksConfigPath ? { userHooksConfigPath: opts.userHooksConfigPath } : {}),
      trustStatus: (abs, fp, bounded) => trust.statusSync(abs, fp, bounded),
    });
    if (opts.loadGraduatedSkills) {
      try {
        const graduated = await opts.loadGraduatedSkills();
        manifest.looseSkills.push(...graduated.skills);
        for (const message of graduated.warnings ?? []) {
          manifest.warnings.push({ plugin: "graduated-skills", message });
        }
      } catch (error) {
        manifest.warnings.push({
          plugin: "graduated-skills",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    try {
      const raw = await readFile(join(opts.pluginDataRoot, "installed.json"), "utf8");
      const parsed = JSON.parse(raw) as { records?: unknown };
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.records)) {
        const wsResolved = resolve(opts.workspace);
        for (const p of manifest.plugins) {
          if (p.scope !== "user" && p.scope !== "project") continue;
          const rec = parsed.records.find((r): r is {
            entryId?: unknown;
            manifestName?: unknown;
            scope?: unknown;
            workspace?: unknown;
            mcpEnabled?: unknown;
            hooksEnabled?: unknown;
            revokedPermissions?: unknown;
          } => {
            if (!r || typeof r !== "object" || Array.isArray(r)) return false;
            const o = r as Record<string, unknown>;
            if (o.scope !== p.scope) return false;
            if (o.manifestName !== p.name && o.entryId !== p.name) return false;
            if (p.scope === "project") {
              return typeof o.workspace === "string" && o.workspace !== "" && resolve(o.workspace) === wsResolved;
            }
            return true;
          });
          if (!rec) continue;
          const revoked = Array.isArray(rec.revokedPermissions)
            ? rec.revokedPermissions.filter((item): item is string => typeof item === "string")
            : [];
          const broadRevoked = revoked.filter((item) => item !== "mcp" && item !== "hooks");
          if (revoked.includes("all") || broadRevoked.length > 0) {
            // Catalog permissions like filesystem:write / network:https / shell:verify cannot be
            // scoped to an individual capability surface, so fail closed: keep the plugin
            // installed but strip every executable surface it could activate.
            p.mcp = [];
            p.hooks = [];
            p.lsp = {};
            p.skills = [];
            p.commands = [];
            p.agents = [];
            const detail = revoked.includes("all") ? "all" : broadRevoked.join("、");
            const msg = `installed.json 已撤销权限（${detail}）⇒ 已停用该插件的全部能力`;
            p.warnings.push(msg);
            manifest.warnings.push({ plugin: p.name, message: msg });
          } else {
            if ((rec.mcpEnabled === false || revoked.includes("mcp")) && p.mcp.length > 0) {
              p.mcp = [];
              const msg = "installed.json 已禁用或吊销 MCP 权限";
              p.warnings.push(msg);
              manifest.warnings.push({ plugin: p.name, message: msg });
            }
            if ((rec.hooksEnabled === false || revoked.includes("hooks")) && p.hooks.length > 0) {
              p.hooks = [];
              const msg = "installed.json 已禁用或吊销 hooks 权限";
              p.warnings.push(msg);
              manifest.warnings.push({ plugin: p.name, message: msg });
            }
          }
        }
      }
    } catch {
      // Best-effort: ignore ENOENT / parse errors
    }
    const rt = new PluginRuntime(manifest, opts);
    await rt.resolveUserConfigs(); // 装载即解析：缺项要在激活前就出现在警告里
    // 用户级自定义角色：装载期读一次，问题进同一份警告面（面板与判据都看得见，不是只进内存）。
    const ua = await loadUserAgentRoles(opts.home === undefined ? {} : { home: opts.home });
    rt.userAgents = ua.roles;
    for (const message of ua.warnings) manifest.warnings.push({ plugin: "user-agents", message });
    return rt;
  }

  /** 读每个受信插件的 userConfig（明文值 + safeStorage 里的敏感值），并把
   *  「插件引用了 `${user_config.K}` 而 K 拿不到值」当场点名——不点名的话插件会带着字面占位串
   *  去连远端，报回来的错和配置毫无关系（把不可知记成空值是本仓点名的形状）。 */
  async resolveUserConfigs(): Promise<void> {
    this.userConfigs.clear();
    for (const p of this.manifest.plugins) {
      if (p.trust !== "trusted") continue;
      const read = await readPluginUserConfig({
        dir: pluginUserConfigDir(this.opts.pluginDataRoot, p.name),
        plugin: p.name,
        fields: p.userConfigFields,
      });
      this.userConfigs.set(p.name, read);
      if (read.missing.length === 0) continue;
      const texts = JSON.stringify([p.hooks, p.mcp, p.lsp]);
      const referenced = referencedUserConfigKeys(texts);
      for (const key of referenced) {
        if (read.missing.includes(key)) {
          p.warnings.push("userConfig 缺项：" + p.name + " 引用了 ${user_config." + key + "} 但没有值（未填或敏感值解不开）⇒ 原样保留，不填空串");
        }
      }
    }
  }

  /** 某插件的 userConfig 取值（配置面：hook exec form / MCP / LSP）。未装载 = 空表。 */
  userConfigValuesFor(plugin: string): Record<string, string> {
    return this.userConfigs.get(plugin)?.values ?? {};
  }

  /** 写插件 userConfig（桌面设置面的唯一写入口）。敏感字段走 safeStorage；写后重解析激活面。 */
  async setUserConfig(plugin: string, values: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
    const p = this.manifest.plugins.find((x) => x.name === plugin);
    if (p === undefined) return { ok: false, error: `插件不存在: ${plugin}` };
    const allowed = new Set(p.userConfigFields.map((f) => f.key));
    const unknown = Object.keys(values).filter((k) => !allowed.has(k));
    if (unknown.length > 0) return { ok: false, error: `未知配置项: ${unknown.join("、")}` };
    // 按声明类型校验（number/boolean）。此前这里只查"是不是字符串"⇒ 往 number 字段填
    // "abc" 会被收下并原样进 MCP/LSP argv 与 hook exec form，错值不在任何地方报错。
    const bad = userConfigValuesErrors(p.userConfigFields, values);
    if (bad.length > 0) return { ok: false, error: bad.join("；") };
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(values)) {
      if (typeof v !== "string") return { ok: false, error: `配置项 ${k} 必须是字符串` };
      clean[k] = v;
    }
    const r = await writePluginUserConfig({
      plugin,
      fields: p.userConfigFields,
      values: clean,
      dir: pluginUserConfigDir(this.opts.pluginDataRoot, plugin),
    });
    if (!r.ok) return { ok: false, error: r.error };
    await this.resolveUserConfigs();
    // 仅在已有已连接 server 时才重连；未连接的等首次 mcp_list(server)/mcp_activate/tool_search 按新配置懒连。
    if (this.mcpConnectedKeys.size > 0) {
      await this.connectMcp().catch((err: unknown) => {
        console.warn("[plugins] userConfig 更新后 MCP 重连失败:", err instanceof Error ? err.message : String(err));
      });
    }
    try { this.activateLsp(); } catch (err) {
      console.warn("[plugins] userConfig 更新后 LSP 重注册失败:", err instanceof Error ? err.message : String(err));
    }
    return { ok: true };
  }

  /** §9.3 权限联动：一条 skill / prompt command **被激活的那一瞬间**登记它的工具面申报。
   *  两条触发 face（模型的 skill 工具、用户的 /命令）都走这一个入口，同源一份实现。 */
  grantSkillScope(invoke: string, frontmatter: Record<string, unknown> | undefined): SkillToolPolicy {
    const p = skillToolPolicy(frontmatter);
    this.skillScopes.set(invoke, p);
    // 认不出的名字不静默吞：与 §9.8「运行时还没兑现的字段当场说出来」同一条纪律。
    // 文案要说清**申报域**是哪两张表——否则下一个"认不出"会被当成拼写错误，而不是面没接上。
    for (const u of p.unknown) {
      console.warn(
        "[skill] 工具名不在申报域（静态工具表 ∪ 注入面清单）内（" + invoke + " 申报 " + u + "）⇒ 本轮不生效",
      );
    }
    return p;
  }

  /** §9.3 的 `disallowed-tools` 活闸：这个工具此刻被哪条已激活 skill 摘除（null = 没被摘）。
   *  这是**收紧向**的申报，所以它进执行面；`allowed-tools` 是放宽向的，按 §9.3 的收紧点
   *  只能登记不能扩权（见 skillAllowNote）。 */
  skillDenial(tool: string): string | null {
    for (const [invoke, p] of this.skillScopes) {
      if (p.deny.some((t) => t === tool)) return invoke;
    }
    return null;
  }

  /** 某工具是否被某条已激活 skill 申报进 `allowed-tools`（返回申报者，null = 没申报）。
   *  只用于**解释**：门卡在 ask 时把这条申报连同「为什么不因它放行」一起说给用户看。
   *  它不进权限管线——一条规则库 allow 能顶掉档位的逐次审批，那是插件作者替用户扩权。 */
  skillAllowNote(tool: string): string | null {
    for (const [invoke, p] of this.skillScopes) {
      if (p.allow.some((t) => t === tool)) return invoke;
    }
    return null;
  }

  /** 本 turn 已登记的工具面改动（面板与判据读同一份；空表 = 没激活过任何带申报的 skill）。 */
  skillScopeSnapshot(): { invoke: string; allow: string[]; deny: string[] }[] {
    return [...this.skillScopes.entries()].map(([invoke, p]) => ({
      invoke, allow: [...p.allow], deny: [...p.deny],
    }));
  }

  /** 信任卡决议（批准/拒绝）→ 按决议重建激活面（同一样本信任后开始生效）。
   *  H3-P5：决议绑内容指纹；审查 S1-7：一并写入 bounded 位（abs@fp+b），
   *  否则有界指纹（含软链/超大文件/超帽）的批准永不命中 = 弹卡死循环。 */
  async trustDecide(pluginName: string, trusted: boolean): Promise<boolean> {
    // 审查 S2-12（任务 4.6）：项目作用域散装 skill 与插件同走信任门（E3：description 直进
    // system prompt = 注入面），但这里过去只在 manifest.plugins 里找名字 => loose 样本
    // **永远查不到出口**（面板既显示不出待信任，批准也点不动，用户只能看着 skill 不在路由清单里）。
    // 出口统一：按名字在 plugins / looseSkills 两处解析 root，其余流程（指纹 + bounded 位 +
    // 重建激活面）复用同一条路径；IPC 通道 agent:plugin-decide 原样够用，不新增机制。
    // 决议只带名字（IPC 形状不动）。同名条目（项目插件 vs 项目散装 skill，或用户级插件）时
    // 旧实现取扫描序第一个 ⇒ 用户批的是 A，落信任的可能是 B 的执行面。
    // 判不准就不落：歧义时拒绝本次决议（fail-closed），面板仍显示待信任。
    const matches = [
      ...this.manifest.plugins.map((x) => ({ name: x.name, root: x.root, fingerprint: x.fingerprint })),
      ...this.manifest.looseSkills.map((x) => ({ name: x.name, root: x.root, fingerprint: x.fingerprint })),
    ].filter((x) => x.name === pluginName);
    if (matches.length !== 1) return false;
    const target = matches[0]!;
    // 指纹必须与**发现侧**算的是同一份：外部来源按被导入目录算子集指纹，这里若另算全量根指纹，
    // 写下的 `abs@fp` 永远不被重载查询命中（批准了还弹卡）。旧快照/手写夹具没有这一格才回退。
    const { fp, bounded } = target.fingerprint ?? await pluginFingerprintEx(target.root);
    await this.trust.decide(target.root, trusted, fp, bounded);
    const reloaded = await PluginRuntime.load(this.opts);
    const inactive = this.manifest.plugins.filter((plugin) =>
      reloaded.manifest.plugins.find((current) => current.name === plugin.name)?.trust !== "trusted");
    this.manifest = reloaded.manifest;
    this.hooks = reloaded.hooks;
    // 晚绑定的模型面跟着引擎实例走：reload 换实例，不换绑定关系。
    if (this.hookModelCall !== null) this.hooks.bindModelCall(this.hookModelCall);
    this.userConfigs = reloaded.userConfigs;
    const cleanups: Promise<void>[] = [];
    for (const plugin of inactive) {
      for (const key of [...this.activeMcpServers]) {
        if (key.startsWith(plugin.name + "/")) this.activeMcpServers.delete(key);
      }
      for (const scoped of [...this.activeMcpTools]) {
        const info = this.mcpTools.get(scoped);
        if (info && info.plugin === plugin.name) this.activeMcpTools.delete(scoped);
      }
      for (const [name, info] of this.mcpTools) if (info.plugin === plugin.name) this.mcpTools.delete(name);
      for (const key of [...this.mcpConnectedKeys]) {
        if (key.startsWith(plugin.name + "/")) this.mcpConnectedKeys.delete(key);
      }
      const ids = this.lspServerIds.filter((id) => id.startsWith(plugin.name + ":"));
      unregisterPluginLspServers(this.opts.workspace, ids);
      this.lspServerIds = this.lspServerIds.filter((id) => !ids.includes(id));
      cleanups.push(this.mcp.disconnectPlugin(plugin.name), closePluginLspClients(this.opts.workspace, ids));
    }
    await Promise.all(cleanups);
    // 决议是否真的落地：重载后仍 pending 就说没生效，不拿「已批准」冒充。
    const applied = [
      ...reloaded.manifest.plugins.map((x) => ({ name: x.name, trust: x.trust })),
      ...reloaded.manifest.looseSkills.map((x) => ({ name: x.name, trust: x.trust })),
    ].find((x) => x.name === pluginName);
    return trusted ? applied?.trust === "trusted" : applied?.trust === "declined";
  }

  private eligibleMcpServers(): Array<{ key: string; p: DiscoveredPlugin; serverName: string; config: DiscoveredPlugin["mcp"][number]["config"] }> {
    const eligible: Array<{ key: string; p: DiscoveredPlugin; serverName: string; config: DiscoveredPlugin["mcp"][number]["config"] }> = [];
    for (const p of this.manifest.plugins) {
      if (p.trust !== "trusted") continue;
      for (const { serverName, config } of p.mcp) {
        if (this.manifest.plugins.find((current) => current.name === p.name)?.trust !== "trusted") break;
        const key = mcpServerKey(p.name, serverName);
        if (config.disabled === true) {
          this.clearActiveForServer(p.name, serverName);
          this.mcpConnectedKeys.delete(key);
          continue;
        }
        eligible.push({ key, p, serverName, config });
      }
    }
    return eligible;
  }

  /** 已配置且受信（未 disabled）的 MCP server 清单（零子进程启动，供懒连接目录展示）。 */
  configuredMcpServers(): McpConfiguredServer[] {
    return this.eligibleMcpServers()
      .map(({ key, p, serverName }) => ({ key, plugin: p.name, server: serverName }))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  private async connectOneMcp(
    entry: { key: string; p: DiscoveredPlugin; serverName: string; config: DiscoveredPlugin["mcp"][number]["config"] },
    force = false,
  ): Promise<void> {
    if (!force && this.mcpConnectedKeys.has(entry.key)) return;
    const inflight = this.mcpConnectInflight.get(entry.key);
    if (!force && inflight) {
      await inflight;
      return;
    }
    const task = (async () => {
      const res = await this.mcp.connect(entry.p.name, entry.serverName, entry.config, {
        pluginRoot: entry.p.root,
        projectDir: this.opts.workspace,
        // §9.5：远程 server 的 API key 就写在 headers/url 里，不展开这一层等于那类插件连不上。
        userConfig: this.userConfigValuesFor(entry.p.name),
        userConfigSensitive: this.userConfigs.get(entry.p.name)?.sensitive ?? [],
      });
      if (this.manifest.plugins.find((current) => current.name === entry.p.name)?.trust !== "trusted") return;
      for (const t of res.tools) {
        this.mcpTools.set(t.scopedName, { ...t, plugin: entry.p.name, server: entry.serverName });
      }
      this.mcpConnectedKeys.add(entry.key);
    })();
    this.mcpConnectInflight.set(entry.key, task);
    try {
      await task;
    } finally {
      if (this.mcpConnectInflight.get(entry.key) === task) this.mcpConnectInflight.delete(entry.key);
    }
  }

  /** 连接期懒加载：传入 server key 时只连目标 server；省略时并行补连全部尚未连接的受信 server。 */
  async ensureMcpConnected(targetKey?: string): Promise<void> {
    const eligible = this.eligibleMcpServers();
    const targets = targetKey === undefined
      ? eligible.filter((e) => !this.mcpConnectedKeys.has(e.key))
      : eligible.filter((e) => e.key === targetKey);
    if (targets.length === 0) return;
    await Promise.all(targets.map((e) => this.connectOneMcp(e, false)));
  }

  /** 激活全部受信插件的 MCP server（未信任/declined 不连接）。 */
  async connectMcp(): Promise<void> {
    const eligible = this.eligibleMcpServers();
    if (eligible.length === 0) return;
    await Promise.all(eligible.map((e) => this.connectOneMcp(e, true)));
  }

  /** MCP 服务器目录（只读：server 名 + 工具数 + 激活模式；不含 schema）。 */
  mcpServerSummaries(): McpServerSummary[] {
    const grouped = new Map<string, { plugin: string; server: string; toolCount: number; activeTools: number }>();
    for (const info of this.mcpTools.values()) {
      const key = mcpServerKey(info.plugin, info.server);
      const cur = grouped.get(key);
      if (cur) cur.toolCount++;
      else grouped.set(key, { plugin: info.plugin, server: info.server, toolCount: 1, activeTools: 0 });
      if (this.activeMcpTools.has(info.scopedName)) grouped.get(key)!.activeTools++;
    }
    return [...grouped.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, v]) => {
        const whole = this.activeMcpServers.has(key);
        const activeToolCount = whole ? v.toolCount : v.activeTools;
        return {
          key,
          plugin: v.plugin,
          server: v.server,
          toolCount: v.toolCount,
          active: whole || v.activeTools > 0,
          activeMode: whole ? "server" : v.activeTools > 0 ? "tools" : "none",
          activeToolCount,
        };
      });
  }

  /** 单台 server 的工具摘要（名字 + 截断描述 + 当前 active；不含 schema）；未知 key = null。 */
  mcpServerTools(key: string): McpToolSummary[] | null {
    const rows = [...this.mcpTools.values()].filter((info) => mcpServerKey(info.plugin, info.server) === key);
    if (rows.length === 0) return null;
    return rows
      .map((info) => ({
        name: info.name,
        scopedName: info.scopedName,
        description: capMcpDescription(info.description, MCP_CATALOG_DESC_CHAR_LIMIT),
        active: this.isMcpToolActive(info.scopedName),
      }))
      .sort((a, b) => a.scopedName.localeCompare(b.scopedName));
  }

  /** 整台 server 是否已激活（按工具激活不算）。UI/兼容面仍可用它看「整台」状态。 */
  isMcpServerActive(key: string): boolean {
    return this.activeMcpServers.has(key);
  }

  /** 某把 scoped 工具是否在模型面：整台激活或按工具激活。 */
  isMcpToolActive(scopedName: string): boolean {
    const info = this.mcpTools.get(scopedName);
    if (!info) return false;
    return this.activeMcpServers.has(mcpServerKey(info.plugin, info.server)) || this.activeMcpTools.has(scopedName);
  }

  /** 当前实际激活的工具总数（整台 server 的工具数 + 按工具集；整台 server 覆盖的不重复计）。 */
  activeMcpToolCount(): number {
    let n = 0;
    for (const info of this.mcpTools.values()) if (this.isMcpToolActive(info.scopedName)) n++;
    return n;
  }

  /** 整台激活的 server key（按工具模式不在这里；面板用 mcpServerSummaries 看混合态）。 */
  activeMcpServerKeys(): string[] {
    return [...this.activeMcpServers].sort();
  }

  /** 按工具激活的 scoped 名（面板显示具体哪几把）。 */
  activeMcpToolKeys(): string[] {
    return [...this.activeMcpTools].sort();
  }

  private clearActiveForServer(plugin: string, server: string): void {
    this.activeMcpServers.delete(mcpServerKey(plugin, server));
    for (const scoped of [...this.activeMcpTools]) {
      const info = this.mcpTools.get(scoped);
      if (info && info.plugin === plugin && info.server === server) this.activeMcpTools.delete(scoped);
    }
  }

  /** 激活整台 server：只增加「下一轮可见」的集合，不执行任何 MCP 工具。
   *  超过总工具帽时显式拒绝，并把「用 tools 参数激活子集」这条路指出来。 */
  activateMcpServer(key: string): { ok: boolean; tools: McpToolSummary[]; error?: string } {
    const summary = this.mcpServerSummaries().find((s) => s.key === key);
    if (!summary) {
      const available = this.mcpServerSummaries().map((s) => s.key).join(", ") || "（无）";
      return { ok: false, tools: [], error: "未找到 MCP server: " + key + "；可用：" + available };
    }
    if (this.activeMcpServers.has(key)) {
      return { ok: true, tools: this.mcpServerTools(key) ?? [] };
    }
    const wholeCount = this.activeMcpServers.size;
    const activeTools = this.activeMcpToolCount();
    if (wholeCount >= MCP_ACTIVE_SERVER_LIMIT) {
      return {
        ok: false,
        tools: [],
        error: "已整台激活 " + String(wholeCount) + " 台 server（上限 " + String(MCP_ACTIVE_SERVER_LIMIT) +
          "）：" + this.activeMcpServerKeys().join(", ") + "；先用 mcp_release 释放一台",
      };
    }
    if (activeTools + summary.toolCount > MCP_ACTIVE_TOOL_LIMIT) {
      return {
        ok: false,
        tools: [],
        error: "激活 " + key + " 会带来 " + String(activeTools + summary.toolCount) +
          " 把工具，超过上限 " + String(MCP_ACTIVE_TOOL_LIMIT) + "（当前 " + String(activeTools) +
          "）；该 server 有 " + String(summary.toolCount) + " 把工具，可用 mcp_activate 的 tools 参数只激活子集，" +
          "或在 .mcp.json 用 includeTools 收窄",
      };
    }
    this.activeMcpServers.add(key);
    // 整台激活后，按工具集的重复项清掉（active 判定以整台为准）。
    for (const scoped of [...this.activeMcpTools]) {
      const info = this.mcpTools.get(scoped);
      if (info && mcpServerKey(info.plugin, info.server) === key) this.activeMcpTools.delete(scoped);
    }
    return { ok: true, tools: this.mcpServerTools(key) ?? [] };
  }

  /** 按工具激活：大 server 不整台装载，只把选定工具的 schema 送进下一轮模型面。
   *  不占整台 server 名额，但仍受 MCP_ACTIVE_TOOL_LIMIT 总帽约束。 */
  activateMcpTools(key: string, names: readonly string[]): { ok: boolean; tools: McpToolSummary[]; error?: string } {
    const rows = [...this.mcpTools.values()].filter((info) => mcpServerKey(info.plugin, info.server) === key);
    if (rows.length === 0) {
      const available = this.mcpServerSummaries().map((s) => s.key).join(", ") || "（无）";
      return { ok: false, tools: [], error: "未找到 MCP server: " + key + "；可用：" + available };
    }
    const wanted = new Set(names.map((n) => n.trim()).filter((n) => n !== ""));
    if (wanted.size === 0) return { ok: false, tools: [], error: "tools 不能为空" };
    const picked = rows.filter((info) => wanted.has(info.name) || wanted.has(info.scopedName));
    const unknown = [...wanted].filter((n) => !rows.some((info) => info.name === n || info.scopedName === n));
    if (unknown.length > 0) {
      return {
        ok: false,
        tools: [],
        error: "该 server 没有这些工具: " + unknown.join(", ") + "；可用：" + rows.map((r) => r.name).join(", "),
      };
    }
    if (this.activeMcpServers.has(key)) {
      return { ok: true, tools: this.mcpServerTools(key) ?? [] };
    }
    const already = picked.filter((info) => this.activeMcpTools.has(info.scopedName)).length;
    const nextCount = this.activeMcpToolCount() + (picked.length - already);
    if (nextCount > MCP_ACTIVE_TOOL_LIMIT) {
      return {
        ok: false,
        tools: [],
        error: "激活 " + String(picked.length) + " 把工具后会到 " + String(nextCount) +
          " 把，超过上限 " + String(MCP_ACTIVE_TOOL_LIMIT) + "（当前 " + String(this.activeMcpToolCount()) +
          "）；请少选几把或先 mcp_release",
      };
    }
    for (const info of picked) this.activeMcpTools.add(info.scopedName);
    return { ok: true, tools: this.mcpServerTools(key) ?? [] };
  }

  releaseMcpServer(key: string): { ok: boolean; error?: string; removed?: number } {
    const before = this.activeMcpToolCount();
    this.activeMcpServers.delete(key);
    for (const scoped of [...this.activeMcpTools]) {
      const info = this.mcpTools.get(scoped);
      if (info && mcpServerKey(info.plugin, info.server) === key) this.activeMcpTools.delete(scoped);
    }
    const removed = before - this.activeMcpToolCount();
    if (removed === 0) return { ok: false, error: "未激活: " + key };
    return { ok: true, removed };
  }

  releaseMcpTool(key: string, name: string): { ok: boolean; error?: string } {
    if (this.activeMcpServers.has(key)) {
      return { ok: false, error: "整台 server 已激活；要按工具收窄，先 mcp_release 这台 server，再用 tools 激活子集" };
    }
    const rows = [...this.mcpTools.values()].filter((info) => mcpServerKey(info.plugin, info.server) === key);
    const hit = rows.find((info) => info.name === name || info.scopedName === name);
    if (!hit) return { ok: false, error: "该 server 没有这个工具: " + name };
    if (!this.activeMcpTools.delete(hit.scopedName)) return { ok: false, error: "未激活: " + hit.scopedName };
    return { ok: true };
  }

  /** §9.6 prompt 档钩子的模型面：**全仓唯一的绑定点**。
   *  会话拨哪一档要等 provider 装配出来（`agent-runner` 里 `modelSelection` 定死之后、loop 起之前），
   *  而 `PluginRuntime.load` 在那之前 ⇒ 只能晚绑。第 1001 页把它写在 load 处，等于让旁路自己认
   *  legacy GLM 那一档——家与档位都不跟配置面走。绑不上（家没配 key）就留空，钩子在闸上如实拒。 */
  bindModelCall(call: HookModelCallFn): void {
    this.hookModelCall = call;
    this.hooks.bindModelCall(call);
  }

  /** §9.8 的第三个激活面：把受信插件的 `.lsp.json` 注册进 LSP 运行时。
   *  此前它只被装载 + 被面板计数 ⇒ 数字在撒谎（装载即陈列）。
   *  未信任不注册：`server.command` 是任意可执行文件，信任门与 hook / MCP 同口径（§9.5 信任边界）。
   *  id 加插件前缀（§9.2 scoped 命名）——两个插件都写 "ts" 时不该互相顶掉，也让 broken/clients 的键可归因。 */
  activateLsp(): void {
    for (const p of this.manifest.plugins) {
      if (p.trust !== "trusted") continue;
      const servers: Record<string, LspRuntimeConfig> = {};
      const cfgValues = this.userConfigValuesFor(p.name);
      // 敏感值只进 env；LSP 的 command/args 会出现在进程表里。
      const sensitive = new Set(this.userConfigs.get(p.name)?.sensitive ?? []);
      const argvValues = Object.fromEntries(Object.entries(cfgValues).filter(([k]) => !sensitive.has(k)));
      const expand = (t: string): string => expandUserConfig(
        expandConfigVars(t, { pluginRoot: p.root, projectDir: this.opts.workspace }),
        argvValues,
      );
      for (const [id, cfg] of Object.entries(p.lsp)) {
        const extensions = Object.keys(cfg.extensionToLanguage ?? {});
        if (extensions.length === 0) continue; // 没有扩展映射 = 永远不会被选中；装载期已出过声
        servers[p.name + ":" + id] = {
          command: expand(cfg.command),
          args: (cfg.args ?? []).map(expand),
          extensions,
          // extensionToLanguage 的**值**此前在这里被丢掉（只用 Object.keys 取扩展名）⇒
          // didOpen 的 languageId 落回 TS 启发式，非 JS 语言的插件 server 静默失效。
          ...(cfg.extensionToLanguage !== undefined ? { extensionToLanguage: cfg.extensionToLanguage } : {}),
          ...(cfg.initializationOptions !== undefined ? { initializationOptions: cfg.initializationOptions } : {}),
          ...(cfg.diagnostics?.enabled === false ? { diagnosticsEnabled: false } : {}),
          ...(cfg.startupTimeout !== undefined ? { startupTimeout: cfg.startupTimeout } : {}),
          ...(cfg.restartOnCrash !== undefined ? { restartOnCrash: cfg.restartOnCrash } : {}),
          ...(cfg.diagnostics?.maxPerFile !== undefined ? { diagnosticsMaxPerFile: cfg.diagnostics.maxPerFile } : {}),
        };
      }
      const { accepted } = registerPluginLspServers(this.opts.workspace, servers);
      this.lspServerIds.push(...accepted);
    }
  }

  /** 已注册进 LSP 运行时的插件服务器 id（含插件前缀）。面板与测试都看这个数，不看声明数。 */
  activeLspServerIds(): string[] {
    return [...this.lspServerIds];
  }

  /** 受信插件的 skill 全集（渐进披露路由清单数据源）。
   *  E3（审查 P1-13）：散装 skill 同走信任门——只有 trusted 才进路由（description 直进
   *  system prompt = 注入面；项目作用域克隆仓库丢 SKILL.md 不许免审批入路由）。 */
  skills(): SkillEntry[] {
    const out: SkillEntry[] = [];
    for (const p of this.manifest.plugins) {
      if (p.trust !== "trusted") continue;
      out.push(...p.skills);
    }
    for (const l of this.manifest.looseSkills) {
      if (l.trust !== "trusted") continue;
      out.push(l.entry);
    }
    return out;
  }

  /** 散装 skill 清单。 */
  loose(): LooseSkill[] {
    return this.manifest.looseSkills;
  }

  /** 受信插件的 prompt commands。 */
  commands(): { plugin: string | null; name: string; description: string; path: string; frontmatter: Record<string, unknown>; body: string }[] {
    const out: { plugin: string | null; name: string; description: string; path: string; frontmatter: Record<string, unknown>; body: string }[] = [];
    for (const p of this.manifest.plugins) {
      if (p.trust !== "trusted") continue;
      out.push(...p.commands);
    }
    return out;
  }

  /** 受信插件的 agent 角色全集（plugin-name:agent-name）。M3c：返回完整定义（正文=roleDefinition、
   *  frontmatter=工具组/模型/上限，§9.6）供编排器采纳（§9.11-4 闭合）。 */
  agentRoles(): { invoke: string; description: string; plugin: string; name: string; path: string; frontmatter: Record<string, unknown>; body: string }[] {
    const out: { invoke: string; description: string; plugin: string; name: string; path: string; frontmatter: Record<string, unknown>; body: string }[] = [];
    for (const p of this.manifest.plugins) {
      if (p.trust !== "trusted") continue;
      for (const a of p.agents) {
        out.push({ invoke: p.name + ":" + a.name, description: a.description, plugin: p.name, name: a.name, path: a.path, frontmatter: a.frontmatter, body: a.body });
      }
    }
    return out;
  }

  /** 用户级自定义角色（`user:<name>`），与 `agentRoles()` 同形状 —— 查找口与路由清单共用一条。 */
  userAgentRoles(): { invoke: string; description: string; plugin: string; name: string; path: string; frontmatter: Record<string, unknown>; body: string }[] {
    return this.userAgents.map((a) => ({
      invoke: userAgentInvoke(a.name), description: a.description, plugin: "user",
      name: a.name, path: a.path, frontmatter: a.frontmatter, body: a.body,
    }));
  }

  /** 按 invoke 取 agent 角色定义（编排器 stages[].role 解析口；§9.6）。两条来源一条查找面：
   *  `plugin-name:agent-name` 走插件（未信任不可见，信任门一致），`user:agent-name` 走用户级目录。
   *  未命中 = null（编排器 fail-visible 拒绝该环）。 */
  findAgentRole(invoke: string): { name: string; body: string; frontmatter: Record<string, unknown> } | null {
    const hit = this.agentRoles().find((a) => a.invoke === invoke) ?? this.userAgentRoles().find((a) => a.invoke === invoke);
    if (!hit) return null;
    return { name: hit.name, body: hit.body, frontmatter: hit.frontmatter };
  }

  /** 渐进披露路由清单（1536 截断）。
   *  插件 agent 角色一并列进去：`pipeline.stages[].role` 认的就是这个 invoke 名，而模型此前
   *  **没有任何地方**能读到注册了哪些角色（skill 有清单，角色没有）——于是"自定义子智能体"
   *  只能靠猜，猜错的唯一反馈是 spawn 被拒（未知角色）。同一条清单、同一份预算。 */
  routingList(query = ""): RoutingListResult {
    const roleLines = [...this.agentRoles(), ...this.userAgentRoles()].map((a) => {
      const desc = capRoutingText(a.description);
      return "- " + a.invoke + " — " + (desc !== "" ? desc : "（该 agent 文件没写 description）") + "（可用作 pipeline stages[].role）";
    });
    return buildSkillRoutingList(this.skills(), roleLines, query);
  }

  /** §9.3 替换器的取值面（skill 与 prompt command 共用一份）：目录类变量按条目自己的路径与
   *  所属插件解析，散装条目没有插件根 ⇒ 整项缺席（`${PLUGIN_ROOT}` 就原样留着，不填假路径）。 */
  substitutionFor(entry: { plugin: string | null; path: string; frontmatter: Record<string, unknown> }): Omit<SubstitutionContext, "args"> {
    const root = entry.plugin === null ? undefined : this.manifest.plugins.find((p) => p.name === entry.plugin)?.root;
    return {
      named: declaredArgumentNames(entry.frontmatter),
      skillDir: dirname(entry.path),
      ...(root !== undefined ? { pluginRoot: root, pluginData: join(this.opts.pluginDataRoot, entry.plugin as string) } : {}),
      projectDir: this.opts.workspace,
      ...(this.opts.sessionId !== undefined ? { sessionId: this.opts.sessionId } : {}),
    };
  }

  /** skill 触发。全文进上下文（tool_result），且 skill 结果免剪（prune exemptTools）
   *  ⇒ 这一份是**常驻**的：一个仓库自带的 200KB SKILL.md 会付满整个会话。
   *  重挂路径早就按 SKILL_REMOUNT_TOKENS_PER_SKILL 收窄（clampSkillBody），主路径却原样吐——
   *  同一个预算只在一头生效。现两头同口径。 */
  triggerSkill(input: string, argsString = ""): { ok: boolean; output: string } {
    const all = this.skills();
    const hit = resolveSkillName(input, all);
    if (!hit) return { ok: false, output: "skill 未注册: " + input };
    const entry = all.find((s) => s.plugin === hit.plugin && s.name === hit.name)!;
    // 清单挡住 ≠ 执行端挡住：模型硬猜名字时同样要拒（§9.3 disable-model-invocation 的语义面）。
    // 拒绝理由只说机制、不回显正文——否则一次失败的调用就把全文买进了上下文。
    if (!modelInvocable(entry)) {
      return { ok: false, output: "skill " + skillInvokeName(entry) + " 声明 disable-model-invocation，只能由用户触发（模型侧不可调用）" };
    }
    // 替换在**收窄之前**：clampSkillBody 按 token 记账，先裁后替会让账面与实付的字节数不符
    //（参数把正文撑长的那部分本来就该算进预算）。
    // 权限联动（§9.3）在成功触发的那一刻登记：拒绝路径不给任何工具面改动。
    this.grantSkillScope(skillInvokeName(entry), entry.frontmatter);
    // L2 资源清单与截断尾注走同一条 suffix：两者都计入 clampSkillBody 的预算，
    // 不会出现「正文按 5k 截了，资源清单又额外白送」的账实不符。
    const resourceSuffix = skillResourceSuffix(entry.resources, dirname(entry.path), this.opts.workspace);
    return {
      ok: true,
      output: clampSkillBodyWithResources(
        substituteVars(entry.body, { ...this.substitutionFor(entry), args: argsString }),
        SKILL_REMOUNT_TOKENS_PER_SKILL,
        skillRecallSuffix(entry.path, this.opts.workspace),
        resourceSuffix),
    };
  }

  /** 压缩后重挂（从事件流投影激活记录）。 */
  remountFromEvents(events: AgentEvent[]): RemountResult {
    const activated = activationsFromEvents(events, (invoke, callArgs) => {
      const all = this.skills();
      const hit = resolveSkillName(invoke, all);
      if (!hit) return null;
      const entry = all.find((s) => s.plugin === hit.plugin && s.name === hit.name)!;
      // 重挂必须重放**当年那次调用的参数**：激活记录只存名字，参数在 tool_call 事件里；
      // 不传就会把一份已经替换过的正文重挂成带裸 $ARGUMENTS 的原始模板（同一 skill 两次进上下文内容不同）。
      return {
        body: substituteVars(entry.body, { ...this.substitutionFor(entry), args: callArgs }),
        suffix: skillResourceSuffix(entry.resources, dirname(entry.path), this.opts.workspace),
      };
    });
    const excluded = new Set<number>();
    for (const e of events) {
      if (e.type === "compaction" && isNumericCompaction(e)) for (const id of e.compressed_event_ids) excluded.add(id);
    }
    return skillRemount(activated, (id) => excluded.has(id));
  }

  /** 面板快照。 */
  snapshot(): PluginPanelSnapshot {
    return {
      plugins: this.manifest.plugins.map((p: DiscoveredPlugin) => ({
        name: p.name,
        scope: p.scope,
        trust: p.trust,
        root: p.root,
        counts: {
          skills: p.skills.length,
          commands: p.commands.length,
          agents: p.agents.length,
          hooks: p.hooks.filter((h: LoadedHookDef) => h.loaded).length,
          mcp: p.mcp.length,
          lsp: Object.keys(p.lsp).length,
          // 声明数与已注册进运行时的数分开报：只看 lsp 就是"装载即陈列"的老口径（面板撒谎的形状）。
          // 注意这是"已注册"，不是"已起进程"——LSP 总开关（.agent/lsp.json）关着时注册了也不启动。
          lspActive: this.lspServerIds.filter((id) => id.startsWith(p.name + ":")).length,
        },
        skills: p.skills.map((sk) => ({ name: sk.name, invoke: skillInvokeName(sk), description: sk.description })),
        commands: p.commands.map((c) => ({ name: c.name, invoke: commandInvokeName(c), description: c.description })),
        userConfig: (() => {
          const read = this.userConfigs.get(p.name);
          return p.userConfigFields.map((f) => ({
            key: f.key,
            type: f.type,
            ...(f.title !== undefined ? { title: f.title } : {}),
            ...(f.description !== undefined ? { description: f.description } : {}),
            required: f.required,
            sensitive: f.sensitive,
            hasValue: read?.values[f.key] !== undefined,
            missing: read?.missing.includes(f.key) === true,
          }));
        })(),
        errors: p.errors,
        warnings: p.warnings,
      })),
      looseSkills: this.manifest.looseSkills.map((l) => ({
        name: l.name,
        invoke: skillInvokeName(l.entry),
        description: l.entry.description,
        trust: l.trust,
      })),
      mcpServers: this.mcp.statuses(),
      activeMcpServers: this.activeMcpServerKeys(),
      activeMcpTools: this.activeMcpToolKeys(),
      mcpServerSummaries: this.mcpServerSummaries(),
      toolScopes: this.skillScopeSnapshot(),
      errors: this.manifest.errors,
      warnings: this.manifest.warnings,
    };
  }

  async shutdown(): Promise<void> {
    this.activeMcpServers.clear();
    this.activeMcpTools.clear();
    await this.mcp.disconnectAll();
    // LSP 注册表与会话同生命周期（TOOLS 摘除同族）：不清零的话下一个会话会继承上一个插件的服务器，
    // 而那个插件的目录可能已经被卸载——pickServerForFile 会挑到一个不存在的 command。
    unregisterPluginLspServers(this.opts.workspace, this.lspServerIds);
    await closePluginLspClients(this.opts.workspace, this.lspServerIds);
    this.lspServerIds = [];
  }
}

/** 当前会话的插件运行时（agent-runner 装配；headless 脚本可自建）。 */
let current: PluginRuntime | null = null;
export function setCurrentPluginRuntime(rt: PluginRuntime | null): void {
  current = rt;
}
export function currentPluginRuntime(): PluginRuntime | null {
  return current;
}
