// 运行时面的**采集与持久化**（`src/agent/runtime-face.ts` 的 IO 侧）。
//
// 存哪、为什么存两处：
//  - **事件流**（权威）：每次 run 起点追加一条 `session_meta_update.runtimeFace`。它随日志一起
//    重放、分叉、压缩，是「这一轮按哪张面跑」的唯一可审计凭据。用 `session_meta_update` 而不是
//    再写一条 `session_meta`：后者会破坏「首行 = 会话身份」的读侧假设（`evolve/assignment-store.ts`
//    已经踩过一次）；控制记录则天然不进消息历史（`events/projection.ts` 的 `effectiveEvents` 会摘掉）。
//  - **sidecar**（便捷）：`<sessionId>.json` 只留最后一张面，供「不读整份日志就想知道最新面」的
//    面板/诊断用。它是**派生视图**，与事件流不一致时以事件流为准。
//
// 这与 `assignment-store` 同族：装配缝写入、审计缝读取，不改消息历史、不新增事件类型。
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic-write";
import { isRecord } from "../is-record";
import {
  buildRuntimeFace,
  parseRuntimeFaceStamp,
  type RuntimeFaceInput,
  type RuntimeFaceStamp,
} from "../agent/runtime-face";
import { kernelProfileFace, type KernelProfile } from "../agent/kernel-profile";
import type { AppSettings } from "./settings";

/** sidecar 目录（相对 workspace）：与会话日志分开，避免被会话列表当会话扫到。 */
export const RUNTIME_FACE_DIR = ".agent/runtime-faces";

export function runtimeFaceDirFor(workspace: string): string {
  return join(workspace, RUNTIME_FACE_DIR);
}

/** 会话 id 是文件名主体：调用方必须先过 `isSessionId`（这里只做最小兜底，不重复实现那套闸）。 */
export function runtimeFacePathFor(workspace: string, sessionId: string): string {
  if (sessionId.length === 0 || sessionId.includes("/") || sessionId.includes("\\") || sessionId.includes("\u0000")) {
    throw new Error("runtime-face: 非法 sessionId");
  }
  return join(runtimeFaceDirFor(workspace), sessionId + ".json");
}

/** sidecar 的落盘形状（带版本号：将来加字段时读侧能分辨「旧档」与「坏档」）。 */
export interface RuntimeFaceFile {
  v: 1;
  sessionId: string;
  /** 写入时刻（毫秒）。**只供观测**：不参与指纹、不参与任何判定。 */
  ts: number;
  face: RuntimeFaceStamp;
}

export function buildRuntimeFaceFile(sessionId: string, input: RuntimeFaceInput, ts: number): RuntimeFaceFile {
  return { v: 1, sessionId, ts, face: buildRuntimeFace(input) };
}

/** 「配置面」的口径：**只放会影响模型面 / 权限面 / 花钱行为的键**。
 *
 *  为什么单独成函数：run 侧写面、回放侧读面要用**同一份**口径。两处各手写一份的话，
 *  加一个配置键只改一处，回放就会把「这一键变了」静默漏掉——正是本仓反复点名的缺陷形状。
 *
 *  不放的键（刻意）：主题、语言、布局、引导标记、更新源——它们不影响模型看到什么、能做什么、
 *  花多少钱。把它们放进来只会让漂移报告充满噪声，掩盖真正的行为差异。 */
