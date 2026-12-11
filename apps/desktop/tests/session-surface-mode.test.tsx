import "./helpers/dom-host-install";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ElementNode } from "./helpers/dom-host";
import { runKey } from "../src/renderer/state/session-identity";
import {
  useSessionSurfaceMode,
  type SessionSurfaceModeState,
} from "../src/renderer/state/session-surface-mode";

let latest: SessionSurfaceModeState | null = null;
let activeId: string | null = "same";
let activeWorkspace: string | null = "/a";
let setLastError: (message: string, sessionId?: string, workspace?: string | null) => void;

function Probe(): React.JSX.Element {
  latest = useSessionSurfaceMode({ activeId, activeWorkspace, setLastError });
  return <div>{latest.activeSurfaceMode}:{latest.pendingSurfaceMode}</div>;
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

describe("useSessionSurfaceMode", () => {
  it("defaults a legacy active session to Code without writing a preference", async () => {
    setLastError = vi.fn();
    const { host, root } = await mount();
    try {
      expect(host.textContent).toBe("code:code");
      expect(latest?.surfaceModeBySession.current.size).toBe(0);
      expect(setLastError).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("selects and persists the active workspace-qualified session immediately", async () => {
    const sessionPrefsSet = vi.fn(async () => ({ ok: true }));
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = { sessionPrefsSet };
    setLastError = vi.fn();
    const { host, root } = await mount();
    try {
      await act(async () => { latest?.selectSurfaceMode("claude"); await Promise.resolve(); });
      expect(host.textContent).toBe("claude:code");
      expect(latest?.surfaceModeBySession.current.get(runKey("/a", "same"))).toBe("claude");
      expect(sessionPrefsSet).toHaveBeenCalledWith("same", { surfaceMode: "claude" }, "/a");
      activeWorkspace = "/b";
      await act(async () => { root.render(<Probe />); await Promise.resolve(); });
      expect(host.textContent).toBe("code:code");
      expect(latest?.surfaceModeBySession.current.has(runKey("/b", "same"))).toBe(false);
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("home selection updates pending mode without creating or saving a session", async () => {
    const sessionPrefsSet = vi.fn(async () => ({ ok: true }));
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = { sessionPrefsSet };
    activeId = null;
    setLastError = vi.fn();
    const { host, root } = await mount();
    try {
      await act(async () => { latest?.selectSurfaceMode("claude"); await Promise.resolve(); });
      expect(host.textContent).toBe("claude:claude");
      expect(sessionPrefsSet).not.toHaveBeenCalled();
      expect(latest?.surfaceModeBySession.current.size).toBe(0);
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("surfaces a save rejection without rolling back the visible active choice", async () => {
    const sessionPrefsSet = vi.fn(async () => ({ ok: false, error: "disk full" }));
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = { sessionPrefsSet };
    setLastError = vi.fn();
    const { host, root } = await mount();
    try {
      await act(async () => { latest?.selectSurfaceMode("claude"); await Promise.resolve(); await Promise.resolve(); });
      expect(host.textContent).toBe("claude:code");
      expect(latest?.surfaceModeBySession.current.get(runKey("/a", "same"))).toBe("claude");
      expect(setLastError).toHaveBeenCalledWith(expect.stringContaining("disk full"), "same", "/a");
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });
});
