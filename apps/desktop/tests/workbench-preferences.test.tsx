import "./helpers/dom-host-install";
import { afterEach, describe, expect, it } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ElementNode } from "./helpers/dom-host";
import { STR } from "../src/renderer/strings";
import type { ThemePref } from "../src/renderer/theme";
import type { TextSizeSetting, UiSizeSetting } from "../../../src/main/settings";
import {
  useWorkbenchPreferences,
  type WorkbenchPreferences,
} from "../src/renderer/state/workbench-preferences";

let latest: WorkbenchPreferences | null = null;

function Probe(): React.JSX.Element {
  // These four values model the state that remains owned by useChrome.
  const [themePref, setThemePref] = useState<ThemePref>("system");
  const [textSize, setTextSize] = useState<TextSizeSetting>("md");
  const [uiSize, setUiSize] = useState<UiSizeSetting>("2");
  const [error, setError] = useState("");
  // 通知 sink 用 state setter（身份稳定）：内联箭头会让首读 effect 每帧重跑，
  // 「一次设置首读」那条断言会因此变红——那是探针的问题，不是产品的。
  const [, setNotice] = useState("");
  const preferences = useWorkbenchPreferences({
    setLastError: setError,
    setLastNotice: setNotice,
    themePref,
    setThemePref,
    changeTheme: setThemePref,
    textSize,
    setTextSize,
    uiSize,
    setUiSize,
  });
  latest = preferences;
  return (
    <div>
      <span data-mode>{preferences.mode}</span>
      <span data-theme>{preferences.themePref}</span>
      <span data-text>{preferences.textSize}</span>
      <span data-ui>{preferences.uiSize}</span>
      <span data-ctrl>{String(preferences.ctrlTabCycle)}</span>
      <span data-templates>{preferences.templates.map((template) => template.name).join(",")}</span>
      <span data-error>{error}</span>
    </div>
  );
}

function find(host: ElementNode, attr: string): ElementNode {
  const walk = (node: ElementNode): ElementNode | null => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      if (child.getAttribute(attr) !== null) return child;
      const hit = walk(child);
      if (hit !== null) return hit;
    }
    return null;
  };
  const hit = walk(host);
  if (hit === null) throw new Error("missing " + attr);
  return hit;
}

async function mountProbe(): Promise<{ host: ElementNode; root: Root }> {
  const host = globalThis.document.createElement("div") as unknown as ElementNode;
  (globalThis.document.body as unknown as ElementNode).appendChild(host);
  let root: Root = null as unknown as Root;
  await act(async () => {
    root = createRoot(host as unknown as HTMLElement);
    root.render(<Probe />);
    await Promise.resolve();
    await Promise.resolve();
  });
  return { host, root };
}

afterEach(() => {
  latest = null;
  (globalThis.window as unknown as { agent?: unknown }).agent = undefined;
});

describe("useWorkbenchPreferences", () => {
  it("hydrates permission, chrome appearance, and Ctrl+Tab preferences from one settings read", async () => {
    let settingsReads = 0;
    let templateReads = 0;
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = {
      getSettings: async () => {
        settingsReads += 1;
        return { mode: "auto", theme: "dark", ctrlTabCycle: false, textSize: "lg", uiSize: "5" };
      },
      projectTemplates: async () => {
        templateReads += 1;
        return [{ id: "t1", name: "静态页", description: "d", runKind: "static" }];
      },
    };
    const { host, root } = await mountProbe();
    try {
      expect(find(host, "data-mode").textContent).toBe("auto");
      expect(latest?.modeRef.current).toBe("auto");
      expect(find(host, "data-ctrl").textContent).toBe("false");
      expect(find(host, "data-theme").textContent).toBe("dark");
      expect(find(host, "data-text").textContent).toBe("lg");
      expect(find(host, "data-ui").textContent).toBe("5");
      expect(find(host, "data-templates").textContent).toBe("静态页");
      expect(find(host, "data-error").textContent).toBe("");
      expect(settingsReads).toBe(1);
      expect(templateReads).toBe(1);
    } finally {
      act(() => { root.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });

  it("surfaces a settings read failure through the supplied error sink", async () => {
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = {
      getSettings: async () => { throw new Error("settings exploded"); },
      projectTemplates: async () => [],
    };
    const { host, root } = await mountProbe();
    try {
      expect(find(host, "data-error").textContent).toBe(STR.errors.settingsLoadFailedPrefix + "settings exploded");
      expect(find(host, "data-mode").textContent).toBe("default");
      expect(find(host, "data-theme").textContent).toBe("system");
      expect(find(host, "data-text").textContent).toBe("md");
      expect(find(host, "data-ui").textContent).toBe("2");
      expect(find(host, "data-ctrl").textContent).toBe("true");
    } finally {
      act(() => { root.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });

  it("returns an empty template list when the template read fails", async () => {
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = {
      getSettings: async () => ({ mode: "default", theme: "system", ctrlTabCycle: true, textSize: "md", uiSize: "2" }),
      projectTemplates: async () => { throw new Error("templates unavailable"); },
    };
    const { host, root } = await mountProbe();
    try {
      expect(find(host, "data-templates").textContent).toBe("");
      expect(find(host, "data-error").textContent).toBe("");
    } finally {
      act(() => { root.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });

  it("keeps modeRef current after a permission mode update", async () => {
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = {
      getSettings: async () => ({ mode: "default", theme: "system", ctrlTabCycle: true, textSize: "md", uiSize: "2" }),
      projectTemplates: async () => [],
    };
    const { host, root } = await mountProbe();
    try {
      expect(latest?.modeRef.current).toBe("default");
      act(() => { latest?.setMode("full-access"); });
      expect(find(host, "data-mode").textContent).toBe("full-access");
      expect(latest?.modeRef.current).toBe("full-access");
      act(() => { latest?.setMode((current) => current === "full-access" ? "auto" : "default"); });
      expect(find(host, "data-mode").textContent).toBe("auto");
      expect(latest?.modeRef.current).toBe("auto");
    } finally {
      act(() => { root.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });
});
