// cairn --doctor 的核（spec：docs/superpowers/specs/2026-10-06-productization-b1-design.md §2）。
// 纯函数核不做 I/O：node 版本、key 在位、沙箱、可写性、search 配置、信任落点全由 runDoctor 收齐后注入，
// 判卷只喂数据（tests/doctor.test.ts）。**脱敏是结构性的**：DoctorFacts 里只有「在位与否」，
// 没有值的字段——想泄都泄不出去；渲染面与判卷同时钉住这一点。
// 本文件不 spawn、不 exec 任何进程；正则取组一律用 String.match（不用 RegExp.exec 那个名字）。
import { access, readFile, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pluginDataRootOf, trustFilePathOf } from "../agent/plugins";
import { parseTrustFile } from "../agent/plugins/trust";
import { ENV_KEYED_PROVIDERS, PROVIDER_ENV_KEYS } from "../providers/env-keys";
import { effectiveModelTable, specsByTier } from "../providers/registry";
import { loadSearchConfig, parseSearchConfig } from "../tools/web-search";
import { checkSandbox, type SandboxStatus } from "./sandbox";
import { SettingsStore } from "./settings";
import { SessionMetadataRepository } from "./session-metadata";

export interface DoctorCheck {
  id: "node" | "keys" | "tiers" | "sandbox" | "workspace" | "settings" | "sessions" | "search" | "trust";
  ok: boolean;
  detail: string;
  /** 只有 node 版本这一项可能是 true（spec：环境级阻断 exit 1）；其余项只报不红。 */
  fatal: boolean;
  hint?: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  verdict: "就绪" | "部分就绪" | "未就绪";
  exitCode: 0 | 1;
}

/** loadSearchConfig 的三态收拢：null ⇒ 未配（可选项，不算病）；抛 ⇒ 配了但坏（要报，非致命）。 */
export type SearchReadout = { kind: "unset" } | { kind: "ok"; localBlocked?: boolean } | { kind: "broken"; message: string };

