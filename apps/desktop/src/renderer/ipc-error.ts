// IPC 错误人话化（2026-12-07 试用反馈 3）。
//
// 缺陷本体：providerSave 在没有打开项目时，渲染层 catch 到的是 Electron 的
// 「Error invoking remote method 'agent:provider-save': Error: 工作区未知——
// 先在当前窗口打开一个项目」。用户看到的是这串内部话。
//
// 口径：人话在前、技术原文进 detail（ErrorStrip 的折叠）。认得的几类错误
// 给人话标题 + 下一步；认不出的给通用人话 + 原文进详情。
// 本模块纯函数（无 IO、无时钟），判卷可直接钉；调用方按 SurfaceError 的
// title/body/next/detail 渲染。
import type { SurfaceError } from "./surface-error";

export interface IpcErrorCopy {
  /** 标题：这件事怎么了（坏在哪一步）。 */
  title: string;
  /** 原因（可选）：一句话为什么没成。 */
  body?: string;
  /** 下一步（可选）：用户现在能做的事。 */
  next?: string;
}

const KIND_PATTERNS: readonly { test: RegExp; copy: IpcErrorCopy }[] = [
  {
    test: /工作区未知|先在当前窗口打开一个项目|先打开一个项目/,
    copy: {
      title: "还没有打开项目",
      body: "供应商配置要存在当前项目的工作区里，没有项目就无处可存。",
      next: "先在左侧打开一个项目，再回来保存。",
    },
  },
  {
    test: /调用窗口已关闭/,
    copy: {
      title: "窗口已关闭",
      body: "这次操作所在的窗口已经关了，保存没有完成。",
      next: "重新打开应用再试一次。",
    },
  },
  {
    test: /安全存储不可用|safeStorage/,
    copy: {
      title: "系统安全存储不可用",
      body: "密钥存不进本机钥匙串，暂时无法保存。",
      next: "确认系统钥匙串可用后再试。密钥不会写入明文文件。",
    },
  },
];

/** 一条认不出的错误的人话（title 已定，只补 body/next 占位——保持调用方简单）。 */
export function humanizeIpcError(err: unknown, fallbackTitle: string): SurfaceError {
  const raw = err instanceof Error ? err.message : String(err);
  for (const { test, copy } of KIND_PATTERNS) {
    if (test.test(raw)) {
      return { title: copy.title, body: copy.body, next: copy.next, detail: raw };
    }
  }
  return {
    title: fallbackTitle,
    next: "如果反复出现，可以展开「技术详情」把原文发给开发者看。",
    detail: raw,
  };
}
