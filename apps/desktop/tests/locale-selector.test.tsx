import "./helpers/dom-host-install";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { GeneralSection } from "../src/renderer/components/settings/GeneralSection";
import { LocaleRuntime } from "../src/renderer/components/LocaleRuntime";
import { RenderErrorBoundary } from "../src/renderer/components/RenderErrorBoundary";
import { PaneDock } from "../src/renderer/components/PaneDock";
import { SettingsPanel } from "../src/renderer/components/SettingsPanel";
import { connectLocaleBroadcast, getLocale, getStrings, setLocale, useStrings } from "../src/renderer/state/locale";
import { DEFAULT_SETTINGS, type AppSettings } from "../../../src/main/settings";
import { fire, reactPropsOf, type ElementNode } from "./helpers/dom-host";
import { readAppSurface, readRendererFile } from "./helpers/app-surface";

const noop = (): void => undefined;
const settings = (locale: AppSettings["locale"]): AppSettings => ({ ...DEFAULT_SETTINGS, locale });

function general(locale: AppSettings["locale"], onLocaleChange: (next: AppSettings["locale"]) => void): React.JSX.Element {
  return (
    <GeneralSection
      settings={settings(locale)}
      textSize="md"
      uiSize="2"
      onSave={noop}
      onLocaleChange={onLocaleChange}
      onCtrlTab={noop}
      onTextSize={noop}
      onUiSize={noop}
      onWindowVibrancy={noop}
      onNotify={noop}
      onWallpaperPick={noop}
      onWallpaperOpacity={noop}
      onWallpaperScrim={noop}
      onWallpaperGlass={noop}
      onWallpaperClear={noop}
      wallpaperUnavailable={false}
      onWallpaperRotation={noop}
    />
  );
}

function elements(node: ElementNode): ElementNode[] {
  return node.childNodes.flatMap((child) => child.nodeType === 1 ? [child, ...elements(child)] : []);
}

function find(node: ElementNode, predicate: (element: ElementNode) => boolean): ElementNode {
  for (const element of elements(node)) if (predicate(element)) return element;
  throw new Error("element not found");
}

let roots: Root[] = [];
let hosts: ElementNode[] = [];

function mount(node: React.ReactNode): ElementNode {
  const host = document.createElement("div") as unknown as ElementNode;
  document.body.appendChild(host as unknown as HTMLElement);
  let root!: Root;
  act(() => {
    root = createRoot(host as unknown as HTMLElement);
    root.render(node);
  });
  roots.push(root);
  hosts.push(host);
  return host;
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  for (const host of hosts.splice(0)) host.parentNode?.removeChild(host);
  (globalThis.window as unknown as { agent?: unknown }).agent = undefined;
  setLocale("zh-CN");
  vi.unstubAllGlobals();
});

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
}

function settingsApi(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const initial = { ...DEFAULT_SETTINGS, locale: "zh-CN" as const };
  return {
    getSettings: vi.fn(async () => ({ ...initial })),
    setSettings: vi.fn(async (patch: Partial<typeof initial>) => ({ ...initial, ...patch })),
    providerKeyStatus: vi.fn(async () => ({ available: true, stored: [], envActive: false })),
    getProviderInfo: vi.fn(async () => ({
      kind: "openai", provider: "DeepSeek", model: "deepseek-chat", modelId: "deepseek-chat",
      models: [], providers: [], keyConfigured: true,
    })),
    getState: vi.fn(async () => ({ about: null, license: null, settingsIssue: null })),
    capabilities: vi.fn(async () => ({
      search: { kind: "unset" },
      vision: { state: "undeclared", modelId: null, declaredModalities: [] },
    })),
    ...overrides,
  };
}

