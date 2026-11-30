import "./helpers/dom-host-install";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NewSessionHome } from "../src/renderer/components/NewSessionHome";
import { setLocale } from "../src/renderer/state/locale";
import { readAppSurface, readAppShell } from "./helpers/app-surface";
import type { ElementNode } from "./helpers/dom-host";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const noop = (): void => undefined;

beforeEach(() => { setLocale("en-US"); });
afterEach(() => { setLocale("zh-CN"); });

describe("NewSessionHome：P1 official home", () => {
  it("renders the Cairn mark and exactly the two Code cards without retired home content", () => {
    const html = renderToStaticMarkup(
      <NewSessionHome
        projects={[]}
        activeWorkspace="/tmp/active"
        autoMode={false}
        surfaceMode="code"
        onPickProject={noop}
        onToggleAuto={noop}
        onOpenProjectPicker={noop}
      />,
    );
    expect(html).toContain('data-new-session-home="true"');
    expect(html).toContain('class="new-session-home"');
    expect(html).toContain("cairn-mark");
    expect(html.match(/class="launch-card/g)).toHaveLength(2);
    expect(html).toContain("Recent environments");
    expect(html).toContain("Next steps");
    for (const retired of ["empty-greet", "empty-below", "empty-context", "empty-recent", "launch-branch", "Add project", "Import"]) {
      expect(html).not.toContain(retired);
    }
  });

  it("allows only the approved mark and card stack as home children, with no decorative status row", async () => {
    const host = document.createElement("div") as unknown as ElementNode;
    document.body.appendChild(host as unknown as HTMLElement);
    let root: Root | null = null;
    await act(async () => {
      root = createRoot(host as unknown as HTMLElement);
      root.render(
        <NewSessionHome
          projects={[]}
          activeWorkspace="/tmp/active"
          autoMode={false}
          surfaceMode="code"
          onPickProject={noop}
          onToggleAuto={noop}
          onOpenProjectPicker={noop}
        />,
      );
    });
    try {
      const home = host.childNodes[0];
      expect(home?.getAttribute("class")).toBe("new-session-home");
      const children = (home?.childNodes ?? []).filter((node) => node.nodeType === 1);
      expect(children.map((node) => node.getAttribute("class"))).toEqual([
        "cairn-mark new-session-home-mark",
        "project-launcher",
      ]);
    } finally {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });

  it("Claude mode renders only Next steps and never a disabled Recent environments placeholder", () => {
    const html = renderToStaticMarkup(
      <NewSessionHome
        projects={[]}
        activeWorkspace={null}
        autoMode={false}
        surfaceMode="claude"
        onPickProject={noop}
        onToggleAuto={noop}
        onOpenProjectPicker={noop}
      />,
    );
    expect(html).toContain("Next steps");
    expect(html).not.toContain("Recent environments");
    expect(html).not.toContain("Choose environment");
    expect(html.match(/class="launch-card/g)).toHaveLength(1);
  });

  it("pins the measured 320px card stack, 120/80 heights, 8px gap, and brand position", () => {
    const homeCss = read("../src/renderer/components/new-session-home.css");
    const launcherCss = read("../src/renderer/components/project-launcher.css");
    expect(homeCss).toMatch(/\.new-session-home\s*{[^}]*width:\s*320px/s);
    expect(homeCss).toMatch(/\.new-session-home\s*{[^}]*gap:\s*8px/s);
    expect(homeCss).toMatch(/\.new-session-home-mark\s*{[^}]*width:\s*34px/s);
    expect(homeCss).toMatch(/\.new-session-home-mark\s*{[^}]*height:\s*23px/s);
    expect(homeCss).toMatch(/\.new-session-home-mark\s*{[^}]*top:\s*-21px/s);
    expect(homeCss).toMatch(/\.new-session-home-mark\s*{[^}]*right:\s*8px/s);
    expect(launcherCss).toMatch(/\.project-card\s*{[^}]*height:\s*120px/s);
    expect(launcherCss).toMatch(/\.action-card\s*{[^}]*height:\s*80px/s);
  });

  it("retires the old empty-surface IO/cache and home composition while retaining motion measurement", () => {
    const shell = readAppShell();
    const surface = readAppSurface();
    expect(shell).toContain("composerZoneRef");
    expect(shell).toContain("prevEmptyRect");
    expect(shell).toContain("if (appMotionReduced()) return;");
    expect(shell).toContain("duration: 200");
    expect(shell).not.toContain("emptyData");
    expect(shell).not.toContain("emptyCache");
    expect(shell).not.toContain("gitStatus(ws)");
    expect(shell).not.toContain('workspaceListDir("")');
    expect(shell).not.toContain('workspaceReadText("package.json")');
    expect(read("../src/renderer/components/NewSessionHome.tsx")).not.toContain("<QuickStarts");
    expect(surface).not.toContain("<EmptyContext");
    expect(surface).not.toContain('className="empty-recent"');
  });
});
