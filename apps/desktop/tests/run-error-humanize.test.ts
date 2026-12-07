// 运行失败的人话转义（2026-12-07 业主抓到「fetch failed」裸奔上屏）。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { describeRunError, isHumanized } from "../src/renderer/derived/run-error";

describe("真实 provider 报错原文 → 人话", () => {
  // 每一条都是从源码里 grep 出来的真串（src/providers/*、src/net.ts），不是编的。
  const CASES: readonly [string, string][] = [
    ["fetch failed", "network"],
    ["connect ECONNREFUSED 127.0.0.1:9", "network"],
    ["getaddrinfo ENOTFOUND api.example.com", "network"],
    ["socket hang up", "network"],
    ["request 请求失败 HTTP 401: {\"error\":{\"message\":\"invalid api key\"}}", "auth"],
    ["请求失败 HTTP 403: forbidden", "auth"],
    ["请求失败 HTTP 402: insufficient_quota", "quota"],
    ["请求失败 HTTP 429: rate_limit_error", "rate"],
    ["请求失败 HTTP 500: internal server error", "server"],
    ["anthropic 停滞超时：30000ms 内无任何数据（对端挂起或网络黑洞）", "timeout"],
    ["openai 超时：60000ms 内未完成", "timeout"],
    ["ANTHROPIC_API_KEY 未设置（key 只从环境变量读取，不落文件）", "config"],
    ["body 超上限", "config"],
    ["anthropic 流式响应缺少 body", "protocol"],
  ];
  for (const [raw, kind] of CASES) {
    it(`「${raw.slice(0, 44)}」→ ${kind}`, () => {
      const v = describeRunError(raw);
      expect(v.kind).toBe(kind);
      // 人话必须是中文句子，不是原文的复读
      expect(v.title).not.toBe(raw);
      expect(/[一-龥]/.test(v.title)).toBe(true);
      // 原文必须收进详情（用户还能排查）
      expect(v.detail).toBe(raw.trim());
    });
  }

  it("业主截图里那条 fetch failed 必须是 network，且不再是原文上屏", () => {
    const v = describeRunError("fetch failed");
    expect(v.kind).toBe("network");
    expect(v.title).toContain("连不上");
    expect(v.title).not.toContain("fetch failed");
  });

  it("认不出的串不编人话：原样显示（界面不说它并不知道的事）", () => {
    const v = describeRunError("某种从没见过的故障 xyzzy");
    expect(v.kind).toBe("unknown");
    expect(v.title).toBe("某种从没见过的故障 xyzzy");
    expect(v.detail).toBeNull();
    expect(isHumanized("某种从没见过的故障 xyzzy")).toBe(false);
  });

  it("空串与纯空白不崩", () => {
    expect(() => describeRunError("")).not.toThrow();
    expect(() => describeRunError("   ")).not.toThrow();
  });
});

describe("接线：渲染层真的用了转义，不再原样透传", () => {
  const stream = readFileSync(new URL("../src/renderer/components/Stream.tsx", import.meta.url), "utf8");
  const derived = readFileSync(new URL("../src/renderer/derived/stream.ts", import.meta.url), "utf8");

  it("错误行渲染走 RunErrorText，不是裸 {r.text}", () => {
    expect(stream).toContain("<RunErrorText raw={r.text} />");
    // 判据只认 error-row 那一个分支——notice 行（截断提示）也写 `className="t">{r.text}`，
    // 但它的文案本来就是产品自己写的中文，不是 remote 原文，不需要转义。
    // 初版判卷用全文件正则，把 notice 误伤了（实测假红），所以这里按分支切。
    const code = stream.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    const errStart = code.indexOf('className="row error-row"');
    const errEnd = code.indexOf('className="row notice-row"');
    expect(errStart, "找不到 error-row 分支").toBeGreaterThan(-1);
    const branch = code.slice(errStart, errEnd > errStart ? errEnd : errStart + 900);
    expect(branch).not.toMatch(/className="t">\{r\.text\}</);
    expect(branch).toContain("RunErrorText");
  });

  it("派生的 error 行仍存原文（落盘逐字保真，转义只在显示时）", () => {
    expect(derived).toContain('rows.push({ kind: "error", text: e.message');
  });
});

// ── 渲染面端到端（2026-12-07）：真渲染错误行，验 DOM 形状 ──────────────────
// 为什么不用真机探针：fixture 环境下 provider 会被「选择解不开」正确地拦在发送前
// （provider-failure.ts 的 selectionIssue 分支），根本发不出去 ⇒ 跑不到运行期错误行。
// 那是**正确行为**不是缺陷，所以不拿它当证据；渲染面用真组件验。
describe("错误行 DOM：人话上屏、原文收进折叠", () => {
  it("fetch failed → 标题是中文人话，原文在 details 里且默认折叠", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const React = await import("react");
    const { Stream } = await import("../src/renderer/components/Stream");
    const html = renderToStaticMarkup(
      React.createElement(Stream, {
        rows: [{ kind: "error", text: "fetch failed", seq: 1 }],
        streaming: false,
      } as never),
    );
    // 标题：中文人话，不是原文
    expect(html).toContain("连不上模型服务");
    expect(html).not.toContain('<span class="t">fetch failed</span>');
    // 原文仍在，收在 details 里
    expect(html).toContain("<details");
    expect(html).toContain("fetch failed");
    // 默认折叠（没有 open 属性）
    expect(html).not.toMatch(/<details[^>]*\sopen/);
  });

  it("认不出的串：原样显示，不套「详情」折叠（没有原文可藏）", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const React = await import("react");
    const { Stream } = await import("../src/renderer/components/Stream");
    const html = renderToStaticMarkup(
      React.createElement(Stream, {
        rows: [{ kind: "error", text: "某种从没见过的故障 xyzzy", seq: 1 }],
        streaming: false,
      } as never),
    );
    expect(html).toContain("某种从没见过的故障 xyzzy");
    expect(html).not.toContain("<details");
  });
});
