import "./conversation.css";

/**
 * 官方「消息动作」原语（`data-cds="MessageActions"`）。
 *
 * 它只负责**承载**动作节点与无障碍标签——不重排动作、不改动作语义、
 * **不加任何 transform 动效**（官方 MessageActions 用的是 `scale` 渐显，不是位移；
 * 自己加位移会让两套动效叠在一起）。
 *
 * 动作本身由调用方提供：Stream 已经在发复制/分叉/撤回/折叠这些真实回调，
 * 这里不新建也不复制一份动作状态。
 *
 * `data-reveal` **不加**：官方 `[data-reveal][data-cds=MessageActions]` 默认 opacity:0，
 * 要靠 hover/focus 才显出——而官方的 hover 归属是 `group/message-row` 与
 * `[data-cds-actions-scope]` 两个祖先，Cairn 两者都没有。加上去等于让操作条**永久隐形**。
 * Cairn 的显现归属是整行（`.row:hover .row-actions`），这条已经写在
 * `cds-components.css` 的 MessageActions 一节里（含「不加 data-reveal」的理由），
 * 这里只对齐官方时序（in 120ms + 0.1s 延迟 / out 60ms），不加位移。
 */
export interface OfficialMessageActionsProps {
  actions: React.ReactNode;
  label: string;
  /** 额外属性透传（如 data-saving）。 */
  extra?: Record<string, string>;
}

export function OfficialMessageActions({ actions, label, extra }: OfficialMessageActionsProps): React.JSX.Element | null {
  if (actions === null || actions === undefined || actions === false) return null;
  return (
    <span
      className="message-actions row-actions"
      data-cds="MessageActions"
      aria-label={label}
      role="group"
      {...extra}
    >
      {actions}
    </span>
  );
}
