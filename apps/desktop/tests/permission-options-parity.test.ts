// 设置页的权限档选项必须覆盖核心档位表的**全部**档位，顺序一致（新增档位不许只活在芯片菜单里）。
import { describe, expect, it } from "vitest";
import { MODE_OPTIONS } from "../src/renderer/components/settings-sections";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PermissionsSection } from "../src/renderer/components/settings/PermissionsSection";
import { DEFAULT_PERMISSION_MODES } from "../../../src/permissions/modes";

describe("设置页权限档 = 核心档位表", () => {
  it("三档全覆盖且顺序一致（2026-12-06：完全允许不可作默认，改说明位）", () => {
    expect(MODE_OPTIONS.map((o) => o.id)).toEqual([...DEFAULT_PERMISSION_MODES]);
    // guided 只作旧值兼容，2026-11-03 起不再是可选档。
    expect(MODE_OPTIONS.map((o) => o.id)).not.toContain("guided");
  });

  it("完全允许不在可选档里，但说明位必须带风险标与硬边界（不许静默消失）", () => {
    expect(MODE_OPTIONS.find((o) => o.id === "full-access")).toBeUndefined();
    const html = renderToStaticMarkup(createElement(PermissionsSection, { settings: { mode: "default" } as never, onSave: () => undefined }));
    expect(html).toContain('data-full-access-note="true"');
    expect(html).toContain("最高风险");
    expect(html).toContain("评测判卷文件在所有档位下都受保护");
    expect(html).toContain("仅任务级");
  });
});
