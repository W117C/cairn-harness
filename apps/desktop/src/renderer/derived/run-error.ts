// 运行失败的人话转义（2026-12-07 业主抓到「fetch failed」裸奔上屏）。
//
// 契约：`RunErrorEvent` 的注释写着「失败原因原文（provider / 网络 / 额度 / 解析）。
// **渲染侧负责转义**」。但渲染侧从来没实现——`stream.ts` 直接 `text: e.message` 透传，
// 于是 Node undici 的 `fetch failed`、provider 的 `请求失败 HTTP 500: {...}` 原样上屏。
//
// 业主 2026-12-02 定的规则：**人话 + 可展开的技术详情**，不得裸露 remote method 报错原文。
//
// 为什么转义放渲染层而不是主进程：旧日志已经落盘了原文，改主进程救不了它们；
// 而落流的是**原文**（审计与排查要它逐字保真），人话是**显示时**才选的词。
//
// 纯函数、无 IO、无时钟 ⇒ 可判卷。

/** 转义后的错误面：一句人话 + 可选的技术原文（收进「详情」折叠）。 */
export interface RunErrorView {
  /** 一句中文人话：发生了什么、用户该怎么办。 */
  title: string;
  /** 技术原文；null = 没有人话可覆盖的未知串，原样显示（并标出它不是人话）。 */
  detail: string | null;
  /** 归类（判卷与统计用）。 */
  kind: RunErrorKind;
}

export type RunErrorKind = "network" | "auth" | "quota" | "rate" | "server" | "timeout" | "config" | "protocol" | "unknown";

/** 归类规则按**先具体后宽泛**排序：命中第一条即返回。 */
const RULES: readonly { kind: RunErrorKind; test: RegExp; title: string }[] = [
  // ── 网络层（undici / Node fetch 的原文）────────────────────────────────
  { kind: "network", test: /\bfetch failed\b/i, title: "连不上模型服务：网络不通，或服务地址填错了。" },
  { kind: "network", test: /\b(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\b/, title: "连不上模型服务：网络不通，或服务地址填错了。" },
  { kind: "network", test: /\b(ECONNRESET|EPIPE|socket hang up|UND_ERR_SOCKET)\b/i, title: "与模型服务的连接中途断开了。" },
  { kind: "network", test: /\b(UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_HAS_EXPIRED|DEPTH_ZERO_SELF_SIGNED_CERT|ERR_TLS_CERT_ALTNAME_INVALID)\b/, title: "模型服务的证书校验不过（自签名或证书过期）。" },
  // ── 认证 / 额度 / 限流（HTTP 状态）────────────────────────────────────
  { kind: "auth", test: /HTTP 401|\b(invalid[_ ]api[_ ]key|authentication[_ ]error|unauthorized)\b/i, title: "模型服务的密钥无效或已失效——去设置里检查密钥。" },
  { kind: "auth", test: /HTTP 403|\b(permission[_ ]error|forbidden)\b/i, title: "这把密钥没有访问该模型的权限。" },
  { kind: "quota", test: /HTTP 402|\b(insufficient[_ ]quota|billing|credit balance|payment required)\b/i, title: "账户额度用完了，或该模型需要先开通计费。" },
  { kind: "rate", test: /HTTP 429|\b(rate[_ ]limit|too many requests|overloaded)\b/i, title: "请求太频繁被限流了——稍等片刻再试。" },
  // ── 服务端 / 超时 ─────────────────────────────────────────────────────
  { kind: "server", test: /HTTP 5\d\d|\b(internal[_ ]server[_ ]error|api[_ ]error|bad gateway|service unavailable)\b/i, title: "模型服务自己出错了（不是你的问题）——稍后重试。" },
  { kind: "timeout", test: /停滞超时|超时：\s*\d+\s*ms\s*内未完成|\b(ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|timeout)\b/i, title: "模型服务响应太慢，已超时中止。" },
  // ── 本机配置 ─────────────────────────────────────────────────────────
  { kind: "config", test: /未设置（key 只从环境变量读取|API key 环境变量 .* 未设置/, title: "还没配置模型密钥——去设置里填上。" },
  { kind: "config", test: /body 超上限/, title: "这次请求的内容太大，超过了服务允许的上限。" },
  // ── 协议 / 形状 ───────────────────────────────────────────────────────
  { kind: "protocol", test: /缺少 body|缺少 choices|不是对象|形状不对|认不出/, title: "模型服务返回的数据格式不对（可能不是兼容接口）。" },
];

/**
 * 把落盘的失败原文转成人话面。
 *
 * 认不出的串**不编人话**——`detail: null` 且原样显示。宁可让用户看到一句看不懂的
 * 原文，也不要让界面说一件它并不知道的事。
 */
export function describeRunError(raw: string): RunErrorView {
  const text = raw.trim();
  for (const rule of RULES) {
    if (rule.test.test(text)) return { title: rule.title, detail: text === rule.title ? null : text, kind: rule.kind };
  }
  return { title: text, detail: null, kind: "unknown" };
}

/** 是否成功转成了人话（判卷用：false = 原文上屏）。 */
export function isHumanized(raw: string): boolean {
  return describeRunError(raw).kind !== "unknown";
}
