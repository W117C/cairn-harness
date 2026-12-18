// 模块包人工回滚：把 active/previous 指针对换（Installer.rollbackInstalled 的那一支）。
//
// 为什么单列一个入口：设置面一直写着「出问题可回滚到 0.1.0」，而桌面没有任何地方能点——
// 文案承诺了一个不存在的动作，比不写更糟。这里只做「确认后真的换指针」这一件事：
//  · 回滚目标必须仍在盘上（Installer 已判，缺失拒绝，不把指针切向不存在的文件）；
//  · `expectedPrevious` 由界面读到的版本传下来，期间被别人装过/回滚过 ⇒ 拒绝，不覆盖别人的选择；
//  · 账本写不动就抛，绝不降级代写。
import { Installer, InstallRefusedError } from "../evolution/installer";
import { openEvolutionRegistry } from "../evolution/activation-host";

export type ModuleRollbackResult =
  | { ok: true; id: string; from: string; to: string }
  | { ok: false; reason: string };

/** 账面 actor：与 canary 的自动回滚分开记，审计时能分清「人点的」和「退化自动退的」。 */
export const MODULE_ROLLBACK_ACTOR = "desktop-human";

export async function rollbackModuleBundle(
  workspace: string,
  id: string,
  expectedPrevious: string,
): Promise<ModuleRollbackResult> {
  const opened = await openEvolutionRegistry(workspace);
  if (opened.kind === "absent") return { ok: false, reason: "这个工作区没有 modules/——没有可回滚的模块包" };
  if (opened.kind === "broken") return { ok: false, reason: "账本读不动，不能改指针：" + opened.detail };
  const entry = opened.index.bundles[id];
  if (entry === undefined) return { ok: false, reason: `${id} 不在账本上` };
  if (entry.active === undefined || entry.previous === undefined) {
    return { ok: false, reason: `${id} 没有可回滚的上一版（只有一版装着）` };
  }
  const from = entry.active.version;
  try {
    await new Installer(opened.registry).rollbackInstalled(id, MODULE_ROLLBACK_ACTOR, expectedPrevious);
  } catch (err) {
    // 拒绝原因原样上屏（缺目录 / 版本对不上 / 账本写不动），不折成一句「失败」。
    if (err instanceof InstallRefusedError) return { ok: false, reason: err.message };
    throw err;
  }
  return { ok: true, id, from, to: expectedPrevious };
}
