// 思考行默认折叠 + 标题 + 次要色（2026-12-07 试用反馈 1）。
// 判卷读源码声明（与既有 thinking-live-flow 同口径）+ 计算值经探针实测：
// textColor rgb(61,61,58)（text-300 次要色，非正文 86%）、bodyBorderLeft 1px solid
// （2026-12-07 二改：3px/hairline-strong 在浅底上太突兵，收到 1px/hairline）。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ThinkingLive } from "../src/renderer/components/Stream";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
const procCss = readFileSync(new URL("../src/renderer/components/stream-process.css", import.meta.url), "utf8");

describe("思考过程默认折叠", () => {
  it("史行不带 view 时默认折叠（不出现 row think open）", () => {
    const html = renderToStaticMarkup(<ThinkingLive seq={1} thinking="我在想…" />);
    expect(html).not.toContain("row think open");
    expect(html).toContain('aria-expanded="false"');
  });
  it("标题是「思考过程」，运行中是「思考中」", () => {
    const done = renderToStaticMarkup(<ThinkingLive seq={1} thinking="x" running={false} view="normal" />);
    expect(done).toContain(">思考过程<");
    expect(done).not.toContain(">思考记录<");
    const run = renderToStaticMarkup(<ThinkingLive seq={1} thinking="x" running view="normal" />);
    expect(run).toContain(">思考中<");
  });
  it("thinking 档仍默认展开（那档就是摊开看的）", () => {
    const html = renderToStaticMarkup(<ThinkingLive seq={1} thinking="x" running view="thinking" />);
    expect(html).toContain("row think open");
  });
});

describe("展开体分层（次要色 + 小一号 + 左细线）", () => {
  it("think-body-inner 用 text-300 次要色 + 1px 左细线", () => {
    expect(css).toContain(".think-body-inner");
    const block = css.slice(css.indexOf(".think-body-inner {"));
    expect(block.slice(0, 900)).toContain("border-left: 1px solid var(--hairline)");
    // 不许回退成 3px 粗线（业主 2026-12-07 原话「很突兀」）。
    expect(block.slice(0, 900)).not.toContain("border-left: 3px solid");
    expect(block.slice(0, 900)).toContain("color: hsl(var(--text-300))");
  });
  it("stream-process.css 的 md-body 同口径（次要色 + caption-md）", () => {
    expect(procCss).toContain("color: hsl(var(--text-300)); font-size: var(--fs-caption-md)");
  });
});
