// M2e：容器发现（§9.1–9.2）。三级作用域扫描：
//   user    = <appData>/plugins/ 下每个子目录（容器或散装 skill）
//   project = <workspace>/.agent/plugins/（首次加载出信任卡）
//   project = <workspace>/.agent/skills/（同一道信任门；第 438 页之前这一顶**根本不被扫**，
//             摆在里面的 skill 既列不出也批不了，只剩「塞进恒 trusted 的 looseRoots」一条路）
//   loose   = 显式给出的散装 skill 根（foo/SKILL.md 无 manifest = 独立 skill，免包装加载）
// 会话启动静态扫描产「加载清单」（不新增事件类型）；单插件失败隔离：坏 manifest/坏 hook JSON
// 只影响自身（errors 聚合 + 面板报错），其余照常。
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readUserMcpConfig, virtualUserMcpPlugin, USER_MCP_PLUGIN_NAME, USER_HOOKS_PLUGIN_NAME } from "./user-mcp";
import { pluginSnapshot, snapshotReadText, type PluginSnapshot } from "./snapshot";
import {
  dirExists, loadSkillEntry, readAgentEntries, readCommandEntries, readSkillEntries,
} from "./content";
import { scanForeignSource, type ForeignSource } from "./foreign";
import { parsePluginManifest, parseHooksFile, detectJsEntry, PluginLoadError } from "./manifest";
import { hookShapeRejection, parseHookIf } from "./hooks";
import { LSP_SERVER_FIELDS } from "./types";
import type {
  DiscoveredPlugin, LooseSkill, PluginScanRoots, PluginScope, PluginsManifest,
  LoadedHookDef, HookEventName, HookMatcherDef, LspConfigFile, LspServerConfig,
} from "./types";

/** 扫描一个作用域根：子目录要么是容器（有 .claude-plugin/plugin.json），要么是散装 skill（有 SKILL.md）。 */
async function scanScopeRoot(
  root: string,
  scope: PluginScope,
  trustOf: (absRoot: string, fingerprint: string, bounded: boolean) => "trusted" | "pending" | "declined",
): Promise<{ plugins: DiscoveredPlugin[]; loose: LooseSkill[]; errors: PluginsManifest["errors"]; warnings: PluginsManifest["warnings"] }> {
  const plugins: DiscoveredPlugin[] = [];
  const loose: LooseSkill[] = [];
  const errors: PluginsManifest["errors"] = [];
  const warnings: PluginsManifest["warnings"] = [];
  if (!(await dirExists(root))) return { plugins, loose, errors, warnings };
  let entries: string[];
  try {
    entries = (await readdir(root)).sort();
  } catch {
    return { plugins, loose, errors, warnings };
  }
  for (const name of entries) {
    const abs = join(root, name);
    if (!(await dirExists(abs))) continue;
    const hasManifest = await dirExists(join(abs, ".claude-plugin"));
    const hasSkillMd = await stat(join(abs, "SKILL.md")).then(() => true, () => false);
    if (hasManifest) {
      try {
        // E1/E2（审查 P1-11/P1-12）+ 审查 S1-7 修正：指纹 bounded（超帽/超大/软链）不再无条件
        // 塌成 pending——那会让 decide 写下的无界条目永不命中，「批准了还弹卡」死循环。
        // bounded 位随查询一起传给信任库，编进条目键（abs@fp+b）：批准一次即对该形态生效，
        // 内容有界/无界形态互换或指纹变化都自然不命中 = 重新出卡。
        const snapshot = await pluginSnapshot(abs);
        const { fp, bounded } = snapshot;
        if (bounded) warnings.push({ plugin: name, message: "内容指纹不完整（含软链 / 超出上限 / 有文件读不出）⇒ 不可批准（fail-closed）；请改成普通文件布局" });
        const plugin = await loadContainer(abs, scope, trustOf(abs, fp, bounded), snapshot);
        plugin.fingerprint = { fp, bounded };
        plugins.push(plugin);
      } catch (err) {
        // 单插件失败隔离：坏 manifest 只影响自身
        errors.push({ plugin: name, message: err instanceof Error ? err.message : String(err) });
      }
    } else if (hasSkillMd) {
      // 散装 skill：免包装（无 manifest = 独立 skill）。
      // E3（审查 P1-13）：项目作用域 loose skill 同走信任门——frontmatter description 随路由
      // 清单直进 system prompt = 注入面，克隆仓库放一个 SKILL.md 不许免审批；免信任只保留给
      // 显式 looseRoots 与用户级安装（两处的 trustOf 恒 trusted）。
      const snapshot = await pluginSnapshot(abs);
      const { fp, bounded } = snapshot;
      if (bounded) warnings.push({ plugin: name, message: "内容指纹不完整（含软链 / 超出上限 / 有文件读不出）⇒ 不可批准（fail-closed）" });
      const entry = await loadSkillEntry(null, abs, name, abs, snapshot);
      if (entry) loose.push({ name, root: abs, entry, trust: trustOf(abs, fp, bounded), scope, fingerprint: { fp, bounded } });
    }
  }
  return { plugins, loose, errors, warnings };
}

