import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PageFrame } from "../src/renderer/components/PageFrame";
import { PAGE_CONTEXT_ITEMS } from "../src/renderer/navigation";

describe("PageFrame single-source destination filters", () => {
  it("marks only the active filter chip and renders no duplicate select", () => {
    const html = renderToStaticMarkup(
      <PageFrame
        title="记忆"
        filters={PAGE_CONTEXT_ITEMS.memory}
        activeFilter="project"
        onFilter={() => undefined}
      >
        <div>content</div>
      </PageFrame>,
    );

    expect(html).toContain('role="group"');
    expect(html).toContain('class="page-frame-chip on"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toContain("项目层");
    expect(html).not.toContain("<select");
  });
});
