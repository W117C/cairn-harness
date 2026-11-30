import "./helpers/dom-host-install";
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ComposerDeveloperTools } from "../src/renderer/components/composer/ComposerDeveloperTools";
import { ComposerDeveloperToolsMenu } from "../src/renderer/components/composer/ComposerDeveloperToolsMenu";
import { fire, type ElementNode } from "./helpers/dom-host";

describe("ComposerDeveloperTools", () => {
  it("moves focus into the open dialog and invokes the selected mode", async () => {
    const host = document.createElement("div") as unknown as ElementNode;
    (document.body as unknown as ElementNode).appendChild(host);
    let root: Root | null = null;
    const onModeChange = vi.fn();
    const descendants = (node: ElementNode): ElementNode[] => node.childNodes.flatMap((child) => {
      if (child.nodeType !== 1) return [];
      const element = child as ElementNode;
      return [element, ...descendants(element)];
    });
    try {
      await act(async () => {
        root = createRoot(host as unknown as HTMLElement);
        root.render(
          <ComposerDeveloperToolsMenu
            mode="claude"
            onModeChange={onModeChange}
            environment={<button type="button">Environment</button>}
            folder={<button type="button">Folder</button>}
            worktree={<button type="button">Worktree</button>}
            permissions={<button type="button">Permissions</button>}
          />,
        );
      });
      const trigger = descendants(host).find((node) => node.getAttribute("aria-haspopup") === "dialog")!;
      act(() => { fire(trigger, "onClick"); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement?.getAttribute("data-surface-mode")).toBe("claude");
      const code = descendants(host).find((node) => node.getAttribute("data-surface-mode") === "code")!;
      act(() => { fire(code, "onClick"); });
      expect(onModeChange).toHaveBeenCalledExactlyOnceWith("code");
    } finally {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });

  it("keeps workspace controls behind a named contextual panel", () => {
    const html = renderToStaticMarkup(
      <ComposerDeveloperTools
        mode="claude"
        onModeChange={() => undefined}
        environment={<button type="button">Environment</button>}
        folder={<button type="button">Folder</button>}
        worktree={<button type="button">Worktree</button>}
        permissions={<button type="button">Permissions</button>}
      />,
    );
    expect(html).toContain('data-composer-developer-tools="true"');
    expect(html).toContain('aria-label="开发工具"');
    expect(html).toContain('data-surface-mode-control="true"');
    for (const label of ["Environment", "Folder", "Worktree", "Permissions"]) {
      expect(html).toContain(label);
    }
  });
});