/** 装载一个容器插件；任何结构性错误抛 PluginLoadError（由调用方隔离）。 */
async function loadContainer(
  root: string,
  scope: PluginScope,
  trust: "trusted" | "pending" | "declined",
  snapshot?: PluginSnapshot,
): Promise<DiscoveredPlugin> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const jsEntry = await detectJsEntry(root, snapshot);
  if (jsEntry) {
    // 代码插件拒载 + 警告（能力边界：插件零进程内第三方代码）
    throw new PluginLoadError("代码插件拒载（能力边界：插件零进程内第三方代码）：检测到 JS 入口 " + jsEntry);
  }
  const m = await parsePluginManifest(root, snapshot);
  warnings.push(...m.warnings);
  const pluginName = m.name;

  const skills = await readSkillEntries(root, m.skillsDir, pluginName, snapshot);
  const commands = await readCommandEntries(root, m.commandsDir, pluginName, snapshot);
  const agents = await readAgentEntries(root, m.agentsDir, pluginName, snapshot);

  // hooks
  const hooks: LoadedHookDef[] = [];
  const collectHooks = (parsed: { hooks: Partial<Record<HookEventName, HookMatcherDef[]>>; warnings: string[] }): void => {
    warnings.push(...parsed.warnings);
    hooks.push(...flattenHooks(pluginName, root, parsed.hooks));
    // §9.3 schema 警告：插件 MCP 工具必须用 scoped 形态（mcp__plugin_...），bare 名永不命中
    for (const h of hooks) {
      if (h.matcher !== undefined && /^mcp__(?!plugin_)/.test(h.matcher)) {
        warnings.push("hook matcher '" + h.matcher + "' 疑似 bare MCP 工具名——插件 MCP 工具必须写 scoped 形态（mcp__plugin_<p>_<s>__<t>），bare 名永不命中");
      }
    }
  };
  if (m.hooksRef.kind === "path") {
    try {
      const raw = snapshot ? snapshotReadText(root, m.hooksRef.path, snapshot) : await readFile(m.hooksRef.path, "utf8");
      if (raw === null) throw new Error("hooks 文件不在快照内（装载面拒绝按路径重读）");
      collectHooks(parseHooksFile(raw, m.hooksRef.path));
    } catch (err) {
      // 坏 hook JSON 只影响自身（隔离），不炸整插件
      errors.push(err instanceof Error ? err.message : String(err));
    }
  } else if (m.hooksRef.kind === "inline") {
    collectHooks(parseHooksFile(JSON.stringify(m.hooksRef.file), "plugin.json:hooks"));
  }

  // .lsp.json（字段名向 CC 对齐；transport: socket 忽略 + 警告）
  const lsp: Record<string, LspServerConfig> = {};
  const lspPath = join(root, ".lsp.json");
  try {
    const raw = snapshot ? snapshotReadText(root, lspPath, snapshot) : await readFile(lspPath, "utf8");
    if (raw === null) throw new Error("lsp 文件不在快照内");
    const parsed = JSON.parse(raw) as LspConfigFile;
    for (const [id, cfg] of Object.entries(parsed.servers ?? {})) {
      if (cfg && typeof cfg === "object" && cfg.transport === "socket") {
        warnings.push("lsp server " + id + ": transport: socket 本轮忽略（仅 stdio）");
        continue;
      }
      if (cfg && typeof cfg === "object" && typeof cfg.command === "string") {
        // 名单取自契约本身（types 里那份 Record<keyof LspServerConfig,true>）：
        // 过去这里手抄 8 个字符串，加字段的人只会改 interface，于是合法配置被报成「未知字段忽略」。
        const unknown = Object.keys(cfg).filter((k) => !LSP_SERVER_FIELDS.has(k));
        if (unknown.length > 0) warnings.push("lsp server " + id + ": 未知字段忽略（不阻断）: " + unknown.join(", "));
        lsp[id] = cfg;
      } else {
        warnings.push("lsp server " + id + ": 缺少 command，忽略");
      }
    }
  } catch {
    /* 无 .lsp.json = 无 LSP 配置（零配置零进程） */
  }

  return {
    name: pluginName,
    scope,
    root,
    manifest: {},
    skills,
    commands,
    agents,
    hooks,
    mcp: m.mcp,
    lsp,
    unknownFields: m.unknownFields,
    userConfigFields: m.userConfigFields,
    errors,
    warnings,
    trust,
  };
}

