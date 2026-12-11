// 任务级权限覆盖的渲染层内存表（2026-12-06 业主裁定）。
//
// 最重要的一条：**选「完全允许」不发保存请求**。它只活在内存里，
// 所以重开应用后该任务回到覆盖前的安全档——这是结构性保证，不是读时降级。
// 反证方式：把 isDefaultPermissionMode 那道判断去掉，第 2 条会红。
import "./helpers/dom-host-install";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ElementNode } from "./helpers/dom-host";
import { runKey } from "../src/renderer/state/session-identity";
import {
  useSessionPermissionMode,
  type SessionPermissionModeState,
} from "../src/renderer/state/session-permission-mode";

let latest: SessionPermissionModeState | null = null;
let activeId: string | null = "same";
let activeWorkspace: string | null = "/a";
let setLastError: (message: string, sessionId?: string, workspace?: string | null) => void;

function Probe(): React.JSX.Element {
  const [, force] = useState(0);
  latest = useSessionPermissionMode({ activeId, activeWorkspace, force, setLastError });
  return <div>{latest.activeOverride ?? "none"}</div>;
}


async function mount(): Promise<{ host: ElementNode; root: Root }> {
  const host = globalThis.document.createElement("div") as unknown as ElementNode;
  (globalThis.document.body as unknown as ElementNode).appendChild(host);
  let root: Root = null as unknown as Root;
  await act(async () => {
    root = createRoot(host as unknown as HTMLElement);
    root.render(<Probe />);
    await Promise.resolve();
  });
  return { host, root };
}

afterEach(() => {
  latest = null;
  activeId = "same";
  activeWorkspace = "/a";
  (globalThis.window as unknown as { agent?: unknown }).agent = undefined;
});

describe("useSessionPermissionMode", () => {
  it("新任务没有覆盖：跟随默认档，内存表是空的", async () => {
    setLastError = vi.fn();
    const { host, root } = await mount();
    try {
      expect(host.textContent).toBe("none");
      expect(latest?.activeOverride).toBeUndefined();
      expect(latest?.modeBySession.current.size).toBe(0);
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("自动模式覆盖：进内存表并落 sidecar", async () => {
    const sessionPrefsSet = vi.fn(async () => ({ ok: true }));
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = { sessionPrefsSet };
    setLastError = vi.fn();
    const { host, root } = await mount();
    try {
      await act(async () => { latest?.selectSessionMode("auto"); await Promise.resolve(); });
      expect(host.textContent).toBe("auto");
      expect(latest?.modeBySession.current.get(runKey("/a", "same"))).toBe("auto");
      expect(sessionPrefsSet).toHaveBeenCalledWith("same", { mode: "auto" }, "/a");
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("完全允许：只进内存表，**绝不发保存请求**（重启即失效）", async () => {
    const sessionPrefsSet = vi.fn(async () => ({ ok: true }));
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = { sessionPrefsSet };
    setLastError = vi.fn();
    const { host, root } = await mount();
    try {
      await act(async () => { latest?.selectSessionMode("full-access"); await Promise.resolve(); });
      expect(host.textContent).toBe("full-access");
      expect(latest?.modeBySession.current.get(runKey("/a", "same"))).toBe("full-access");
      expect(sessionPrefsSet).not.toHaveBeenCalled();
      expect(setLastError).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("只读覆盖也落盘（收紧同样要记住）", async () => {
    const sessionPrefsSet = vi.fn(async () => ({ ok: true }));
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = { sessionPrefsSet };
    setLastError = vi.fn();
    const { host, root } = await mount();
    try {
      await act(async () => { latest?.selectSessionMode("read-only"); await Promise.resolve(); });
      expect(sessionPrefsSet).toHaveBeenCalledWith("same", { mode: "read-only" }, "/a");
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("换工作区同 id 是另一条任务：覆盖不串台", async () => {
    const sessionPrefsSet = vi.fn(async () => ({ ok: true }));
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = { sessionPrefsSet };
    setLastError = vi.fn();
    const { host, root } = await mount();
    try {
      await act(async () => { latest?.selectSessionMode("auto"); await Promise.resolve(); });
      expect(latest?.modeBySession.current.get(runKey("/a", "same"))).toBe("auto");
      activeWorkspace = "/b";
      await act(async () => { root.render(<Probe />); await Promise.resolve(); });
      expect(host.textContent).toBe("none");
      expect(latest?.modeBySession.current.has(runKey("/b", "same"))).toBe(false);
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("首页（无任务）不调这里：既不写表也不落盘", async () => {
    const sessionPrefsSet = vi.fn(async () => ({ ok: true }));
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = { sessionPrefsSet };
    activeId = null;
    setLastError = vi.fn();
    const { host, root } = await mount();
    try {
      await act(async () => { latest?.selectSessionMode("auto"); await Promise.resolve(); });
      expect(host.textContent).toBe("none");
      expect(latest?.modeBySession.current.size).toBe(0);
      expect(sessionPrefsSet).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("落盘被拒 ⇒ 出声，不静默", async () => {
    const sessionPrefsSet = vi.fn(async () => ({ ok: false, error: "盘满了" }));
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = { sessionPrefsSet };
    setLastError = vi.fn();
    const { host, root } = await mount();
    try {
      await act(async () => { latest?.selectSessionMode("auto"); await Promise.resolve(); await Promise.resolve(); });
      expect(setLastError).toHaveBeenCalled();
      expect(String((setLastError as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0])).toContain("任务权限保存失败");
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });
});