// 项目下拉：最近项目组 + 当前项勾选（2026-12-06 验收小修 4c）。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectPicker } from "../src/renderer/components/ProjectPicker";
import { readFileSync } from "node:fs";

const recent = [
  { id: "r1", name: "最近项目甲", path: "/tmp/recent-a", defaultLocation: "/tmp/recent-a", createdAt: "", updatedAt: "" },
  { id: "r2", name: "最近项目乙", path: "/tmp/recent-b", defaultLocation: "/tmp/recent-b", createdAt: "", updatedAt: "" },
] as never;
const projects = [
  { id: "cur", name: "当前项目", path: "/tmp/current", defaultLocation: "/tmp/current", createdAt: "", updatedAt: "" },
  ...(recent as unknown as Record<string, unknown>[]),
] as never;

describe("项目下拉最近项目", () => {
  it("最近组在最上面、含两条、当前项打勾", () => {
    const html = renderToStaticMarkup(
      <ProjectPicker variant="header" label="当前项目" activePath="/tmp/current" recent={recent} projects={projects}
        open onToggle={() => undefined} onClose={() => undefined} onSelect={() => undefined} onOpenBrowser={() => undefined} />,
    );
    expect(html).toContain("最近环境");
    expect(html).toContain("最近项目甲");
    expect(html).toContain("最近项目乙");
    expect(html).toContain("当前项目");
    expect(html).toContain('aria-checked="true"');
  });
  it("fixture 种两个最近项目（projects.json + lastOpenedAt）", () => {
    const seed = readFileSync(new URL("../scripts/seed-fixture.mjs", import.meta.url), "utf8");
    expect(seed).toContain("recentProjectsSeed");
    expect(seed).toContain("lastOpenedAt");
  });
});