function isLoopbackSearchEndpoint(endpoint: string): boolean {
  try {
    const host = new URL(endpoint).hostname.replace(/^\[|\]$/gu, "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("127.");
  } catch {
    return false;
  }
}

/** 桌面端用的「能力在场性」读数：把「模型为什么少了一把工具」从日志里搬到界面上。
 *
 *  动因（2026-10-15 桌面端会话读数）：用户让 agent「搜一下 deepseek 的新模型」，
 *  agent 答「我没有主动检索能力，只有 web_fetch」。这句话本身没错，但**用户无从知道原因**——
 *  `web_search` 的缺席是因为这个工作区没有配 `search.endpoint`（`searchConfigured()` 返回 false ⇒
 *  规格面与执行面双双不注入），而这件事只存在于 `cairn --doctor` 的 CLI 输出里。
 *  桌面端没有 doctor 面，于是「能力缺席」对用户呈现为「模型不行」。
 *
 *  口径与 doctor 的 search 那一格**同源**（同一个 `loadSearchConfig`、同一个三态），
 *  不另写一份判据——两份判据迟早漂，而漂的那一格会让界面说「已配」而工具其实没挂。 */
export interface CapabilityReadout {
  search: SearchReadout;
  /** 配置了搜索端点时的端点 URL（只回 http(s) 模板串，不含任何凭据）。未配/配坏 = undefined。 */
  searchEndpoint?: string;
  /** 识图能力（当前选中那个模型的输入模态）。**三态不许塌成两态**：
   *  · `declared` = 模型声明里含 "image"（用户在自己的 providers.json 写了 `inputModalities`，
   *    或上游 /models 自述里探测到）——这是**配置侧**的事实，不是"上游真的看得懂"的证明；
   *  · `undeclared` = 没声明 ⇒ 按不支持处理（`capabilities.ts` 的口径：缺席 = 上游没说）；
   *  · `unverified` = 既没声明也没否证，且本仓没有任何带凭据实测记录。
   *  2026-10-16 读数：`cn:hy3` 当前就是 `undeclared`，而 render_image 的图照样进请求体——
   *  "工具调用成功"不等于"上游理解这张图"。这一格就是把这两件事分开摆出来。 */
  vision: { state: "declared" | "undeclared" | "unverified"; modelId: string | null; declaredModalities: readonly string[] };
  /** 这条读数对应的工作区（界面要能说清「是哪个工作区没配」）。 */
  workspace: string;
}

export async function readCapabilities(workspace: string, settingsPath?: string): Promise<CapabilityReadout> {
  let search: SearchReadout;
  let endpoint: string | undefined;
  // 全局优先（2026-12-09）：settingsPath 指向宿主 settings.json 时先读它的 `search`；
  // 全局配了就用全局（与运行时的 effectiveSearchConfig 同口径），没配才回退项目文件。
  const globalCfg = await readGlobalSearchConfig(settingsPath);
  if (globalCfg !== null) {
    const localBlocked = isLoopbackSearchEndpoint(globalCfg.endpoint) && globalCfg.allowLocalEndpoint !== true;
    search = localBlocked ? { kind: "ok", localBlocked: true } : { kind: "ok" };
    endpoint = globalCfg.endpoint;
  } else {
    try {
      const cfg = await loadSearchConfig(workspace);
      if (cfg === null) {
        search = { kind: "unset" };
      } else {
        const localBlocked = isLoopbackSearchEndpoint(cfg.endpoint) && cfg.allowLocalEndpoint !== true;
        search = localBlocked ? { kind: "ok", localBlocked: true } : { kind: "ok" };
        endpoint = cfg.endpoint;
      }
    } catch (err) {
      search = { kind: "broken", message: err instanceof Error ? err.message : String(err) };
    }
  }
  const vision = await readVisionState(workspace, settingsPath);
  return { search, ...(endpoint !== undefined ? { searchEndpoint: endpoint } : {}), vision, workspace };
}

/** 全局搜索配置读数：直接读宿主 settings.json 的 `search` 字段（2026-12-09 全局化）。
 *  不实例化 SettingsStore（同 readSelectedModelId 的纪律——headless 下没有 userData）。
 *  文件缺席/坏 JSON/`search` 不合法 ⇒ null（按「全局没配」回退项目配置，不冒充坏配置）。 */
async function readGlobalSearchConfig(settingsPath: string | undefined): Promise<{ endpoint: string; allowLocalEndpoint?: boolean } | null> {
  if (settingsPath === undefined) return null;
  try {
    const raw = JSON.parse(await readFile(settingsPath, "utf8")) as { search?: unknown };
    const search = raw.search as { enabled?: unknown; provider?: unknown; endpoint?: unknown; allowLocalEndpoint?: unknown } | undefined;
    if (search === undefined || search.enabled !== true) return null;
    const cfg = parseSearchConfig({
      provider: search.provider,
      endpoint: typeof search.endpoint === "string" ? search.endpoint : "",
      ...(search.allowLocalEndpoint === true ? { allowLocalEndpoint: true } : {}),
    });
    return cfg === null ? null : { endpoint: cfg.endpoint, ...(cfg.allowLocalEndpoint ? { allowLocalEndpoint: true } : {}) };
  } catch { return null; }
}

/** 读桌面端当前选中的模型 id（settings 文件里的 `model` 字段）。
 *  与 `SettingsStore.get()` 读同一份文件，但**不实例化那个 store**（headless 下没有 userData）。
 *  取不到 / 值不在表里 ⇒ null（「不知道选中谁」不许被报成一个具体 id）。 */
async function readSelectedModelId(workspace: string, table: readonly { id: string }[], settingsPath?: string): Promise<string | null> {
  const candidates = [
    ...(settingsPath !== undefined ? [settingsPath] : []),
    join(workspace, ".cairn", "settings.json"),
    join(workspace, ".agent", "settings.json"), // CLI 的真实落点（此前漏了这一份）
    join(homedir(), ".cairn", "settings.json"),
  ];
  for (const path of candidates) {
    try {
      const raw = JSON.parse(await readFile(path, "utf8")) as { model?: unknown };
      const m = raw.model;
      if (typeof m === "string" && m !== "" && table.some((s) => s.id === m)) return m;
    } catch {
      // 这份不在或读不动：试下一个候选
    }
  }
  return null;
}

/** 识图三态：从**盘上的模型表**读声明，不去拨号（这一格必须是零成本的只读面）。
 *  `state === "unverified"` 只在一种情况下出现：当前工作区压根取不到选中模型（无 provider 配置），
 *  那时既不能说"支持"也不能说"不支持"——说任何一个都是编。 */
async function readVisionState(workspace: string, settingsPath?: string): Promise<CapabilityReadout["vision"]> {
  try {
    const table = effectiveModelTable();
    void workspace; // 模型表是全局 catalog + 自定义家的并集，与 workspace 无关（保留入参是为了签名稳定）
    // 选中模型：与桌面端设置页同一口径（settings 的 model 字段）。取不到就退到表里第一项，
    // 但 `modelId` 仍如实报 null——不把"猜的那个"报成"选中的那个"。
    // 选中模型从**桌面端 settings 文件**读（`SettingsStore` 的盘上真相），不经过 settings-handlers
    // 那个进程级单件——doctor 是被 CLI 与桌面端共用的只读面，拖一个 desktop 装配进来会让
    // 它在 headless 下直接抛。读不到 ⇒ null，由调用方按 unverified 处理（不猜一个模型顶上）。
    const modelId = await readSelectedModelId(workspace, table, settingsPath);
    if (modelId === null) {
      return { state: "unverified", modelId: null, declaredModalities: [] };
    }
    const spec = table.find((s) => s.id === modelId);
    const mods = spec?.inputModalities ?? [];
    return {
      state: mods.includes("image") ? "declared" : "undeclared",
      modelId,
      declaredModalities: mods,
    };
  } catch {
    return { state: "unverified", modelId: null, declaredModalities: [] };
  }
}

/** 信任/插件数据的落点这一格（第 432 页，能力 7「操作可审计」）。
 *  动因：第 424 页把数据根从 `<tmpdir>/m2e-plugin-data` 搬进 `<home>/.config/cairn/plugin-data`，
 *  搬完仍然没人报「它在哪、权限位多少、表里有几条决议」——信任决议是个静默的落盘动作，
 *  自检面不报它，用户就只能靠读代码知道决议写没写进自己家里。
 *  三态一律显式：`dirState`/`storeState` 各有「读不出」那一档，`entries` 在读不出时是 `null`
 *  而**不是 0**——「数不出来」不许被报成「一条都没有」。条数取自 `parseTrustFile` 那份数组，
 *  与 TrustStore 装载时用的是同一口径（这里再数一遍就是第二份事实源）。 */
export interface TrustFaceFacts {
  /** 数据根：由 `pluginDataRootOf` 现算，doctor 自己不拼路径（拼第二遍就会和装配面漂）。 */
  root: string;
  /** 这一格是 env（`M2E_PLUGIN_DATA`）给的还是缺省值——报告里要说明来路。 */
  source: "env" | "default";
  /** 目录三态：不存在（还没写过决议，正常）／存在／读不出（stat 抛，须报病）。 */
  dirState: "ok" | "absent" | "unreadable";
  /** 目录权限位低 9 位；`dirState !== "ok"` 时为 `null`（不许由 0 顶成「不可写」）。 */
  dirMode: number | null;
  /** 信任表三态：没有表／读得出／读不出（JSON 坏或顶层不是对象）。 */
  storeState: "absent" | "ok" | "unreadable";
  /** 表内条目数；`storeState !== "ok"` 时必须是 `null`。 */
  entries: { trusted: number; declined: number } | null;
}

/** 用户数据面（设置文件 / 会话元数据）的三态：缺席不是病，读不出要报。 */
export type DoctorFileFace =
  | { kind: "absent"; path: string }
  | { kind: "ok"; path: string }
  | { kind: "broken"; path: string; message: string };

export interface DoctorFacts {
  nodeVersion: string;
  engines: string;
  /** 键 = env 变量名（PROVIDER_ENV_KEYS 的值）；值 = 在位与否。没有值的字段，脱敏从结构开始。 */
  keyPresence: Record<string, boolean>;
  sandbox: SandboxStatus;
  workspaceWritable: boolean;
  /** 与运行期同路径：<ws>/.agent/settings.json（坏档 = 设置全部不生效的根因）。 */
  settingsFace: DoctorFileFace;
  /** <ws>/.agent/sessions/session-metadata.json（坏档 = 桌面会话列表整片读不出来）。 */
  sessionsFace: DoctorFileFace;

  search: SearchReadout;
  tierCounts: { total: number; cheap: number; standard: number; strong: number };
  trust: TrustFaceFacts;
}

/** 手写比较器（spec：不引 semver）。只认 `">=X.Y.Z <N"` 这一形态——本仓 engines 现在的写法；
 *  认不出 ⇒ null，调用方按「读不出来」处理（fail-closed），不猜区间。 */
export function parseEngines(engines: string): { min: [number, number, number]; maxExclusiveMajor: number } | null {
  const m = engines.trim().match(/^>=v?(\d+)\.(\d+)\.(\d+)\s*<(\d+)\s*$/);
  if (!m) return null;
  return { min: [Number(m[1]), Number(m[2]), Number(m[3])], maxExclusiveMajor: Number(m[4]) };
}

function cmpTriple(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** 预发布与脏串一律 false——宁可把 dev 版误报成不满足，也不放行不认识的串。 */
export function nodeVersionOk(nodeVersion: string, range: ReturnType<typeof parseEngines>): boolean {
  if (!range) return false;
  const m = nodeVersion.trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const t: [number, number, number] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return cmpTriple(t, range.min) >= 0 && t[0] < range.maxExclusiveMajor;
}

/** 条数那一句的**唯一拼法**（导出的理由：判卷要钉「报告里有这两数」，但不许自己再抄一遍生产文案——
 *  抄来的整串横跨生产侧好几个字面量，改动其中任一个都不会响，正是本仓的顶包候选那一格）。 */
export function trustCountsText(trusted: number, declined: number): string {
  return "信任表 已信任 " + trusted + " 条／已拒绝 " + declined + " 条";
}

/** 信任落点的纯核。判序：目录读不出 → 目录世界可写 → 表读不出 → 报数。
 *  「世界可写」为什么要单独出声：数据根从前落在 `<os.tmpdir()>/m2e-plugin-data`（第 424 页搬走的那个洞——
 *  任何本机用户都能在那儿预建 `plugin-trust.json`，把自己的条目写成已信任）。搬进用户级配置目录后
 *  这条路只剩「用户自己把 `M2E_PLUGIN_DATA` 指回临时区」——变窄了但没关死，所以它要**可看见**，
 *  而不是靠一次搬家假装解决。
 *  状态与条数不自洽（state 说 ok 却没给数、说 absent 却给了数）也算病：那种输入只可能是取料面写错了，
 *  读成「干净」就是把没尺报成没问题。 */
export function trustFaceCheck(t: TrustFaceFacts): DoctorCheck {
  const origin = t.source === "env" ? "取址来自 env M2E_PLUGIN_DATA" : "取址来自用户级缺省落点";
  const mode = t.dirMode === null ? "权限读不出" : "权限 " + t.dirMode.toString(8).padStart(4, "0");
  const where = "插件数据根 " + t.root + "（" + origin + "，" + mode + "）";
  const worldWritable = t.dirMode !== null && (t.dirMode & 0o002) !== 0;
  const store =
    t.storeState === "ok" && t.entries !== null
      ? { text: trustCountsText(t.entries.trusted, t.entries.declined), ok: true }
      : t.storeState === "unreadable"
        ? { text: "信任表读不出（这不等于「已信任 0 条」）", ok: false }
        : t.storeState === "absent" && t.entries === null
          ? { text: "信任表还没写", ok: true }
          : { text: "信任表状态与条数不自洽（状态 " + t.storeState + "）", ok: false };
  if (t.dirState === "unreadable") {
    return {
      id: "trust",
      ok: false,
      fatal: false,
      detail: where + "——目录读不出，权限位与信任表都无从判断",
      hint: "读不出的是数据根本身：用 M2E_PLUGIN_DATA 指到一个可读目录，或把它的权限修好",
    };
  }
  if (t.dirState === "absent") {
    return { id: "trust", ok: true, fatal: false, detail: where + "——目录还没建（还没有信任决议落盘）" };
  }
  const parts = [where, store.text];
  if (worldWritable) parts.push("目录世界可写，本机任何用户都能预置这份信任表");
  return {
    id: "trust",
    ok: store.ok && !worldWritable,
    fatal: false,
    detail: parts.join("，"),
    hint: store.ok && !worldWritable
      ? undefined
      : "chmod go-w 这个目录；信任表读不出就删掉它，让插件重新出信任卡",
  };
}

/** 设置/会话两个用户数据面的共同渲染：缺席 = ok（新工作区），坏档 = ✗ 非致命（只报不阻断）。 */
function fileFaceCheck(
  id: "settings" | "sessions",
  face: DoctorFileFace,
  copy: { absent: string; ok: string; broken: (face: { path: string; message: string }) => string; hint: string },
): DoctorCheck {
  if (face.kind === "broken") {
    return { id, ok: false, fatal: false, detail: copy.broken(face), hint: copy.hint };
  }
  return { id, ok: true, fatal: false, detail: face.kind === "ok" ? copy.ok : copy.absent };
}

/** 设置文件：与 CLI/桌面同一个首读判定（SettingsStore.get + loadIssue），不另写一份解析。 */
async function readSettingsFace(path: string): Promise<DoctorFileFace> {
  const store = new SettingsStore(path);
  await store.get();
  const issue = store.loadIssue();
  return issue === null ? { kind: "ok", path } : { kind: "broken", path, message: issue.message };
}

/** 会话元数据：与桌面列表同一个仓库判定（list() 抛 = 坏档）；缺文件 = 还没建会话。
 *  先看目录本身可写位：只读挂载下运行与压缩都会撞锁，这是「会话」这一面的第一个事实。 */
async function readSessionsFace(root: string): Promise<DoctorFileFace> {
  const path = join(root, "session-metadata.json");
  try {
    await access(root, constants.W_OK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent", path };
    return { kind: "broken", path: root, message: `会话目录不可写：${error instanceof Error ? error.message : String(error)}` };
  }
  try {
    await stat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent", path };
    return { kind: "broken", path, message: error instanceof Error ? error.message : String(error) };
  }
  try {
    await new SessionMetadataRepository(path).list();
    return { kind: "ok", path };
  } catch (error) {
    return { kind: "broken", path, message: error instanceof Error ? error.message : String(error) };
  }
}

export function collectDoctorChecks(f: DoctorFacts): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  const range = parseEngines(f.engines);
  const nodeOk = nodeVersionOk(f.nodeVersion, range);
  checks.push({
    id: "node",
    ok: nodeOk,
    fatal: true,
    detail: nodeOk
      ? "Node " + f.nodeVersion + "（engines " + f.engines + "）"
      : range
        ? "Node " + f.nodeVersion + " 不在 engines 区间（" + f.engines + "）"
        : "engines.node 读不出来（" + f.engines + "），无法判版本",
    hint: nodeOk ? undefined : "按 package.json 的 engines 装 Node",
  });
  const present = ENV_KEYED_PROVIDERS.filter((p) => f.keyPresence[PROVIDER_ENV_KEYS[p]]);
  const missing = ENV_KEYED_PROVIDERS.filter((p) => !f.keyPresence[PROVIDER_ENV_KEYS[p]]);
  checks.push({
    id: "keys",
    ok: present.length > 0,
    fatal: false,
    // 计数与环境变量名都从 ENV_KEYED_PROVIDERS 现读——DeepSeek 入表后「四个」成了谎报，
    // 而这里恰是用户排查「为什么没拨号」的第一站。
    detail: present.length > 0
      ? "缺省将拨 " + present[0] + "（" + PROVIDER_ENV_KEYS[present[0]] + " 在位）" +
        (missing.length > 0 ? "；未设：" + missing.map((p) => PROVIDER_ENV_KEYS[p]).join(" ") : "")
      : String(ENV_KEYED_PROVIDERS.length) + " 个 provider key 全部未设（" +
        ENV_KEYED_PROVIDERS.map((p) => PROVIDER_ENV_KEYS[p]).join(" / ") + "）",
    hint: present.length > 0 ? undefined : "export DEEPSEEK_API_KEY=<key>（或其它家）；或 --provider demo 零凭据看流程（预录剧本，不拨号）",
  });
  checks.push({
    id: "tiers",
    ok: true,
    fatal: false,
    detail: "模型档位表 " + f.tierCounts.total + " 条（cheap " + f.tierCounts.cheap +
      " / standard " + f.tierCounts.standard + " / strong " + f.tierCounts.strong + "）",
  });
  checks.push({
    id: "sandbox",
    ok: f.sandbox.available,
    fatal: false,
    detail: f.sandbox.available ? "沙箱可用" : "沙箱不可用（" + (f.sandbox.reason ?? "原因未给") + "）",
    hint: f.sandbox.available ? undefined : "跑 pnpm sandbox:check 看原因；run_shell 将明说自己没走沙箱",
  });
  checks.push({
    id: "workspace",
    ok: f.workspaceWritable,
    fatal: false,
    detail: f.workspaceWritable ? "工作区可写" : "工作区不可写（W_OK 不过）",
    hint: f.workspaceWritable ? undefined : "检查 --workspace 指向与磁盘权限",
  });
  checks.push(fileFaceCheck("settings", f.settingsFace, {
    absent: "还没有设置文件（按缺省运行）",
    ok: "设置文件可读",
    broken: (face) => `设置文件读不了：${face.path}（${face.message}）`,
    hint: "修好或删除该文件后重跑；桌面设置页也会出同一条横幅",
  }));
  checks.push(fileFaceCheck("sessions", f.sessionsFace, {
    absent: "还没有任务（任务目录未建）",
    ok: "任务元数据可读",
    // 仓库的原句已带路径与出路（第 770 页），不再前缀第二遍。
    broken: (face) => face.message.includes(face.path) ? face.message : `会话元数据损坏：${face.path}（${face.message}）`,
    hint: "按原句里的去处处理后重跑本命令（桌面会同步显示同一问题）",
  }));
  const searchLocalBlocked = f.search.kind === "ok" && f.search.localBlocked === true;
  checks.push({
    id: "search",
    ok: f.search.kind !== "broken",
    fatal: false,
    detail: f.search.kind === "ok"
      ? "联网搜索已配（web_search 可用；全局或项目配置）"
      : f.search.kind === "unset"
        ? "联网搜索未配（web_search 不可用；这是可选项）"
        : "搜索配置存在但读不到：" + f.search.message,
    hint: f.search.kind === "broken"
      ? "修好或删掉项目里的 .agent/config.json，或在设置 → 联网搜索里重新保存"
      : searchLocalBlocked
        ? "本机搜索端点未开启 allowLocalEndpoint，联网检索将按安全默认阻断回环地址；请在设置开启「允许本机或局域网服务」。"
        : undefined,
  });
  checks.push(trustFaceCheck(f.trust));
  return checks;
}

export function verdictOf(checks: DoctorCheck[]): { verdict: DoctorReport["verdict"]; exitCode: 0 | 1 } {
  if (checks.some((c) => c.fatal && !c.ok)) return { verdict: "未就绪", exitCode: 1 };
  if (checks.some((c) => !c.ok)) return { verdict: "部分就绪", exitCode: 0 };
  return { verdict: "就绪", exitCode: 0 };
}

export function renderDoctor(r: DoctorReport): string {
  const lines = r.checks.map(
    (c) => (c.ok ? "✓" : "✗") + " " + c.id + "：" + c.detail + (c.hint ? "（" + c.hint + "）" : ""),
  );
  lines.push("总档：" + r.verdict);
  return lines.join("\n") + "\n";
}

/** 取信任落点的三态事实（目录 stat ＋ 表文件读文）。
 *  每一档「读不出」都留在事实里：不许折成 absent，更不许折成「0 条决议」。
 *  路径与表名都走装配面那两个出口（`pluginDataRootOf`／`trustFilePathOf`），doctor 不自己拼——
 *  自己拼一遍就有了第二份事实源，第 424 页搬的那次家正好会让它指到旧地址。 */
async function readTrustFace(env: NodeJS.ProcessEnv, home: string): Promise<TrustFaceFacts> {
  const root = pluginDataRootOf(env, home);
  const source: TrustFaceFacts["source"] = env.M2E_PLUGIN_DATA ? "env" : "default";
  let dirState: TrustFaceFacts["dirState"] = "unreadable";
  let dirMode: number | null = null;
  try {
    const st = await stat(root);
    if (st.isDirectory()) {
      dirState = "ok";
      dirMode = st.mode & 0o777;
    }
  } catch (err) {
    // 只有「确实不存在」才算 absent；EACCES／路径中段不是目录一律 unreadable——
    // 把读不出读成「还没建」就是让机器上的毛病冒充干净。
    dirState = (err as { code?: string }).code === "ENOENT" ? "absent" : "unreadable";
  }
  let storeState: TrustFaceFacts["storeState"] = "absent";
  let entries: TrustFaceFacts["entries"] = null;
  if (dirState === "ok") {
    try {
      // 与运行期同源：`M2E_TRUST_FILE` 在场时装配面读的是那份表，doctor 必须查同一份，
      // 否则审计读数（「信任表还没写」）可能来自另一个地址。
      const trustFile = env.M2E_TRUST_FILE ? env.M2E_TRUST_FILE : trustFilePathOf({ pluginDataRoot: root });
      const parsed = parseTrustFile(await readFile(trustFile, "utf8"));
      storeState = parsed === null ? "unreadable" : "ok";
      entries = parsed === null ? null : { trusted: parsed.trusted.length, declined: parsed.declined.length };
    } catch (err) {
      storeState = (err as { code?: string }).code === "ENOENT" ? "absent" : "unreadable";
    }
  }
  return { root, source, dirState, dirMode, storeState, entries };
}

/** 桌面端入口（v34）：有工作区才跑；没工作区返回可操作的错误，不让诊断读错根。
 *  错误一律折成 `{ok:false}`——About 面板按「失败可重试」呈现，不把异常抛给 IPC。 */
export async function runDoctorForWorkspace(
  workspace: string | null,
  inject: Partial<DoctorFacts> = {},
): Promise<{ ok: true; report: DoctorReport } | { ok: false; error: string }> {
  if (workspace === null || workspace.trim() === "") {
    return { ok: false, error: "先在当前窗口打开一个项目，再运行诊断" };
  }
  try {
    return { ok: true, report: await runDoctor(workspace, inject) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** IO 壳：收齐七项事实再进纯核。inject 只为判卷开（生产零参调用，判卷用它替换沙箱探测等机器态）。 */
export async function runDoctor(workspace: string, inject: Partial<DoctorFacts> = {}): Promise<DoctorReport> {
  const pkg = JSON.parse(
    await readFile(resolve(dirname(fileURLToPath(import.meta.url)), "../../package.json"), "utf8"),
  ) as { engines: { node: string } };
  let search: SearchReadout;
  try {
    const cfg = await loadSearchConfig(workspace);
    search = cfg === null
      ? { kind: "unset" }
      : (isLoopbackSearchEndpoint(cfg.endpoint) && cfg.allowLocalEndpoint !== true ? { kind: "ok", localBlocked: true } : { kind: "ok" });
  } catch (err) {
    search = { kind: "broken", message: err instanceof Error ? err.message : String(err) };
  }
  const facts: DoctorFacts = {
    nodeVersion: process.version,
    engines: pkg.engines.node,
    keyPresence: Object.fromEntries(
      ENV_KEYED_PROVIDERS.map((p) => [PROVIDER_ENV_KEYS[p], (process.env[PROVIDER_ENV_KEYS[p]] ?? "").trim() !== ""]),
    ),
    sandbox: await checkSandbox(),
    workspaceWritable: await access(workspace, constants.W_OK).then(
      () => true,
      () => false,
    ),
    settingsFace: await readSettingsFace(join(workspace, ".agent", "settings.json")),
    sessionsFace: await readSessionsFace(join(workspace, ".agent", "sessions")),
    search,
    tierCounts: {
      // 有效表：内置 + 已装自定义（doctor 报的是"你现在有哪些档位"，漏掉自定义家会低报）
      total: effectiveModelTable().length,
      cheap: specsByTier(effectiveModelTable(), "cheap").length,
      standard: specsByTier(effectiveModelTable(), "standard").length,
      strong: specsByTier(effectiveModelTable(), "strong").length,
    },
    trust: await readTrustFace(process.env, homedir()),
    ...inject,
  };
  const checks = collectDoctorChecks(facts);
  return { checks, ...verdictOf(checks) };
}
