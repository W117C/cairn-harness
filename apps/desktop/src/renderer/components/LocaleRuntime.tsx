import { useEffect, useState, type ReactNode } from "react";
import { connectLocaleBroadcast, hydrateLocale } from "../state/locale";

/** 主窗口与弹出窗共用的启动门：首次设置读取结束（失败也结束）后才挂应用。 */
export function LocaleRuntime(props: { children: ReactNode }): React.JSX.Element | null {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    const disconnect = connectLocaleBroadcast();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, 1200); });
    void Promise.race([hydrateLocale(), timeout]).finally(() => {
      if (timer !== null) clearTimeout(timer);
      if (active) setReady(true);
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      active = false;
      disconnect();
    };
  }, []);

  return ready ? <>{props.children}</> : null;
}
