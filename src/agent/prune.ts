// M2b 任务 6（§7.4 定稿）：prune 类型化裁剪——每轮组装时本地计算、零 LLM（OC prune 实证）。
// 参数照抄 OC：保护区 40k（从最新回退）+ 最小修剪 20k（低于不裁，防无效修剪）+ 最近 2 轮免剪。
// 免剪名单：skill 内容 + 固定回注（user_message / 最新摘要注入）+ 方案/验证卡投影（plan/verify/clarify）。
// 打桩：投影期替换 "[Old tool result content cleared]"；被裁原文写会话附件目录可回取（GEM 同构）。
// 事件流零删改：prune 只产出「事件 id → 替换文本」映射，由组装投影（context.ts）消费。
// 打桩那句"可回取"只在附件**真的落在工作区内**时才交路径（#33）：生产的附件目录在会话日志旁边，
// 而 `read_file` 只收工作区相对路径 ⇒ 那种情形必须改口"模型侧读不到"，不许递一个走不通的地址。
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic-write";
import { workspacePathsInDirectory, workspaceUsablePath, type DirectoryFileCache } from "./recall-path";
import type { AgentEvent, ToolResultEvent } from "../events";
import { hasWorkerAttribution } from "./context";
import { estimateTextTokens } from "./text-budget";

export const PRUNE_PROTECT_TOKENS = 40_000;
export const PRUNE_MINIMUM_TOKENS = 20_000;
export const RECENT_ROUNDS_EXEMPT = 2;
export const PRUNED_PLACEHOLDER = "[Old tool result content cleared]";

export interface PruneConfig {
  /** 保护区 token（从最新回退，区内不裁）。 */
  protectTokens: number;
  /** 最小修剪 token：预计裁剪量低于此不裁（防无效修剪）。 */
  minimumTokens: number;
  /** 最近 N 轮免剪（一轮 = user_message 起、下一条 user_message 前的事件段）。 */
  recentRounds: number;
  /** 免剪名单（工具名）：skill 内容注入类。 */
  exemptTools: string[];
}

export const DEFAULT_PRUNE_CONFIG: PruneConfig = {
  protectTokens: PRUNE_PROTECT_TOKENS,
  minimumTokens: PRUNE_MINIMUM_TOKENS,
  recentRounds: RECENT_ROUNDS_EXEMPT,
  exemptTools: ["skill", "remember", "memory"],
};

/** 最近 N 轮免剪：免剪区 = [第 N 条（从尾数）user_message 位置, end)；不足 N 轮 → 全免剪（返回 0）。 */
function recentRoundBoundaries(events: AgentEvent[], recentRounds: number): number {
  let seen = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === "user_message") {
      seen++;
      if (seen === recentRounds) return i; // 该 user_message = 最老一轮「免剪轮」的起点
    }
  }
  return 0;
}

export interface PruneInput {
  events: AgentEvent[];
  config?: Partial<PruneConfig>;
  /** 附件目录（被裁原文写这里可回取）；缺省不落盘（纯投影测试）。 */
  attachmentsDir?: string;
  attachmentCache?: PruneAttachmentCache;
  /** 会话 id（附件文件名命名空间）。 */
  sessionId?: string;
  /**
   * 工作区根。**给不给都不会把绝对路径写进打桩**（#33）：
   * 附件在工作区内 ⇒ 交工作区相对路径（模型能真用 `read_file` 取回）；否则只说"读不到、请由用户打开"。
   */
  workspace?: string;
}

export interface PruneOutcome {
  /** 事件 id（1-based 行号）→ 打桩文本。空 = 没裁。 */
  replacements: Map<number, string>;
  /** 预计节省 token（chars/4）。 */
  savedTokens: number;
  /** 逐条节省（事件 id → token）。分批策略要的是**自上次已发出去的那份以来的增量**，
   *  总量在这里会骗人：候选集每轮都含上一轮那几条，于是攒批永远"已经攒够"。 */
  savedByIdTokens: Map<number, number>;
  /** 未裁原因（none/too-small/below-protect/exempt-all）。 */
  why: "none" | "too-small" | "saved";
  /** 被裁原文的附件路径（有 attachmentsDir 时）。 */
  attachments: string[];
  /** Exact filenames and any files observed during this round's path lookup. */
  attachmentPlan?: { prefix: string; names: ReadonlyMap<number, string>; present?: ReadonlySet<number> };
}

