import "./helpers/dom-host-install";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { GeneralSection } from "../src/renderer/components/settings/GeneralSection";
import type { CairnCapability } from "../src/renderer/components/CapabilityLinks";
import { SettingsPanel } from "../src/renderer/components/SettingsPanel";
import { openCairnCapability } from "../src/renderer/panes/WorkbenchOverlays";
import { setLocale } from "../src/renderer/state/locale";
import { DEFAULT_SETTINGS } from "../../../src/main/settings";
import { fire, type ElementNode } from "./helpers/dom-host";

const noop = (): void => undefined;

function general(onOpenCapability: (capability: CairnCapability) => void, pluginUpdateCount?: number): React.JSX.Element {
  return (
    <GeneralSection
      settings={DEFAULT_SETTINGS}
      textSize="md"
      uiSize="2"
      onSave={noop}
      onLocaleChange={noop}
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
      onOpenCapability={onOpenCapability}
      {...(pluginUpdateCount !== undefined ? { pluginUpdateCount } : {})}
    />
  );
}

function elements(node: ElementNode): ElementNode[] {
  return node.childNodes.flatMap((child) => child.nodeType === 1 ? [child, ...elements(child)] : []);
}

afterEach(() => { setLocale("zh-CN"); });

describe("CapabilityLinks in General", () => {
  it("renders six real, ordered capability links and the temporary P3 note", () => {
    const html = renderToStaticMarkup(general(noop));
    const linkTags = [...html.matchAll(/<button[^>]*data-capability="([^"]+)"[^>]*>/g)];
    const links = linkTags.map((match) => match[1]);
    expect(links).toEqual(["skills", "plugins", "memory", "automation", "team", "channels"]);
    for (const match of linkTags) expect(match[0]).not.toContain("disabled");
    for (const label of ["技能", "插件", "记忆", "自动化", "团队", "渠道"]) expect(html).toContain(label);
    expect(html).toContain("P3");
    expect(html).toContain("Customize/settings");
  });

  it("shows the real plugin update count on the General capability link", () => {
    const html = renderToStaticMarkup(general(noop, 3));
    expect(html).toContain('data-capability-badge="plugins"');
    expect(html).toContain('aria-label="插件，3 项"');
    expect(html).toMatch(/data-capability="plugins"[^>]*>[\s\S]*?capability-link-badge[^>]*>3</);
  });

  it("emits the exact capability id from each link", async () => {
    const onOpenCapability = vi.fn();
    const host = document.createElement("div") as unknown as ElementNode;
    document.body.appendChild(host as unknown as HTMLElement);
    let root: Root | null = null;
    await act(async () => { root = createRoot(host as unknown as HTMLElement); root.render(general(onOpenCapability)); });
    try {
      for (const capability of ["skills", "plugins", "memory", "automation", "team", "channels"] as const) {
        const link = elements(host).find((node) => node.getAttribute("data-capability") === capability);
        expect(link, capability).toBeDefined();
        act(() => { fire(link as ElementNode, "onClick"); });
        expect(onOpenCapability).toHaveBeenLastCalledWith(capability);
      }
      expect(onOpenCapability).toHaveBeenCalledTimes(6);
    } finally {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });

  it("uses active English labels for the hub and its P3 note", () => {
    setLocale("en-US");
    const html = renderToStaticMarkup(general(noop));
    expect(html).toContain(">Skills</span>");
    expect(html).toContain(">Plugins</span>");
    expect(html).toContain(">Memory</span>");
    expect(html).toContain(">Automation</span>");
    expect(html).toContain(">Team</span>");
    expect(html).toContain(">Channels</span>");
    expect(html).toContain("P3 will move this hub into the official Customize/settings window.");
  });
});

describe("capability routing", () => {
  it("keeps focus in an already-mounted panel when General opens a settings capability", async () => {
    (window as unknown as { agent: unknown }).agent = {
      getSettings: vi.fn(async () => DEFAULT_SETTINGS),
      providerKeyStatus: vi.fn(async () => ({ available: true, stored: [], envActive: false })),
      getProviderInfo: vi.fn(async () => ({ providers: [], models: [] })),
      getState: vi.fn(async () => ({ about: null, license: null, settingsIssue: null })),
      capabilities: vi.fn(async () => ({})),
      wallpaperDisplays: vi.fn(async () => ({ ok: true, displays: [] })),
    };
    const host = document.createElement("div") as unknown as ElementNode;
    document.body.appendChild(host as unknown as HTMLElement);
    let root: Root | null = null;
    function Panel(): React.JSX.Element {
      const [section, setSection] = useState<"general" | "skills" | "team" | "channels">("general");
      return <SettingsPanel onClose={noop} initialSection={section} onOpenCapability={(capability) => {
        if (capability === "skills" || capability === "team" || capability === "channels") setSection(capability);
      }} />;
    }
    await act(async () => { root = createRoot(host as unknown as HTMLElement); root.render(<Panel />); });
    try {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
      const current = () => elements(host).find((node) => node.tagName === "BUTTON" && node.getAttribute("aria-current") === "page");
      const navItem = (label: string) => elements(host).find((node) =>
        node.tagName === "BUTTON" && (node.getAttribute("class") ?? "").includes("sp-nav-item") && (node.textContent ?? "").includes(label));
      expect(current()?.textContent).toContain("通用");
      // Initial modal activation keeps its existing target; section-change focus
      // must not steal focus during the first mount.
      expect(document.activeElement?.getAttribute("data-modal-surface")).toBe("true");

      for (const [capability, label] of [["skills", "技能"], ["team", "团队"], ["channels", "通道"]] as const) {
        const general = navItem("通用");
        expect(general).toBeDefined();
        act(() => { fire(general as ElementNode, "onClick"); });
        const link = elements(host).find((node) => node.getAttribute("data-capability") === capability);
        expect(link).toBeDefined();
        link?.focus();
        act(() => { fire(link as ElementNode, "onClick"); });
        expect(current()?.textContent).toContain(label);
        expect(document.activeElement).toBe(current());
      }
    } finally {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
      (window as unknown as { agent: unknown }).agent = undefined;
    }
  });

  it("moves an already-open SettingsPanel to the requested capability section", async () => {
    (window as unknown as { agent: unknown }).agent = {
      getSettings: vi.fn(async () => DEFAULT_SETTINGS),
      providerKeyStatus: vi.fn(async () => ({ available: true, stored: [], envActive: false })),
      getProviderInfo: vi.fn(async () => ({ providers: [], models: [] })),
      getState: vi.fn(async () => ({ about: null, license: null, settingsIssue: null })),
      capabilities: vi.fn(async () => ({})),
      wallpaperDisplays: vi.fn(async () => ({ ok: true, displays: [] })),
    };
    const host = document.createElement("div") as unknown as ElementNode;
    document.body.appendChild(host as unknown as HTMLElement);
    let root: Root | null = null;
    const panel = (section: "general" | "shortcuts") => <SettingsPanel onClose={noop} initialSection={section} />;
    await act(async () => { root = createRoot(host as unknown as HTMLElement); root.render(panel("general")); });
    try {
      const current = () => elements(host).find((node) => node.tagName === "BUTTON" && node.getAttribute("aria-current") === "page");
      expect(current()?.textContent).toContain("通用");
      await act(async () => { root?.render(panel("shortcuts")); });
      expect(current()?.textContent).toContain("快捷键");
    } finally {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
      (window as unknown as { agent: unknown }).agent = undefined;
    }
  });

  const open = (capability: CairnCapability) => {
    const calls: string[] = [];
    openCairnCapability(capability, {
      openDestination: (destination) => { calls.push(`destination:${destination}`); },
      setSettingsSection: (section) => { calls.push(`section:${section}`); },
      setSettingsOpen: (open) => { calls.push(`settings:${String(open)}`); },
    });
    return calls;
  };

  it.each([
    ["plugins", ["settings:false", "destination:plugins"]],
    ["memory", ["settings:false", "destination:memory"]],
    ["automation", ["settings:false", "destination:automation"]],
  ] as const)("closes Settings before opening the %s destination", (capability, expected) => {
    expect(open(capability)).toEqual(expected);
  });

  it.each([
    ["skills", "section:skills"],
    ["team", "section:team"],
    ["channels", "section:channels"],
  ] as const)("keeps Settings open and selects the %s section", (capability, expected) => {
    expect(open(capability)).toEqual([expected]);
  });
});
