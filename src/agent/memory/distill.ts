// M2d 会话结束自动沉淀（§8.1.4 双轨触发②）：hook 提示模型按四类型检查本轮是否有值得沉淀项，
// 模型自行调 remember 或判无。写入即事件：remember 的 tool_call/tool_result 照常落事件流（审计），
// 沉淀指令只在 provider 调用时以 user 角色出现，不落 user_message 事件（不污染固定回注名单）。
// 分层审批（2026-10-15 第十一遍业主裁决，取代原「整轮合并审批」）：**项目层免批直写**
// （只影响当前项目、写入即事件可见、记忆面板可删）；**全局层跨项目回注 ⇒ 一轮至多一张合并审批卡**
// （批准 = 本轮全部全局写入放行，拒绝 = 本轮全局写入不写、项目层不受影响）。
//「调用失败」与「无内容可沉淀」显式分型（mem0 main.py:963-969）。
import { createHash } from "node:crypto";
import { join } from "node:path";
import { isEnvVerifyCause, replay, type AgentEvent } from "../../events";
import { projectContext } from "../context";
import type { Provider, ProviderMessage } from "../../providers";
import type { Tool, ToolContext } from "../../tools/base";
import type { GateMeta } from "../../permissions/autonomy";
import { LESSON_MEMORY_TYPE, distillLessons, sessionOf } from "./lessons";
import { appendRootFile, globalMemoryDir, projectMemoryDir, projectMemoryWriteDir, readTextOrNull, rootFilePath, writeTopic } from "./store";
import { flushRecallHits } from "./inject";
import { consolidateMemoryDir, consolidationDigest, type ConsolidationReport } from "./consolidate";
// 能力 10 的落盘那一跳（失败轨迹 → 靶场草稿）；纯取料在 gym/draft，本模块只负责在会话结束时递上 events 与证据。
import { writeDraftFromFailedSession } from "../gym/draft";

/** 沉淀指令（§6.5 雏形：四类型检查 + skip 纪律 + 唯一写入口）。 */
export const DISTILL_INSTRUCTION = [
  "[系统操作·会话结束沉淀检查] 本任务是跨会话记忆沉淀，不是用户对话；请按以下纪律检查本轮会话是否有值得写入长期记忆的内容：",
  "1. 四类型：user（用户角色/偏好）、feedback（用户纠正）、project（代码/git 推导不出的进行中事项）、reference（外部信息源位置）。",
  "2. skip 纪律：能从代码/git 历史推导的内容不入记忆；任务进度/计划不是记忆（那是事件流与 plan 卡）。",
  "3. 写入只经 remember 工具（scope=project 写项目层、scope=global 写用户全局；kind=memory 必带 type 与 topic）。已有主题只追加（op=append）：沉淀轮读不到主题正文，replace 缺 old_content 会被工具拒绝。",
  "4. 禁止把密钥/API key/凭据写入记忆。",
  "5. 没有值得沉淀的内容就只回答「无」三个字，不要调用工具。",
].join("\n");

/** 沉淀轮三类结局的判定留痕（层名单列 `X-distill`：这些判定不在 `evaluate` 里发生）。
 *  缺 `mode` 是刻意的（见 `GateMeta.mode` 注释）：这一轮不受档位机管辖，编一个档位会把它的量
 *  算进那一档的免批率。**三类不塌成一格**是这条表存在的全部理由——
 *  `rejected` = 问过人且人说不，`approved` = 问过人且人说行，
 *  `auto-approved` = 项目层分层免批（第十一遍裁决；没问过人，也不是门拦的）。
 *  `rejected`/`approved` 是 §7 可标语料里最稀缺的正例侧；
 *  `auto-approved` 必须与 `approved` 分开——否则免批写入会被读成「人答过行」，
 *  污染 `humanAnswered`（scripts/replay/gate-outcomes.ts 按 verdict 分词）。
 *
 *  白名单挡下的非 remember 调用（历史上的 `denied`）**不再登记**：那一次调用没有配对的
 *  `tool_call` 落盘，登记只能落一条无主 `tool_result`——它会与同 callId 的历史结果在
 *  `mergeToolResultsById` 合并、并被改动面/压缩面当真（2026-10-20 实测：成功的 write_file
 *  在界面上变成失败、模型上下文里出现「已写入…已拒绝」）。白名单拒绝本身就是执行面的短路，
 *  不值得为一条留痕污染所有消费者。 */
