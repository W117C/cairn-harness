// 设计令牌：**不能形成引用环**（2026-12-03 业主截图 6 项的根因闸）。
//
// 为什么值得一条闸：`--a: var(--b)` + `--b: var(--a)`（哪怕分处两个文件、两个作用域，
// 靠**继承**接上）在 CSS 里都合法通过语法检查，浏览器也不会报错——
// 但求值时两个变量整体 invalid，**依赖它们的那条属性声明整条作废**。
// 表现是「样式莫名其妙没了」，而且极难定位：声明看着完全正常。
//
// 本轮真实案例（2026-12-03 业主连发 6 张截图说「这些都有问题」）：
//   cds-adapter.css          body[data-dsh-claude-style] { --surface-2: var(--surface-panel); }
//   vendor/cds-official/…    :root { --surface-panel: var(--surface-2); }
//   → body 上 --surface-2 自引用 ⇒ invalid
//   → --dsh-claude-card: var(--surface-2) 跟着 invalid
//   → dsh-claude-style.css 的 `.pop/.pop-rd { background: var(--dsh-claude-card) }` 整条作废
//   → **所有浮层背景透明**，背后页面大字直接穿过来（实测 computed background = rgba(0,0,0,0)）。
//
// 判据：把每个作用域块里的「`--x: var(--y)`」建成有向边，找图上的环。
// **vendor 也要扫**——环常常是「我们的 adapter × 官方的 :root」接出来的，
// 只扫产品层会漏掉本轮这个真正的元凶。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const RENDERER = join(process.cwd(), "src", "renderer");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { walk(full, out); continue; }
    out.push(full);
  }
  return out;
}

const CSS_FILES = walk(RENDERER).filter((p) => p.endsWith(".css"));
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "");

interface Edge { from: string; to: string; file: string; sel: string; }

/**
 * 收集「`--x: var(--y)`」边。
 *
 * 必须能处理**压缩成单行**的 CSS：官方 vendor 令牌就是 0 行的单行文件，
 * 用 `/\n/` 切行会让整份文件当一行、选择器与声明都识别不出来 ⇒ 漏报（假绿）。
 * 这里按 `{` / `}` 切块，每块的内容与它前面那一段选择器配对。
 */
function collectEdges(): Edge[] {
  const edges: Edge[] = [];
  for (const p of CSS_FILES) {
    const src = strip(readFileSync(p, "utf8"));
    const re = /([^{}]*)\{([^{}]*)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      // 选择器 = 紧邻 `{` 之前的最后一段非注释文本（取最后一行即可）
      const selLines = m[1]!
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith("*"));
      const sel = selLines.pop() ?? "";
      if (sel.length === 0) continue;
      const body = m[2]!;
      const dre = /(--[A-Za-z0-9_-]+)\s*:\s*([^;]+);/g;
      let d: RegExpExecArray | null;
      while ((d = dre.exec(body)) !== null) {
        const vm = d[2]!.trim().match(/^var\(\s*(--[A-Za-z0-9_-]+)\s*\)$/);
        if (vm === null) continue;
        edges.push({ from: d[1]!, to: vm[1]!, file: relative(process.cwd(), p), sel });
      }
    }
  }
  return edges;
}

/** 在有向图里找所有环（DFS，每个起点走一遍）。返回环的可读描述。 */
function findCycles(edges: Edge[]): string[] {
  const adj = new Map<string, Edge[]>();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from)!.push(e);
  }
  const found = new Map<string, string>();
  for (const start of adj.keys()) {
    const stack: string[] = [start];
    const onStack = new Set<string>([start]);
    const dfs = (node: string): void => {
      for (const e of adj.get(node) ?? []) {
        if (e.to === start) {
          const chain = [...stack, e.to].join(" → ");
          const key = [...stack].sort().join("|");
          if (!found.has(key)) {
            const detail = stack
              .map((n) => {
                const via = (adj.get(n) ?? []).find((x) => x.to === (stack[stack.indexOf(n) + 1] ?? ""));
                return via === undefined ? n : `${n} → ${via.to}  (${via.file} :: ${via.sel})`;
              })
              .join("\n      ");
            found.set(key, `${chain}\n      ${detail}`);
          }
          continue;
        }
        if (onStack.has(e.to)) continue;
        onStack.add(e.to);
        stack.push(e.to);
        dfs(e.to);
        stack.pop();
        onStack.delete(e.to);
      }
    };
    dfs(start);
  }
  return [...found.values()];
}

describe("设计令牌：变量引用不能成环", () => {
  const edges = collectEdges();

  it("没有形成引用环的令牌", () => {
    const cycles = findCycles(edges);
    expect(
      cycles,
      "以下令牌形成了引用环，浏览器求值时整组 invalid、依赖它们的属性声明会整条作废（表现为「样式莫名消失」）：\n" +
        cycles.join("\n\n"),
    ).toEqual([]);
  });

  it("扫描面本身是活的（真看到了一批 var(--x) 引用边）", () => {
    // 防「路径写错 → 扫不到东西 → 永远绿」的假测试。
    // 数字不写死：官方令牌升级会让边数变，只断言一个保守下限。
    expect(edges.length).toBeGreaterThan(20);
  });

  it("本轮的具体案例已消除：--surface-2 不再从 --surface-panel 反向取", () => {
    // 回归钉：2026-12-03 的真元凶。任何人再把 --surface-2 写成 var(--surface-panel) 就红。
    const back = edges.filter((e) => e.from === "--surface-2" && e.to === "--surface-panel");
    expect(back.map((e) => `${e.file} :: ${e.sel}`)).toEqual([]);
  });
});