/** Load a container using only bytes already bound by pluginSnapshot. Exported
 * so the snapshot-to-loader boundary has a direct regression test. */
export async function loadPluginFromSnapshot(
  root: string,
  scope: PluginScope,
  trust: "trusted" | "pending" | "declined",
  snapshot: PluginSnapshot,
): Promise<DiscoveredPlugin> {
  return await loadContainer(root, scope, trust, snapshot);
}

/** Inspect one extracted plugin directory without activating it. */
export async function inspectPluginDirectory(root: string): Promise<DiscoveredPlugin> {
  return await loadContainer(root, "user", "pending", await pluginSnapshot(root));
}

/** 事件表 → 扁平 hook 定义列表。两类装载期即拒（loaded=false + 原因，调用方产警告）：
 *  ① ${user_config.*} 禁入 shell-form hook；② handler 形态与类型不相称
 *  （http 没 URL、mcp_tool 缺 server/tool、prompt/agent 尚未兑现）。
 *  第 ② 类从前一路收到运行时才由 `run()` 记一行 skipped 警告——面板刷掉之后就没人知道自己写的钩子
 *  从来没发过请求；形态错误在装载期说清，才是对作者负责。 */
export function flattenHooks(plugin: string, pluginRoot: string, hooks: Partial<Record<HookEventName, HookMatcherDef[]>>): LoadedHookDef[] {
  const out: LoadedHookDef[] = [];
  for (const [event, matchers] of Object.entries(hooks)) {
    for (const m of matchers ?? []) {
      for (const handler of m.hooks ?? []) {
        const shellForm = handler.type === "command" && typeof handler.command === "string";
        const banned = shellForm && (handler.command as string).includes("${user_config.");
        const shape = hookShapeRejection(handler);
        const reason = banned ? "${user_config.*} 禁入 shell-form hook" : shape;
        out.push({
          plugin,
          pluginRoot,
          event: event as HookEventName,
          ...(m.matcher !== undefined ? { matcher: m.matcher } : {}),
          ...(m.if !== undefined ? { if: m.if } : {}),
          handler,
          loaded: reason === null,
          ...(reason === null ? {} : { rejectReason: reason }),
        });
      }
    }
  }
  return out;
}

export interface DiscoverOptions {
  /** 第一方内置插件目录（<repoOrAppRoot>/plugins，仅显式传入时作为受信任 user 作用域扫描）。 */
  builtinPluginsDir?: string;
  /** 用户级 <appData>/plugins/。 */
  userPluginsDir?: string;
  /** 项目级 <workspace>/.agent/plugins/。 */
  projectPluginsDir?: string;
  /** 项目级 <workspace>/.agent/skills/（第 438 页）。与 `looseRoots` 的**唯一**区别是走不走信任门：
   *  这一顶按 `project` 作用域扫，散装 skill 同样过门（E3：description 直进 system prompt = 注入面，
   *  克隆一个仓库放进来不许免审批）；`looseRoots` 是人显式指定的免信任目录，恒 trusted。
   *  从前只有 `looseRoots` 一条口 ⇒ 项目里的 skill 既列不出也无法决议，只能靠 env 绕过信任门。 */
  projectSkillsDir?: string;
  /** 散装 skill 根（目录下每个含 SKILL.md 的子目录 = 独立 skill）。 */
  looseRoots?: string[];
  /** 外部声明式来源（opencode / pi）。缺省 = 不扫（装配面在 `PluginRuntime.load` 里给默认来源）。 */
  foreignSources?: ForeignSource[];
  /** 用户级 MCP 配置（<appData>/mcp.json，ZCode 独立管理对应面，2026-11-05）：给了就读取并
   *  合成一支虚拟插件（user-mcp，user 作用域恒 trusted）；缺省 = 不读。 */
  userMcpConfigPath?: string;
  /** 用户级 hooks 配置（<appData>/hooks.json）：给了就读取并合成虚拟插件（user-hooks，
   *  user 作用域恒 trusted，钩子跑在既有 HookEngine 上）；缺省 = 不读。 */
  userHooksConfigPath?: string;
  /** 项目级插件信任决议源（缺省全部 pending）。H3-P5（E-10）：附带插件内容指纹（abs@fp 绑定）。
   *  审查 S1-7：第三参 bounded = 指纹是否被截断（超帽/超大/软链），由信任库编进条目键参与判定。 */
  trustStatus?: (absRoot: string, fingerprint: string, bounded: boolean) => "trusted" | "pending" | "declined";
}