export type DistillGateKind = "unapproved" | "approved" | "auto";
export const DISTILL_GATE: Record<DistillGateKind, Pick<GateMeta, "layer" | "verdict">> = {
  unapproved: { layer: "X-distill", verdict: "rejected" },
  approved: { layer: "X-distill", verdict: "approved" },
  auto: { layer: "X-distill", verdict: "auto-approved" },
};

export type DistillOutcome =
  | { kind: "disabled" } // 开关关闭：完全不触发（无 provider 调用、无审批、无写入）
  | { kind: "no_content" } // 模型判无（或会话为空）：合法终态，不是失败
  | { kind: "saved"; writes: number; asks: number }
  | { kind: "failed"; why: string }; // provider 异常等调用失败：显式分型，不静默

export interface DistillOptions {
  enabled: boolean;
  logPath: string;
  workspace: string;
  /** 沉淀轮 provider（与会话同源；脚本耗尽后产出为空 = 判无）。
   *  脚本化 provider 走这条；真 session provider 走下面的 `providerFor`（二选一，后者优先）。 */
  provider?: Provider;
  /** 真 provider 的**惰性构造口**：拿到已算好的指令（末尾临时 user 消息）再建 provider。
   *
   *  为什么需要它（2026-09-30 实测的缺口）：真 session provider 以事件日志为唯一事实源，
   *  构造时就把 system / 工具面 / 历史全定了，`stream()` 收到的 messages 参数被整份忽略。
   *  于是旧写法 `[...projectContext(events), {role:"user", content: instruction}]` 里的指令
   *  **一个字都到不了模型**——实测那一轮请求是 `[system, user:"<原任务>", assistant:"…"]`。
   *  后果：模型把沉淀轮读成「用户又发了一遍原任务」，不知道四类型纪律、不知道只许调 remember；
   *  它照样答「无」，而那恰好是常见合法终态，所以这个洞长期没被发现。
   *
   *  指令的两个约束决定了它既不能只放内存、也不能进日志：
   *  · 只放内存 ⇒ 真 provider 发不出去（上面这条）；
   *  · 写进日志 ⇒ 下一轮 context 投影会把它当成用户的真实发言重放。
   *  所以单开一条「只在本次请求里存在」的通道（`ephemeralUserTurn`），并且放在**末尾**：
   *  前缀缓存按前缀匹配，追加在尾部不动前面任何一段——沉淀轮能拿到 98.8% 命中就是靠这个。 */
  providerFor?: (instruction: string) => Provider;
  signal?: AbortSignal;
  /** 未加门的 remember 工具（项目层免批 / 全局层合并审批，即本轮的权限门——见 mergedApproval）。 */
  rememberTool: Tool;
  emit: (e: AgentEvent) => Promise<void>;
  /** 全局层合并审批口：整轮**全局**写入只请求一次；项目层不经过它（免批直写）。
   *  缺省 = 全局层 fail-closed 拒绝（项目层照写）。 */
  mergedApproval?: () => Promise<boolean>;
}

/** 从事件流抽取失败轨迹摘要（纯函数、零副作用、有界输出）。
 *  能力 6/10 的缺口：distill 只是把整段事件回放给模型，模型注意力不会自动落在失败上——
 *  而失败（验证未过、工具报错）恰是「下次怎么不重犯」的最高价值素材。这里把失败聚成
 *  一行显式证据并并入沉淀指令，引导模型按 feedback 类型沉淀；成功轮返回空串（零注入）。 */
