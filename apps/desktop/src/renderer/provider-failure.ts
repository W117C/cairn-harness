// 「模型没配好 / 没配齐」→ 错误条载荷（纯投影，2026-12-03 任务 D）。
//
// 缺陷本体（业主原话 + 真机截图）：
//   「整块红底红字，内容是 provider=custom 未配置 API key（CUSTOM_API_KEY 缺失）：真实模型通道不可用……，
//    有环境变量名、provider、demo、"通道"这些内部词，只有关闭按钮，没有可点的操作。」
// 三处毛病：
//   ① 配置缺一步被渲染成「运行时炸了」：整块红底红字，红得像是这一轮跑坏了；
//   ② 内部词占了正文：`provider=`、环境变量名、「通道」——用户要认的不是这些；
//   ③ 只有关闭按钮：用户读完了仍然不知道下一步点哪儿。
//
// 改法与 ErrorStrip 的结构化形态同源（字段而不是拼接）：
//   tone=warning（琥珀 + 左侧细色条）、title 一句人话、body 一行说明「消息没有发出」、
//   actions 两个真按钮（去配置 / 切换到演示）、detail 收技术原文。
//
// 这里的每个函数都是纯函数：给事实，出载荷。判卷直接比对字段，不渲染也能钉住。
import type { ProviderCustomListBroken, ProviderInfo, RunResponse } from "../../../../src/main/ipc-protocol";
import type { SurfaceError } from "./surface-error";
import { STR } from "./strings";

/** provider id → 用户认得的名字（标签来自主进程的已知家清单；查不到就用 id 本身）。 */
export function providerDisplayName(provider: string | undefined, providerInfo: ProviderInfo | null | undefined): string {
  // 读模型缺字段（`providerInfo` 只有半份、或加载期占位）时，别把 `undefined` 印进人话：
  // 「当前供应商 undefined 缺少密钥」比不指名更让人困惑——那是内部值漏到了句子中间。
  if (typeof provider !== "string" || provider.trim() === "") return STR.providerFailure.unknownProvider;
  // 半份读模型（缺 `providers` 数组）也要能活：这里抛错会把整棵渲染树带下来（画廊实测 root chars 0），
  // 而它要做的只是把一个名字变成另一个名字。
  const known = providerInfo?.providers?.find((p) => p.id === provider);
  if (known !== undefined && known.label.trim() !== "") return known.label;
  if (providerInfo !== null && providerInfo !== undefined && providerInfo.kind === provider && providerInfo.provider.trim() !== "") {
    return providerInfo.provider;
  }
  return provider;
}

/** 配置类失败的两个按钮：就是「下一步」，所以是真的会做事的按钮，不是说明文字。 */
const CONFIG_ACTIONS = ["open-provider-settings", "switch-to-demo"] as const;

/** 缺密钥（发送前预检，或主进程回来的结构化失败）。 */
export function providerKeyMissingError(input: {
  provider: string;
  providerInfo: ProviderInfo | null | undefined;
  /** 技术原文（主进程那句 error，或预检时自己拼的事实）。只进「查看详情」。 */
  detail?: string;
}): SurfaceError {
  const error: SurfaceError = {
    tone: "warning",
    title: STR.providerFailure.missingKeyTitle,
    body: STR.providerFailure.missingKeyBody.replace("{provider}", providerDisplayName(input.provider, input.providerInfo)),
    actions: [...CONFIG_ACTIONS],
    detail: input.detail ?? STR.providerFailure.detailKeyMissing.replace("{provider}", input.provider),
  };
  return error;
}

/** 选择解不开（`ProviderInfo.selectionIssue`）：清单还在，但这一次的选择读不出来。 */
export function providerSelectionBrokenError(input: {
  provider: string;
  reason: string;
  providerInfo: ProviderInfo | null | undefined;
}): SurfaceError {
  return {
    tone: "warning",
    title: STR.providerFailure.selectionBrokenTitle,
    body: STR.providerFailure.selectionBrokenBody.replace("{provider}", providerDisplayName(input.provider, input.providerInfo)),
    actions: [...CONFIG_ACTIONS],
    detail: input.reason,
  };
}