/** prune 判定用的预建索引（一次 O(n) 扫描的产物）。 */
export interface PruneIndex {
  /** 最近 N 轮免剪边界（recentRoundBoundaries 的预计算结果）。 */
  boundary: number;
  /** tool_call id → 工具名。callId 由 provider 生成、每次调用唯一，故「全量建表」与
   *  旧的「每个候选反向扫描取最近一次」同语义，但把 O(n)/次 降到 O(1)/次。 */
  callTool: Map<string, string>;
}

function callToolsById(events: AgentEvent[]): Map<string, string> {
  const callTool = new Map<string, string>();
  for (const e of events) {
    if (e.type === "tool_call") callTool.set(e.id, e.name);
  }
  return callTool;
}

/** 同一轮的候选复用调用索引。 */
export function buildPruneIndex(events: AgentEvent[], config: PruneConfig): PruneIndex {
  return { boundary: recentRoundBoundaries(events, config.recentRounds), callTool: callToolsById(events) };
}

/** 免剪判定（单测/检查脚本复用）。传 precomputed 时复用索引（computePrune 的 O(n) 路径）；
 *  不传则就地建索引（单点调用的兼容路径，语义一致）。 */
export function isPruneExempt(
  events: AgentEvent[],
  index: number,
  config: PruneConfig,
  precomputed?: PruneIndex,
): boolean {
  const e = events[index];
  if (e.type !== "tool_result") return true; // 只动 tool_result
  /* worker 子流的 tool_result 不在父上下文里（projectContext 按同一判定排除）：给它打桩
     记的是一次**不存在的节省**，还会把 worker 内部转录抄进附件。修剪量的是「这一轮将要
     发给模型的东西」,子流本来就不在其中。 */
  if (hasWorkerAttribution(e)) return true;
  if (/^\[verify\]/.test(e.output)) return true; // Keep the tool result that feeds the verification card.
  const idx = precomputed ?? buildPruneIndex(events, config);
  // 免剪名单：同 callId 的 tool_call 名字在名单里 = skill 内容注入
  const callName = idx.callTool.get(e.callId);
  if (callName !== undefined && config.exemptTools.includes(callName)) return true;
  // grep/glob 命中已经是整形产物（§6.2 上限内），裁掉信息损失大于收益——只裁大块 read/shell 类
  if (callName === "grep" || callName === "glob" || callName === "lsp") return true;
  // 最近 N 轮免剪
  if (index >= idx.boundary) return true;
  // 权限拒绝/错误结果通常很短且高价值，不裁
  return !e.ok;
}

/** 附件名安全化：sessionId/callId 都可能来自模型侧输入，直接拼路径会被 `../` 越出
 *  attachmentsDir（目录穿越）。清洗到安全字符集，再用 SHA-256 前缀防碰撞
 *  （清洗会把不同原值映射到同一串，如 "a/b" 与 "a:b"）。 */
function safeSegment(raw: string, maxLen: number): string {
  return raw.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, maxLen);
}

const ATTACHMENT_DIGEST_HEX = 16;

function attachmentDigest(raw: string): string {
  return createHash("sha256").update(raw).digest("hex").slice(0, ATTACHMENT_DIGEST_HEX);
}

/** 某会话的附件名前缀（删除会话时按前缀清理；与 attachmentName 同一套清洗，别抄第二份）。
 *  带 sessionId 的 SHA-256 前缀：只按前 32 字符清洗会让两个长会话名共用命名空间。 */
export function attachmentPrefixFor(sessionId: string): string {
  return `${safeSegment(sessionId, 32)}-${attachmentDigest(sessionId)}-`;
}

/** 旧版 8 位 SHA-1 前缀，只用于迁移/清理既有附件；新写入一律走
 *  `attachmentPrefixFor` 的 SHA-256 口径。 */
export function legacyAttachmentPrefixFor(sessionId: string): string {
  // Compatibility lookup for old filenames; new names use SHA-256.
  const digest = createHash("sha1").update(sessionId).digest("hex").slice(0, 8);
  return `${safeSegment(sessionId, 32)}-${digest}-`;
}

/** 原文回取：附件文件名（SHA-256 前缀防碰撞 + 清洗后的 sessionId/callId）。 */
function attachmentName(prefix: string, stem: string, eventId?: number): string {
  const suffix = eventId === undefined ? "" : `-row-${eventId}`;
  return `${prefix}${stem}${suffix}.txt`;
}

