// 设计令牌：**引用了就必须有定义**（2026-12-03 业主第 1 条）。
//
// 为什么值得一条闸：`var(--x)` 引用一个不存在的令牌**不会报错**——CSS 求值失败、属性整条失效，
// 页面只是「这里好像没上样式」。本轮就抓到 8 处：团队窗格与壁纸选择器的
// `--card / --foreground / --muted-foreground / --primary / --destructive / --ring`
// 是 shadcn 那套名字（我们从来没有这些令牌），另有 `--fw-normal`、`--fs-body`、`--fs-caption`
// 三个笔误（真名是 `--fw-regular` / `--fs-body-md` / `--fs-caption-sm`）。
//
// 判据分三档，只有第一档失败：
//   ① 引用了、没定义、**也没写兜底** → 失败（这就是坏的那类）；
//   ② 引用了、没定义、但写了兜底（`var(--x, 8px)`）→ 允许（有意的可选令牌）；
//   ③ 运行时注入的命名空间（Radix 的 `--radix-*`）→ 允许。
// 扫描面只含产品样式（`vendor/` 是官方层拷贝，改不得也测不出真假）。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const RENDERER = join(process.cwd(), "src", "renderer");

/** 递归列出 renderer 下的文件（按扩展名过滤）。 */
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { walk(full, out); continue; }
    out.push(full);
  }
  return out;
}

const ALL_FILES = walk(RENDERER);
const isVendor = (p: string): boolean => p.includes("/vendor/");
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "");

/** 定义面：任何 CSS 里 `--name:`（含 vendor——官方层定义对我们有效），
 *  以及 TS/TSX 里 `--name:` / setProperty('--name') 的内联赋值。 */
function collectDefs(): Set<string> {
  const defs = new Set<string>();
  for (const p of ALL_FILES) {
    if (!p.endsWith(".css") && !p.endsWith(".ts") && !p.endsWith(".tsx")) continue;
    const s = strip(readFileSync(p, "utf8"));
    for (const m of s.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)) defs.add(m[1]!);
    for (const m of s.matchAll(/setProperty\(\s*["'](--[A-Za-z0-9_-]+)/g)) defs.add(m[1]!);
  }
  return defs;
}

/** 允许的命名空间：运行时才注入，静态扫描看不到定义。 */
const RUNTIME_NAMESPACES = [/^--radix-/];

interface Ref { name: string; file: string; hasFallback: boolean; }

function collectRefs(): Ref[] {
  const refs: Ref[] = [];
  for (const p of ALL_FILES) {
    if (!p.endsWith(".css") || isVendor(p)) continue;
    const s = strip(readFileSync(p, "utf8"));
    for (const m of s.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(,)?/g)) {
      refs.push({ name: m[1]!, file: relative(process.cwd(), p), hasFallback: m[2] === "," });
    }
  }
  return refs;
}

describe("设计令牌：引用了就必须有定义", () => {
  const defs = collectDefs();
  const refs = collectRefs();

  it("没有「引用了、没定义、也没兜底」的令牌", () => {
    const broken = refs.filter((r) =>
      !defs.has(r.name)
      && !r.hasFallback
      && !RUNTIME_NAMESPACES.some((re) => re.test(r.name)));
    const unique = [...new Map(broken.map((r) => [`${r.name}@${r.file}`, r])).values()];
    expect(
      unique.map((r) => `${r.name}  (${r.file})`),
      "以下令牌被引用但没有任何定义，属性会整条失效；要么补定义，要么改用已有令牌",
    ).toEqual([]);
  });

  it("扫描面本身是活的（真有一批引用与定义被看到）", () => {
    // 防「路径写错 → 两边都空 → 永远绿」的假测试。
    expect(refs.length).toBeGreaterThan(200);
    expect(defs.size).toBeGreaterThan(50);
  });
});
