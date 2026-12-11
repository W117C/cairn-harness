type SonnerModule = typeof import("sonner");
type ToastKind = "default" | "success" | "error";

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

function show(kind: ToastKind, message: string, duration?: number): void {
  requested = true;
  void loadSonner().then(
    (mod) => {
      // 不带时长时保持「单参调用」形状：宿主默认档，调用点不感知 options。
      if (kind === "default") {
        if (duration === undefined) mod.toast(message);
        else mod.toast(message, { duration });
      } else if (duration === undefined) mod.toast[kind](message);
      else mod.toast[kind](message, { duration });
    },
    (err: unknown) => { console.error("[toast] 提示组件加载失败:", err instanceof Error ? err.message : String(err)); },
  );
}

/** 回执（权限档切换、复制、方案开关…）的停留时长：2s（业主定档，2026-12-07）。
 *  单源在这里——回执从提示条改走 toast 后（ADR 0021），时长仍是同一条事实。 */
export const NOTICE_TOAST_MS = 2000;

/** 轻量提示入口：首次调用时才加载 sonner；调用点不依赖返回 id。 */
export const toast = Object.assign(
  (message: string): void => { show("default", message); },
  {
    success: (message: string): void => show("success", message),
    error: (message: string): void => show("error", message),
    /** 「看过就够」的回执：短档，不常驻。 */
    notice: (message: string): void => show("default", message, NOTICE_TOAST_MS),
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
