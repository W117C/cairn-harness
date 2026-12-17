// 回放侧的**面漂移报告**（`cairn --replay` 的审计面）。
//
// 为什么单独立一层：动态加载的全部风险集中在「同一份日志，今天重放却是另一套行为」。
// 写侧（`runtime-face-store`）保证每次 run 起点都记下面；读侧必须有一处**真的去看**，
// 否则「记了面」只是给日志增重，审计能力等于没发货（本仓点名的「存在 ≠ 接线」）。
//
// 口径（宁可少报，不可乱报）：
//  - **不重算工具面**。回放时没有当时的插件运行时、没有 CLI 的 omitTools、没有 Bot 白名单，
//    重算出来的名字清单必然与当时不同 ⇒ 那是**回放器的局限**，不是「用户换了工具」。
//    工具面的漂移只能由「同一台机器上、同一份装配参数」的真实对比来报，这里不猜。
//  - **只报能确证的**：应用版本、事件协议版本、以及调用方显式给出的「当前配置面」。
//  - 不判好坏：工具变多可能是装了插件，但审计面必须看得见。
//
// 纯函数、零 IO：事件流由调用方读好递进来（回放路径已经读过了，不重复读盘）。
import { diffRuntimeFaces, runtimeFaceFromEvents, type RuntimeFaceDrift, type RuntimeFaceStamp } from "./runtime-face";
import { KERNEL_PROFILE_REASON_LABELS } from "./kernel-profile";

/** 回放时能拿到的「当前面」。缺席的字段表示**这一类比较做不了**，不是「没变化」。 */
export interface CurrentFaceForReplay {
  appVersion: string;
  protocolVersion: number;
  /** 当前配置面。缺席 = 不比较配置（例如没有可读的 settings 时）。 */
  settings?: Readonly<Record<string, string>>;
}

export type FaceReport =
  | { kind: "absent"; note: string }
  | { kind: "bad"; detail: string; eventId: number }
  | {
      kind: "ok";
      eventId: number;
      drifts: RuntimeFaceDrift[];
      kernelProfileLine: string | null;
      /** 插件装载失败的那一轮：清单为空是「降级」而不是「本来没有」。缺席 = 旧日志没记。 */
      pluginBroken: boolean;
      /** 模块包账本读不动的那一轮：本轮跳过装载，不是「没有模块包」。缺席 = 旧日志没记。 */
      bundleBroken: boolean;
      /** 盘上有但没进面的模块包（拒载/失败）。空数组 = 没记或都进面了。 */
      bundleSkipped: string[];
      /** 本轮连不上的 MCP server（只记名字）。空数组 = 都连上了。 */
      mcpFailed: string[];
      /** 内容包账本读不动（本轮跳过注入）。 */
      contentPackBroken: boolean;
      /** 盘上有、但没注入的内容包。 */
      contentPacksSkipped: string[];
    };

/** 对比「日志里最后一次记的面」与「当前面」。 */
export function faceReportFromEvents(
  events: readonly { type: string }[],
  current: CurrentFaceForReplay,
): FaceReport {
  const logged = runtimeFaceFromEvents(events);
  if (logged.kind === "absent") {
    return {
      kind: "absent",
      note: "这条会话没有记运行时面（本版本之前的日志，或那次 run 没拿到 sessionId）——无法判断当时按哪张面跑",
    };
  }
  if (logged.kind === "bad") return { kind: "bad", detail: logged.detail, eventId: logged.eventId };
  // 只把**能确证**的字段交给 diff：工具面/插件面用日志原值填回去（于是恒等、不产生漂移），
  // 这样 diffRuntimeFaces 的其余判据（版本/协议/配置）照常工作，而不会被假的「工具变了」污染。
  const currentFace: RuntimeFaceStamp = {
    ...logged.face,
    appVersion: current.appVersion,
    protocolVersion: current.protocolVersion,
    ...(current.settings !== undefined ? { settings: { ...current.settings }, settingsFace: logged.face.settingsFace } : {}),
  };
  if (current.settings !== undefined && !sameRecord(current.settings, logged.face.settings)) {
    // settingsFace 是内容哈希：内容变了必须让 diff 看见，否则它只比哈希不比键，报不出「哪个键」。
    currentFace.settingsFace = "changed";
  }
  return {
    kind: "ok",
    eventId: logged.eventId,
    drifts: diffRuntimeFaces(logged.face, currentFace),
    kernelProfileLine: kernelProfileLineOf(logged.face),
    pluginBroken: logged.face.pluginState === "broken",
    bundleBroken: logged.face.bundleState === "broken",
    bundleSkipped: logged.face.bundleSkipped ?? [],
    mcpFailed: logged.face.mcpFailed ?? [],
    contentPackBroken: logged.face.contentPackState === "broken",
    contentPacksSkipped: logged.face.contentPacksSkipped ?? [],
  };
}

