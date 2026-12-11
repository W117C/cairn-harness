// 「总是允许」落库条目的纯函数（2026-12-07 第二批）：从 tool-gates 抽出，便于零依赖判卷。
//
// 三种粒度：
//   · run_shell —— 命令链**逐段**各一条（judgeChain 要求每段都命中；整条命令当 pattern 永远匹配不上）
//   · web_fetch —— **按域名**（业主 2026-12-07 裁）：pattern = URL host。点一次只免这个域名的出网；
//     出网家族其余成员（web_search/web_doc/browser_navigate）仍钉 once，不给持久授权
//   · 其余 —— 裸工具名（既有语义；high 风险工具会被 L4-risk 守卫降回逐次确认，卡面会说明）
//
// 判据可证伪：web_fetch 的 url 解析不出 host 时**不编** pattern，回落裸工具名（那张 always 会被
// L4-risk 按 high 降级——诚实结果，不假装按域名放行）。

import type { PermissionRule } from "./rules";

export type AlwaysScopeEffect = "tool" | "host" | "downgraded";

export function alwaysRuleEntries(
  name: string,
  args: Record<string, unknown>,
  splitCommandChain: (command: string) => readonly string[],
  webHostOf: (url: unknown) => string | undefined,
): PermissionRule[] {
  if (name === "run_shell" && typeof args.command === "string") {
    return splitCommandChain(args.command).map((segment) => ({ behavior: "allow" as const, tool: name, pattern: segment, scope: "always" as const }));
  }
  if (name === "web_fetch") {
    const host = webHostOf(args.url);
    if (host !== undefined) {
      return [{ behavior: "allow", tool: name, pattern: host, scope: "always" }];
    }
  }
  return [{ behavior: "allow", tool: name, scope: "always" }];
}