export function runtimeFaceSettingsOf(
  s: Pick<AppSettings,
    | "provider" | "model" | "mode" | "safeMode" | "subagentTools" | "autoVerify"
    | "actionFusion" | "routingBandit" | "routingCascade" | "impactAnalysis" | "webAutoApprove">,
  profile: KernelProfile,
  /** 本次 run **实际拨号**的那一家/那一档。设置里写的是「偏好」，不是「实际」：
   *  CLI `--provider/--model`、环境变量、自进化「便宜档偏置」都能把实际选择改掉。
   *  审计要的是「这一轮到底发给了谁」，所以实际值必须覆盖偏好值——否则回放会看到一份
   *  「设置说 A、其实发给了 B」的假面。缺席 = 调用方拿不到实际选择（只记偏好，不猜）。 */
  effective?: {
    provider?: string;
    model?: string;
    /** 本轮实际生效的权限档（CLI `--mode` 覆盖设置；不覆盖的话审计会把「实际是 auto」记成「default」）。 */
    mode?: string;
    autoVerify?: boolean;
    /** 本轮**实际生效**的返修开关。档位表只写「想开什么」，CLI 旗标/质量模式/用户设置
     *  在装配处合成后才算数；审计要记后者，否则面与 loop 会分叉（ADR 0010）。 */
    autoVerifyRepair?: boolean;
    deliveryRepair?: boolean;
    /** 质量模式：它换工具面、强制绿验、改思考策略，是**整轮行为**的一级开关。
     *  不记它，回放就分不出「同一档位、同一工具数，但这一轮是质量模式」的两次 run。 */
    quality?: boolean;
    /** 本轮**实际生效**的压缩触发线：质量档 / 自进化「提前压缩」都能压过档位表。
     *  面记档位表原文会把「实际 0.7」读成「0.9」，回放据此解释上下文预算就会错。 */
    compactionRatio?: number;
    /** 本轮**实际生效**的联网免批：host 设置可能写着 true，而工作区来源的会话
     *  （`networkPolicyForRun`）一律 fail-closed 折成 false。面记原始设置会把「其实没免批」
     *  读成「免批了」——这是权限面，比成本读数更该如实。 */
    webAutoApprove?: boolean;
    safeMode?: string;
    /** SOLPI 优化开关（请求计量 / 观察包 / 证据回执 / 经济压缩）。它们改上下文注入与
     *  `obs_recall` 工具面，属于「模型看到什么、能做什么」——面里不记，回放就分不出
     *  同一份设置下开了优化与没开的两轮。 */
    solpi?: { requestMetering: boolean; observationPack: boolean; evidenceReceipts: boolean; economicCompaction: boolean };
    /** `remember` 工具挂不挂（autoMemory 关 ⇒ 摘）：改的是模型可见工具面。 */
    autoMemory?: boolean;
    /** 写侧 prompt 缓存断点：改的是请求体字节（Anthropic cache_control）。 */
    promptCache?: boolean;
    /** 会话成本闸（0 = 不接闸）。面本来就要回答「这一轮花多少钱、被什么闸着」，
     *  预算上限变了却看不出来，回放就无法解释「为什么这轮在 $2 停住」。 */
    maxBudgetUsd?: number;
    actionFusion?: boolean;
    routingBandit?: boolean;
    routingCascade?: boolean;
    /** plan 模式（未批准方案即禁写）。它是**写入门**：开了这一轮模型改不了盘，
     *  面里不记，回放就分不出「同一工具面、但这一轮根本不能写」。 */
    planRequired?: boolean;
    /** 用户全局指令（每轮拼进系统提示词）。**只记指纹与字符数**：
     *  正文可能含私有内容，进日志等于把它复制到每份会话；但「换了一份指令」必须看得见。 */
    customInstructions?: { sha256: string; chars: number };
    /** 用户**显式**指定的思考档（`req.thinking`）。它压过内核档位与模型缺省，直接改请求体；
     *  面里不记的话，「同一档位、同一工具面」的两次 run 分不出一次是 high、一次是用户关掉的。 */
    thinkingExplicit?: string;
  },
  /** 这一轮**实际生效**的档位思考档（夹到模型能力内、且用户没有显式档时才有值）。
   *  缺席 = 档位没给思考档，或用户显式档接管了 ⇒ 面里保持档位表的原始读数。
   *  为什么要覆盖：审计面必须记「实发了什么」，不是「档位表想发什么」——两者在
   *  「模型只收 low/medium 而档位写 high」时会分叉，正是 ADR 0010 要防的那类失真。 */
  kernelThinkingEffective?: string,
): Record<string, string | number | boolean> {
  return {
    provider: effective?.provider ?? s.provider,
    model: effective?.model ?? s.model,
    mode: effective?.mode ?? s.mode,
    safeMode: effective?.safeMode ?? s.safeMode,
    subagentTools: s.subagentTools,
    autoVerify: effective?.autoVerify ?? s.autoVerify,
    actionFusion: effective?.actionFusion ?? s.actionFusion,
    routingBandit: effective?.routingBandit ?? s.routingBandit,
    routingCascade: effective?.routingCascade ?? s.routingCascade,
    impactAnalysis: s.impactAnalysis,
    webAutoApprove: effective?.webAutoApprove ?? s.webAutoApprove,
    ...(effective?.autoMemory !== undefined ? { autoMemory: effective.autoMemory } : {}),
    ...(effective?.promptCache !== undefined ? { promptCache: effective.promptCache } : {}),
    ...(effective?.maxBudgetUsd !== undefined ? { maxBudgetUsd: effective.maxBudgetUsd } : {}),
    ...(effective?.solpi !== undefined
      ? {
          solpiRequestMetering: effective.solpi.requestMetering,
          solpiObservationPack: effective.solpi.observationPack,
          solpiEvidenceReceipts: effective.solpi.evidenceReceipts,
          solpiEconomicCompaction: effective.solpi.economicCompaction,
        }
      : {}),
    ...(effective?.quality !== undefined ? { quality: effective.quality } : {}),
    ...(effective?.planRequired !== undefined ? { planRequired: effective.planRequired } : {}),
    ...(effective?.thinkingExplicit !== undefined ? { thinkingExplicit: effective.thinkingExplicit } : {}),
    ...(effective?.customInstructions !== undefined
      ? {
          customInstructionsSha256: effective.customInstructions.sha256,
          customInstructionsChars: effective.customInstructions.chars,
        }
      : {}),
    ...kernelProfileFace(profile),
    ...(effective?.compactionRatio !== undefined ? { kernelCompactionRatio: effective.compactionRatio } : {}),
    ...(effective?.autoVerifyRepair !== undefined ? { kernelAutoVerifyRepair: effective.autoVerifyRepair } : {}),
    ...(effective?.deliveryRepair !== undefined ? { kernelDeliveryRepair: effective.deliveryRepair } : {}),
    ...(kernelThinkingEffective !== undefined ? { kernelThinking: kernelThinkingEffective } : {}),
  };
}

