import { describe, expect, it } from "vitest";
import { alwaysRuleEntries } from "../src/permissions/always-rules";
import { evaluate, newAutonomySession, webFetchHostOfUrl } from "../src/permissions/autonomy";
import { judgeChain, splitCommandChain, type PermissionRule } from "../src/permissions/rules";
import type { ToolName } from "../src/tools/base";

// 2026-12-07 业主裁：web_fetch 的「总是允许」按**域名**生效（不是整个工具、更不是整个出网面）。
// 分三层可证伪：落库条目 / 规则匹配 / evaluate 的最终裁决。
const allowHost: PermissionRule = { behavior: "allow", tool: "web_fetch", pattern: "api-docs.deepseek.com", scope: "always" };

describe("web_fetch 的「总是允许」按域名", () => {
  it("落库条目带 host pattern（小写、去尾点）；解析不出 host 回落裸工具名", () => {
    expect(alwaysRuleEntries("web_fetch", { url: "https://API-Docs.DeepSeek.com./news" }, splitCommandChain, webFetchHostOfUrl))
      .toEqual([{ behavior: "allow", tool: "web_fetch", pattern: "api-docs.deepseek.com", scope: "always" }]);
    expect(alwaysRuleEntries("web_fetch", { url: "not a url" }, splitCommandChain, webFetchHostOfUrl))
      .toEqual([{ behavior: "allow", tool: "web_fetch", scope: "always" }]);
  });

  it("shell 逐段落库的既有语义不变（回归）", () => {
    const entries = alwaysRuleEntries("run_shell", { command: "pnpm test && echo done" }, splitCommandChain, webFetchHostOfUrl);
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.pattern !== undefined)).toBe(true);
  });

  it("judgeChain 按 host 命中 pattern；子域不覆盖（a.com 不放行 a.com.evil.com）", () => {
    expect(judgeChain([allowHost], "web_fetch", undefined, "api-docs.deepseek.com").verdict).toBe("allow");
    expect(judgeChain([allowHost], "web_fetch", undefined, "api-docs.deepseek.com.evil.com").verdict).toBe("miss");
    expect(judgeChain([allowHost], "web_fetch", undefined, "other.example.com").verdict).toBe("miss");
    // 裸工具名条目（旧形状）仍命中任何 host（会被 L4-risk 按 high 降级，不是这条测试的事）
    expect(judgeChain([{ behavior: "allow", tool: "web_fetch", scope: "always" }], "web_fetch", undefined, "other.example.com").verdict).toBe("allow");
  });

  it("evaluate：同域名 approve（L3-rule）；异域名仍 ask（L4-risk 降级）", () => {
    const same = evaluate("web_fetch" as ToolName, { url: "https://api-docs.deepseek.com/news" }, newAutonomySession("default", { rules: [allowHost] }));
    expect(same).toMatchObject({ verdict: "approve", layer: "L3-rule" });
    const other = evaluate("web_fetch" as ToolName, { url: "https://evil.example.com/" }, newAutonomySession("default", { rules: [allowHost] }));
    expect(other).toMatchObject({ verdict: "ask" });
  });

  it("URL host 归一：端口/大小写/尾点都去掉；坏 URL 返回 undefined", () => {
    expect(webFetchHostOfUrl("https://API-Docs.DeepSeek.com.:443/x")).toBe("api-docs.deepseek.com");
    expect(webFetchHostOfUrl("not a url")).toBeUndefined();
    expect(webFetchHostOfUrl("")).toBeUndefined();
    expect(webFetchHostOfUrl(undefined)).toBeUndefined();
  });
});
