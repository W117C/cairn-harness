type SonnerModule = typeof import("sonner");
type ToastKind = "default" | "success" | "error";
export interface ToastOptions { duration?: number }

let modulePromise: Promise<SonnerModule> | null = null;
let loadedModule: SonnerModule | null = null;
let requested = false;
const listeners = new Set<(module: SonnerModule) => void>();

function loadSonner(): Promise<SonnerModule> {
  if (loadedModule !== null) return Promise.resolve(loadedModule);
  modulePromise ??= import("sonner").then(
    (module) => {
      loadedModule = module;
      for (const listener of listeners) listener(module);
      return module;
    },
    (err: unknown) => {
      // 瞬时读取失败不能让本轮进程永久失去提示能力；下一次请求重新试。
      modulePromise = null;
      throw err;
    },
  );
  return modulePromise;
}

function show(kind: ToastKind, message: string, options?: ToastOptions): void {
  requested = true;
  void loadSonner().then(
    (mod) => {
      // 只有带 options 时才传第二参：既有调用点与判卷按单参断言。
      if (kind === "default") {
        if (options === undefined) mod.toast(message);
        else mod.toast(message, options);
      } else if (options === undefined) mod.toast[kind](message);
      else mod.toast[kind](message, options);
    },
    (err: unknown) => { console.error("[toast] 提示组件加载失败:", err instanceof Error ? err.message : String(err)); },
  );
}

/** 轻量提示入口：首次调用时才加载 sonner；调用点不依赖返回 id。 */
export const toast = Object.assign(
  (message: string, options?: ToastOptions): void => { show("default", message, options); },
  {
    success: (message: string, options?: ToastOptions): void => show("success", message, options),
    error: (message: string, options?: ToastOptions): void => show("error", message, options),
  },
);

/** ToastHost 订阅首次请求；早于订阅发生的请求也会在订阅时立即补触发。 */
export function subscribeToastHost(listener: (module: SonnerModule) => void): () => void {
  listeners.add(listener);
  if (requested) {
    if (loadedModule !== null) listener(loadedModule);
    else void loadSonner().catch(() => undefined);
  }
  return () => { listeners.delete(listener); };
}
