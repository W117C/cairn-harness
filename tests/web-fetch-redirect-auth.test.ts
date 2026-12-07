import { describe, expect, it, vi } from "vitest";
import type { AskGate } from "../src/main/ask-gate";
import { gatedTool, type GateSession } from "../src/main/tool-gates";
import { newAutonomySession } from "../src/permissions/autonomy";
import { makeWebFetch, type WebFetchImpl } from "../src/tools/web_fetch";
import type { ToolContext } from "../src/tools/base";

// 2026-12-07 业主追问：按域名放行的 web_fetch，重定向到另一个域名时，
// 该域名是否重新走保留段检查与授权匹配？跟进裁定：**跨域名不自动跟随**。
//   · 同域名（含 www. 忽略）：照常跟随，SSRF 逐跳重检（循环开头 assertPublicUrlAndResolve）；
//   · 跨域名：停在这一跳，返回新地址让模型重新调用 web_fetch（那一跳重新过 gate）；
//   · 跳到 loopback：不自动请求（跨域停），SSRF 闸仍守着同域跳转。
// 本文件同时钉住「授权只发生一次」与「跨域不抓」，防止实现回头改成自动跟随。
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
    expect(r.ok).toBe(false);
    // 2026-12-07 业主裁：跨域名不自动跟随——第二跳根本不会发出
    expect(seen).toEqual(["a.example"]);
    // 返回新地址，模型可以把它当新的 url 再调（那一跳重新过 gate）
    expect(String(r.output)).toContain("https://b.example/landing");
    expect(String(r.output)).toContain("未自动跟随");
    // 授权只匹配过一次（本次调用）
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("a.example → 302 → 127.0.0.1：不自动请求，返回新地址", async () => {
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
    expect(String(r.output)).toContain("http://127.0.0.1:22/");
    // 不再走到「第二跳被保留段拒」：跨域直接停，请求一次都没发
    expect(String(r.output)).not.toContain("落在保留段");
  });
});
