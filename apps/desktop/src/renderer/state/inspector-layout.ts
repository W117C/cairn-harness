import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { inspectorOverlays, inspectorWidth } from "../inspector-pref";

export function useInspectorLayout(
  group: RefObject<HTMLDivElement | null>,
  panel: RefObject<PanelImperativeHandle | null>,
  collapsed: boolean,
) {
  const [initial] = useState(() => {
    try { return Number(window.localStorage.getItem("cairn.inspector.width")); } catch { return 0; }
  });
  const saved = useRef(initial);
  const [inspectorDefault] = useState(() => inspectorWidth(window.innerWidth, initial));
  const [overlay, setOverlay] = useState(() => window.innerWidth <= 1160);

  useLayoutEffect(() => {
    const host = group.current;
    if (!host) return;
    const fit = () => {
      const width = host.clientWidth;
      if (!width) return;
      const narrow = inspectorOverlays(window.innerWidth, width);
      setOverlay(narrow);
      const ref = panel.current;
      if (!ref || collapsed || ref.isCollapsed()) return;
      // 收窄时只改变在屏宽度，恢复后仍用用户的选择。覆盖层留出一段可点击的背景。
      const desired = inspectorWidth(window.innerWidth, saved.current);
      const limit = narrow ? Math.min(window.innerWidth * .93, Math.max(320, width - 48)) : width - 423;
      const px = Math.min(desired, Math.floor(limit));
      if (Math.abs(ref.getSize().inPixels - px) >= 1) ref.resize(px);
    };
    // 观察器直接写回分栏会触发同一帧的循环布局。合并到下一帧再调整。
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(host);
    window.addEventListener("resize", schedule);
    fit();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, [group, panel, collapsed, overlay]);

  // 分隔条的键盘或指针操作结束时才记录，布局重算、启动和专注模式不写偏好。
  const rememberWidth = (percent: number | undefined) => {
    const host = group.current;
    if (!host || percent === undefined) return;
    // 键盘操作的回调早于 DOM 更新，按本次布局计算，避免保存上一次的宽度。
    const divider = host.querySelector<HTMLElement>(".pane-handle")?.offsetWidth ?? 0;
    const px = Math.round((host.clientWidth - divider) * percent / 100);
    if (overlay || px < 320 || px > 650) return;
    saved.current = px;
    try { window.localStorage.setItem("cairn.inspector.width", String(px)); } catch { /* 仅本窗口生效 */ }
  };
  return { inspectorDefault, overlay, rememberWidth };
}