function attachmentStem(callId: string): string {
  return `${attachmentDigest(callId)}-${safeSegment(callId, 64)}`;
}

const resultStems = new WeakMap<ToolResultEvent, { callId: string; stem: string }>();

function resultStem(event: ToolResultEvent): string {
  const known = resultStems.get(event);
  if (known?.callId === event.callId) return known.stem;
  const stem = attachmentStem(event.callId);
  resultStems.set(event, { callId: event.callId, stem });
  return stem;
}

function repeatedResultIds(events: readonly AgentEvent[]): Set<number> {
  const seen = new Set<string>();
  const repeated = new Set<number>();
  events.forEach((event, i) => {
    if (event.type !== "tool_result") return;
    if (seen.has(event.callId)) repeated.add(i + 1);
    else seen.add(event.callId);
  });
  return repeated;
}

function attachmentNames(events: AgentEvent[], sessionId: string, outcome?: PruneOutcome): ReadonlyMap<number, string> {
  const prefix = attachmentPrefixFor(sessionId);
  if (outcome?.attachmentPlan?.prefix === prefix) return outcome.attachmentPlan.names;
  const repeated = repeatedResultIds(events);
  const names = new Map<number, string>();
  for (const position of outcome?.replacements.keys() ?? events.keys()) {
    const id = outcome === undefined ? position + 1 : position;
    const event = events[id - 1];
    if (event?.type === "tool_result") {
      names.set(id, attachmentName(prefix, resultStem(event), repeated.has(id) ? id : undefined));
    }
  }
  return names;
}

/**
 * 打桩的第二行（回取通道）。措辞与 skill 那条各自独立（共用的只是可达性判断，见 `recall-path`），
 * 因为两处的"下一步"不一样：skill 是"通读整份文件"，这里是"取回被裁的那条原文"。
 */
export function pruneRecallSuffix(attachmentFile: string, workspace?: string, rel = workspaceUsablePath(attachmentFile, workspace)): string {
  return rel === null
    ? PRUNED_PLACEHOLDER + "\n[原文已另存到会话附件（在工作区之外），模型侧读不到；要通读请由用户打开该会话的附件目录]"
    : PRUNED_PLACEHOLDER + "\n[原文已存附件 " + rel + "，需要时 read_file 取回]";
}

type AttachmentText = {
  directory: string;
  name: string;
  relative: string | null | undefined;
  file: string;
  stub: string;
  tokens: number;
};

interface PruneAttachmentCache extends DirectoryFileCache {
  text?: WeakMap<ToolResultEvent, AttachmentText>;
}

const placeholderTokens = estimateTextTokens(PRUNED_PLACEHOLDER);

/** The current path check supplies the relative path on every round. */
function attachmentText(
  cache: WeakMap<ToolResultEvent, AttachmentText> | undefined,
  event: ToolResultEvent,
  directory: string,
  name: string,
  workspace: string | undefined,
  relative: string | null | undefined,
): AttachmentText {
  const cached = relative === undefined ? undefined : cache?.get(event);
  if (cached?.directory === directory && cached.name === name && cached.relative === relative) return cached;
  const file = join(directory, name);
  const stub = pruneRecallSuffix(file, workspace, relative);
  const result = { directory, name, relative, file, stub, tokens: estimateTextTokens(stub) };
  if (relative !== undefined) cache?.set(event, result);
  return result;
}

// Incremental replay reuses event objects across requests. Check their current text before reusing its weight.
const toolResultTokens = new WeakMap<ToolResultEvent, { output: string; tokens: number }>();

function resultTokens(event: ToolResultEvent): number {
  const output = event.output;
  const cached = toolResultTokens.get(event);
  if (cached !== undefined && cached.output === output) return cached.tokens;
  const tokens = estimateTextTokens(output);
  toolResultTokens.set(event, { output, tokens });
  return tokens;
}

/**
 * 计算 prune 投影：从最新回退累计 token 直到保护区边界，对区外的免剪外 tool_result
 * 生成打桩映射。零 LLM、纯本地、确定性。
 */
