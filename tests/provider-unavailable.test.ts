import { describe, expect, it } from "vitest";
import { providerUnavailableReason } from "../scripts/lib/provider-unavailable";

describe("上游不可用分类", () => {
  it("认证/限流/网络错误记未证", () => {
    expect(providerUnavailableReason(new Error("GLM 请求失败 HTTP 403: permission_error"))).toContain("403");
    expect(providerUnavailableReason(new Error("HTTP 429 rate_limit"))).toContain("429");
    expect(providerUnavailableReason(new Error("fetch failed"))).toContain("fetch failed");
    expect(providerUnavailableReason(new Error("connect ECONNREFUSED 127.0.0.1:1"))).toContain("ECONNREFUSED");
  });

  it("请求/配置错误不冒充未证", () => {
    expect(providerUnavailableReason(new Error("HTTP 400 invalid_parameter_value"))).toBeNull();
    expect(providerUnavailableReason(new Error("HTTP 404 model not found"))).toBeNull();
    expect(providerUnavailableReason(new Error("断言失败：delta 数量不足"))).toBeNull();
  });
});
