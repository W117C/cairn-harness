// 渲染层分层纪律（Phase 2 · 批 2.5）：四条机械不变量的机器面。
//
// 规矩本体在 apps/desktop/src/renderer/LAYERING.md；这里只把它**变成能红的**：
// 纯检查 + main() 打印裁决 + 违规时非零退出码。风格同 scripts/desktop-boundary-check.ts。
//
// 四条：
//   I1  components/** 与 panes/** 不许 import App.tsx（防循环依赖回流）。
//   I2  state/** 不许 import components/**（状态层不许长出界面）。
//   I3  derived/** 必须是**纯**投影：无时钟、无随机、无 IO、无 await/async、无副作用模块、无模块级可变态。
//   I4  行数帽：渲染层每个 .ts/.tsx（vendor/ 除外）≤ RENDERER_FILE_LINE_CAP；
//       App.tsx 另有一条更紧的帽（APP_TSX_LINE_CAP）。
//
// 帽为什么是这个数（RENDERER_FILE_LINE_CAP = 1200）：它刚好高过今天的第二大渲染层模块
// （components/PaneDock.tsx = 1194 行）——即这把尺**逼 App.tsx 那个单体必须拆**，
// 又**不逼本轮顺带把别的模块也拆**。App.tsx 那条更紧的帽是 composition root 的目标值
// （见 APP_TSX_LINE_CAP 处的说明与阶梯）。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** 渲染层每个 .ts/.tsx 的行数上限（vendor/ 除外）。 */
export const RENDERER_FILE_LINE_CAP = 1200;

/**
 * App.tsx 的行数上限（比通用帽更紧：composition root 只该"接线"，不该装实现）。
 *
 * 阶梯：1200（通用帽）→ 本值 → 600。每一档是**后续批次**的账：只许收紧，不许放松。
 * 「不许高于该文件当前值」是硬规矩 ⇒ 拆到哪儿就钉到哪儿，不许先立一个够不到的数。
 */
export const APP_TSX_LINE_CAP = 900;

/** 派生层允许的**运行时**依赖（纯模块白名单；type-only 导入不进这张表）。 */
const DERIVED_RUNTIME_ALLOWLIST = new Set([
  "src/main/usage-ledger.ts",
  "src/agent/subflow.ts",
  // run 状态机的纯投影（docs/run-state-machine.md）：零 Node 依赖，派生层 run.ts 直接 import。
  "src/agent/run-state.ts",
  // 运行时面的读侧解析器：零 Node 依赖、与 CLI `--replay` 共用同一份形状校验，
  // 派生层 `runtime-face.ts` 靠它把 `session_meta_update.runtimeFace` 解成视图。
  "src/agent/runtime-face-log.ts",
]);

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** 渲染层相对仓根的路径（判卷在临时目录里造样本时也用同一套相对路径）。 */
export const RENDERER_REL = "apps/desktop/src/renderer";
const RENDERER = join(ROOT, RENDERER_REL);

export interface Violation {
  rule: string;
  file: string;
  line: number;
  message: string;
}

function isSourceFile(name: string): boolean {
  return /\.tsx?$/.test(name);
}

/** 递归列出渲染层下的 .ts/.tsx（跳过 vendor/ 与构建产物）。 */
export function listRendererFiles(dir = RENDERER, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "vendor" || name === "node_modules" || name === "dist" || name === "dist-electron") continue;
      listRendererFiles(full, out);
      continue;
    }
    if (isSourceFile(name)) out.push(full);
  }
  return out;
}

