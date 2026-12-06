// 项目下拉文案与勾选（2026-12-06 验收小修 2a/2b）。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectPicker } from "../src/renderer/components/ProjectPicker";
import { STR } from "../src/renderer/strings";

const recent = [
  { id: "r1", name: "最近项目甲", path: "/tmp/recent-a", defaultLocation: "/tmp/recent-a", createdAt: "", updatedAt: "" },
] as never;
const projects = [
  { id: "cur", name: "当前项目", path: "/tmp/current", defaultLocation: "/tmp/current", createdAt: "", updatedAt: "" },
] as never;

describe("项目下拉文案", () => {
  it("标题是「最近项目」不是「最近环境」", () => {
    expect(STR.composer.recentEnvironments).toBe("最近项目");
    const html = renderToStaticMarkup(
      <ProjectPicker variant="header" label="当前项目" activePath="/tmp/current" recent={recent} projects={projects}
        open onToggle={() => undefined} onClose={() => undefined} onSelect={() => undefined} onOpenBrowser={() => undefined} />,
    );
    expect(html).toContain("最近项目");
    expect(html).not.toContain("最近环境");
  });
  it("当前项目行右端带勾（不只有底色）", () => {
    const html = renderToStaticMarkup(
      <ProjectPicker variant="header" label="当前项目" activePath="/tmp/current" recent={recent} projects={projects}
        open onToggle={() => undefined} onClose={() => undefined} onSelect={() => undefined} onOpenBrowser={() => undefined} />,
    );
    expect(html).toContain('class="check"');
    // 勾出现一次且在当前项目那一行（aria-checked=true 的行）
    expect((html.match(/aria-checked="true"/g) ?? []).length).toBe(1);
  });
});