/** 写入（原子覆盖）。同会话多次 run 以最后一次为准——审计要的是「这个会话最后按哪张面跑」。 */
export async function writeRuntimeFaceFile(workspace: string, file: RuntimeFaceFile): Promise<void> {
  const path = runtimeFacePathFor(workspace, file.sessionId);
  await writeFileAtomic(path, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
}

/** 读取结果三态：「没有」「好」「读不动」。**不把「没有」折成「空面」**——
 *  那会让旧会话在漂移报告里凭空多出一堆差异。 */
export type RuntimeFaceRead =
  | { kind: "absent" }
  | { kind: "ok"; file: RuntimeFaceFile }
  | { kind: "broken"; detail: string };

export async function readRuntimeFaceFile(workspace: string, sessionId: string): Promise<RuntimeFaceRead> {
  let raw: string;
  try {
    raw = await readFile(runtimeFacePathFor(workspace, sessionId), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    return { kind: "broken", detail: err instanceof Error ? err.message : String(err) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return { kind: "broken", detail: "JSON 解析失败" };
  }
  if (!isRecord(parsed)) return { kind: "broken", detail: "顶层不是对象" };
  if (parsed.v !== 1) return { kind: "broken", detail: "未知版本 " + String(parsed.v) };
  if (typeof parsed.sessionId !== "string" || parsed.sessionId !== sessionId) {
    return { kind: "broken", detail: "sessionId 与文件名不符" };
  }
  if (typeof parsed.ts !== "number" || !Number.isFinite(parsed.ts)) return { kind: "broken", detail: "ts 非法" };
  const face = parseRuntimeFaceStamp(parsed.face);
  if (face === null) return { kind: "broken", detail: "face 形状非法" };
  return { kind: "ok", file: { v: 1, sessionId, ts: parsed.ts, face } };
}
