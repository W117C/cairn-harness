import { describe, expect, it, vi } from "vitest";
import type { AskGate } from "../src/main/ask-gate";
import { gatedTool, type GateSession } from "../src/main/tool-gates";
import { newAutonomySession } from "../src/permissions/autonomy";
import { makeWebFetch, type WebFetchImpl } from "../src/tools/web_fetch";
import type { ToolContext } from "../src/tools/base";

// 2026-12-07 业主追问：按域名放行的 web_fetch，重定向到另一个域名时，
// 该域名是否重新走保留段检查与授权匹配？
//   保留段：**是**，每一跳都重跑（web_fetch.ts 的 for 循环内 assertPublicUrlAndResolve；
//          既有测试「重定向逐跳重校验：302 跳到 loopback 必须被拒」）。
//   授权匹配：**否**——gate（evaluate）只在工具调用前按**初始 URL** 判一次；
//          web_fetch 内部跟随重定向不经过 gate，也不再弹卡。
// 本文件把后者钉成事实（这是边界披露，不是新行为）：批准 a.example 后，
// a.example 302 到 b.example（公网上）会被跟随，且只发生过一次授权。
const CTX: ToolContext = { workspace: "/tmp" };
const publicResolver = async () => ["93.184.216.34"];

function sessionWith(request: ReturnType<typeof vi.fn>): GateSession {
  return {
    askGate: { request } as unknown as AskGate,
    autonomy: newAutonomySession("default"),
    sandbox: null,
  };
}

describe("重定向到另一个域名：保留段每跳重检，但授权匹配不重跑", () => {
  it("a.example → 302 → b.example：工具跟到 b，askGate 只被问一次", async () => {
    const seen: string[] = [];
    const fetchImpl: WebFetchImpl = async (input) => {
      const host = new URL(input).hostname;
      seen.push(host);
      if (host === "a.example") {
        return new Response(null, { status: 302, headers: { location: "https://b.example/landing" } }) as unknown as Response;
      }
      return new Response("<html><body>landing</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }) as unknown as Response;
    };
    const request = vi.fn(async () => ({ outcome: "approved" as const, scope: "once" as const }));
    const tool = gatedTool("web_fetch", makeWebFetch({ fetchImpl, resolveHost: publicResolver }), undefined, undefined, sessionWith(request));

    const r = await tool.run({ url: "https://a.example/start" }, CTX);
    expect(r.ok).toBe(true);
    // 真的跟到了另一个域名（不是停在第一跳）
    expect(seen).toEqual(["a.example", "b.example"]);
    // 授权只匹配过一次：重定向目标没有重新经过 gate
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("a.example → 302 → 127.0.0.1：第二跳被保留段拒（每跳重检，SSRF 闸仍在）", async () => {
    const fetchImpl: WebFetchImpl = async (input) => {
      if (new URL(input).hostname === "a.example") {
        return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:22/" } }) as unknown as Response;
      }
      throw new Error("第二跳（loopback）不该真的发出去");
    };
    const request = vi.fn(async () => ({ outcome: "approved" as const, scope: "once" as const }));
    const tool = gatedTool("web_fetch", makeWebFetch({ fetchImpl, resolveHost: publicResolver }), undefined, undefined, sessionWith(request));

    const r = await tool.run({ url: "https://a.example/start" }, CTX);
    expect(r.ok).toBe(false);
    expect(String(r.output)).toContain("落在保留段：loopback");
  });
});
