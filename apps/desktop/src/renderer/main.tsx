import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { parsePaneHash } from "./components/panes";
import { RenderErrorBoundary } from "./components/RenderErrorBoundary";
import { LocaleRuntime } from "./components/LocaleRuntime";
import { ToastHost } from "./components/ToastHost";
import "./tokens.css";
import "./styles.css";
// 壁纸层与玻璃表面（2026-12-03 业主 F 条）：本文件此前**没有任何 import**——
// 组件侧写着 cw-* 类名，样式表却从没进过包里 ⇒ 滑杆退回浏览器默认蓝、轮换行挤成一条。
// 「代码在、没接线」这一类断点与 Celery 的 include 名单同族：不报错，只是永远不生效。
import "./wallpaper.css";
import "./components/ui/ui.css";
import "./dsh-claude-style.css";
// 对话轨道（第 754 页）：轴线与首行齐平。
// 位置在 CDS 适配层**之前**：`cds-parity` 钉住「adapter 之后只允许组件层」——
// 任何第三个样式 import 都算接线漂移。轨道只动自己的落位（.reading::before /
// .row.assistant 的两处），与官方变量无冲突，排在前面不影响它的优先级。
import "./components/conversation-rail.css";
// P1 官方会话头：必须在 CDS 适配层之前载入，表面色由适配层映射到官方 token。
import "./components/session-header.css";
// 减弱动效：启动时按偏好 + 系统事实落根属性（对标 Claude 的 data-reduce-motion 根属性）。
import { bootMotionPref } from "./state/motion-pref";
// CDS 适配层必须**最后**载入：它要把 Cairn 语义令牌和第三方皮肤的 --dsw-* 调色板
// 一起钉到官方 CDS 值上；只要它先载入，`dsh-claude-style.css` 的近似色就会盖住官方值
// （2026-10-28 实测：暗色整屏被覆盖成 #141413，而官方 surface-1 是 #151515）。
import "./cds-adapter.css";
// 组件层：官方 data-cds 规则 + Cairn 对契约变量的消费点（消息气泡/正文缩进/骨架/工具栏）。
import "./cds-components.css";
// 规范主题层（2026-12-01《Agent 桌面端 UI 规范》）：把「规范角色」映射到官方 CDS 令牌。
// 必须在 cds-adapter.css **之后** —— 暗色实际渲染值来自适配层的官方映射（实测 --bg-100
// 解析成 `from var(--surface-1) h s l` → #151515，不是 tokens.css 的暗色块），
// 所以覆盖必须发生在适配层之后。本层不新增颜色，只做角色 → 官方令牌的映射。
import "./cairn-theme.css";

// 减弱动效落位（应用内开关 + 系统媒体查询两路事实 ⇒ 一个根属性）。
bootMotionPref();
document.body.setAttribute("data-dsh-claude-style", "");
document.body.setAttribute("data-dsh-claude-palette", "claude");
document.body.setAttribute("data-dsh-claude-brand", "claude");

const PopoutApp = lazy(() => import("./components/PopoutApp").then((m) => ({ default: m.PopoutApp })));
const App = lazy(() => import("./App").then((m) => ({ default: m.App })));

/** P1 主窗与弹窗都只消费主题表面；壁纸视图 hook 不再进入主运行路径。 */
function Root(): React.JSX.Element {
  // 路由：`#pane=<kind>[&session=<id>]` = 独立窗格窗口（弹出）；其余 = 主窗口。
  // 主窗口专属 ToastHost：首次成功/失败提示时才加载 sonner；弹窗窗格没有发 toast 的调用面。
  const popout = parsePaneHash(window.location.hash);
  if (popout !== null) {
    return <PopoutApp kind={popout.kind} sessionId={popout.sessionId} workspace={popout.workspace} />;
  }
  return <><App /><ToastHost /></>;
}

createRoot(document.getElementById("root")!).render(
  <LocaleRuntime>
    <RenderErrorBoundary variant="page">
      <Suspense fallback={null}>
        <Root />
      </Suspense>
    </RenderErrorBoundary>
  </LocaleRuntime>,
);