/** 档位 + 选档依据的一行人读。档位缺席（旧日志）= null（不编）；依据缺席只报档位。
 *  依据按 id 翻成人话（与桌面检查器同一张表）；不认识的 id 原样显示——不猜、不吞。 */
function kernelProfileLineOf(face: RuntimeFaceStamp): string | null {
  const id = face.settings.kernelProfile;
  if (id === undefined) return null;
  const steps = face.settings.kernelMaxSteps;
  const head = "  内核档位：" + id + (steps === undefined ? "" : "（步数上限 " + steps + "）");
  if (face.kernelReason === undefined) return head;
  const label = (KERNEL_PROFILE_REASON_LABELS as Readonly<Record<string, string>>)[face.kernelReason] ?? face.kernelReason;
  return head + " · 依据：" + label;
}

function sameRecord(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}

/** 人读的一段报告。**没有漂移也要出声**：静默等于「没查」，而审计最忌看不出查没查。 */
export function formatFaceReport(r: FaceReport, current: CurrentFaceForReplay): string {
  const head = "[cairn] 运行时面（这一轮按哪张面跑）";
  if (r.kind === "absent") return head + "：未记录 —— " + r.note;
  if (r.kind === "bad") return head + "：第 " + String(r.eventId) + " 行的印章读不动（" + r.detail + "）——无法判断当时的工具/插件/配置面";
  // 档位与选档依据单独一行：回放时最常问的就是「当时为什么用这套预算」。
  // 依据缺席（旧日志）就不编——不打印半句话，也不折成 auto。
  const profile = r.kind === "ok" ? r.kernelProfileLine : null;
  const pluginLine = r.kind === "ok" && r.pluginBroken
    ? "  插件面：装载失败（本轮零插件降级）——空清单不是「本来没有插件」"
    : null;
  const bundleLine = r.kind === "ok" && r.bundleBroken
    ? "  模块包面：账本读不动（本轮跳过装载）——不是「没有模块包」"
    : r.kind === "ok" && r.bundleSkipped.length > 0
      ? "  模块包面：盘上有但没进模型面 —— " + r.bundleSkipped.join("、")
      : null;
  const mcpLine = r.kind === "ok" && r.mcpFailed.length > 0
    ? "  MCP：连不上 —— " + r.mcpFailed.join("、") + "（这批工具不在本轮模型面里）"
    : null;
  const contentPackLine = r.kind === "ok" && r.contentPackBroken
    ? "  内容包：账本读不动（本轮跳过注入）——系统提示词少一块，不是「没有内容包」"
    : r.kind === "ok" && r.contentPacksSkipped.length > 0
      ? "  内容包：盘上有但没注入 —— " + r.contentPacksSkipped.join("、")
      : null;
  const tail = "（对照：应用 " + current.appVersion + " · 协议 " + String(current.protocolVersion) +
    (current.settings === undefined ? " · 配置面未对照" : " · 配置面已对照") + "）";
  const notes = [profile, pluginLine, bundleLine, mcpLine, contentPackLine].filter((x): x is string => x !== null);
  const noteBlock = notes.length === 0 ? "" : "\n" + notes.join("\n");
  if (r.drifts.length === 0) return head + "：与当前一致" + noteBlock + "\n" + tail;
  return head + "：**与当前不一致**（只报差异，不判好坏）\n" +
    r.drifts.map((d) => "  · [" + d.face + "] " + d.detail).join("\n") +
    noteBlock + "\n" + tail;
}
