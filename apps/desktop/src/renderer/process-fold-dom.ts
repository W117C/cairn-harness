/** 命中/跳转落在收起态 process-fold 内时，点开它的 toggle。
 *
 * 返回折叠容器；没有收起折叠返回 null。调用方应在下一拍重新查 data-open：
 * React 尚未提交（或 toggle 缺失）时仍可退回滚折叠行，不假设展开已生效。
 */
export function openClosedProcessFold(el: Element): HTMLElement | null {
  const fold = el.closest<HTMLElement>('.process-fold[data-open="false"]');
  if (fold === null) return null;
  fold.querySelector<HTMLButtonElement>('.process-fold-toggle')?.click();
  return fold;
}

/** 下一拍滚动的落点：折叠尚未提交/没有 toggle 时回退折叠行；已展开/普通行返回自身。 */
export function processFoldScrollAnchor(el: Element | null): HTMLElement | null {
  return el instanceof HTMLElement
    ? (el.closest<HTMLElement>('.process-fold[data-open="false"]') ?? el)
    : null;
}
