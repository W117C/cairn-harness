// 上次使用的模型（2026-12-06 · 第二批第 4-c 项）。
//
// 业主要的优先级：**显式默认 > 上次使用 > 未选模型**。
// 改前新任务只有「显式默认 ?? 未选」两级——在会话里换过模型，开新任务又回到缺省，
// 用户得每次重选。这里记住最后一次选择，作为显式默认缺席时的回落。
//
// 存 localStorage 而不是 settings：它是**使用痕迹**，不是用户声明的缺省。
// 写进 settings 会把「我上次用过」偷偷升级成「我要它当默认」，那是两件事。
const KEY = "cairn.lastModel";

export function readLastModel(): string | null {
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    return v === undefined || v === null || v === "" ? null : v;
  } catch {
    // 隐私模式 / 禁用存储 ⇒ 当作没记过，不炸界面。
    return null;
  }
}

export function noteLastModel(registryId: string | null): void {
  try {
    if (registryId === null) globalThis.localStorage?.removeItem(KEY);
    else globalThis.localStorage?.setItem(KEY, registryId);
  } catch {
    // 写不进去就算了：这条只影响下次新任务的便利，不影响本次运行。
  }
}

/** 新任务的模型回落链（纯函数，判卷面）：显式默认 > 上次使用 > 未选。 */
export function newTaskModel(explicitDefault: string | null | undefined, lastUsed: string | null): string | null {
  if (explicitDefault !== undefined && explicitDefault !== null && explicitDefault !== "") return explicitDefault;
  return lastUsed;
}