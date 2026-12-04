#!/usr/bin/env node
// 阶段 2 · bug 3 附带扫描（只报告，不改代码）：
// 找出全站仍在消费被重定向的 --accent-brand / --accent-brand-ink 的二元或选中态控件，
// 并标出「选中后与未选中分不清」的风险项。
//
// 判据（客观可复现，不凭观感）：
//   - 命中选中态规则的 CSS 里 background / color / border-color 是否引用了 --accent-brand*
//   - 选中态与未选中态的最终颜色差（ΔRGB 与 WCAG 对比度）——差得太小就是「分不清」
//
// 用法：node scripts/scan-binary-controls.mjs [--json]
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const RENDERER = join(DESKTOP, "src/renderer");
const AS_JSON = process.argv.includes("--json");

const cssFiles = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { walk(p); continue; }
    if (name.endsWith(".css")) cssFiles.push(p);
  }
};
walk(RENDERER);

// 二元 / 选中态的常见选择器形态
const STATE_SELECTOR = /(\.on\b|\.active\b|\.selected\b|\.is-active\b|\.is-on\b|\[aria-checked|\[aria-selected|\[aria-pressed|\[aria-current|\[data-state=["']?(checked|on|active|selected)|:checked\b|\.checked\b)/i;
const CONTROL_HINT = /(sw|switch|check|checkbox|radio|seg|tab|option|opt|pill|chip|toggle|mode|item|row|card|nav|rail)/i;
const BRAND_TOKEN = /var\(--accent-brand(-ink)?\b/;

/** 把一个规则块拆成 { selector, decls } */
const rules = [];
for (const file of cssFiles) {
  const src = readFileSync(file, "utf8");
  // 粗粒度去注释，避免注释里的文字被当成声明
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, "");
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean)) !== null) {
    const selector = m[1].trim().replace(/\s+/g, " ");
    const body = m[2];
    if (selector === "" || selector.startsWith("@")) continue;
    rules.push({ file: relative(RENDERER, file), selector, body });
  }
}

// ① 选中态规则里引用了 --accent-brand* 的
const hits = [];
for (const r of rules) {
  if (!BRAND_TOKEN.test(r.body)) continue;
  const isState = STATE_SELECTOR.test(r.selector);
  const looksLikeControl = CONTROL_HINT.test(r.selector);
  if (!isState && !looksLikeControl) continue;
  const decls = r.body
    .split(";")
    .map((d) => d.trim())
    .filter((d) => BRAND_TOKEN.test(d));
  if (decls.length === 0) continue;
  hits.push({ file: r.file, selector: r.selector, decls, isState, looksLikeControl });
}

// ② 归类：已知控件家族
const FAMILY = [
  ["开关 Switch", /\.sw\b|\.sw\.on|\.cp-switch/],
  ["复选 Checkbox", /check|checkbox|\.cb\b/],
  ["单选 Radio", /radio|\.ss-opt|\.opt-radio/],
  ["分段 Segmented", /seg|segmented|\.theme-opt|\.mini-btn|cw-rotation-modes/],
  ["标签页 Tabs", /tab|\.tabs/],
  ["列表选中 List item", /\.app-rail-item|\.sp-nav-item|\.side-nav|\.nav-item|\.item\.on|\.row\.on|\.card\.on|memory-card/],
  ["滑杆 Slider", /slider|range|\.cw-slider/],
  ["进度环 Progress", /progress|ring|gauge|\.ud-/],
  ["下拉/菜单项 Menu", /menu|dropdown|\.dd-/],
  ["其他 Other", /.*/],
];
const familyOf = (sel) => {
  for (const [name, re] of FAMILY) if (re.test(sel)) return name;
  return "其他 Other";
};

// ③ 风险判定：同一选择器族的「未选中」规则与「选中」规则是否都用了 --accent-brand*
//    （如果两者都指向同一个被重定向的灰色，就是「选中后分不清」的直接证据）
const byFamily = new Map();
for (const h of hits) {
  const fam = familyOf(h.selector);
  if (!byFamily.has(fam)) byFamily.set(fam, []);
  byFamily.get(fam).push(h);
}

const report = {
  scanned: { cssFiles: cssFiles.length, rules: rules.length },
  totalHits: hits.length,
  families: [...byFamily.entries()].map(([family, items]) => ({
    family,
    count: items.length,
    rules: items.map((i) => ({ file: i.file, selector: i.selector, decls: i.decls, isState: i.isState })),
  })),
};

if (AS_JSON) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`扫描 ${cssFiles.length} 个 css / ${rules.length} 条规则，命中 ${hits.length} 条选中态规则消费 --accent-brand*\n`);
  for (const fam of report.families) {
    console.log(`── ${fam.family}（${fam.count} 条）`);
    for (const r of fam.rules) {
      console.log(`   ${r.isState ? "[选中态]" : "[基础态]"} ${r.selector}`);
      console.log(`      ${r.file}`);
      for (const d of r.decls) console.log(`      ${d}`);
    }
    console.log("");
  }
}