/** 加载清单（会话启动静态扫描产物；不新增事件类型）。 */
export async function discoverPlugins(opts: DiscoverOptions): Promise<PluginsManifest> {
  const trustOf: NonNullable<DiscoverOptions["trustStatus"]> = opts.trustStatus ?? (() => "pending");
  const plugins: DiscoveredPlugin[] = [];
  const looseSkills: LooseSkill[] = [];
  const errors: PluginsManifest["errors"] = [];
  const warnings: PluginsManifest["warnings"] = [];
  // 每一顶**真的扫了**才记路径，没给／空串记 null。取的是下面四个 if 同一批变量，不是另算一遍
  // ——「扫了哪些根」与「扫到了什么」必须出自同一个决策点（第 438 页，`--plugins` 直接印这份）。
  const roots: PluginScanRoots = {
    userPluginsDir: opts.userPluginsDir ? opts.userPluginsDir : null,
    projectPluginsDir: opts.projectPluginsDir ? opts.projectPluginsDir : null,
    projectSkillsDir: opts.projectSkillsDir ? opts.projectSkillsDir : null,
    looseRoots: [...(opts.looseRoots ?? [])],
    foreignSources: [...(opts.foreignSources ?? [])],
  };

  if (opts.builtinPluginsDir) {
    const r = await scanScopeRoot(opts.builtinPluginsDir, "user", () => "trusted");
    plugins.push(...r.plugins);
    looseSkills.push(...r.loose);
    errors.push(...r.errors);
  }
  if (opts.userPluginsDir) {
    const r = await scanScopeRoot(opts.userPluginsDir, "user", () => "trusted");
    plugins.push(...r.plugins);
    looseSkills.push(...r.loose);
    errors.push(...r.errors);
  }
  if (opts.projectPluginsDir) {
    const r = await scanScopeRoot(opts.projectPluginsDir, "project", trustOf);
    plugins.push(...r.plugins);
    looseSkills.push(...r.loose);
    errors.push(...r.errors);
  }
  if (opts.projectSkillsDir) {
    // 走 trustOf（项目门）而不是恒 trusted：这条根是人**随仓库带进来的**，不是本机显式指定的。
    const r = await scanScopeRoot(opts.projectSkillsDir, "project", trustOf);
    plugins.push(...r.plugins);
    looseSkills.push(...r.loose);
    errors.push(...r.errors);
  }
  for (const root of opts.looseRoots ?? []) {
    const r = await scanScopeRoot(root, "loose", () => "trusted");
    looseSkills.push(...r.loose);
    errors.push(...r.errors);
  }
  for (const source of opts.foreignSources ?? []) {
    try {
      const r = await scanForeignSource(source, trustOf);
      if (r.plugin !== null) plugins.push(r.plugin);
      errors.push(...r.errors);
      warnings.push(...r.warnings);
    } catch (err) {
      // 单来源失败隔离（与容器插件同口径）：外部目录的 EACCES/ENOENT
      // 只让这一支进 errors，不许把整份发现面（含容器插件/hook/MCP）一起打掉。
      errors.push({
        plugin: source.name,
        message: "外部来源扫描失败（已隔离）：" + (err instanceof Error ? err.message : String(err)),
      });
    }
  }
  if (opts.userMcpConfigPath) {
    // 用户级 MCP（<appData>/mcp.json）：单台失败隔离——坏一台进 errors，不拖垮其它 server，
    // 更不许把整份发现面打掉。文件不存在 = 零服务器（合法）。
    const r = await readUserMcpConfig(opts.userMcpConfigPath);
    errors.push(...r.errors.map((message) => ({ plugin: USER_MCP_PLUGIN_NAME, message })));
    warnings.push(...r.warnings.map((message) => ({ plugin: USER_MCP_PLUGIN_NAME, message })));
    if (r.servers.length > 0) {
      plugins.push(virtualUserMcpPlugin(dirname(opts.userMcpConfigPath), r.servers));
    }
  }
  if (opts.userHooksConfigPath) {
    // 用户级 hooks（<appData>/hooks.json）：同一道隔离口径。坏 JSON/坏结构 = 一句错误；
    // 文件不存在 = 零钩子（合法）。拍平/拒载尺与插件 hooks 同一份（flattenHooks + hookShapeRejection）。
    try {
      const raw = await readFile(opts.userHooksConfigPath, "utf8");
      const parsed = parseHooksFile(raw, opts.userHooksConfigPath);
      const flat = flattenHooks(USER_HOOKS_PLUGIN_NAME, dirname(opts.userHooksConfigPath), parsed.hooks);
      warnings.push(...parsed.warnings.map((message) => ({ plugin: USER_HOOKS_PLUGIN_NAME, message })));
      if (flat.length > 0) {
        const base = virtualUserMcpPlugin(dirname(opts.userHooksConfigPath), []);
        plugins.push({
          ...base,
          name: USER_HOOKS_PLUGIN_NAME,
          manifest: { name: USER_HOOKS_PLUGIN_NAME, hooks: parsed.hooks },
          hooks: flat,
        });
      }
    } catch (err) {
      errors.push({
        plugin: USER_HOOKS_PLUGIN_NAME,
        message: err instanceof PluginLoadError
          ? err.message
          : "hooks.json 读不了：" + (err instanceof Error ? err.message : String(err)),
      });
    }
  }

  // 扁平化警告与 ${user_config.*} 违规提示
  for (const p of plugins) {
    for (const w of p.warnings) warnings.push({ plugin: p.name, message: w });
    for (const e of p.errors) errors.push({ plugin: p.name, message: e });
    for (const h of p.hooks) {
      if (!h.loaded) {
        warnings.push({ plugin: p.name, message: "hook 被拒载：${user_config.*} 禁入 shell-form hook（" + h.event + "）" });
      }
      // `if` 读不懂时钩子照样跑（宁多拦不漏拦），但必须出声——静默按"没写 if"处理等于偷改语义。
      if (h.if !== undefined && parseHookIf(h.if) === null) {
        warnings.push({ plugin: p.name, message: "hook 的 if 语法读不懂（" + h.event + "：" + h.if + "）⇒ 本轮按「总是跑」处理；要真硬闸请走权限规则（§9.5）" });
      }
    }
  }
  return { plugins, looseSkills, roots, errors, warnings };
}

/** 静态扫描产出的已激活 hook 总表（仅 trusted 插件 + loaded 条目；跨层 (command+args) 去重在引擎做）。 */
export function activeHooks(manifest: PluginsManifest): LoadedHookDef[] {
  const out: LoadedHookDef[] = [];
  for (const p of manifest.plugins) {
    if (p.trust !== "trusted") continue;
    for (const h of p.hooks) if (h.loaded) out.push(h);
  }
  return out;
}

/** 未信任样本清单（信任卡数据源：只列出、不激活）。
 *  审查 S2-12（任务 4.6）：项目作用域的散装 skill 与插件同走信任门（E3），过去这个数据源
 *  只含 plugins => 待信任的 loose skill 在信任卡面上完全不存在（既列不出也决不了）。
 *  两类样本共有的是 name/root/trust 三件（决议按 root 落指纹条目），故返回联合类型。 */
export function pendingPlugins(manifest: PluginsManifest): (DiscoveredPlugin | LooseSkill)[] {
  return [...manifest.plugins.filter((p) => p.trust === "pending"), ...manifest.looseSkills.filter((l) => l.trust === "pending")];
}
