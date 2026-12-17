/** 压缩触发线的**唯一事实源**（纯常量，零依赖）。
 *
 *  为什么单独成文件：`compaction.ts` 拖着事件/上下文/Node 定时器，渲染层不能 import；
 *  而 `kernel-profile.ts` 是纯模块、被桌面设置页直接 import，它需要同一条缺省线。
 *  两边各写一个字面量就是「同一谓词两份」——2026-12-17 实测漂过一次（表里 0.9、实跑 0.8）。
 */
export const DEFAULT_COMPACTION_RATIO = 0.8;
