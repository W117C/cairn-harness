import "./helpers/dom-host-install";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserPane } from "../src/renderer/components/BrowserPane";

const a = "http://127.0.0.1:5111/";
const b = "http://127.0.0.1:5222/";

describe("BrowserPane 本地预览自动刷新", () => {
  let root: Root;
  let viewId: string;
  let push: Parameters<typeof window.agent.onBrowserState>[0];
  const browserNav = vi.fn(async () => {});

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    browserNav.mockClear();
    vi.stubGlobal("window", { ...window, agent: {
      browserSetAllowedHosts: async () => {},
      browserBounds: async () => {},
      browserClose: async () => {},
      browserOpen: async (id: string) => { viewId = id; return { ok: true }; },
      browserNav,
      onBrowserState: (cb: typeof push) => { push = cb; return () => {}; },
    } });
    root = createRoot(document.createElement("div"));
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    vi.unstubAllGlobals();
  });

  const render = (initialUrl: string, workspaceRunning: boolean, openTarget?: { url: string; seq: number }) => act(async () => {
    root.render(<BrowserPane active initialUrl={initialUrl} workspaceRunning={workspaceRunning} openTarget={openTarget} />);
  });
  const state = (url: string, loading: boolean) => act(async () => {
    push({ id: viewId, url, loading, title: "", canGoBack: false, canGoForward: false });
  });

  it("从 A 切到 B 后快速改完：收束时仍是 A 的地址，等 B 首屏加载完只补刷一次", async () => {
    await render(a, false);
    await state(a, false);
    await render(b, true);
    await state(a, true);
    await render(b, false);
    await state(b, true);
    expect(browserNav).not.toHaveBeenCalled();
    await state(b, false);
    await state(b, false);
    expect(browserNav.mock.calls).toEqual([[viewId, "reload"]]);
  });

  it("收束时已报 B 的地址但还在加载，不抢在首屏完成前刷新", async () => {
    await render(b, true);
    await state(b, true);
    await render(b, false);
    expect(browserNav).not.toHaveBeenCalled();
    await state(b, false);
    expect(browserNav.mock.calls).toEqual([[viewId, "reload"]]);
  });

  it("首屏已完成时收束立即刷新，刷新本身的加载事件不会触发第二次", async () => {
    await render(b, true);
    await state(b, false);
    await render(b, false);
    expect(browserNav.mock.calls).toEqual([[viewId, "reload"]]);
    await state(b, true);
    await state(b, false);
    expect(browserNav).toHaveBeenCalledTimes(1);
  });

  it("切换目标与收束同拍、或等待期间换了目标，不把旧任务的刷新带到新页面", async () => {
    await render(a, true);
    await render(b, false);
    await state(b, false);
    await render(a, true);
    await render(a, false);
    await render(b, false);
    await state(a, false);
    await state(b, false);
    expect(browserNav).not.toHaveBeenCalled();
  });

  it("用户已经发起另一个导航，不能按旧的预览地址刷新", async () => {
    await render(b, true);
    await state(b, false);
    await render(b, false, { url: a, seq: 1 });
    await state(a, false);
    await state(b, false);
    expect(browserNav).not.toHaveBeenCalled();
  });

  it("等待期间离开预览，回来也不补刷", async () => {
    await render(b, true);
    await render(b, false);
    await state("https://example.com/", false);
    await state(b, false);
    expect(browserNav).not.toHaveBeenCalled();
  });

  it("等待期间又开跑，等最后一轮结束才刷新", async () => {
    await render(b, true);
    await state(b, true);
    await render(b, false);
    await render(b, true);
    await state(b, false);
    expect(browserNav).not.toHaveBeenCalled();
    await render(b, false);
    expect(browserNav.mock.calls).toEqual([[viewId, "reload"]]);
  });

  it("用户打开同站其他页面也会取消排队的刷新", async () => {
    await render(b, true);
    await state(b, true);
    await render(b, false);
    const url = b + "details";
    await render(b, false, { url, seq: 1 });
    await state(url, false);
    expect(browserNav).not.toHaveBeenCalled();
  });
});
