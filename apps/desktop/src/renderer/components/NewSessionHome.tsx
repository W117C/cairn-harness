// 首页外壳（2026-12-01《Agent 桌面端 UI 规范》§6「首页」）。
//
// 规范要求：主区域整体居中 = logo（44px）+ 问候语 + 输入框 + 一排快捷按钮，
// **不使用卡片式入口**。此前的「最近环境 / 下一步」两块卡片已下架
// （业主 2026-12-01 裁：不单独清理即将删除的卡片，直接随改版一起换掉）。
//
// 这一层只做容器：HomeStage 是主区域的内容。
// 项目选择弹层（「全部项目」）现在挂在页面级 —— 会话页也要能选环境。
import type { ReactNode } from "react";
import type { SessionSurfaceMode } from "../../../../../src/surface-mode";
import { HomeStage, type HomeStageProps } from "./HomeStage";
import "./new-session-home.css";

export interface NewSessionHomeProps extends HomeStageProps {
  children?: ReactNode;
  containerRef?: React.Ref<HTMLDivElement>;
  /** 当前会话表面模式（claude / code）。外壳带着它，parity 探针据此判「切到 claude 模式了吗」。 */
  surfaceMode: SessionSurfaceMode;
}

export function NewSessionHome({ children, containerRef, surfaceMode, ...stageProps }: NewSessionHomeProps): React.JSX.Element {
  return (
    <div ref={containerRef} className="new-session-home" data-new-session-home="true" data-surface-mode={surfaceMode}>
      <HomeStage {...stageProps} />
      {children}
    </div>
  );
}
