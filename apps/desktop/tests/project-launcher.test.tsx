import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectRecord } from "../../../src/main/ipc-protocol";
import { ProjectLauncher } from "../src/renderer/components/ProjectLauncher";
import { setLocale } from "../src/renderer/state/locale";

const project = (id: string, name: string, path: string): ProjectRecord => ({
  id,
  name,
  path,
  defaultLocation: path,
  createdAt: "2026-11-24T00:00:00.000Z",
  updatedAt: "2026-11-24T00:00:00.000Z",
});

const projects = [
  project("p1", "Cairn", "/workspace/cairn"),
  project("p2", "deepseek harness", "/workspace/deepseek-harness"),
  project("p3", "设计稿", "/workspace/design"),
  project("p4", "第四个项目", "/workspace/fourth"),
];

const noop = (): void => undefined;

type LauncherOverrides = Partial<Parameters<typeof ProjectLauncher>[0]>;

const elements = (node: ReactNode): ReactElement[] => {
  if (!isValidElement(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
};

const render = (overrides: LauncherOverrides = {}): string =>
  renderToStaticMarkup(
    <ProjectLauncher
      projects={projects}
      activeWorkspace="/workspace/cairn"
      autoMode={false}
      surfaceMode="code"
      onPickProject={noop}
      onToggleAuto={noop}
      onOpenProjectPicker={noop}
      {...overrides}
    />,
  );

beforeEach(() => { setLocale("en-US"); });
afterEach(() => { setLocale("zh-CN"); });

describe("ProjectLauncher：官方 Recent environments + Next steps", () => {
  it("Code mode renders exactly the two official cards in order", () => {
    const html = render();
    expect(html).toContain("Recent environments");
    expect(html).toContain("Next steps");
    expect(html.match(/class="launch-card/g)).toHaveLength(2);
    expect(html.indexOf("Recent environments")).toBeLessThan(html.indexOf("Next steps"));
    expect(html).not.toContain("launch-branch");
    expect(html).not.toContain("Add project");
    expect(html).not.toContain("Import");
  });

  it("keeps at most three real recent project rows and marks the active project", () => {
    const html = render();
    expect((html.match(/class="launch-row project-row"/g) ?? []).length).toBe(3);
    expect(html).toContain("Cairn");
    expect(html).toContain("deepseek harness");
    expect(html).toContain("设计稿");
    expect(html).not.toContain("第四个项目");
    expect(html).toContain('aria-current="true"');
  });

  it("always keeps one Choose environment row, including an empty project list", () => {
    const html = render({ projects: [], activeWorkspace: null });
    expect(html.match(/Choose environment/g)).toHaveLength(1);
    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(1);
    expect(html).not.toContain("project-row");
  });

  it("keeps picker dialog ARIA and the real open/close state", () => {
    const closed = render();
    expect(closed).toContain('aria-haspopup="dialog"');
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('aria-controls="project-picker"');

    const open = render({ pickerOpen: true, pickerDialogId: "workspace-picker" });
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('aria-controls="workspace-picker"');
  });

  it("Choose environment remembers the actual trigger and opens the real picker", () => {
    const onPickerTrigger = vi.fn();
    const onOpenProjectPicker = vi.fn();
    const trigger = {} as HTMLButtonElement;
    const tree = ProjectLauncher({
      projects: [],
      activeWorkspace: null,
      autoMode: false,
      surfaceMode: "code",
      onPickProject: noop,
      onToggleAuto: noop,
      onOpenProjectPicker,
      onPickerTrigger,
    });
    const button = elements(tree).find((el) => el.props.className === "launch-row environment-row");
    if (button === undefined) throw new Error("缺少 Choose environment 入口");
    (button.props.onClick as (event: { currentTarget: HTMLButtonElement }) => void)({ currentTarget: trigger });
    expect(onPickerTrigger).toHaveBeenCalledWith(trigger);
    expect(onOpenProjectPicker).toHaveBeenCalledTimes(1);
  });

  it("project and Auto actions call their real callbacks", () => {
    const onPickProject = vi.fn();
    const onToggleAuto = vi.fn();
    const tree = ProjectLauncher({
      projects,
      activeWorkspace: "/workspace/cairn",
      autoMode: false,
      surfaceMode: "code",
      onPickProject,
      onToggleAuto,
      onOpenProjectPicker: noop,
    });
    const buttons = elements(tree).filter((el) => el.type === "button");
    const projectButton = buttons.find((el) => String(el.props.className).includes("project-row"));
    const autoButton = buttons.find((el) => el.props["aria-pressed"] !== undefined);
    if (projectButton === undefined || autoButton === undefined) throw new Error("缺少项目或自动模式动作");
    (projectButton.props.onClick as () => void)();
    (autoButton.props.onClick as () => void)();
    expect(onPickProject).toHaveBeenCalledWith(projects[0]);
    expect(onToggleAuto).toHaveBeenCalledTimes(1);
  });

  it("Auto exposes a real toggle state", () => {
    expect(render()).toContain('aria-pressed="false"');
    expect(render()).toContain("Enable auto mode");
    const enabled = render({ autoMode: true });
    expect(enabled).toContain('aria-pressed="true"');
    expect(enabled).toContain("Auto mode on");
  });

  it("Claude mode omits Recent environments without a disabled placeholder", () => {
    const html = render({ surfaceMode: "claude" });
    expect(html).toContain("Next steps");
    expect(html).not.toContain("Recent environments");
    expect(html).not.toContain("Choose environment");
    expect(html.match(/class="launch-card/g)).toHaveLength(1);
  });
});
