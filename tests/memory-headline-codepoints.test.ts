// RECALL 抬头行按**码点**截（2026-12-11，mem 审计）。
//
// 实测：首行 = 79 个 BMP 字符 + 😀（80 码点 / 81 码元）⇒ `.slice(0, 80)` 数的是 UTF-16 码元，
// 第 80 个码元落在 emoji 中间 ⇒ 抬头行以 \ud83d 结尾、hasLoneSurrogate=true。
// 注入文本于是不是合法 UTF-16，JSON 序列化会产出非法转义。
// 同文件早就有 clipByCodepoints（store 侧 2026-10 修过同类），retrieval / semantic 两处漏了。
import { describe, expect, it } from "vitest";
import { HEADLINE_MAX_CHARS, clipByCodepoints } from "../src/agent/memory/retrieval";

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

describe("RECALL 抬头行：半个字符都不许交出去", () => {
  it("第 N 个码点是星位平面字符时，截断不得切出半个代理项", () => {
    // 79 个 BMP + 😀 = 80 码点 / 81 码元。旧写法 slice(0, 80) 正好切在 😀 的中间。
    const src = "a".repeat(HEADLINE_MAX_CHARS - 1) + "😀";
    expect(Array.from(src)).toHaveLength(HEADLINE_MAX_CHARS);
    expect(src.length, "构造前提：码元数必须比码点数多 1").toBe(HEADLINE_MAX_CHARS + 1);
    const legacy = src.slice(0, HEADLINE_MAX_CHARS);
    expect(LONE.test(legacy), "构造前提：旧写法必须真的切出半个代理项").toBe(true);
    const fixed = clipByCodepoints(src, HEADLINE_MAX_CHARS);
    expect(LONE.test(fixed), "新写法切出了半个代理项").toBe(false);
  });

  it("超长时按码点截断并说明（不静默丢内容）", () => {
    const src = "a".repeat(HEADLINE_MAX_CHARS) + "尾巴";
    const out = clipByCodepoints(src, HEADLINE_MAX_CHARS);
    expect(out.startsWith("a".repeat(HEADLINE_MAX_CHARS))).toBe(true);
    expect(out, "截了却没说").toMatch(/超长截断/);
  });
});