/** 去掉注释与字符串字面量的内容（判据只看**代码**，注释里写个词不算犯规）。 */
export function stripCommentsAndStrings(src: string): string {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const two = src.slice(i, i + 2);
    if (two === "//") {
      while (i < n && src[i] !== "\n") i += 1;
      continue;
    }
    if (two === "/*") {
      i += 2;
      while (i < n && src.slice(i, i + 2) !== "*/") i += 1;
      i += 2;
      continue;
    }
    const ch = src[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < n) {
        if (src[i] === "\\") { i += 2; continue; }
        if (src[i] === quote) { i += 1; break; }
        if (quote === "`" && src[i] === "$" && src[i + 1] === "{") {
          // 模板插值里的表达式是真代码 ⇒ 保留（只跳过引号部分）。
          let depth = 1;
          i += 2;
          let buf = "";
          while (i < n && depth > 0) {
            if (src[i] === "{") depth += 1;
            else if (src[i] === "}") depth -= 1;
            if (depth > 0) buf += src[i];
            i += 1;
          }
          out += buf;
          continue;
        }
        i += 1;
      }
      out += " ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 只去掉注释、**保留字符串字面量**（等长以外不保证位置，只用于 `require("x")` 这类
 *  「判据本身要看见引号」的检查）。注释同样换成等量空白以保住行号。 */
export function stripCommentsOnly(src: string): string {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const two = src.slice(i, i + 2);
    if (two === "//") {
      while (i < n && src[i] !== "\n") { out += " "; i += 1; }
      continue;
    }
    if (two === "/*") {
      while (i < n && src.slice(i, i + 2) !== "*/") { out += src[i] === "\n" ? "\n" : " "; i += 1; }
      out += "  ";
      i += 2;
      continue;
    }
    const ch = src[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        out += src[i];
        if (src[i] === "\\") { out += src[i + 1] ?? ""; i += 2; continue; }
        if (src[i] === quote) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

interface ImportRef {
  specifier: string;
  line: number;
  typeOnly: boolean;
  /** `dynamic` = `import("…")` 表达式。**类型位置的** `import("x").Foo` 也长这样，
   *  但它不产出运行时代码；判「打包会不会崩」时只跟静态 import（见 I5）。 */
  kind: "static" | "dynamic";
}

/** 抽出文件里的 import 说明符（含 export ... from 与动态 import）。 */
export function extractImports(src: string): ImportRef[] {
  const out: ImportRef[] = [];
  // 用 TS 解析器而不是逐行正则：本仓大量 import 是**多行**的
  // （`import {\n  a,\n} from "./x"`），逐行正则会静默漏掉它们——实测 16 个渲染层文件
  // 被漏（`state/plugins-marketplace.ts` 4 条只认出 1 条），I3/I5 对多行依赖等于没长牙。
  const source = ts.createSourceFile("renderer.tsx", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const clause = node.importClause;
      out.push({
        specifier: node.moduleSpecifier.text,
        line: lineOf(node),
        // `import type { X }` 与「整条只剩 inline type 修饰」都不产出运行时代码；
        // 只要有默认导入/命名空间导入/任一个值绑定，这条就是运行时边。
        typeOnly: clause !== undefined && (clause.isTypeOnly || (clause.name === undefined && clause.namedBindings !== undefined
          && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0
          && clause.namedBindings.elements.every((e) => e.isTypeOnly))),
        kind: "static",
      });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const named = node.exportClause !== undefined && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : undefined;
      out.push({
        specifier: node.moduleSpecifier.text,
        line: lineOf(node),
        typeOnly: node.isTypeOnly || (named !== undefined && named.length > 0 && named.every((e) => e.isTypeOnly)),
        kind: "static",
      });
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]!)) {
      out.push({ specifier: (node.arguments[0] as ts.StringLiteralLike).text, line: lineOf(node), typeOnly: false, kind: "dynamic" });
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) {
      // 类型位置的 `import("./x").T`：零运行时产物，但也要记下来——I3 的「不许吃未登记模块」
      // 与 I5 的「只跟静态边」各自决定要不要看它。
      out.push({ specifier: node.argument.literal.text, line: lineOf(node), typeOnly: true, kind: "dynamic" });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/** 说明符 → 仓内相对路径（解析不到就 null）。 */
function resolveSpecifier(fromFile: string, spec: string, root: string = ROOT): string | null {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), spec);
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    try {
      if (statSync(cand).isFile()) return relative(root, cand).split("\\").join("/");
    } catch { /* 不是文件就试下一个 */ }
  }
  return null;
}

function relOf(file: string, root: string = ROOT): string {
  return relative(root, file).split("\\").join("/");
}

interface ScanCache {
  texts: Map<string, string | null>;
  imports: Map<string, ImportRef[]>;
}

function createScanCache(): ScanCache {
  return { texts: new Map(), imports: new Map() };
}

function readCached(file: string, cache: ScanCache): string | null {
  if (cache.texts.has(file)) return cache.texts.get(file)!;
  let text: string | null = null;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    text = null;
  }
  cache.texts.set(file, text);
  return text;
}

