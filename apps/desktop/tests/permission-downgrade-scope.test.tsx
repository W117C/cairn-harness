// 审批卡「连拦降级」的作用域（2026-12-06 业主裁定）。
//
// 改前它直写 window.agent.setSettings({mode:"default"}) —— 一条任务里被连拦，
// 会把**所有新任务**的默认档一起改掉。降级是这条任务的断路器，不是全局设置。
// 现在它走 permissionGuard.apply 同一条路：有任务写覆盖，无任务写默认。
//
// 反证：把 onDowngrade 改回直写 setSettings，第 1、2 条会红。
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import "./helpers/dom-host-install";
import { createRoot, type Root } from "react-dom/client";
import type { ElementNode } from "./helpers/dom-host";
import { usePermissionConfirm } from "../src/renderer/state/use-permission-confirm";
import { createRunStore } from "../src/renderer/state/run-store";
import { readAppSurface } from "./helpers/app-surface";
import type { PermissionMode } from "../../../src/permissions/modes";

let latest: ReturnType<typeof usePermissionConfirm> | null = null;
let activeId: string | null = "s1";
const selectSessionMode = vi.fn();
const setMode = vi.fn();
const notices: string[] = [];

function Probe(): React.JSX.Element {
  latest = usePermissionConfirm({
    mode: "auto",
    setMode,
    activeId,
    activeWorkspace: "/w",
    runStore: createRunStore(),
    setLastNotice: (m: string) => { notices.push(m); },
    setLastError: () => undefined,
    selectSessionMode,
  });
  return <div />;
}

async function mount(): Promise<{ host: ElementNode; root: Root }> {
  const host = document.createElement("div") as unknown as ElementNode;
  (document.body as unknown as ElementNode).appendChild(host);
  let root: Root = null as unknown as Root;
  await act(async () => {
    root = createRoot(host as unknown as HTMLElement);
    root.render(<Probe />);
    await Promise.resolve();
  });
  return { host, root };
}

describe("连拦降级只动本任务", () => {
  it("审批卡按钮接的是 permissionGuard.apply，不再直写全局设置", () => {
    const surface = readAppSurface();
    expect(surface).toContain('onDowngrade={() => { permissionGuard.apply("default"); }}');
    expect(surface).not.toContain('void window.agent.setSettings({ mode: "default" })');
  });

  it("有任务时 apply 写任务覆盖，绝不碰 setSettings", async () => {
    const setSettings = vi.fn(async () => ({}));
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = { setSettings };
    selectSessionMode.mockClear();
    setMode.mockClear();
    notices.length = 0;
    activeId = "s1";
    const { host, root } = await mount();
    try {
      act(() => { latest?.apply("default"); });
      expect(selectSessionMode).toHaveBeenCalledExactlyOnceWith("default");
      expect(setSettings).not.toHaveBeenCalled();
      expect(setMode).not.toHaveBeenCalled();
      expect(notices.join("\n")).toContain("已切换到");
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
      (globalThis.window as unknown as { agent?: unknown }).agent = undefined;
    }
  });

  it("无任务（首页）时才写默认档——这是它唯一该写全局的场合", async () => {
    const setSettings = vi.fn(async () => ({}));
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = { setSettings };
    selectSessionMode.mockClear();
    activeId = null;
    const { host, root } = await mount();
    try {
      await act(async () => { latest?.apply("default"); await Promise.resolve(); });
      expect(setSettings).toHaveBeenCalledExactlyOnceWith({ mode: "default" });
      expect(selectSessionMode).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
      (globalThis.window as unknown as { agent?: unknown }).agent = undefined;
      activeId = "s1";
    }
  });

  it("危险档仍先出确认卡，确认前不落任何一档", async () => {
    selectSessionMode.mockClear();
    activeId = "s1";
    const { host, root } = await mount();
    try {
      act(() => { latest?.cycle("full-access" as PermissionMode); });
      expect(selectSessionMode).not.toHaveBeenCalled();
      expect(latest?.permissionConfirm).toBe("full-access");
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });
});