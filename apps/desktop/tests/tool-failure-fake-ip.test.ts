import { describe, expect, it } from "vitest";
import { toolFailureReasonOf, toolFailureSummary } from "../src/renderer/derived/tool-failure";

// 2026-12-07 业主抓「代理 fake-IP 被保留段拦」：失败行不能只说「调用失败」，
// 要把「是代理 fake-IP、不是门拒/网络断」说清楚，并指出开关在哪。
const copy = {
  failureBlocked: "{tool}未执行 · {reason}",
  reasonTimeout: "审批超时",
  reasonDenied: "被权限门拒绝",
  reasonUnattended: "无人值守",
  reasonRejected: "执行被拒绝",
  reasonFakeIp: "检测到代理的 fake-IP（198.18.0.0/15）",
  failureGeneric: "{tool}未能完成",
};

describe("代理 fake-IP 的失败分类", () => {
  it("保留段报错归 fake-ip，走专用人话（不是门拒、也不是普通失败）", () => {
    const output = "web_fetch 失败: api-docs.deepseek.com → 198.18.0.90 落在保留段：基准测试段";
    expect(toolFailureReasonOf({ tool: "web_fetch", output })).toBe("fake-ip");
    expect(toolFailureSummary({ tool: "web_fetch", toolLabel: "抓取", output }, copy))
      .toBe("抓取未执行 · 检测到代理的 fake-IP（198.18.0.0/15）");
  });

  it("gate 留痕优先：被门拒绝时仍归 denied（不把门拒说成代理问题）", () => {
    expect(toolFailureReasonOf({ tool: "web_fetch", output: "落在保留段：基准测试段", gateVerdict: "denied" })).toBe("denied");
    expect(toolFailureReasonOf({ tool: "web_fetch", output: "落在保留段：基准测试段", gateVerdict: "approved" })).toBe("generic");
  });

  it("其它保留段（不是基准测试段）不归 fake-ip", () => {
    const output = "web_fetch 失败: 127.0.0.1 → 落在保留段：loopback";
    expect(toolFailureReasonOf({ tool: "web_fetch", output })).toBe("generic");
  });
});
