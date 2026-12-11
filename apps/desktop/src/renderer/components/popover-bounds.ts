// 弹层横向夹取的**唯一实现**（2026-12-06 · 1.5-1）。
//
// 为什么抽出来：这套逻辑原本私有在 ModelPicker.tsx 里（`menuBounds` 连 export 都没有），
// 权限弹层用的是裸 `<Popover up>` + CSS `.pop.up { left: 0 }` —— 从芯片左缘向右长，
// **全程零夹取**。右面板打开时 `.main` 是 `overflow-x: clip` 且变窄，超出部分直接被裁。
// 实测（probe-perm-popover-bounds.mjs，右面板开）：1100 溢出 84.5px、900 溢出 98px、
// 480 溢出 104.5px。方案里写过「复用模型菜单的夹取」，实现时没做——这次补上并收成一处。
//
// 判据是**最近的横向裁剪祖先**，不是窗口：只按 100vw 算，右面板打开时仍会被主区裁掉。
// 纯函数 + 一个 DOM 查询，零 IO / 零时钟，可单测。

/** 弹层与裁剪边界之间留的气沟。与模型菜单历史值一致（12），不另立一个数。 */
export const POPOVER_GUTTER = 12;

/** 最近横向裁剪祖先的横向边界；没有就退回窗口。 */
export function clippingBounds(from: HTMLElement | null): { left: number; right: number } {
  let el = from?.parentElement ?? null;
  while (el !== null && el !== document.body) {
    if (getComputedStyle(el).overflowX !== "visible") {
      const rect = el.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    }
    el = el.parentElement;
  }
  return { left: 0, right: window.innerWidth };
}

/** 弹层实际可用宽度：容器放不下期望宽度时同步收窄，
 *  保证「算左沿用的宽」与「真实渲染的宽」是同一把尺。 */
export function popoverWidth(desired: number, containerWidth: number, gutter: number = POPOVER_GUTTER): number {
  return Math.max(0, Math.min(desired, containerWidth - gutter * 2));
}

/** 弹层左沿（在裁剪祖先的坐标系里）：优先与触发器左对齐，放不下就向左让位，
 *  最左不超过气沟。容器比弹层还窄时贴着气沟，由 popoverWidth 负责收宽。 */
export function popoverLeft(triggerLeft: number, containerWidth: number, menuWidth: number, gutter: number = POPOVER_GUTTER): number {
  const maxLeft = Math.max(gutter, containerWidth - gutter - menuWidth);
  return Math.min(Math.max(triggerLeft, gutter), maxLeft);
}

/** 一次算齐：给定触发器与期望宽度，返回相对触发器的 left 偏移与可用宽度。
 *  消费方把 left 写成 inline style（覆盖 CSS 的 `left: 0`），width 写成 maxWidth。 */
export function fitPopover(from: HTMLElement | null, desired: number, gutter: number = POPOVER_GUTTER): { left: number; width: number } | null {
  if (from === null) return null;
  const rect = from.getBoundingClientRect();
  const bounds = clippingBounds(from);
  const containerWidth = bounds.right - bounds.left;
  const width = popoverWidth(desired, containerWidth, gutter);
  const left = popoverLeft(rect.left - bounds.left, containerWidth, width, gutter) + bounds.left - rect.left;
  return { left, width };
}

export interface AnchoredFixedPopoverBox {
  down: boolean;
  left: number;
  top: number | null;
  bottom: number | null;
  maxHeight: number;
  width: number;
}

/** 贴近触发按钮的 fixed 浮层定位：优先与按钮左对齐并横向夹取，按上下余量自动决定向下或向上展开。 */
export function fitAnchoredFixedPopover(
  anchorRect: { left: number; top: number; bottom: number },
  viewport: { width: number; height: number },
  desiredWidth = 300,
  topClearance = 58,
): AnchoredFixedPopoverBox {
  const width = popoverWidth(desiredWidth, viewport.width);
  const left = popoverLeft(anchorRect.left, viewport.width, width);
  const above = anchorRect.top - topClearance;
  const below = viewport.height - anchorRect.bottom - POPOVER_GUTTER;
  const down = below > above;
  const maxHeight = Math.max(160, Math.min(480, down ? below : above));
  const gap = 6;
  return {
    down,
    left: Math.round(left),
    top: down ? Math.round(anchorRect.bottom + gap) : null,
    bottom: down ? null : Math.round(viewport.height - anchorRect.top + gap),
    maxHeight: Math.round(maxHeight),
    width: Math.round(width),
  };
}