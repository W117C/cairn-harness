// 文件改动的三个词只有一张表（第 942 页）：此前 `ChangeSummaryCard` 的 CHANGE_LABEL、
// `Inspector` 的 CHANGE_WORD、`PaneDock` 两处内联三元各写一份——同一套词三份手抄。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { changeLabel, planActionLabel } from "../src/renderer/derived/change-labels";
import { readAppSurface } from "./helpers/app-surface";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const surface = readAppSurface();

describe("文件改动词表", () => {
  it("三个词：新建 / 修改 / 变更；认不出的一律「变更」（不猜）", () => {
    expect(changeLabel("created")).toBe("新建");
    expect(changeLabel("modified")).toBe("修改");
    expect(changeLabel("unknown")).toBe("变更");
    expect(changeLabel("renamed")).toBe("变更");
    expect(changeLabel("")).toBe("变更");
  });

  it("方案动作三个词：新建 / 修改 / 删除；认不出的原样返回", () => {
    expect(planActionLabel("create")).toBe("新建");
    expect(planActionLabel("edit")).toBe("修改");
    expect(planActionLabel("delete")).toBe("删除");
    expect(planActionLabel("rename")).toBe("rename");
  });

  it("三处消费面都读同一份，且不再各自内联三元", () => {
    const inspector = read("../src/renderer/components/Inspector.tsx");
    expect(inspector).toContain('from "../derived/change-labels"');
    expect(inspector).toContain("changeLabel(f.change)");
    // 否定断言读**整面**：`CHANGE_WORD` 这类词表若搬进 derived/ 而仍有一份副本留在别处，
    // 单文件版永远绿。读面才证得了「整个应用里没有第二份手抄」。
    expect(surface, "CHANGE_WORD 是旧的组件内词表，已被 derived/change-labels 取代").not.toContain("const CHANGE_WORD");

    const plan = read("../src/renderer/components/PlanCard.tsx");
    expect(plan).toContain('from "../derived/change-labels"');
    expect(plan).toContain("planActionLabel(f.action)");
    expect(surface, "ACTION_LABEL 是旧的组件内词表").not.toContain("const ACTION_LABEL");

    // 变更窗格本体已抽至 ChangesPane.tsx（2026-11-03 锚随件走）；方案窗格仍在 PaneDock。
    const dock = read("../src/renderer/components/PaneDock.tsx");
    expect(dock).toContain('from "../derived/change-labels"');
    expect(surface, "内联三元 `f.change === \"created\" ?` 已收进 changeLabel()").not.toContain('f.change === "created" ?');
    expect(surface, "内联三元 f.action === create ? 新建 已收进 planActionLabel()").not.toContain('f.action === "create" ? "新建"');
    expect(dock).toContain("planActionLabel(f.action)");
    const changes = read("../src/renderer/components/ChangesPane.tsx");
    expect(changes).toContain('from "../derived/change-labels"');
    expect(changes).toContain("changeLabel(f.change)");
    expect(surface, "变更窗格也不许内联三元").not.toContain('f.change === "created" ?');
  });
});