export function failureDigestFromEvents(events: AgentEvent[]): string {
  // **worker 子流不进这一份摘要**（2026-10-19 独立评审追出的 HIGH）：
  // worker 的 tool_call/tool_result/verify_result 与主会话落在同一份 JSONL（带 agent_id），
  // 而这份摘要的正文会被拼进沉淀指令，让模型按 `scope=project` 沉下去 ⇒ **跨会话注入**。
  // 它的兄弟 `distillLessons`（lessons.ts:167）早就做了这道过滤，注释写得很清楚：
  // 「不排除就会把『子 agent 这次没写成』沉淀成『这个项目里 write_file 连败』并跨会话注入」。
  // 这里漏了同一道过滤 ⇒ **同一个漏口，一个消费者漏了**：
  // 实测（父会话干净、worker-1 连败两次 write_file）⇒ 本函数照样吐出
  // 「本轮：write_file×2（工具失败）」，而 lessons.ts 的 distillLessons 对同一份事件返回 []。
  // 一条指令里有两条口径 ⇒ 模型照着摘要沉一条项目级教训。
  events = events.filter((e) => typeof (e as { agent_id?: unknown }).agent_id !== "string");
  const callName = new Map<string, string>();
  const toolFails = new Map<string, number>();
  let verifyFails = 0;
  let verifyExhausted = 0;
  /** Env-caused beats: their callIds and cause mix. TWO surfaces must be blocked, not one:
   *  the `verify_result` itself AND the `tool_result(ok:false)` that loop injects for the same beat.
   *  Blocking only the first still leaves "verify x N (tool failure)" in the digest -- same debt,
   *  renamed. (An invariant held by N readers has to be enforced at all of them.) */
  const envVerifyCallIds = new Set<string>();
  const envCauses = new Map<string, number>();
  for (const e of events) {
    if (e.type === "tool_call") {
      callName.set(e.id, e.name);
    } else if (e.type === "tool_result" && !e.ok) {
      if (envVerifyCallIds.has(e.callId)) continue;
      const name = callName.get(e.callId) ?? "unknown";
      toolFails.set(name, (toolFails.get(name) ?? 0) + 1);
    } else if (e.type === "verify_result" && !e.ok) {
      if (isEnvVerifyCause(e.cause)) {
        const k = String(e.cause);
        envVerifyCallIds.add(e.callId);
        envCauses.set(k, (envCauses.get(k) ?? 0) + 1);
        continue;
      }
      verifyFails += 1;
      if (e.attempt >= e.maxAttempts) verifyExhausted += 1;
    }
  }
  const parts: string[] = [];
  const tf = [...toolFails.entries()];
  if (tf.length > 0) {
    parts.push(tf.map(([n, c]) => n + "\u00d7" + String(c)).join(", ") + "\uff08\u5de5\u5177\u5931\u8d25\uff09");
  }
  if (envCauses.size > 0) {
    const mix = [...envCauses.entries()].sort((a, b) => b[1] - a[1]).map(([k, c]) => k + "\u00d7" + String(c)).join(", ");
    parts.push(
      "\u53e6\u6709 " + String(envVerifyCallIds.size) + " \u62cd\u9a8c\u8bc1\u56e0 harness \u4fa7\u539f\u56e0\u6ca1\u8dd1\u6210\uff08" + mix
        + "\uff09\u2014\u2014\u8fd9**\u4e0d\u662f\u6a21\u578b\u7684\u5931\u8d25**\uff0c\u4e0d\u8981\u5199\u8fdb\u300c\u8be5\u6a21\u578b\u4f1a\u5728\u6b64\u5904\u5931\u8d25\u300d\u7684\u7ecf\u9a8c\uff1b"
        + "\u503c\u5f97\u6c89\u6dc0\u7684\u662f\u300c\u8fd9\u5957\u73af\u5883\u7f3a\u4ec0\u4e48 runner / \u914d\u7f6e\u300d\u8fd9\u7c7b\u53ef\u590d\u7528\u7684\u524d\u7f6e\u6761\u4ef6",
    );
  }
  if (verifyFails > 0) {
    parts.push(
      String(verifyFails) + " \u6b21\u9a8c\u8bc1\u5931\u8d25" +
        (verifyExhausted > 0 ? "\uff0c\u5176\u4e2d " + String(verifyExhausted) + " \u6b21\u8fbe\u4e0a\u9650\u505c\u6b62" : ""),
    );
  }
  if (parts.length === 0) return "";
  return (
    "[\u5931\u8d25\u8f68\u8ff9\u00b7\u9ad8\u4ef7\u503c\u6c89\u6dc0\u7d20\u6750] \u672c\u8f6e\uff1a" +
      parts.join("\uff1b") +
      "\u3002\n\u8fd9\u4e9b\u662f\u300c\u4e0b\u6b21\u600e\u4e48\u4e0d\u91cd\u72af\u300d\u7684\u76f4\u63a5\u8bc1\u636e\u2014\u2014\u82e5\u5931\u8d25\u539f\u56e0\u5c5e\u4e8e\u4ee3\u7801/git \u63a8\u5bfc\u4e0d\u51fa\u7684\uff08\u73af\u5883\u53e3\u5f84\u3001\u9690\u853d\u4f9d\u8d56\u3001\u53cd\u590d\u8e29\u7684\u5751\uff09\uff0c\n\u8bf7\u6309\u7c7b\u578b feedback \u6c89\u6dc0\uff08remember\uff0ckind=memory\u3001type=feedback\u3001scope=project\uff09\uff1b\u80fd\u4ece\u4ee3\u7801/git \u63a8\u5bfc\u7684\u4e0d\u5165\u8bb0\u5fc6\u3002"
  );
}

