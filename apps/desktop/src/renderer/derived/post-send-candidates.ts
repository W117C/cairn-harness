// 回复后建议行的候选（单一事实源，2026-12-07 试用反馈 5 的防回归面）。
//
// 业主裁定：回复后**暂不显示**建议行。这条决定此前被悄悄推翻过一次——
// 判据只钉在源码字符串上，候选被接回流尾时没人响。
//
// 所以候选收到这里成一份常量：判卷 import 它、喂进真投影 + 真渲染，
// 断言「建议行不出现」。谁把三行候选加回来，那条判卷在**渲染面**变红，
// 不是只在字符串比对里变红。要恢复显示：改这一个数组 + 明确改判卷（一次决定，两处留痕）。
/** 空 = 不显示（业主 2026-12-07 裁定）。恢复时把候选加回来，并同步更新判卷。 */
export const POST_SEND_SUGGESTION_CANDIDATES: readonly string[] = [];

/** 曾经的三行候选（留档，便于恢复时一眼看到原样；**不消费**）。
 *  对应 strings.ts 的 quickStarts.suggestExplain / suggestRun / suggestPlan；
 *  derived 层不许依赖 strings.ts（renderer-layer I3），故在此保留纯常量副本。 */
export const RETIRED_POST_SEND_CANDIDATES = (): readonly string[] => [
  "解释这个项目的结构",
  "运行测试并汇报结果",
  "先列计划再动手",
];
