// 右栏内容的接线点（ADR 0021）：同一个 WorkbenchInspector 会出现在两种落位——
// 布局列里的 Panel，或窗口太窄时的固定覆盖层。落位由 WorkbenchView 决定，
// 「往检查器里塞什么」只在这里写一遍（两份 prop 清单 = 同一事实两个真相）。
import type { WorkbenchViewDeps } from "./WorkbenchView";
import { WorkbenchInspector } from "./WorkbenchInspector";
import type { PaneKind } from "../components/panes";
import type { ChangesFocus } from "../components/ChangesPane";
import type { DeliveryTrailItem } from "../derived/trail";
import type { DetailSubTab } from "../derived/context-pane";

/** 随会话滚动、但不属于 deps 的那批局部目标（命令面板/预览/链接/交付卡）。 */
export interface InspectorWiring {
  paneTarget: { kind: PaneKind; seq: number } | null;
  changesFocus: ChangesFocus | null;
  fileTarget: { path: string; seq: number; workspace: string | null } | null;
  sessionPreview: { id: string; workspace?: string; title: string; seq: number } | null;
  setSessionPreview: React.Dispatch<React.SetStateAction<{ id: string; workspace?: string; title: string; seq: number } | null>>;
  browserLinkTarget: { url: string; seq: number } | null;
  deliveryTrailItems: DeliveryTrailItem[];
  deliveryExpandedFor: string | null;
  setDeliveryExpandedFor: React.Dispatch<React.SetStateAction<string | null>>;
  onOpenChanges(round: number, path: string): void;
  onOpenDetails(subTab?: DetailSubTab): void;
}

export function InspectorSurface({ deps, wiring }: {
  deps: WorkbenchViewDeps;
  wiring: InspectorWiring;
}): React.JSX.Element {
  return (
    <WorkbenchInspector
      deps={deps}
      paneTarget={wiring.paneTarget}
      changesFocus={wiring.changesFocus}
      fileTarget={wiring.fileTarget}
      sessionPreview={wiring.sessionPreview}
      setSessionPreview={wiring.setSessionPreview}
      browserLinkTarget={wiring.browserLinkTarget}
      deliveryTrailItems={wiring.deliveryTrailItems}
      deliveryExpandedFor={wiring.deliveryExpandedFor}
      setDeliveryExpandedFor={wiring.setDeliveryExpandedFor}
      onOpenChanges={wiring.onOpenChanges}
      onOpenDetails={wiring.onOpenDetails}
    />
  );
}