/** M6 · 把失败轨迹写成**带证据指针**的教训条目（确定性、不经模型）。
 *
 *  与本文件上面那条 `failureDigestFromEvents` 的分工：digest 是喂给模型的**计数**摘要（凭据不足、
 *  结论自由）；这里是**落盘**的条目（每条指回哪条会话、哪个 callId），下一轮回注。
 *
 *  两处设计取舍照写不藏：
 *  · **不过合并审批**（业主已定）。写入内容是提炼出来的原文摘录 + 事件指针，不是模型自由文本；
 *    但它确实绕过了 remember 的审批面——若日后要求人工把关，把这里的 writeTopic 挪到
 *    `mergedApproval` 之后即可，形状不用改。
 *  · **失败不许连累沉淀结局**。`writeTopic` 在索引超上限时会抛 `index_overflow`，那是
 *    「记忆写满了」，不是「本轮该判 failed」——两类混起来会凭空吃掉一整轮沉淀。 */
export interface LessonWriteResult {
  written: string[];
  failed: { topic: string; why: string }[];
}

export async function writeLessons(opts: {
  events: AgentEvent[];
  logPath: string;
  workspace: string;
  emit: (e: AgentEvent) => Promise<void>;
  nowISO?: string;
  signal?: AbortSignal;
}): Promise<LessonWriteResult> {
  const out: LessonWriteResult = { written: [], failed: [] };
  if (opts.signal?.aborted) return out;
  let lessons;
  try {
    lessons = distillLessons(opts.events, opts.logPath);
  } catch (err) {
    // 提炼是纯函数，抛错只可能是事件形状变了。整轮跳过但**留痕**——静默吞掉等于
    // 「教训功能悄悄不产出了」而没人知道。
    await opts.emit({ type: "tool_result", callId: "", ok: false, output: "[memory] 教训提炼失败: " + (err instanceof Error ? err.message : String(err)) });
    return out;
  }
  for (const l of lessons) {
    if (opts.signal?.aborted) break;
    try {
      const dir = await projectMemoryWriteDir(opts.workspace, l.topic);
      await writeTopic(dir, l.topic, LESSON_MEMORY_TYPE, l.body, opts.nowISO ?? new Date().toISOString());
      out.written.push(l.topic);
    } catch (err) {
      out.failed.push({ topic: l.topic, why: err instanceof Error ? err.message : String(err) });
      // fail-visible：落盘失败必须能在事件流里看到，否则「记忆没写进去」是无人知晓的静默失败。
      await opts.emit({
        type: "tool_result",
        callId: l.evidence[0]?.callId ?? "",
        ok: false,
        output: "[memory] 教训条目 " + l.topic + " 写入失败（其余条目照常继续）: " + (err instanceof Error ? err.message : String(err)),
      });
    }
  }
  return out;
}

function cancelledDistillOutcome(signal: AbortSignal): DistillOutcome {
  const reason: unknown = signal.reason;
  return { kind: "failed", why: reason instanceof Error ? reason.message : String(reason) };
}

/** 用户亲口说出的偏好线索：与 `isTrivialSession` 同一把尺，避免两套口径。 */
const USER_PREFERENCE_CUE = /记住|以后|总是|永远|不要|偏好|习惯|remember|always|never|preference/i;
/** 用户指出作品问题的线索：下一轮要能看见「上次哪里不满意」。 */
const USER_PROBLEM_CUE = /不对|错了|有问题|太大|太小|改一下|这里要改|不满意|不是这样|再改|不好看|重新做/;
const USER_NOTE_EXCERPT = 400;

export type UserNote = { kind: "preference" | "problem"; text: string };

