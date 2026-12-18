// 冒烟脚本的语法底：这些 .cjs 不在 tsc 的编译面里，也没有哪道门会重新解析它们。
// 2026-12-18 实测：cds-values-probe.cjs 里少了一个 geom 助手、多了一个 `};`，从发布起就一直
// 抛 "Script failed to execute"（探针从没跑成功）；当日检出的 8+6 条「真机实测」judge 因为
// 取料文件不存在而 skip——「工具坏了」和「没跑」长得一模一样。这里把 84 个脚本一并解析一遍。
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const scriptsDir = fileURLToPath(new URL("../scripts/", import.meta.url));

describe("desktop 冒烟脚本整体语法", () => {
  it("每个 scripts/*.cjs 都能被解析（坏一个就红，不等到跑它才发现）", () => {
    const files = readdirSync(scriptsDir).filter((name) => name.endsWith(".cjs")).sort();
    expect(files.length).toBeGreaterThan(0);
    const bad: string[] = [];
    for (const name of files) {
      try {
        new Script(readFileSync(scriptsDir + name, "utf8"), { filename: name });
      } catch (err) {
        bad.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
