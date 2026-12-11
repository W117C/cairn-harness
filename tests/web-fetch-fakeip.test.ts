// 代理 fake-IP 的进程级出口（2026-12-10）：Clash/Surge 把域名解析到 198.18.0.0/15 时，
// SSRF 防护会拦下**每一次** web_fetch，而唯一出口是 GUI 开关——agent 自己点不到。
// 实测 2026-12-08/09 两个会话：模型拿到提示后仍连试 3 次、2 次全败。
// 这里钉三件事：① 环境变量确实能打开；② 它**只**放行 198.18/15，其余保留段照旧拒；
// ③ 没设变量时行为逐字不变（默认关）。
import { describe, expect, it } from "vitest";
import { assertPublicUrlAndResolve, blockedReason } from "../src/tools/web-fetch-policy";

describe("代理 fake-IP 放行面", () => {
  it("关（缺省）：198.18/15 判为基准测试段", () => {
    expect(blockedReason("198.18.0.59", {})).toBe("基准测试段");
    expect(blockedReason("198.19.5.5", {})).toBe("基准测试段");
  });

  it("开：只放行 198.18/15，其余保留段一律照旧拒（放行面没有被扩大）", () => {
    expect(blockedReason("198.18.0.59", { allowProxyFakeIp: true })).toBe("");
    expect(blockedReason("198.19.5.5", { allowProxyFakeIp: true })).toBe("");
    // 同一开关下，真正危险的保留段不许被顺带放开
    for (const ip of ["127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0"]) {
      expect(blockedReason(ip, { allowProxyFakeIp: true }), ip + " 必须仍被拒").not.toBe("");
    }
  });

  it("端到端：解析到 fake-IP 的域名在开/关两态下结果相反", async () => {
    const resolve = async (): Promise<readonly string[]> => ["198.18.0.59"];
    await expect(assertPublicUrlAndResolve("https://api.github.com/x", resolve, "web_fetch", {})).rejects.toThrow(/基准测试段/);
    const ok = await assertPublicUrlAndResolve("https://api.github.com/x", resolve, "web_fetch", { allowProxyFakeIp: true });
    expect(ok.addresses).toEqual(["198.18.0.59"]);
  });
});