export function computePrune(input: PruneInput): PruneOutcome {
  const config: PruneConfig = { ...DEFAULT_PRUNE_CONFIG, ...input.config };
  const { events } = input;
  const out: PruneOutcome = { replacements: new Map(), savedTokens: 0, savedByIdTokens: new Map(), why: "none", attachments: [] };
  const boundary = recentRoundBoundaries(events, config.recentRounds);
  if (boundary === 0) return out; // 整段历史都在免剪区内。
  // 从最新回退累计到 protectTokens 为止是保护区；区外候选按从旧到新裁
  let acc = 0;
  let protectStart = events.length; // [protectStart, end) = 保护区
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    // 保护区量的是「将要发给模型的那一段」：worker 子流从来不进父上下文，把它算进来
    // 会让保护区提前收口（父会话里真在上下文中的老结果被划成候选去裁）。
    if (hasWorkerAttribution(e)) continue;
    // token 计量按字符类别登记（text-budget 一份字重表）：中文一字≈一 token，旧的 chars/4
    // 把这条累计低估 4 倍 ⇒ 保护区一口吞掉 4 倍量的事件、候选恒空、修剪在中文会话里根本不触发。
    // 纯 ASCII 下 estimateTextTokens ≡ ceil(chars/4)，逐字同值（零回归）。
    const text =
      e.type === "tool_result" ? e.output :
      e.type === "assistant_message" ? e.content :
      e.type === "user_message" ? e.content :
      e.type === "assistant_delta" ? e.text :
      e.type === "tool_call" ? JSON.stringify(e.args) : "";
    acc += e.type === "tool_result" ? resultTokens(e) : estimateTextTokens(text);
    if (acc >= config.protectTokens) {
      protectStart = i;
      break;
    }
    protectStart = i;
  }

  if (protectStart === 0) return out;
  const idx: PruneIndex = { boundary, callTool: callToolsById(events) };
  const candidates: { index: number; event: ToolResultEvent; tokens: number }[] = [];
  let wouldSave = 0;
  for (let i = 0; i < protectStart && i < boundary; i++) {
    const event = events[i];
    if (event.type !== "tool_result" || isPruneExempt(events, i, config, idx)) continue;
    const tokens = resultTokens(event);
    candidates.push({ index: i, event, tokens });
    wouldSave += tokens;
  }
  if (candidates.length === 0) return out;
  // 最小修剪闸：预计裁剪 < minimumTokens → 不裁（防无效修剪）。同一把字重尺——旧口径把中文
  // 候选的预计节省低估 4 倍 ⇒ 该裁的报「too-small」，那些中文大块就此常驻上下文。
  if (wouldSave < config.minimumTokens) {
    out.why = "too-small";
    return out;
  }

  const attachmentPrefix = input.attachmentsDir === undefined ? "" : attachmentPrefixFor(input.sessionId ?? "s");
  const plannedNames = new Map<number, string>();
  const repeated = input.attachmentsDir === undefined ? undefined : repeatedResultIds(events);
  const attachmentPathLookup = input.attachmentsDir !== undefined && candidates.length > 8
    ? workspacePathsInDirectory(input.attachmentsDir, input.workspace, input.attachmentCache) : undefined;
  const present = attachmentPathLookup === undefined ? undefined : new Set<number>();
  const cache = input.attachmentCache;
  const textCache = cache && attachmentPathLookup ? (cache.text ??= new WeakMap()) : undefined;
  if (repeated !== undefined) out.attachmentPlan = { prefix: attachmentPrefix, names: plannedNames, present };
  for (const { index, event, tokens } of candidates) {
    const id = index + 1;
    let stub = PRUNED_PLACEHOLDER;
    let stubTokens = placeholderTokens;
    if (input.attachmentsDir !== undefined) {
      const name = attachmentName(attachmentPrefix, resultStem(event), repeated?.has(id) ? id : undefined);
      plannedNames.set(id, name);
      if (attachmentPathLookup?.files.has(name)) present?.add(id);
      const attachment = attachmentText(
        textCache, event, input.attachmentsDir, name, input.workspace, attachmentPathLookup?.resolve(name),
      );
      stub = attachment.stub;
      stubTokens = attachment.tokens;
      out.attachments.push(attachment.file);
    }
    out.replacements.set(id, stub); // 事件 id = 1-based 行号
    // 路径提示也是实际发给模型的文本，须计入替换成本。
    const savedThisOne = tokens - stubTokens;
    out.savedTokens += savedThisOne;
    out.savedByIdTokens.set(id, savedThisOne);
  }
  out.why = "saved";
  return out;
}

