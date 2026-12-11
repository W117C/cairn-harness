// 工作区 `.agent/providers.json` 坏掉时的全局提示（2026-12-04）。
//
// 位置：WorkbenchView 的 main-banner（顶栏下方、与输入框同宽），空屏与会话页都在。
// 形制：复用 Structured ErrorStrip（warning 语气 + 动作 + 关闭钮），不另造一套通知。
// 关闭钮是这一批的要求：点过之后该工作区不再被打扰；切项目或配置修好后由状态层重新评估。
// 发送不被拦截——这个组件只展示，不参与 send 预检。
import type { ProviderCustomListBroken } from "../../../../../src/main/ipc-protocol";
import { customProvidersBrokenNotice } from "../provider-failure";
import type { SurfaceErrorAction } from "../surface-error";
import { ErrorStrip } from "./ErrorStrip";

export function CustomProviderBrokenBanner(props: {
  broken: ProviderCustomListBroken | null;
  onDismiss: () => void;
  onAction?: (action: SurfaceErrorAction) => void;
}): React.JSX.Element | null {
  if (props.broken === null) return null;
  return (
    <div className="main-banner">
      <ErrorStrip
        variant="banner"
        message={customProvidersBrokenNotice(props.broken)}
        onDismiss={props.onDismiss}
        {...(props.onAction !== undefined ? { onAction: props.onAction } : {})}
      />
    </div>
  );
}
