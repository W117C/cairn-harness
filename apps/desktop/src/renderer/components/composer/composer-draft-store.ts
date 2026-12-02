// 第 1312 页：草稿桶的落盘读取从 Composer 拆出（键解析仍在 ../drafts，内存桶仍归 Composer 的 useRef）。
// 草稿持久化（2026-10-18）：localStorage 在渲染层已有先例（侧栏宽度/浏览器白名单）。
// 只存文本草稿；附件不落盘（路径可能失效，不能让下次启动带着一堆已删除的文件）。
import { DRAFTS_KEY } from "../../drafts";

/** 懒读取的桶缓存：一个进程只解析一遍 localStorage（坏数据当没有）。 */
let storedDraftsCache: Map<string, string> | null = null;

/** 上次退出时落盘的草稿桶（会话/工作区引用键 → 文本）。 */
export function storedDrafts(): Map<string, string> {
  if (storedDraftsCache !== null) return storedDraftsCache;
  storedDraftsCache = new Map();
  if (typeof window === "undefined") return storedDraftsCache;
  try {
    const raw = window.localStorage.getItem(DRAFTS_KEY);
    const obj: unknown = raw === null ? null : JSON.parse(raw);
    if (obj !== null && typeof obj === "object") {
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        if (typeof v === "string") storedDraftsCache.set(k, v);
      }
    }
  } catch { /* 坏数据当没有 */ }
  return storedDraftsCache;
}