function importsCached(file: string, raw: string, cache: ScanCache): ImportRef[] {
  const hit = cache.imports.get(file);
  if (hit !== undefined) return hit;
  const parsed = extractImports(raw);
  cache.imports.set(file, parsed);
  return parsed;
}

/** I1：components/** 与 panes/** 不许 import App.tsx。 */
export function checkI1(files: string[], root: string = ROOT, cache: ScanCache = createScanCache()): Violation[] {
  const out: Violation[] = [];
  const appPath = "apps/desktop/src/renderer/App.tsx";
  for (const file of files) {
    const rel = relOf(file, root);
    if (!(rel.startsWith("apps/desktop/src/renderer/components/") || rel.startsWith("apps/desktop/src/renderer/panes/"))) continue;
    const src = readCached(file, cache);
    if (src === null) continue;
    for (const imp of importsCached(file, src, cache)) {
      if (resolveSpecifier(file, imp.specifier, root) === appPath) {
        out.push({ rule: "I1", file: rel, line: imp.line, message: "components/** 与 panes/** 不许 import App.tsx（防循环依赖回流）" });
      }
    }
  }
  return out;
}

/** I2：state/** 不许 import components/**。 */
export function checkI2(files: string[], root: string = ROOT, cache: ScanCache = createScanCache()): Violation[] {
  const out: Violation[] = [];
  for (const file of files) {
    const rel = relOf(file, root);
    if (!rel.startsWith("apps/desktop/src/renderer/state/")) continue;
    const src = readCached(file, cache);
    if (src === null) continue;
    for (const imp of importsCached(file, src, cache)) {
      const target = resolveSpecifier(file, imp.specifier, root);
      if (target !== null && target.startsWith("apps/desktop/src/renderer/components/")) {
        out.push({ rule: "I2", file: rel, line: imp.line, message: `state/** 不许 import components/**（不许 import ${target}）` });
      }
    }
  }
  return out;
}

/** I3：derived/** 必须是纯投影。 */
export function checkI3(files: string[], root: string = ROOT, cache: ScanCache = createScanCache()): Violation[] {
  const out: Violation[] = [];
  const pending = files.filter((file) => relOf(file, root).startsWith("apps/desktop/src/renderer/derived/"));
  const visited = new Set<string>();
  const banned: { re: RegExp; why: string }[] = [
    { re: /\bDate\s*\.\s*now\b/, why: "不读时钟（Date.now）" },
    { re: /\bnew\s+Date\b/, why: "不构造日期（new Date）" },
    { re: /\bMath\s*\.\s*random\b/, why: "不取随机（Math.random）" },
    { re: /\bperformance\s*\.\s*now\b/, why: "不读高精度时钟（performance.now）" },
    { re: /\bawait\b/, why: "不同步等待（await）" },
    { re: /\basync\b/, why: "不写异步函数（async）" },
  ];
  for (const file of pending) {
    if (visited.has(file)) continue;
    visited.add(file);
    const rel = relOf(file, root);
    const raw = readCached(file, cache);
    if (raw === null) continue;
    const code = stripCommentsAndStrings(raw);
    const codeLines = code.split("\n");
    codeLines.forEach((line, idx) => {
      for (const { re, why } of banned) {
        if (re.test(line)) {
          out.push({ rule: "I3", file: rel, line: idx + 1, message: `派生层必须是纯投影：${why}` });
        }
      }
    });
    // 模块级可变态（顶格 let/var）。
    codeLines.forEach((line, idx) => {
      if (/^(let|var)\s/.test(line)) {
        out.push({ rule: "I3", file: rel, line: idx + 1, message: "派生层不留模块级可变状态（顶层 let/var）" });
      }
    });
    // 导入面：只许 type-only、派生层内部、以及白名单里的纯模块。
    for (const imp of importsCached(file, raw, cache)) {
      if (imp.typeOnly) continue;
      if (/^(node:|electron$)/.test(imp.specifier)) {
        out.push({ rule: "I3", file: rel, line: imp.line, message: `派生层不许 import 运行时/宿主模块（${imp.specifier}）` });
        continue;
      }
      const target = resolveSpecifier(file, imp.specifier, root);
      if (target === null) continue;
      if (target.startsWith("apps/desktop/src/renderer/derived/") || DERIVED_RUNTIME_ALLOWLIST.has(target)) {
        // 登记只允许复用，不豁免纯度：传递依赖也跑同一套检查。
        pending.push(join(root, target));
        continue;
      }
      out.push({ rule: "I3", file: rel, line: imp.line, message: `派生层只许吃纯模块（未登记：${target}）` });
    }
  }
  return out;
}

