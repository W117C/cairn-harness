import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 浅色/深色两套主题下的文字对比度（2026-12-04 业主第 2 条第一句）。
 *
 * 范围与限度（重要，别把它当全站 DOM 审计）：
 *   · 本闸检查的是**令牌矩阵**：每个文字令牌 × 每个底色令牌。
 *     组件的文字颜色最终都来自这几个令牌，所以矩阵过线是必要条件。
 *   · 它**不**遍历 DOM。个别组件如果绕开令牌写死颜色，本闸看不见 ——
 *     那种情况由 design-tokens-defined 那类闸和真机巡检兜。
 *   · 阈值按业主口径：正文 4.5:1；大字（≥18.66px 粗体 / ≥24px）3:1。
 *     字体大小在令牌层拿不到，所以这里一律按更严的 4.5 卡；
 *     大字那一档留给组件层（真有需要时在页面里放宽，不在令牌里放宽）。
 */

const DIR = new URL("../src/renderer/", import.meta.url);
const css = (name: string): string => readFileSync(fileURLToPath(new URL(name, DIR)), "utf8");

const THEME = css("cairn-theme.css");
const VENDOR = css("vendor/cds-official/tokens.css");

function block(source: string, selector: string): string {
  const start = source.indexOf(selector);
  expect(start, `找不到主题块：${selector}`).toBeGreaterThanOrEqual(0);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`主题块没闭合：${selector}`);
}

function decls(body: string): Map<string, string> {
  const out = new Map<string, string>();
  const clean = body.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of clean.matchAll(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/gm)) {
    out.set(m[1]!, m[2]!.trim());
  }
  return out;
}

/**
 * 官方令牌表（vendor tokens）→ 原值。深色的 cairn 值大多写成
 * `from var(--text-primary) h s l` / `from var(--clay) h s l`，
 * 而 --text-primary 自己又是 `var(--gray-50)` ⇒ 需要**递归**解到 hex。
 */
const VARS = new Map<string, string>();
for (const m of VENDOR.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;}]+)[;}]/g)) {
  VARS.set(m[1]!, m[2]!.trim());
}

type RGB = [number, number, number];

function hexToRgb(hex: string): RGB {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const sn = s / 100;
  const ln = l / 100;
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    const a = sn * Math.min(ln, 1 - ln);
    return ln - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [Math.round(255 * f(0)), Math.round(255 * f(8)), Math.round(255 * f(4))];
}

/**
 * 把一个令牌值解析成 RGB。支持：hex / `h s% l%` / `hsl(...)` /
 * `from var(--X) h s l` / `var(--X)`（递归，带环检测）。
 */
function resolve(value: string, scope: Map<string, string> = VARS, seen: Set<string> = new Set()): RGB | null {
  const v = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return hexToRgb(v);
  const fromVar = v.match(/^from\s+var\((--[a-z0-9-]+)\)\s+h\s+s\s+l$/);
  if (fromVar !== null) return resolveVar(fromVar[1]!, scope, seen);
  const plainVar = v.match(/^var\((--[a-z0-9-]+)\)$/);
  if (plainVar !== null) return resolveVar(plainVar[1]!, scope, seen);
  const triplet = v.match(/^(-?[\d.]+)\s+([\d.]+)%\s+([\d.]+)%$/);
  if (triplet !== null) return hslToRgb(Number(triplet[1]), Number(triplet[2]), Number(triplet[3]));
  const hsl = v.match(/^hsl\(\s*(-?[\d.]+)\s+([\d.]+)%\s+([\d.]+)%/);
  if (hsl !== null) return hslToRgb(Number(hsl[1]), Number(hsl[2]), Number(hsl[3]));
  return null;
}

function resolveVar(name: string, scope: Map<string, string>, seen: Set<string>): RGB | null {
  if (seen.has(name)) return null; // 变量环：当作解析失败，闸会报出来
  const raw = scope.get(name) ?? VARS.get(name);
  if (raw === undefined) return null;
  return resolve(raw, scope, new Set([...seen, name]));
}

function luminance([r, g, b]: RGB): number {
  const lin = (c: number): number => {
    const n = c / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function ratio(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

const darkTokens = decls(block(THEME, 'html[data-theme="dark"]'));
const lightTokens = decls(block(THEME, 'html[data-theme="light"]'));

const TEXT = ["--cairn-text-primary", "--cairn-text-secondary", "--cairn-text-muted"] as const;
const BG = [
  "--cairn-surface-card",
  "--cairn-surface-base",
  "--cairn-surface-sidebar",
  "--cairn-surface-raised",
  "--cairn-surface-selected",
] as const;

describe("主题对比度：每个文字令牌 × 每个底色令牌", () => {
  for (const [theme, tokens] of [
    ["深色", darkTokens],
    ["浅色", lightTokens],
  ] as const) {
    it(`${theme}：所有文字/底色组合 ≥ 4.5:1`, () => {
      const failures: string[] = [];
      for (const text of TEXT) {
        const scope = new Map([...VARS, ...tokens]);
        const fg = resolve(tokens.get(text) ?? "", scope);
        expect(fg, `${theme} 的 ${text} 解析失败（值：${tokens.get(text) ?? "缺失"}）`).not.toBeNull();
        for (const bg of BG) {
          const back = resolve(tokens.get(bg) ?? "", scope);
          expect(back, `${theme} 的 ${bg} 解析失败（值：${tokens.get(bg) ?? "缺失"}）`).not.toBeNull();
          const r = ratio(fg!, back!);
          if (r < 4.5) failures.push(`${text} on ${bg} = ${r.toFixed(2)}:1`);
        }
      }
      expect(failures, `${theme} 下这些组合低于 4.5:1：\n${failures.join("\n")}`).toEqual([]);
    });

    it(`${theme}：小图标橙在卡片上 ≥ 4.5:1（业主要求的实测口径）`, () => {
      const scope = new Map([...VARS, ...tokens]);
      const icon = resolve(tokens.get("--cairn-accent-icon") ?? "", scope);
      const card = resolve(tokens.get("--cairn-surface-card") ?? "", scope);
      expect(icon).not.toBeNull();
      expect(card).not.toBeNull();
      const r = ratio(icon!, card!);
      // 深色是 #d97757 on #20201f（5.22），浅色是 #b4532f on #fff（4.98）。
      expect(r, `--cairn-accent-icon on 卡片 = ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    });

    it(`${theme}：强调色上的字 ≥ 4.5:1（橙底不能用白字）`, () => {
      const scope = new Map([...VARS, ...tokens]);
      const accent = resolve(tokens.get("--cairn-accent") ?? "", scope);
      const ink = resolve(tokens.get("--cairn-accent-ink") ?? "", scope);
      expect(accent).not.toBeNull();
      expect(ink).not.toBeNull();
      expect(ratio(accent!, ink!)).toBeGreaterThanOrEqual(4.5);
    });
  }
});
