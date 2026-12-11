// 生效权限档的**唯一出口**（2026-12-06 业主裁定）。
//
// 为什么单独一只文件：改前「这一轮到底用哪档」这件事散在三处——发送处读全局 modeRef、
// 芯片显示读 props.mode、对话表面的只读修正只在发送处生效（芯片在对话模式干脆不渲染）。
// 于是同一个事实在界面上有三种说法，而「完全允许」还能被新任务继承。
//
// 现在只有一条规则，发送 / 芯片 / 顶栏标识全读它：
//   对话表面 → 只读（表面模式只影响权限，见 surface-mode.ts）
//   否则     → 任务覆盖 ?? 默认档
//
// 两条结构性保证（不靠调用方自觉）：
//   ① 默认档永不含「完全允许」——clampDefaultPermissionMode 在 settings 校验处夹住；
//   ② 「完全允许」永不写 sidecar——writeSessionPreferences 拒收，只活在内存表里。
//   ⇒ 新任务不可能以完全允许起步；重开应用后该任务回到覆盖前的安全档。
//
// dep-free：渲染层与主进程都能廉价导入，不拖 ORM / Electron。
import type { PermissionMode } from "./modes";
import { permissionModeForSurface, type SessionSurfaceMode } from "../surface-mode";

export interface EffectivePermissionInput {
  /** 任务表面模式。对话（claude）固定只读。 */
  surface: SessionSurfaceMode;
  /** 本任务的权限覆盖；缺席 = 跟随默认档。 */
  override?: PermissionMode | undefined;
  /** 设置里的默认档（已被 clampDefaultPermissionMode 夹过）。 */
  defaultMode: PermissionMode;
}

/** 这一轮真正生效的档位。发送、芯片、顶栏偏离标识共用这一处，别各算一遍。 */
export function effectivePermissionMode(input: EffectivePermissionInput): PermissionMode {
  return permissionModeForSurface(input.override ?? input.defaultMode, input.surface);
}

/** 生效档是否偏离默认档（顶栏小标识只在偏离时渲染）。
 *  对话表面强制只读也算偏离——用户选的默认档在这一轮并没有生效，那是该被看见的事实。 */
export function permissionDeviatesFromDefault(input: EffectivePermissionInput): boolean {
  return effectivePermissionMode(input) !== input.defaultMode;
}