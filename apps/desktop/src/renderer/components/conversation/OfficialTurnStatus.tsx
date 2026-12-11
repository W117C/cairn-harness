import type { ReactNode } from "react";
import "./conversation.css";

/**
 * 官方「轮内步骤簇」原语（`data-cds="TurnStatus"` / `data-cds="TurnStatusStep"`）。
 *
 * 为什么是这个 DOM 形状：官方 CSS 的选择器是
 *   `[data-cds=AssistantMessage][data-cds-reply-type] [data-cds=TurnStatus] > div:first-child`
 *   `[data-cds=TurnStatus] [data-cds=TurnStatusStep] > div:first-child`
 * 也就是**首层 div 就是步骤容器**，每个步骤自己是一个 div 容器、标签在它自己的首个 div 里。
 * 结构对不上官方样式就整段不生效——所以这里不自由发挥。
 *
 * 展开状态是**受控**的：谁拥有状态由调用方决定（任务书要求 stable group/row expansion
 * 仍归 Stream 拥有），本组件不偷偷记一份自己的展开状态。
 */
export interface OfficialTurnStatusStep {
  id: string;
  label: string;
  state: "pending" | "running" | "ok" | "error";
  detail?: string;
}

export interface OfficialTurnStatusProps {
  steps: readonly OfficialTurnStatusStep[];
  expanded: boolean;
  onExpandedChange(next: boolean): void;
  /** Rich Cairn summary; the primitive remains the single working toggle. */
  summary?: ReactNode;
  controlsId?: string;
  toggleClassName?: string;
  pending?: boolean;
}

export function OfficialTurnStatus({
  steps,
  expanded,
  onExpandedChange,
  summary,
  controlsId,
  toggleClassName,
  pending,
}: OfficialTurnStatusProps): React.JSX.Element | null {
  if (steps.length === 0) return null;
  const isPending = pending ?? steps.some((step) => step.state === "running");
  return (
    <div className="turn-status" data-cds="TurnStatus" data-unframed>
      {/* 官方选择器要求首个元素子节点是 div：展开/收起控制放在这个容器里。 */}
      <div className="turn-status-head">
        <button
          type="button"
          className={toggleClassName ?? "turn-status-toggle"}
          data-pending={isPending ? "true" : "false"}
          aria-expanded={expanded}
          {...(controlsId === undefined ? {} : { "aria-controls": controlsId })}
          onClick={() => { onExpandedChange(!expanded); }}
        >
          {summary ?? (
            <span className="turn-status-summary">
              {steps.length}
              {" "}
              {steps.length === 1 ? "step" : "steps"}
            </span>
          )}
        </button>
      </div>
      {/* 2026-12-04（阶段 3A-1）：**给了 summary 就只当开关，不再自己渲染步骤列表**。
          ToolCluster 的展开体已经用 ToolRow 渲染了同一批调用（带状态图标/耗时/可展开详情），
          这里再画一份纯文字步骤就是同一份数据渲染两遍 —— 实测同一批 4 次调用出现两组行。
          官方契约不受影响：ToolRow 自己带 data-cds="TurnStatusStep"（Stream.tsx:172）。
          没给 summary 的调用方仍走下面这份 fallback 列表（本组件目前只有 ToolCluster 一个调用方）。 */}
      {expanded && summary === undefined && (
        <div className="turn-status-steps">
          {steps.map((step) => (
            <div key={step.id} className="turn-status-step" data-cds="TurnStatusStep" data-state={step.state}>
              {/* 每个步骤自己的首个 div：官方选择器要求 TurnStatusStep > div:first-child。 */}
              <div className="turn-status-step-body">
                <span className="turn-status-step-label">{step.label}</span>
                {step.detail !== undefined && step.detail !== "" && (
                  <span className="turn-status-step-detail">{step.detail}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
