import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 浅色必须有深色的每一个 cairn 令牌（2026-12-04 业主第 2 条第二句）。
 *
 * 为什么需要它：浅色此前**没有显式块**，靠 cds-adapter 的默认值兜。
 * 那种状态改一个令牌不用改另一处，于是「深色改了、浅色没跟上」不会报错，
 * 只会让浅色在某个角落看起来不对 —— 这种缺失只有真的逐页看才发得下。
 * 静态对齐检查把「漏一个」变成构建期红灯。
 */

const CSS = readFileSync(fileURLToPath(new URL("../src/renderer/cairn-theme.css", import.meta.url)), "utf8");

function block(selector: string): string {
  const start = CSS.indexOf(selector);
  expect(start, `找不到主题块：${selector}`).toBeGreaterThanOrEqual(0);
  const open = CSS.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < CSS.length; i += 1) {
    if (CSS[i] === "{") depth += 1;
    else if (CSS[i] === "}") {
      depth -= 1;
      if (depth === 0) return CSS.slice(open + 1, i);
    }
  }
  throw new Error(`主题块没闭合：${selector}`);
}

/** 块内定义的 --cairn-* 名字（不含注释掉的）。 */
function tokenNames(body: string): string[] {
  const withoutComments = body.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...withoutComments.matchAll(/^\s*(--cairn-[a-z-]+)\s*:/gm)].map((m) => m[1]!);
}

const dark = tokenNames(block('html[data-theme="dark"]'));
const light = tokenNames(block('html[data-theme="light"]'));

describe("主题令牌对齐：深色有的，浅色一个都不能少", () => {
  it("深色块本身解析出了令牌（否则下面的断言是空转）", () => {
    expect(dark.length).toBeGreaterThanOrEqual(15);
    expect(dark).toContain("--cairn-surface-base");
    expect(dark).toContain("--cairn-accent-icon");
  });

  it("浅色块存在且不是空块", () => {
    expect(light.length).toBeGreaterThanOrEqual(15);
  });

  it("逐个检查：深色的每个 --cairn-* 在浅色里都有定义", () => {
    const missing = dark.filter((name) => !light.includes(name));
    expect(missing, `浅色缺这些令牌（补上，否则它们会继续吃默认值）：${missing.join(", ")}`).toEqual([]);
  });

  it("浅色不许凭空多出深色没有的 cairn 令牌（同一套结构，不是两套）", () => {
    const extra = light.filter((name) => !dark.includes(name));
    expect(extra, `浅色多出这些令牌（深色没有对应值，这就不叫同构了）：${extra.join(", ")}`).toEqual([]);
  });
});

describe("容器描边令牌：只影响容器，不影响行间线", () => {
  it("两套主题都定义了 --cairn-border-container", () => {
    expect(dark).toContain("--cairn-border-container");
    expect(light).toContain("--cairn-border-container");
  });

  it("深色用它 = --hairline，浅色 = --hairline-strong（业主 2026-12-04 的裁法）", () => {
    const darkBody = block('html[data-theme="dark"]');
    const lightBody = block('html[data-theme="light"]');
    expect(darkBody).toMatch(/--cairn-border-container:\s*var\(--hairline\)/);
    expect(lightBody).toMatch(/--cairn-border-container:\s*var\(--hairline-strong\)/);
  });
});
