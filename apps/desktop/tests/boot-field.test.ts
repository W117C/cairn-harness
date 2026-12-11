// 开屏粒子场判卷（2026-12-08）。
//
// 钉的是三件会真的坏掉的事：
//   ① 粒子脚本**不能内联**——CSP 是 `script-src 'self'`，内联会被整条拦掉（实测控制台报错）；
//   ② 减弱动效只画一帧静止散布（不做 0.01ms 的假减弱）；
//   ③ 壳挂载后必须收工（否则隐藏的画布继续烧 CPU）。
import { describe, expect, it } from "vitest";
import { readRendererFile } from "./helpers/app-surface";

const html = readRendererFile("index.html");
const field = readRendererFile("boot-field.ts");

describe("开屏粒子场", () => {
  it("走独立 module script，不内联（CSP script-src 'self' 会拦掉内联脚本）", () => {
    expect(html).toContain('<script type="module" src="./boot-field.ts"></script>');
    // index.html 里不许再有裸 <script> 块（只允许两条 type=module）。
    const bare = [...html.matchAll(/<script(?![^>]*type="module")[^>]*>/g)];
    expect(bare, "index.html 里出现了内联脚本块：CSP 会拦掉它").toEqual([]);
  });

  it("module 脚本排在 main.tsx 之前（先于 React 挂载执行）", () => {
    expect(html.indexOf('src="./boot-field.ts"')).toBeLessThan(html.indexOf('src="./main.tsx"'));
  });

  it("减弱动效 ⇒ 只画一帧静止散布", () => {
    expect(field).toContain('(prefers-reduced-motion: reduce)');
    expect(field).toContain("const reduced =");
    expect(field).toMatch(/if \(reduced\) \{\s*draw\(0\);\s*return;/);
  });

  it("壳挂载后 600ms 收工（覆盖 .42s 淡出即可）", () => {
    expect(field).toContain("fadeAt");
    expect(field).toContain("t - fadeAt > 600");
    expect(field).toContain("window.requestAnimationFrame(loop)");
  });

  it("画布在 #boot 里、标记之下，且自身不吃指针", () => {
    expect(html).toContain('<canvas class="boot-field" aria-hidden="true"></canvas>');
    expect(html).toContain("#boot .boot-field { position: absolute; inset: 0;");
    expect(html).toContain("pointer-events: none");
  });
});
