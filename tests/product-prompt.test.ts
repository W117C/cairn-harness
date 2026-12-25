import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PRODUCT_SYSTEM, withProductPrompt } from "../src/main/product-prompt";
import { BASE_SYSTEM } from "../src/agent/system-prompt";

describe("产品主路径提示", () => {
  it("含糊先问、清楚就做、用户看过才算满意", () => {
    expect(PRODUCT_SYSTEM).toContain("ask 1-4 focused questions first");
    expect(PRODUCT_SYSTEM).toContain("Never invent a person's name");
    expect(PRODUCT_SYSTEM).toContain("call render_image on that HTML");
    expect(PRODUCT_SYSTEM).toContain("if the request is already clear, start working");
    expect(PRODUCT_SYSTEM).toContain("Do not claim the user is satisfied until they have looked");
    expect(PRODUCT_SYSTEM).toContain("continue editing that same work");
    expect(PRODUCT_SYSTEM).toContain("Reply in concise Chinese");
    expect(PRODUCT_SYSTEM).toContain("remember");
    expect(PRODUCT_SYSTEM).toContain("automation_create");
  });

  it("拼接后仍保留原 BASE_SYSTEM", () => {
    const text = withProductPrompt(BASE_SYSTEM);
    expect(text.startsWith(BASE_SYSTEM)).toBe(true);
    expect(text).toContain("Product path:");
  });

  it("生产装配点消费产品提示", () => {
    const src = readFileSync(join(import.meta.dirname, "..", "src", "main", "agent-runner.ts"), "utf8");
    expect(src).toContain("withProductPrompt");
  });
});