/** I4：行数帽。 */
export function checkI4(files: string[], root: string = ROOT, cache: ScanCache = createScanCache()): Violation[] {
  const out: Violation[] = [];
  for (const file of files) {
    const rel = relOf(file, root);
    const raw = readCached(file, cache);
    if (raw === null) continue;
    const lines = raw.split("\n").length;
    const cap = rel.endsWith("renderer/App.tsx") ? APP_TSX_LINE_CAP : RENDERER_FILE_LINE_CAP;
    if (lines > cap) {
      out.push({ rule: "I4", file: rel, line: 1, message: `行数 ${lines} 超过上限 ${cap}` });
    }
  }
  return out;
}

/** 跑齐四条。 */
export function checkAll(files: string[] = listRendererFiles(), root: string = ROOT): Violation[] {
  const cache = createScanCache();
  return [
    ...checkI1(files, root, cache),
    ...checkI2(files, root, cache),
    ...checkI3(files, root, cache),
    ...checkI4(files, root, cache),
    ...checkI5(files, root, cache),
    ...checkI6(files, root, cache),
  ];
}

/** I5：渲染层直接/传递引用的 `src/` 模块不得拖入 `node:` / `electron` 运行时依赖。
 *
 *  实测事故（2026-12-17）：`kernel-profile.ts` 为了复用压缩缺省线 import 了 `compaction.ts`，
 *  而后者拖着 `node:timers/promises`。渲染层设置页直接 import `kernel-profile` ⇒ 打包后
 *  渲染器在 `Lazy` 边界抛 `(0, t(...)(...).join) is not a function`，设置页整页打不开，
 *  而**所有单元测试仍是绿的**（vitest 跑在 Node 里，Node 有 `node:` 模块）。
 *  所以这条必须在打包前用静态图判死：从渲染层每个文件出发，沿相对 import 走，
 *  一旦进了 `src/` 就只许继续走「不碰 node:/electron 的 src 模块」。 */
export function checkI5(files: string[], root: string = ROOT, cache: ScanCache = createScanCache()): Violation[] {
  const out: Violation[] = [];
  const safeSrc = new Map<string, boolean>();
  const visiting = new Set<string>();
  /** 返回该模块（及其传递依赖）是否宿主无关。`node:` / `electron` ⇒ false。 */
  const pureOf = (rel: string): boolean => {
    const known = safeSrc.get(rel);
    if (known !== undefined) return known;
    if (visiting.has(rel)) return true; // 环：由环上其它节点定论，避免无限递归
    visiting.add(rel);
    const abs = join(root, rel);
    let pure = true;
    const raw = readCached(abs, cache);
    if (raw === null) {
      visiting.delete(rel);
      safeSrc.set(rel, true);
      return true;
    }
    for (const imp of importsCached(abs, raw, cache)) {
      // 只跟静态 import：`import("x").T` 出现在类型位置时零运行时产物（实测 4 处存量全是这种），
      // 把它当运行时依赖会把「类型标注」误判成「打包会崩」。
      if (imp.typeOnly || imp.kind !== "static") continue;
      if (/^(node:|electron$)/.test(imp.specifier)) { pure = false; break; }
      const target = resolveSpecifier(abs, imp.specifier, root);
      if (target === null) continue;
      if (target.startsWith("src/") && !pureOf(target)) { pure = false; break; }
    }
    visiting.delete(rel);
    safeSrc.set(rel, pure);
    return pure;
  };
  for (const file of files) {
    const rel = relOf(file, root);
    const raw = readCached(file, cache);
    if (raw === null) continue;
    for (const imp of importsCached(file, raw, cache)) {
      if (imp.typeOnly || imp.kind !== "static") continue;
      const target = resolveSpecifier(file, imp.specifier, root);
      if (target === null || !target.startsWith("src/")) continue;
      if (!pureOf(target)) {
        out.push({
          rule: "I5",
          file: rel,
          line: imp.line,
          message: `渲染层引用的 ${target} 传递依赖里含 node:/electron，打包后渲染器会崩（纯模块请把常量拆成零依赖文件）`,
        });
      }
    }
  }
  return out;
}

