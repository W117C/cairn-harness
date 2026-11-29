import "./helpers/dom-host-install";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { SurfaceModeControl } from "../src/renderer/components/SurfaceModeControl";
import { setLocale } from "../src/renderer/state/locale";
import { fire, reactPropsOf, type ElementNode } from "./helpers/dom-host";

function elements(root: ElementNode): ElementNode[] {
  const out: ElementNode[] = [];
  const walk = (node: ElementNode): void => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

async function mount(props: React.ComponentProps<typeof SurfaceModeControl>) {
  const host = document.createElement("div") as unknown as ElementNode;
  (document.body as unknown as ElementNode).appendChild(host);
  let root: Root | null = null;
  await act(async () => { root = createRoot(host as unknown as HTMLElement); root.render(<SurfaceModeControl {...props} />); });
  return {
    host,
    find(predicate: (node: ElementNode) => boolean): ElementNode {
      const found = elements(host).find(predicate);
      if (found === undefined) throw new Error("SurfaceModeControl node not found");
      return found;
    },
    unmount(): void {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
    },
  };
}

afterEach(() => { setLocale("zh-CN"); });

describe("SurfaceModeControl", () => {
  it("renders Claude and Code as native buttons in a radiogroup with one checked mode", () => {
    const html = renderToStaticMarkup(<SurfaceModeControl mode="claude" onModeChange={() => undefined} onToggleSidebar={() => undefined} />);
    expect(html).toContain('data-surface-mode-control="true"');
    expect(html).toContain('role="radiogroup"');
    const radios = [...html.matchAll(/<button[^>]*role="radio"[^>]*>/g)].map((match) => match[0]);
    expect(radios).toHaveLength(2);
    expect(radios[0]).toContain('type="button"');
    expect(radios[0]).toContain('data-surface-mode="claude"');
    expect(radios[0]).toContain('aria-checked="true"');
    expect(radios[1]).toContain('data-surface-mode="code"');
    expect(radios[1]).toContain('aria-checked="false"');
  });

  it("invokes the real mode callback from a native radio button", async () => {
    const onModeChange = vi.fn();
    const view = await mount({ mode: "claude", onModeChange, onToggleSidebar: () => undefined });
    try {
      const code = view.find((node) => node.getAttribute("data-surface-mode") === "code");
      act(() => { fire(code, "onClick"); });
      expect(onModeChange).toHaveBeenCalledExactlyOnceWith("code");
    } finally { view.unmount(); }
  });

  it("supports radio-group arrow navigation without moving focus outside the group", async () => {
    const onModeChange = vi.fn();
    const view = await mount({ mode: "claude", onModeChange, onToggleSidebar: () => undefined });
    try {
      const claude = view.find((node) => node.getAttribute("data-surface-mode") === "claude");
      const code = view.find((node) => node.getAttribute("data-surface-mode") === "code");
      Object.defineProperty(claude, "parentElement", { value: { querySelectorAll: () => [claude, code] } });
      const event = { key: "ArrowRight", preventDefault: vi.fn(), currentTarget: claude };
      const props = reactPropsOf(claude) as { onKeyDown: (event: unknown) => void };
      act(() => props.onKeyDown(event));
      expect(event.preventDefault).toHaveBeenCalled();
      expect(onModeChange).toHaveBeenCalledExactlyOnceWith("code");
      expect(document.activeElement).toBe(code);
    } finally { view.unmount(); }
  });

  it("gives Hide sidebar an accessible name and invokes the real toggle callback", async () => {
    const onToggleSidebar = vi.fn();
    const view = await mount({ mode: "code", onModeChange: () => undefined, onToggleSidebar });
    try {
      const hide = view.find((node) => node.getAttribute("class") === "surface-mode-hide");
      expect(hide.getAttribute("aria-label")).toBe("隐藏侧栏");
      expect(hide.getAttribute("type")).toBe("button");
      act(() => { fire(hide, "onClick"); });
      expect(onToggleSidebar).toHaveBeenCalledTimes(1);
    } finally { view.unmount(); }
  });

  it("renders its accessible labels from the active English catalog", () => {
    setLocale("en-US");
    const html = renderToStaticMarkup(<SurfaceModeControl mode="code" onModeChange={() => undefined} onToggleSidebar={() => undefined} />);
    expect(html).toContain('aria-label="Session mode"');
    expect(html).toContain('aria-label="Hide sidebar"');
    expect(html).toContain('title="Full workspace and developer tools"');
  });
});