/** 空屏/输入区上那句常驻提示（原 `ProviderBanner` 的唯一职责，已合并进错误条：
 *  两份「没配模型」的提示并排出现，用户得先分辨它们是不是同一件事）。 */
export function providerNotConfiguredNotice(providerInfo: ProviderInfo): SurfaceError {
  if (providerInfo.selectionIssue !== undefined) {
    return providerSelectionBrokenError({
      provider: providerInfo.selectionIssue.provider,
      reason: providerInfo.selectionIssue.reason,
      providerInfo,
    });
  }
  return providerKeyMissingError({ provider: providerInfo.kind, providerInfo });
}

/** 工作区 `.agent/providers.json` 在但不可用（2026-12-04 业主裁决）。
 *
 *  broken 不是 absent：文件确实存在、用户也确实以为配上了，只是读不出来/校验不过。
 *  这里把 path 放在正文、原始 message 放在依据行，动作是「打开供应商设置」；
 *  语气是 warning（配置还差一步），不自动消失，但可关闭——关闭只作用于该工作区。
 *  发送不被拦截：自定义供应商这一路不可用，其他通道照常工作。 */
export function customProvidersBrokenNotice(broken: ProviderCustomListBroken): SurfaceError {
  return {
    tone: "warning",
    title: STR.providerFailure.customConfigBrokenTitle,
    body: STR.providerFailure.customConfigBrokenBody.replace("{path}", broken.path),
    reasons: [broken.message],
    next: STR.providerFailure.customConfigBrokenNext,
    actions: ["open-custom-provider-settings"],
  };
}

/** 发送预检：**现在这一发**能不能出去。`null` = 放行。
 *
 *  三条边界（每条都是「不拿不知道冒充坏了」的一格）：
 *   · `providerInfo === null`（还没读到 / 读失败）⇒ **放行**。未知不是证据；拦了就是把
 *     「界面还没拿到目录」当成「你没配 key」，用户会看到一个他解决不了的错误。
 *   · `kind === "demo"` ⇒ 放行。demo 本来就不需要 key（`keyConfigured` 对它是 false，
 *     但那个 false 的意思是「不需要」，不是「缺了」）。
 *   · `selectionIssue` ⇒ 拦住。选择解不开时主进程一定会拒掉这一发，而它连「缺哪把 key」
 *     都说不出来——先在这里说清楚，别让用户白等一轮。
 *
 *  只用在**首页首发（还没有会话）**那条路上：已有会话可能带着自己的模型（sidecar），
 *  全局 providerInfo 未必描述得了它——那种情况由主进程回来的结构化失败负责（同一个载荷）。 */
export function sendBlockedError(providerInfo: ProviderInfo | null | undefined): SurfaceError | null {
  if (providerInfo === null || providerInfo === undefined) return null;
  if (providerInfo.selectionIssue !== undefined) return providerNotConfiguredNotice(providerInfo);
  if (providerInfo.kind === "demo" || providerInfo.keyConfigured) return null;
  return providerNotConfiguredNotice(providerInfo);
}

/** 一次 run 的失败 → 错误条载荷。
 *
 *  `null` ＝没有结构化信息：调用方按「运行时失败」（红色 + 原 `error`）渲染，**不猜**。
 *  也就是说：**不靠字符串前缀识别**，主进程没给 `failure` 就当运行期失败——
 *  那是宁可红一下，也不假装自己认得出「这是配置问题」。 */
export function runFailureError(res: Pick<RunResponse, "error" | "failure">, providerInfo: ProviderInfo | null | undefined): SurfaceError | null {
  const failure = res.failure;
  if (failure === undefined) return null;
  switch (failure.kind) {
    case "provider-key-missing": {
      // 详情 = 主进程那句技术原文（环境变量名在那里）+ 一行可核对的事实。
      const fact = STR.providerFailure.detailKeyMissing.replace("{provider}", failure.provider);
      const detail = res.error === undefined ? `${fact}（${failure.envName}）` : `${res.error}\n${fact}（${failure.envName}）`;
      return providerKeyMissingError({ provider: failure.provider, providerInfo, detail });
    }
    default:
      // 未来新增的 kind：这个版本的渲染层不认识 ⇒ 当「没有结构化信息」处理（按原串渲染）。
      return null;
  }
}