/**
 * 枚举会话附件目录里**已经落过盘**的那批事件 id（1-based 行号）。
 *
 * 为何需要它：`decidePruneBatch` 的不变式是「一旦提交过某条事件的打桩，后续每轮继续用那条打桩
 * （带附件路径）以维持前缀缓存稳定」。但进程重启后内存里的 `lastPruneState` 清空，重新攒批时
 * 若先前的附件其实已经在盘上，不用等新攒够 20k 也该立刻恢复打桩；反过来，若先前 `writePruneAttachments`
 * 写盘失败（磁盘满/权限错），绝不能把某条 id 记进 `committedIds`——否则打桩文本里指着一个**根本不存在**
 * 的附件路径告诉模型 `read_file` 去读。
 */
export async function persistedPruneIds(
  events: AgentEvent[],
  attachmentsDir: string,
  sessionId: string,
): Promise<Set<number>>;
export async function persistedPruneIds(
  events: AgentEvent[],
  outcome: PruneOutcome,
  attachmentsDir: string,
  sessionId: string,
): Promise<Set<number>>;
export async function persistedPruneIds(
  events: AgentEvent[],
  outcomeOrDir: PruneOutcome | string,
  dirOrSession: string,
  maybeSessionId?: string,
): Promise<Set<number>> {
  const outcome = typeof outcomeOrDir === "string" ? undefined : outcomeOrDir;
  const attachmentsDir = typeof outcomeOrDir === "string" ? outcomeOrDir : dirOrSession;
  const sessionId = typeof outcomeOrDir === "string" ? dirOrSession : (maybeSessionId ?? "s");
  const present = new Set<number>();
  let files: Set<string>;
  try {
    const entries = await readdir(attachmentsDir, { withFileTypes: true });
    files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
  } catch {
    return present;
  }
  if (files.size === 0) return present;
  for (const [id, name] of attachmentNames(events, sessionId, outcome)) {
    if ((outcome === undefined || outcome.replacements.has(id)) && files.has(name)) present.add(id);
  }
  return present;
}

/**
 * 被裁原文写附件目录（computePrune 之后调用；写失败不抛——回取是尽力而为）。
 *
 * 返回本次调用后**确认在盘上**的事件 id 集合（含 `alreadyStored` 里跳过重写的）：
 * 调用方拿它过滤 `replacements`，没落盘成功的事件退回原文——不发指向空文件的假路径，
 * 也不把未落盘的 id 锁进 `committedIds`。
 */
export async function writePruneAttachments(
  events: AgentEvent[],
  outcome: PruneOutcome,
  attachmentsDir: string,
  sessionId: string,
  alreadyStored?: ReadonlySet<number>,
): Promise<Set<number>> {
  const present = alreadyStored ?? await persistedPruneIds(events, outcome, attachmentsDir, sessionId);
  const ids = [...outcome.replacements.keys()];
  const pending = ids.filter((id) => !present.has(id));
  if (pending.length === 0) return new Set(ids);
  const stored = new Set(present);
  const names = attachmentNames(events, sessionId, outcome);
  let parent: ReturnType<typeof mkdir> | undefined;
  const write = async (id: number): Promise<void> => {
    const event = events[id - 1];
    const name = names.get(id);
    if (event?.type !== "tool_result" || name === undefined) return;
    await (parent ??= mkdir(attachmentsDir, { recursive: true }));
    const file = join(attachmentsDir, name);
    try {
      await writeFileAtomic(file, event.output, { mode: 0o600, createOnly: true, parentExists: true });
      stored.add(id);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      if ((await lstat(file).catch(() => null))?.isFile()) stored.add(id);
    }
  };
  const writeBatchSize = 8;
  for (let i = 0; i < pending.length; i += writeBatchSize) {
    const completed = await Promise.allSettled(pending.slice(i, i + writeBatchSize).map(write));
    const failed = completed.find((result) => result.status === "rejected");
    if (failed !== undefined) {
      const err: unknown = failed.reason;
      console.debug("[prune] 附件写失败（回取不可用，不阻断）:", err instanceof Error ? err.message : String(err));
      break;
    }
  }
  return new Set(ids.filter((id) => stored.has(id)));
}

/** 附件回取路径（prune-check ④「读回且逐字一致」用）。 */
export function attachmentPathFor(attachmentsDir: string, sessionId: string, callId: string): string {
  return join(attachmentsDir, attachmentName(attachmentPrefixFor(sessionId), attachmentStem(callId)));
}
