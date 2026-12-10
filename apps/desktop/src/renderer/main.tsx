import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { parsePaneHash } from "./components/panes";
import { RenderErrorBoundary } from "./components/RenderErrorBoundary";
import { LocaleRuntime } from "./components/LocaleRuntime";
import { ToastHost } from "./components/ToastHost";
import "./codex-palette.css";
import "./tokens.css";
import "./styles.css";
import "./styles/pages.css";
import "./styles/workbench.css";
import "./entrance.css";
import "./wallpaper.css";
import "./components/ui/ui.css";
import "./components/conversation-rail.css";
import "./components/session-header.css";
import "./components/ambient-field.css";
import { bootMotionPref } from "./state/motion-pref";
import { beginEntrance } from "./state/app-entrance";
import "./cairn-theme.css";

// 减弱动效落位（应用内开关 + 系统媒体查询两路事实 ⇒ 一个根属性）。
bootMotionPref();
// 壳入场：与启动屏淡出同时起步（900ms 后自动摘掉根属性）。
beginEntrance();

const isPopout = typeof window !== "undefined" && parsePaneHash(window.location.hash) !== null;
const preloadApp = isPopout ? null : import("./App").then((m) => ({ default: m.App }));
const PopoutApp = lazy(() => import("./components/PopoutApp").then((m) => ({ default: m.PopoutApp })));
const App = lazy(() => preloadApp ?? import("./App").then((m) => ({ default: m.App })));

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