/** 从主会话用户原话抽出偏好与问题。worker 子流、空句不进。纯函数。 */
export function userNotesFromEvents(events: readonly AgentEvent[]): UserNote[] {
  const out: UserNote[] = [];
  const seen = new Set<string>();
  for (const e of events) {
    if ((e as { agent_id?: unknown }).agent_id !== undefined) continue;
    if (e.type !== "user_message") continue;
    const text = e.content.trim();
    if (text.length === 0) continue;
    const excerpt = text.slice(0, USER_NOTE_EXCERPT);
    if (USER_PREFERENCE_CUE.test(text)) {
      const key = "p:" + excerpt;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ kind: "preference", text: excerpt });
      }
    }
    if (USER_PROBLEM_CUE.test(text)) {
      const key = "q:" + excerpt;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ kind: "problem", text: excerpt });
      }
    }
  }
  return out;
}

export interface UserNoteWriteResult {
  written: string[];
  failed: { topic: string; why: string }[];
}

/** 把用户指出的问题与偏好写入既有项目记忆：偏好进 preferences.md，问题进 memory 主题。
 *  不经模型、不另起一套存储；下一轮 `buildMemoryInjection` 按原名单回注。 */
export async function writeUserNotes(opts: {
  events: AgentEvent[];
  workspace: string;
  emit: (e: AgentEvent) => Promise<void>;
  nowISO?: string;
  signal?: AbortSignal;
}): Promise<UserNoteWriteResult> {
  const out: UserNoteWriteResult = { written: [], failed: [] };
  if (opts.signal?.aborted) return out;
  const notes = userNotesFromEvents(opts.events);
  const nowISO = opts.nowISO ?? new Date().toISOString();
  let prefRaw = (await readTextOrNull(rootFilePath(opts.workspace, "preference"))) ?? "";
  for (const note of notes) {
    if (opts.signal?.aborted) break;
    try {
      if (note.kind === "preference") {
        if (prefRaw.includes(note.text)) continue;
        const line = "- 用户偏好：" + note.text.replace(/\s+/g, " ");
        await appendRootFile(opts.workspace, "preference", line + "\n");
        prefRaw += line + "\n";
        out.written.push("preference");
        continue;
      }
      const topic = "user-problem-" + createHash("sha256").update(note.text).digest("hex").slice(0, 12);
      const existing = await readTextOrNull(join(projectMemoryDir(opts.workspace), topic + ".md"));
      if (existing !== null) continue;
      const dir = await projectMemoryWriteDir(opts.workspace, topic);
      const body = "用户指出的问题：" + note.text + "\n下次同类作品先避开这一点。\n";
      await writeTopic(dir, topic, "feedback", body, nowISO);
      out.written.push(topic);
    } catch (err) {
      const topic = note.kind === "preference" ? "preference" : "user-problem";
      out.failed.push({ topic, why: err instanceof Error ? err.message : String(err) });
      await opts.emit({
        type: "tool_result",
        callId: "",
        ok: false,
        output: "[memory] 用户问题/偏好写入失败: " + (err instanceof Error ? err.message : String(err)),
      });
    }
  }
  return out;
}

/** 首条寒暄/一次性问答的确定性判据：只有一条主 user_message、没有工具调用、总正文短，
 *  且用户没有留下「记住/以后/总是/不要/偏好」这类明确记忆线索。
 *  这类轮次跑一次模型沉淀通常只会得到 no_content，却让 run 多等十几秒（2026-10-20 真机：
 *  「只回复 OK」正文已上屏，收尾蒸馏 14–17s）。只跳过**首轮**，不碰多轮会话与工具轮。 */
const MEMORY_CUE = /记住|以后|总是|永远|不要|偏好|习惯|remember|always|never|preference/i;

export function isTrivialSession(events: readonly AgentEvent[]): boolean {
  let users = 0;
  let chars = 0;
  let userText = "";
  let hasAssistant = false;
  for (const e of events) {
    if ((e as { agent_id?: string }).agent_id !== undefined) continue; // worker 子流不算
    if (e.type === "user_message") {
      users += 1;
      if (users > 1) return false;
      if ((e.attachments?.length ?? 0) > 0) return false;
      userText = e.content;
      chars += e.content.length;
      continue;
    }
    if (e.type === "tool_call" || e.type === "clarify_requested" || e.type === "plan_proposed") return false;
    if (e.type === "assistant_message") { hasAssistant = true; chars += e.content.length; }
    else if (e.type === "assistant_delta") { hasAssistant = true; chars += e.text.length; }
  }
  return users === 1 && hasAssistant && chars < 800 && !MEMORY_CUE.test(userText);
}