/** I6：渲染层（含它传递引入的 `src/` 模块）不许摸 Node 的**全局对象**。
 *
 *  实测事故（2026-12-17）：`src/tools/patch-parse.ts` 用 `Buffer` 解码 git 的 C 风格引号路径，
 *  渲染层补丁卡直接 import 它 ⇒ 一遇到非 ASCII 文件名就 `Buffer is not defined`，整张卡崩，
 *  而所有单测是绿的（vitest 跑在 Node 里，Node 有 `Buffer`）。I5 只拦 `node:` 说明符，
 *  这类**零 import 的宿主全局**正好从它指缝里漏过去。
 *
 *  判据只认**代码里真的用到**：先涂掉注释与字符串字面量（注释里写个 `Buffer` 不算）。
 *  `process` 只列宿主专属成员（`process.env`/`platform`/`cwd`…）；`process` 上浏览器也有的
 *  成员（如 `process.emitWarning` 的 polyfill）不在这里一刀切。 */
const HOST_GLOBALS: readonly { re: RegExp; why: string; keepStrings?: boolean }[] = [
  { re: /\bBuffer\s*(?:\.|\(|\[)/, why: "Buffer（浏览器没有；用 TextEncoder/TextDecoder 或 Uint8Array）" },
  { re: /\b__dirname\b/, why: "__dirname（浏览器没有）" },
  { re: /\b__filename\b/, why: "__filename（浏览器没有）" },
  { re: /\bprocess\s*\.\s*(?:env|platform|cwd|argv|exit|stdout|stderr|versions|homedir|pid|kill|on|nextTick|binding)\b/, why: "process 的宿主专属成员" },
  // 这一条的判据里带引号 ⇒ 必须看**保留字符串**的那份文本，否则 `require("./x")` 永远漏判。
  { re: /\brequire\s*\(\s*["']/, why: "require()（渲染层是 ESM，没有 CommonJS 装载器）", keepStrings: true },
];

export function checkI6(files: string[], root: string = ROOT, cache: ScanCache = createScanCache()): Violation[] {
  const out: Violation[] = [];
  // 收集：渲染层文件本身 + 它们静态可达的 src/ 模块（与 I5 同一张图）。
  const reachable = new Set<string>();
  const queue = files.map((f) => relOf(f, root));
  while (queue.length > 0) {
    const rel = queue.pop()!;
    if (reachable.has(rel)) continue;
    reachable.add(rel);
    const abs = join(root, rel);
    const raw = readCached(abs, cache);
    if (raw === null) continue;
    for (const imp of importsCached(abs, raw, cache)) {
      if (imp.typeOnly || imp.kind !== "static") continue;
      const target = resolveSpecifier(abs, imp.specifier, root);
      if (target !== null) queue.push(target);
    }
  }
  for (const rel of reachable) {
    const raw = readCached(join(root, rel), cache);
    if (raw === null) continue;
    const withoutStrings = stripCommentsAndStrings(raw).split("\n");
    const withStrings = stripCommentsOnly(raw).split("\n");
    HOST_GLOBALS.forEach(({ re, why, keepStrings }) => {
      const lines = keepStrings === true ? withStrings : withoutStrings;
      lines.forEach((line, idx) => {
        if (re.test(line)) out.push({ rule: "I6", file: rel, line: idx + 1, message: `渲染层可达代码不许用宿主全局：${why}` });
      });
    });
  }
  return out;
}

function main(): void {
  const files = listRendererFiles();
  const violations = checkAll(files);
  if (violations.length > 0) {
    console.error("renderer-layer-check 红线：\n" + violations.map((v) => `  [${v.rule}] ${v.file}:${v.line} — ${v.message}`).join("\n"));
    process.exit(1);
  }
  console.log(
    `renderer-layer-check: 绿（${files.length} 个渲染层源文件；I1 组件层不回流 App / I2 状态层不 import 组件 / I3 派生层纯 / I4 行数帽 ${RENDERER_FILE_LINE_CAP}·App ${APP_TSX_LINE_CAP} / I5 src 传递依赖无 node:/electron / I6 可达代码无宿主全局）`,
  );
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main();
}