describe("General language selector", () => {
  it("renders a named bilingual radiogroup with roving selection", () => {
    const html = renderToStaticMarkup(general("zh-CN", noop));
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="界面语言"');
    expect(html).toContain("简体中文");
    expect(html).toContain("English");
    const radios = [...html.matchAll(/<button[^>]*role="radio"[^>]*aria-label="(?:简体中文|English)"[^>]*aria-checked="(true|false)"[^>]*tabindex="(-?\d+)"/g)];
    expect(radios.map((match) => [match[1], match[2]])).toEqual([["true", "0"], ["false", "-1"]]);
  });

  it("selecting English emits en-US and immediately moves checked/tab state", () => {
    const onLocaleChange = vi.fn();
    let chooseEnglish!: () => void;
    function Probe(): React.JSX.Element {
      const [locale, setChosen] = useState<AppSettings["locale"]>("zh-CN");
      chooseEnglish = () => setChosen("en-US");
      return general(locale, (next) => { onLocaleChange(next); setChosen(next); });
    }
    const host = mount(<Probe />);
    const english = find(host, (element) => element.tagName === "BUTTON" && element.getAttribute("aria-label") === "English");
    act(() => fire(english, "onClick"));
    expect(onLocaleChange).toHaveBeenCalledWith("en-US");
    expect(english.getAttribute("aria-checked")).toBe("true");
    expect(english.getAttribute("tabindex")).toBe("0");
    act(() => chooseEnglish());
  });

  it("arrow keys use the shared radio navigation and focus the selected radio", () => {
    const onLocaleChange = vi.fn();
    function Probe(): React.JSX.Element {
      const [locale, setChosen] = useState<AppSettings["locale"]>("zh-CN");
      return general(locale, (next) => { onLocaleChange(next); setChosen(next); });
    }
    const host = mount(<Probe />);
    const chinese = find(host, (element) => element.tagName === "BUTTON" && element.getAttribute("aria-label") === "简体中文");
    const radios = [chinese, find(host, (element) => element.tagName === "BUTTON" && element.getAttribute("aria-label") === "English")];
    Object.defineProperty(chinese, "parentElement", { value: { querySelectorAll: () => radios } });
    const event = { key: "ArrowRight", preventDefault: vi.fn(), currentTarget: chinese };
    const props = reactPropsOf(chinese) as { onKeyDown: (event: unknown) => void };
    act(() => props.onKeyDown(event));
    expect(event.preventDefault).toHaveBeenCalled();
    expect(onLocaleChange).toHaveBeenCalledWith("en-US");
    expect(document.activeElement).toBe(radios[1]);
  });

  it("the selector follows settings.locale rather than a second local source", () => {
    const html = renderToStaticMarkup(general("en-US", noop));
    const radios = [...html.matchAll(/<button[^>]*role="radio"[^>]*aria-label="(?:简体中文|English)"[^>]*aria-checked="(true|false)"[^>]*tabindex="(-?\d+)"/g)];
    expect(radios.map((match) => [match[1], match[2]])).toEqual([["false", "-1"], ["true", "0"]]);
  });
});

describe("PaneDock active-catalog labels", () => {
  it("renders the visible pane label and section ARIA label in English", () => {
    setLocale("en-US");
    const html = renderToStaticMarkup(<PaneDock tabs={["terminal"]} events={[]} onClose={noop} />);
    expect(html).toContain('aria-label="Switch to Terminal pane"');
    expect(html).toContain(">Terminal</button>");
    expect(html).toContain('aria-label="Terminal pane"');
    expect(html).toContain('aria-label="Close Terminal pane"');
  });
});

