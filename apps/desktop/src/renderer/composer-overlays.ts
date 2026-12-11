// 输入卡浮层槽（2026-10-28 · 第 752 页）：Composer 的四个浮层族（模型菜单 / 用量环 /
// ＋附件 / 权限菜单）**共用一个开合真相**。
//
// 为什么单独成文件：① `Composer.tsx` 已近 1200 行帽（`renderer-layer-check` 的 I4），
// 浮层槽的逻辑该有自己的家；② 这段逻辑有**自己的**行为契约（互斥、派生旧语义、
// 受控接线），独立成模块才能被纯函数判卷钉住，而不靠"读 Composer 源码有没有这句"。
//
// 缺陷本体（真机复现）：模型菜单此前自己一份 open 态，与 Composer 的 `menu` 槽互不知情
// ⇒ 模型菜单开着时点用量环，两个浮层同屏叠放（几何真的重叠，命中测试落在用量浮层上）。
// 现在开合真相在此一处，模型菜单是受控件。
import { useCallback, useEffect, useState } from "react";
import { nextOverlay, type OverlayLayer } from "./overlay-mutex";

/** 旧 `menu` 语义的成员（attach/perm/meter）——既有代码读它，不必全改。 */
/** 纯函数（判卷面）：浮层槽的下一值。与 `useComposerOverlaySlot` 同源——
 *  开目标层时任何已开层都让路（跨带也一样），关目标层只关它自己。 */
export function nextComposerOverlayLayer(current: OverlayLayer, target: Exclude<OverlayLayer, "none">, next: boolean): OverlayLayer {
  if (!next) return current === target ? "none" : current;
  return nextOverlay(current, target);
}

export type ComposerMenu = "none" | "perm" | "meter" | "attach";

/** 跨组件互斥通知（验收小修 1）：Composer 层打开时，订阅方（顶栏项目/工具）收起自己。 */
const composerCloseListeners = new Set<() => void>();
export function onComposerLayerOpen(fn: () => void): () => void {
  composerCloseListeners.add(fn);
  return () => { composerCloseListeners.delete(fn); };
}

/**
 * 反向通道（2026-12-07 业主抓到「点工具跳两个窗口」）：**外部**要求 Composer 侧整槽收起。
 *
 * 为什么要单独一条，而不是复用 onComposerLayerOpen：
 * `onComposerLayerOpen` 是「Composer 开了 ⇒ 通知别人让路」，方向是 Composer → 外部。
 * 而顶栏开「工具」时需要的是反方向——「外部开了 ⇒ Composer 让路」。
 *
 * 此前 WorkbenchView 用 `openComposerMenu("attach")` 想当然地当关闭用，但那个信号的语义是
 * **开** attach 层（Composer.tsx 的信号消费里 `sig.kind === "attach"` 走 `setMenu("attach")`），
 * 于是点一次「工具」= 工具菜单 + 「+」菜单同屏。**信号只能开层，没有「关」的参数可选**，
 * 所以缺的是一条真正的关闭通道，不是换个参数。
 */
const composerDismissListeners = new Set<() => void>();
export function onComposerLayersDismiss(fn: () => void): () => void {
  composerDismissListeners.add(fn);
  return () => { composerDismissListeners.delete(fn); };
}
/** 让 Composer 侧当前层全部收起（不改它自己的槽值——由订阅方就地 setLayer("none")）。 */
export function dismissComposerLayers(): void {
  for (const fn of composerDismissListeners) fn();
}

export interface ComposerOverlaySlot {
  /** 当前层（唯一真相）。 */
  layer: OverlayLayer;
  /** 旧语义的派生值：模型菜单在场时为 `none`（旧代码不认识它）。 */
  menu: ComposerMenu;
  /** 旧语义的写入口（既有用法不改）。 */
  setMenu: (next: ComposerMenu) => void;
  /** 模型菜单的受控出口：开 ⇒ 别的层让路；关 ⇒ 只关它自己。 */
  setModelOpen: (next: boolean) => void;
  /** 附件菜单的开合出口。 */
  setAttachOpen: (next: boolean) => void;
  /** 权限菜单的开合出口。 */
  setPermOpen: (next: boolean) => void;
  /** 用量环的开合出口。 */
  setMeterOpen: (next: boolean) => void;
  /** P2 环境行的开合出口。 */
  setEnvironmentOpen: (next: boolean) => void;
  /** P2 工作树行的开合出口。 */
  setWorktreeOpen: (next: boolean) => void;
}

/** Composer 的浮层槽：一次只开一个层。 */
export function useComposerOverlaySlot(): ComposerOverlaySlot {
  const [layer, setLayer] = useState<OverlayLayer>("none");
  // 外部（顶栏工具/项目）开层时整槽收起。空依赖：setLayer 是稳定的。
  useEffect(() => onComposerLayersDismiss(() => { setLayer("none"); }), []);
  const menu: ComposerMenu =
    layer === "attach" || layer === "perm" || layer === "meter" ? layer : "none";
  const setMenu = useCallback((next: ComposerMenu): void => {
    setLayer(next === "none" ? "none" : next);
  }, []);
  // 开某层 ⇒ 目标接管（别的层让路）；关某层 ⇒ 只关它自己（不误伤当前层之外的态）。
  const openExclusive = useCallback((target: Exclude<OverlayLayer, "none">, next: boolean): void => {
    setLayer((cur) => nextComposerOverlayLayer(cur, target, next));
    // 2026-12-06 验收小修 1：开 composer 层时通知顶栏收起——跨组件互斥的通知口。
    // 订阅者由 WorkbenchView 注册（toolbar 层让路），Composer 就近触发即可。
    if (next) for (const fn of composerCloseListeners) fn();
  }, []);
  const setModelOpen = useCallback((next: boolean) => { openExclusive("model", next); }, [openExclusive]);
  const setAttachOpen = useCallback((next: boolean) => { openExclusive("attach", next); }, [openExclusive]);
  const setPermOpen = useCallback((next: boolean) => { openExclusive("perm", next); }, [openExclusive]);
  const setMeterOpen = useCallback((next: boolean) => { openExclusive("meter", next); }, [openExclusive]);
  const setEnvironmentOpen = useCallback((next: boolean) => { openExclusive("environment", next); }, [openExclusive]);
  const setWorktreeOpen = useCallback((next: boolean) => { openExclusive("worktree", next); }, [openExclusive]);
  return { layer, menu, setMenu, setModelOpen, setAttachOpen, setPermOpen, setMeterOpen, setEnvironmentOpen, setWorktreeOpen };
}