/** 沉淀轮只有 remember 一支工具，模型拿不到「已有主题正文」——它若请求 replace 却带不上
 *  old_content，工具必然拒绝。2026-11-04 真机：worker-note 的一次 replace 少 old_content，
 *  整条沉淀只留下一条「remember 调用失败」的回执，记忆本身没写成。
 *  ⇒ 这里把「不可能成立的 replace」降级为 append：不覆盖任何旧内容，也不让整轮白跑；
 *  回执里写明降级，审计面仍看得到模型原本请求的是 replace。 */
function downgradeUnsafeRememberReplace(raw: Record<string, unknown>): { args: Record<string, unknown>; downgraded: boolean } {
  const kind = raw.kind;
  const hasOldContent = typeof raw.old_content === "string" && raw.old_content !== "";
  // decision 是追加式日志（工具明确拒绝 replace）；其余 kind 的缺省 op 也可能是 replace。
  const wantsReplace = raw.op === "replace"
    || (raw.op === undefined && (kind === "architecture" || kind === "preference"));
  if (!wantsReplace || (hasOldContent && kind !== "decision")) return { args: raw, downgraded: false };
  return { args: { ...raw, op: "append" }, downgraded: true };
}

export async function runSessionEndDistill(opts: DistillOptions): Promise<DistillOutcome> {
  if (!opts.enabled) return { kind: "disabled" };
  // 模型之前还有确定性的记忆/草稿写入；取消检查必须覆盖这些副作用。
  if (opts.signal?.aborted) return cancelledDistillOutcome(opts.signal);
  let events: Awaited<ReturnType<typeof replay>>;
  try {
    events = await replay(opts.logPath);
  } catch (err) {
    // 「读不到自己的转录」与「本轮确实无可沉淀」是两回事：旧写法把 replay 失败折成
    // events=[] 再落 no_content，正违反本文件头自立的那条规矩（显式分型，不静默）。
    // 也必须在调模型之前退出——读不到历史时烧一次沉淀调用没有意义。
    return { kind: "failed", why: "读会话日志失败: " + (err instanceof Error ? err.message : String(err)) };
  }
  if (opts.signal?.aborted) return cancelledDistillOutcome(opts.signal);
  if (events.length === 0) return { kind: "no_content" }; // 会话确实为空：合法终态，不是失败
  // 失败轨迹引导（能力 6/10）：把失败聚成显式证据并入指令——回放本身不含注意力引导，
  // 模型不会自动盯着失败看；无失败时 digest 为空串，指令逐字不变（零行为回归）。
  const digest = failureDigestFromEvents(events);
  /* M6 教训落盘：放在调 provider **之前**——此刻事件已在手，写入不依赖任何模型判断，
     正是「不许凭空总结」要的那一支。放在之后的话，一轮 provider 异常（failed 结局）就会
     把已经算好的证据一起带走。失败不改变下面的结局（见 writeLessons 的取舍注释）。 */
  await writeLessons({ events, logPath: opts.logPath, workspace: opts.workspace, emit: opts.emit, signal: opts.signal });
  if (opts.signal?.aborted) return cancelledDistillOutcome(opts.signal);
  /* M7 睡眠巩固（CLS/突触稳态）：与 writeLessons 同一格的确定性收尾。顺序刻在两行注释里：
     ① 先 flushRecallHits——把本会话各轮 RECALL 攒下的命中落进强度账（巩固要在**最新账面**上衰减），
     巩固读的就是它；② 再对项目层与全局层各跑一次巩固（衰减、休眠、查重）。
     巩固失败**不改变结局**（同 writeLessons 的取舍），但必须出声（fail-visible）。
     单层失败不连累另一层：两层各自 try/catch。查重结果（若有）并入下面的沉淀指令——
     「合并重复」由模型经 remember op=replace 在原审批面下执行，本 pass 自己不写正文。 */
  await flushRecallHits().catch((err: unknown) => {
    void opts.emit({ type: "tool_result", callId: "", ok: false, output: "[memory] 强度账落账失败: " + (err instanceof Error ? err.message : String(err)) });
  });
  const consolidationNotes: { scope: "project" | "global"; report: ConsolidationReport }[] = [];
  for (const scope of ["project", "global"] as const) {
    if (opts.signal?.aborted) return cancelledDistillOutcome(opts.signal);
    try {
      const dir = scope === "project" ? await projectMemoryWriteDir(opts.workspace) : globalMemoryDir();
      consolidationNotes.push({ scope, report: await consolidateMemoryDir({ dir, nowISO: new Date().toISOString() }) });
    } catch (err) {
      await opts.emit({ type: "tool_result", callId: "", ok: false, output: "[memory] " + (scope === "project" ? "项目层" : "全局层") + "记忆巩固失败（其余收尾照常）: " + (err instanceof Error ? err.message : String(err)) });
    }
  }
  const dupDigest = consolidationDigest(consolidationNotes);
  if (opts.signal?.aborted) return cancelledDistillOutcome(opts.signal);
  /* 能力 10 的另一半（2026-10-05 接通）：失败轨迹 ⇒ 靶场草稿。此前 `renderDraft` 只有手工 CLI
     （`scripts/gym-draft.ts`，缺省 dry run + 要 `--apply`）会调，判卷/bench 跑完一片红而
     `fixtures/gym/drafts/` 恒为 0 条。放在 `writeLessons` 同一格：同样**不经模型**的确定性落盘，
     且此刻 events / digest / workspace 都已在手。跳过原因静默（成功轮与「工作区没有靶场」是绝大多数，
     每轮都 emit 会把事件流淹掉），只有真写失败才出声；这一跳挂了也不改下面的结局（同 writeLessons 的取舍）。 */
  try {
    const drafted = await writeDraftFromFailedSession({
      events, caseId: sessionOf(opts.logPath), digest, workspace: opts.workspace,
    });
    if (drafted.skipped === "write-error") {
      await opts.emit({ type: "tool_result", callId: "", ok: false, output: "[gym] 失败轨迹草稿写入失败: " + drafted.why });
    }
  } catch (err) {
    await opts.emit({ type: "tool_result", callId: "", ok: false, output: "[gym] 失败轨迹草稿异常: " + (err instanceof Error ? err.message : String(err)) });
  }
  if (opts.signal?.aborted) return cancelledDistillOutcome(opts.signal);
  if (isTrivialSession(events)) {
    await writeUserNotes({ events, workspace: opts.workspace, emit: opts.emit, signal: opts.signal });
    return { kind: "no_content" };
  }
  // 两份「条子」（失败轨迹 + 巩固查重）都空 ⇒ 指令逐字回到 DISTILL_INSTRUCTION（零注入回归）。
  const lead = [digest, dupDigest].filter((s) => s.length > 0).join("\n\n");
  const instruction = lead.length > 0 ? lead + "\n\n" + DISTILL_INSTRUCTION : DISTILL_INSTRUCTION;
  /* 真 session provider 以事件日志为唯一事实源（`stream(_messages,_tools)` 明确忽略入参），
   * 所以「只在内存塞一条指令」是发不出去的——那正是本模块长期存在的缺口（见 DistillOptions
   * 上 `providerFor` 的注释）。`providerFor` 在场时按**已算好的指令**现建 provider：
   * 指令经 `ephemeralUserTurn` 进请求**末尾**（前缀缓存靠前面逐字不动才命中，
   * 且它不进日志——落日志会让下一轮 context 投影把它当用户发言重放）。 */
  const provider = opts.providerFor !== undefined ? opts.providerFor(instruction) : opts.provider;
  if (provider === undefined) {
    await writeUserNotes({ events, workspace: opts.workspace, emit: opts.emit, signal: opts.signal });
    return { kind: "failed", why: "缺少沉淀轮 provider（既未提供 providerFor，也未提供 provider）" };
  }
  /* 保留给脚本化 provider 的旧路径：那份 messages 数组对真 provider 无效，但
   * 对直接 yield 预设输出的脚本 provider 仍是它读的东西（tests/distill.test.ts 走这条）。 */
  const messages: ProviderMessage[] = [...projectContext(events), { role: "user", content: instruction }];
  let asks = 0;
  let writes = 0;
  let sawRemember = false;
  /** 全局层合并审批缓存：整轮全局写入只问一次（防审批疲劳）；项目层不经过审批（分层免批）。 */
  let globalApproval: boolean | null = null;
  const ctx: ToolContext = { workspace: opts.workspace, signal: opts.signal };
  try {
    opts.signal?.throwIfAborted();
    for await (const out of provider.stream(messages, [], { signal: opts.signal })) {
      // 2026-10-07 用户实测：沉淀轮的**正文**原来原样进了主流 —— 模型按指令回一句「无」，
      // 于是每轮回答后面都多挂一条「无」，看起来像模型突然说了句莫名其妙的话。
      // 这一轮是**收尾记账**（指令经 ephemeralUserTurn 进请求，本身不进日志），不是答给用户的话：
      //   · usage 照旧 emit —— 花掉的 token 必须记账（token 面板 / 成本闸都读它）；
      //   · 正文不再 emit —— 它真正有内容的产物是 remember 调用（下面照旧 emit，走审批）。
      if (out.type === "usage") {
        // 已收到的用量先记账；取消后随即关闭流，不再拉取下一笔输出。
        await opts.emit(out as AgentEvent);
        opts.signal?.throwIfAborted();
        continue;
      }
      opts.signal?.throwIfAborted();
      if (out.type === "assistant_delta" || out.type === "assistant_message") {
        continue;
      }
      if (out.type !== "tool_call") continue;
      if (out.name !== "remember") {
        // 白名单挡下的调用**不落事件**（2026-10-20 修，理由见 DISTILL_GATE 上方那段）：
        // 没有配对的 tool_call，落成无主 tool_result 会与同 callId 的真实结果合并。
        opts.signal?.throwIfAborted();
        continue;
      }
      sawRemember = true;
      await opts.emit({ type: "tool_call", id: out.id, name: out.name, args: out.args });
      // 分层（第十一遍裁决）：项目层免批直写；全局层过合并审批（ask 缓存，一轮至多一张卡）。
      const isGlobal = out.args.scope === "global";
      let approved = true;
      let gate: Pick<GateMeta, "layer" | "verdict"> | undefined = isGlobal ? undefined : DISTILL_GATE.auto;
      try {
        if (isGlobal) {
          if (globalApproval === null) {
            opts.signal?.throwIfAborted();
            asks += 1;
            globalApproval = opts.mergedApproval ? await opts.mergedApproval() : false;
          }
          approved = globalApproval;
          gate = approved ? DISTILL_GATE.approved : DISTILL_GATE.unapproved;
        }
        opts.signal?.throwIfAborted();
      } catch (err) {
        // 调用已经落盘；取消或审批异常也必须有配对回执，未知的审批状态不盖章。
        const why = err instanceof Error ? err.message : String(err);
        const prefix = opts.signal?.aborted ? "[cancelled]" : "[distill]";
        await opts.emit({ type: "tool_result", callId: out.id, ok: false, output: prefix + " remember 没有执行: " + why, ...(gate ? { gate } : {}) });
        throw err;
      }
      if (!approved) {
        await opts.emit({ type: "tool_result", callId: out.id, ok: false, output: "[permission denied] remember 会话结束自动沉淀：全局记忆写入未获批准（合并审批一次，本轮全局写入全部拒绝；项目层不在此列）", gate: DISTILL_GATE.unapproved });
        opts.signal?.throwIfAborted();
        continue;
      }
      try {
        const effective = downgradeUnsafeRememberReplace(out.args);
        const r = await opts.rememberTool.run(effective.args, ctx);
        if (r.ok) writes += 1;
        const output = effective.downgraded
          ? "[distill] replace 缺 old_content（沉淀轮读不到主题正文），已按 append 追加，未覆盖旧内容。\n" + r.output
          : r.output;
        await opts.emit({ type: "tool_result", callId: out.id, ok: r.ok, output, gate });
      } catch (err) {
        await opts.emit({ type: "tool_result", callId: out.id, ok: false, output: err instanceof Error ? err.message : String(err), gate });
      }
      // 回执落盘后再收束取消，保留已完成写入的真实结果。
      opts.signal?.throwIfAborted();
    }
    // 最后一次 next() 也可能在取消时正常返回 done。
    opts.signal?.throwIfAborted();
  } catch (err) {
    await writeUserNotes({ events, workspace: opts.workspace, emit: opts.emit, signal: opts.signal });
    return { kind: "failed", why: err instanceof Error ? err.message : String(err) };
  }
  // 用户原话沉淀放在沉淀轮之后：主轮和收尾轮必须共用同一份系统前缀，下一轮再注入。
  await writeUserNotes({ events, workspace: opts.workspace, emit: opts.emit, signal: opts.signal });
  if (opts.signal?.aborted) return cancelledDistillOutcome(opts.signal);
  if (sawRemember && writes > 0) return { kind: "saved", writes, asks };
  return { kind: "no_content" };
}