describe("locale persistence component path", () => {
  it("writes the exact locale payload, switches runtime, and shows save feedback", async () => {
    const api = settingsApi();
    (globalThis.window as unknown as { agent: unknown }).agent = api;
    const onSettingsSaved = vi.fn();
    const host = mount(<SettingsPanel onClose={noop} onSettingsSaved={onSettingsSaved} />);
    await flush();
    const english = find(host, (element) => element.tagName === "BUTTON" && element.getAttribute("aria-label") === "English");
    act(() => fire(english, "onClick"));
    await flush();
    expect(api.setSettings).toHaveBeenCalledTimes(1);
    expect(api.setSettings).toHaveBeenCalledWith({ locale: "en-US" });
    expect(getLocale()).toBe("en-US");
    expect(english.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("已保存 ✓");
    expect(onSettingsSaved).toHaveBeenCalledTimes(1);
  });

  it("keeps the runtime unchanged and shows error feedback when persistence fails", async () => {
    const api = settingsApi({ setSettings: vi.fn(async () => { throw new Error("disk full"); }) });
    (globalThis.window as unknown as { agent: unknown }).agent = api;
    const onSettingsSaved = vi.fn();
    const host = mount(<SettingsPanel onClose={noop} onSettingsSaved={onSettingsSaved} />);
    await flush();
    const english = find(host, (element) => element.tagName === "BUTTON" && element.getAttribute("aria-label") === "English");
    act(() => fire(english, "onClick"));
    await flush();
    expect(api.setSettings).toHaveBeenCalledWith({ locale: "en-US" });
    expect(getLocale()).toBe("zh-CN");
    expect(english.getAttribute("aria-checked")).toBe("false");
    // 2026-12-02 业主第 1 条：人话与原文分层 —— 默认只显示「保存失败」，
    // 原文收在「查看详情」里（不再拼成「保存失败：disk full」一整串）。
    expect(host.textContent).toContain("保存失败");
    expect(host.textContent).not.toContain("保存失败：disk full");
    expect(find(host, (el) => (el.textContent ?? "").trim() === "技术详情")).toBeTruthy();
    expect(host.textContent).not.toContain("已保存 ✓");
    expect(onSettingsSaved).not.toHaveBeenCalled();
  });
});

describe("open settings panel locale broadcasts", () => {
  it("moves the selected radio on a broadcast without refreshing settings", async () => {
    const api = settingsApi();
    (globalThis.window as unknown as { agent: unknown }).agent = api;
    let broadcastListener: ((event: { data: unknown }) => void) | undefined;
    class Channel {
      addEventListener(_type: string, listener: (event: { data: unknown }) => void): void { broadcastListener = listener; }
      removeEventListener = vi.fn();
      postMessage = vi.fn();
      close = vi.fn();
    }
    vi.stubGlobal("BroadcastChannel", Channel);
    const disconnect = connectLocaleBroadcast();
    const host = mount(<SettingsPanel onClose={noop} />);
    await flush();

    expect(api.getSettings).toHaveBeenCalledTimes(1);
    expect(getLocale()).toBe("zh-CN");
    const chinese = find(host, (element) => element.tagName === "BUTTON" && element.getAttribute("aria-label") === "简体中文");
    const english = find(host, (element) => element.tagName === "BUTTON" && element.getAttribute("aria-label") === "English");
    const languageGroup = find(host, (element) => element.getAttribute("role") === "radiogroup" && element.getAttribute("aria-label") === "界面语言");
    expect(chinese.getAttribute("aria-checked")).toBe("true");
    expect(chinese.getAttribute("tabindex")).toBe("0");
    expect(english.getAttribute("aria-checked")).toBe("false");
    expect(english.getAttribute("tabindex")).toBe("-1");

    act(() => broadcastListener?.({ data: { type: "locale", locale: "en-US" } }));
    disconnect();
    await flush();

    expect(getLocale()).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
    expect(api.getSettings).toHaveBeenCalledTimes(1);
    expect(api.setSettings).not.toHaveBeenCalled();
    expect(chinese.getAttribute("aria-checked")).toBe("false");
    expect(chinese.getAttribute("tabindex")).toBe("-1");
    expect(english.getAttribute("aria-checked")).toBe("true");
    expect(english.getAttribute("tabindex")).toBe("0");
    expect(languageGroup.getAttribute("aria-label")).toBe("Language");
    expect(find(host, (element) => element.getAttribute("class") === "ui-row-label" && element.textContent === "Language")).toBeDefined();
    expect(getStrings().general.language).toBe("Language");
    expect(getStrings().general.languageEnglish).toBe("English");
  });
});

describe("settings refresh locale races", () => {
  it.each(["local", "broadcast"] as const)("does not let delayed refresh overwrite a newer %s choice", async (source) => {
    let resolveSettings!: (value: typeof DEFAULT_SETTINGS) => void;
    const api = settingsApi({
      getSettings: vi.fn(() => new Promise<typeof DEFAULT_SETTINGS>((resolve) => { resolveSettings = resolve; })),
    });
    (globalThis.window as unknown as { agent: unknown }).agent = api;
    let disconnect = (): void => undefined;
    let broadcastListener: ((event: { data: unknown }) => void) | undefined;
    if (source === "broadcast") {
      class Channel {
        addEventListener(_type: string, listener: (event: { data: unknown }) => void): void { broadcastListener = listener; }
        removeEventListener = vi.fn();
        postMessage = vi.fn();
        close = vi.fn();
      }
      vi.stubGlobal("BroadcastChannel", Channel);
      disconnect = connectLocaleBroadcast();
    }
    const host = mount(<SettingsPanel onClose={noop} />);
    await flush();
    act(() => {
      if (source === "local") setLocale("en-US");
      else broadcastListener?.({ data: { type: "locale", locale: "en-US" } });
    });
    resolveSettings({ ...DEFAULT_SETTINGS, locale: "zh-CN" });
    await flush();
    disconnect();
    expect(getLocale()).toBe("en-US");
    const english = find(host, (element) => element.tagName === "BUTTON" && element.getAttribute("aria-label") === "English");
    expect(english.getAttribute("aria-checked")).toBe("true");
  });
});

describe("locale runtime integration", () => {
  it("wires one shared runtime outside the root error boundary across the whole app surface", () => {
    const surface = readAppSurface();
    expect(surface.match(/<LocaleRuntime>/g)).toHaveLength(1);
    const main = readRendererFile("main.tsx");
    expect(main.indexOf("<LocaleRuntime>")).toBeLessThan(main.indexOf('<RenderErrorBoundary variant="page">'));
  });

  it("holds children through hydration, then mounts after a settings failure", async () => {
    const getSettings = vi.fn(async () => { throw new Error("offline"); });
    (globalThis.window as unknown as { agent: unknown }).agent = { getSettings };
    const host = mount(<LocaleRuntime><span data-child="true">ready</span></LocaleRuntime>);
    expect(host.textContent).toBe("");
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.textContent).toBe("ready");
    expect(getLocale()).toBe("zh-CN");
  });

  it("subscribes to cross-window locale messages without echoing", async () => {
    const listeners: Array<(event: { data: unknown }) => void> = [];
    const postMessage = vi.fn();
    const close = vi.fn();
    class Channel {
      constructor(readonly name: string) { expect(name).toBe("cairn.locale.v1"); }
      addEventListener(_type: string, listener: (event: { data: unknown }) => void): void { listeners.push(listener); }
      removeEventListener = vi.fn();
      postMessage = postMessage;
      close = close;
    }
    vi.stubGlobal("BroadcastChannel", Channel);
    (globalThis.window as unknown as { agent: unknown }).agent = { getSettings: async () => ({ locale: "zh-CN" }) };
    const host = mount(<LocaleRuntime><LocaleProbe /></LocaleRuntime>);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.textContent).toBe("新任务");
    act(() => listeners[0]?.({ data: { type: "locale", locale: "en-US" } }));
    expect(host.textContent).toBe("New task");
    expect(getLocale()).toBe("en-US");
    expect(postMessage).not.toHaveBeenCalled();
    act(() => listeners[0]?.({ data: { type: "locale", locale: "fr-FR" } }));
    expect(getLocale()).toBe("en-US");
    act(() => roots.pop()?.unmount());
    hosts.pop()?.parentNode?.removeChild(host);
    expect(close).toHaveBeenCalled();
  });

  it("keeps the runtime listener alive when a child crashes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let listener: ((event: { data: unknown }) => void) | undefined;
    const close = vi.fn();
    class Channel {
      addEventListener(_type: string, next: (event: { data: unknown }) => void): void { listener = next; }
      removeEventListener = vi.fn();
      postMessage = vi.fn();
      close = close;
    }
    vi.stubGlobal("BroadcastChannel", Channel);
    (globalThis.window as unknown as { agent: unknown }).agent = { getSettings: async () => ({ locale: "zh-CN" }) };
    function Crash(): React.JSX.Element { throw new Error("boom"); }
    const host = mount(<LocaleRuntime><RenderErrorBoundary variant="page"><Crash /></RenderErrorBoundary></LocaleRuntime>);
    await flush();
    expect(host.textContent).toContain("界面遇到问题");
    act(() => listener?.({ data: { type: "locale", locale: "en-US" } }));
    expect(host.textContent).toContain("Something went wrong");
    expect(close).not.toHaveBeenCalled();
    act(() => roots.pop()?.unmount());
    hosts.pop()?.parentNode?.removeChild(host);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("localizes an already-crashed error boundary without remounting", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    function Crash(): React.JSX.Element { throw new Error("boom"); }
    const host = mount(<RenderErrorBoundary variant="page"><Crash /></RenderErrorBoundary>);
    expect(host.textContent).toContain("界面遇到问题");
    expect(host.textContent).toContain("重试");
    act(() => setLocale("en-US"));
    expect(host.textContent).toContain("Something went wrong");
    expect(host.textContent).toContain("Retry");
    expect(host.textContent).toContain("Error details");
    expect(getStrings().crash.reload).toBe("Reload");
  });
});

function LocaleProbe(): React.JSX.Element {
  return <span>{useStrings().home.title}</span>;
}
