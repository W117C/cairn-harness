import { describe, expect, it } from "vitest";
import { PRODUCT_SYSTEM } from "../src/main/product-prompt";

describe("阶段 2 质量基线（静态）", () => {
  it("清楚的需求直接做，产品段保持短", () => {
    expect(PRODUCT_SYSTEM).toContain("already clear, start working");
    expect(PRODUCT_SYSTEM.length).toBeLessThan(1200);
  });
});
