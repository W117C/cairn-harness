// 桌面骨架契约的机器面（ADR 0021，2026-12-08 业主 grill 定稿）。
//
// 为什么单开这个文件：骨架的四条规则（顶栏按钮集合、右栏页签集合、指挥台层数、中栏保底宽）
// 分别住在四个组件里，判卷只能逐个读源码文本——组件一挪就静默失效。把“契约说的是什么”
// 收成一处常量，组件消费常量、判卷断言常量与消费点，改骨架必须先改这里。
//
// 合同：本文件是纯投影（I3：无 IO、无时钟、无随机、无模块级可变态）。
import { INSPECTOR_MIN_PX } from "./inspector-ratio";

/** 顶栏右侧固定控件（第 4 个是 ⋮ 菜单，由 WorkbenchTools 自带触发器，不在本表）。 */
export const HEADER_QUICK_KINDS = ["changes", "terminal", "inspector"] as const;
export type HeaderQuickKind = typeof HEADER_QUICK_KINDS[number];

/** 右栏固定页签（常驻、不可关闭）。顺序即显示顺序。 */
export const RIGHT_FIXED_TABS = ["changes", "files", "browser"] as const;
/** 右栏临时页签（按需出现、可关闭）。 */
export const RIGHT_TEMP_TABS = ["session", "team", "sidechat", "plugins"] as const;
export type RightFixedTab = typeof RIGHT_FIXED_TABS[number];
export type RightTempTab = typeof RIGHT_TEMP_TABS[number];
export const RIGHT_DEFAULT_TAB: RightFixedTab = "changes";

/** 指挥台（对话流与输入框之间）的层数上限：① 门卡 ② 进度条。 */
export const COMMAND_DECK_MAX_LAYERS = 2;

/** 中栏保底宽度：右栏打开时先收左侧栏，仍不足才把右栏改覆盖层。 */
export const CENTER_MIN_PX = 520;

/** 分隔条 3 + 余量 1（与 react-resizable-panels 的 Separator 宽度一致）。 */
const PANE_GUTTER_PX = 4;

/** 主组宽度低于它 ⇒ 开右栏前先自动收左侧栏（关右栏时恢复）。 */
export const INSPECTOR_SIDEBAR_COLLAPSE_BELOW = CENTER_MIN_PX + INSPECTOR_MIN_PX + PANE_GUTTER_PX;


export interface SkeletonWidthPlan {
  /** 开右栏时是否要先自动收起左侧栏。 */
  collapseSidebar: boolean;
  /** 是否改用覆盖层（不再作为布局列）。 */
  overlay: boolean;
}

/**
 * 宽度让路规则（ADR 0021 §宽度）：
 *   放得下 → 不动；放不下 → 先收左侧栏；连左侧栏都让开还放不下 → 右栏改覆盖层。
 * 判据用主组可用宽度 + 左侧栏宽度，不用窗口宽——左栏宽度是可变的，窗口宽不是可用宽度。
 */
export function widthPlanForInspector(groupWidth: number, sidebarWidth: number): SkeletonWidthPlan {
  const needed = CENTER_MIN_PX + INSPECTOR_MIN_PX + PANE_GUTTER_PX;
  if (!Number.isFinite(groupWidth) || groupWidth <= 0) return { collapseSidebar: false, overlay: false };
  if (groupWidth >= needed) return { collapseSidebar: false, overlay: false };
  const sidebar = Number.isFinite(sidebarWidth) && sidebarWidth > 0 ? sidebarWidth : 0;
  if (groupWidth + sidebar >= needed) return { collapseSidebar: true, overlay: false };
  return { collapseSidebar: true, overlay: true };
}
