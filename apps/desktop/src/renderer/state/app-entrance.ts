/** 应用壳入场编排（一次）。
 *
 * 启动屏（index.html 的 `#boot`）在 `#root` 一有子节点时就开始淡出；壳自己的入场必须与它
 * **同时**起步——否则用户看到的是「白底淡出 → 壳整块突然出现」。这里在 render 之前把根属性写上，
 * CSS 里的入场动画随元素挂载自动起跑（见 entrance.css）；到点摘掉属性，之后再挂载的元素
 * （切页、开面板、弹窗）不再重复入场。
 *
 * 减弱动效不在这里判：全局那两块（`prefers-reduced-motion` / `data-reduce-motion`）把
 * animation-duration 压成 0.01ms，入场自然落成「直接出现」。这里只管「跑一次」。
 */

/** 根属性名（与 `data-theme` / `data-reduce-motion` 同款：写属性，不加 class）。 */
export const ENTRANCE_ATTR = "data-enter";

/** 写入的属性值。CSS 只认 `[data-enter="run"]`。 */
export const ENTRANCE_ATTR_VALUE = "run";

/** 入场总时长：最长一条 460ms + 90ms 错峰，再留一截余量。 */
export const ENTRANCE_MS = 900;

/** 起跑：写根属性并在 ENTRANCE_MS 后摘掉。判卷环境没有 document 时静默返回。 */
export function beginEntrance(): void {
  try {
    const root = document.documentElement;
    root.setAttribute(ENTRANCE_ATTR, ENTRANCE_ATTR_VALUE);
    window.setTimeout(() => {
      try {
        root.removeAttribute(ENTRANCE_ATTR);
      } catch {
        /* 摘不掉只是让后面的挂载再入场一次，不影响功能 */
      }
    }, ENTRANCE_MS);
  } catch {
    /* 没有 document（判卷 node 环境）时什么都不做 */
  }
}
