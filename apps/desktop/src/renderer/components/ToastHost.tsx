import { useEffect, useState } from "react";
import { subscribeToastHost } from "../toast";

type ToasterComponent = (typeof import("sonner"))["Toaster"];

/** 首次提示请求后才挂载 sonner；空提示路径不下载、不解析 Toast 样式与状态机。 */
export function ToastHost(): React.JSX.Element | null {
  const [toaster, setToaster] = useState<{ Component: ToasterComponent } | null>(null);
  useEffect(() => subscribeToastHost((module) => setToaster({ Component: module.Toaster })), []);
  if (toaster === null) return null;
  const Toaster = toaster.Component;
  // v4.1：两套提示收成一套——底部居中（视图 toast 也走这里，不再自绘 DOM）。
  return <Toaster position="bottom-center" gap={8} toastOptions={{ className: "cairn-toast" }} />;
}
